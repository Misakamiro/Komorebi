import fs from 'fs';
import fsPromise from 'fs/promises';
import path from 'path';
import { isKomorebiDroppablePath } from '@common/mediaExtensions';
import type { KomorebiAudioPreset, KomorebiRemuxPreset, KomorebiVideoPreset, KomorebiWorkflow } from '@common/komorebiPresets';

export interface WatchFolderRule {
	id: string;
	enabled: boolean;
	watchDir: string;
	outputDir: string;
	workflow: KomorebiWorkflow;
	profileName?: string;
	videoPreset?: Partial<KomorebiVideoPreset>;
	audioPreset?: Partial<KomorebiAudioPreset>;
	remuxPreset?: Partial<KomorebiRemuxPreset>;
	recursive?: boolean;
	stableSeconds?: number;
}

export interface WatchFolderValidation {
	valid: boolean;
	error?: string;
}

const normalizeWinPath = (p: string): string => {
	const resolved = path.resolve(p).replace(/[\\/]+$/, '');
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
};

/**
 * Validate a watch folder rule: prevents empty paths, UNC paths, and
 * identical/parent-child watchDir <-> outputDir infinite transcode loops.
 */
export function validateWatchFolderRule(rule: WatchFolderRule): WatchFolderValidation {
	const watchRaw = String(rule.watchDir || '').trim();
	const outRaw = String(rule.outputDir || '').trim();
	if (!watchRaw || !outRaw) {
		return { valid: false, error: 'Both watchDir and outputDir are required' };
	}
	if (/^(?:\\\\|\/\/)/.test(watchRaw) || /^(?:\\\\|\/\/)/.test(outRaw)) {
		return { valid: false, error: 'UNC network paths are not allowed for watch folders' };
	}
	const normWatch = normalizeWinPath(watchRaw);
	const normOut = normalizeWinPath(outRaw);
	const sep = path.sep;
	if (
		normWatch === normOut
		|| normOut.startsWith(normWatch + sep)
		|| normWatch.startsWith(normOut + sep)
	) {
		return {
			valid: false,
			error: 'Output directory cannot be the same as or nested inside/above watch directory',
		};
	}
	return { valid: true };
}

interface PendingEntry {
	size: number;
	mtimeMs: number;
	stableSince: number;
}

export class WatchFolderManager {
	private rules: WatchFolderRule[] = [];
	private timer: ReturnType<typeof setInterval> | null = null;
	private scanning = false;
	private pending: Map<string, PendingEntry> = new Map();
	private processedFingerprints: Set<string> = new Set();
	private inFlightFingerprints: Set<string> = new Set();
	private failedAttempts: Map<string, number> = new Map();
	private onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>;
	private onGiveUp?: (filePath: string, rule: WatchFolderRule, error: unknown) => void;

	constructor(
		onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>,
		onGiveUp?: (filePath: string, rule: WatchFolderRule, error: unknown) => void,
	) {
		this.onTrigger = onTrigger;
		this.onGiveUp = onGiveUp;
	}

	public getRules(): WatchFolderRule[] {
		return this.rules.map((r) => ({ ...r }));
	}

	public setRules(nextRules: WatchFolderRule[]): WatchFolderRule[] {
		const validRules: WatchFolderRule[] = [];
		for (const raw of (nextRules || []).slice(0, 5)) {
			const rule: WatchFolderRule = {
				id: String(raw.id || `wf-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
				enabled: Boolean(raw.enabled),
				watchDir: String(raw.watchDir || '').trim(),
				outputDir: String(raw.outputDir || '').trim(),
				workflow: (['video-compress', 'audio-convert', 'remux'].includes(raw.workflow) ? raw.workflow : 'video-compress') as KomorebiWorkflow,
				profileName: raw.profileName,
				videoPreset: raw.videoPreset,
				audioPreset: raw.audioPreset,
				remuxPreset: raw.remuxPreset,
				recursive: Boolean(raw.recursive),
				stableSeconds: Math.max(1, Math.min(30, Number(raw.stableSeconds) || 3)),
			};
			if (rule.enabled) {
				const check = validateWatchFolderRule(rule);
				if (!check.valid) {
					throw new Error(check.error || 'Invalid watch folder rule');
				}
			}
			validRules.push(rule);
		}
		this.rules = validRules;
		// Prune stale per-rule state for removed or disabled rules
		const activeIds = new Set(validRules.filter((r) => r.enabled).map((r) => r.id));
		const keepKey = (key: string) => {
			const sepIdx = key.indexOf('::');
			if (sepIdx <= 0) return true;
			return activeIds.has(key.slice(0, sepIdx));
		};
		for (const key of [...this.pending.keys()]) {
			if (!keepKey(key)) this.pending.delete(key);
		}
		for (const fp of [...this.processedFingerprints]) {
			if (!keepKey(fp)) this.processedFingerprints.delete(fp);
		}
		for (const fp of [...this.failedAttempts.keys()]) {
			if (!keepKey(fp)) this.failedAttempts.delete(fp);
		}
		this.syncTimer();
		return this.getRules();
	}

	private isPathPending(normFilePath: string, ruleId = ''): boolean {
		if (ruleId) {
			return this.pending.has(`${ruleId}::${normFilePath}`);
		}
		const suffix = `::${normFilePath}`;
		for (const key of this.pending.keys()) {
			if (key.endsWith(suffix)) {
				return true;
			}
		}
		return false;
	}

	public markExistingFilesAsSeen(dirPath: string, recursive = false, maxDepth = 4, ruleId = ''): void {
		const visited = { count: 0 };
		const walk = (currDir: string, depth: number) => {
			if (depth > maxDepth || visited.count >= 20000) return;
			try {
				if (!fs.existsSync(currDir)) return;
				for (const entry of fs.readdirSync(currDir, { withFileTypes: true })) {
					if (visited.count >= 20000) break;
					visited.count++;
					const full = path.join(currDir, entry.name);
					if (entry.isFile()) {
						const norm = normalizeWinPath(full);
						if (this.isPathPending(norm, ruleId)) {
							continue;
						}
						try {
							const st = fs.statSync(full);
							const fp = this.makeFingerprint(ruleId, full, st.size, st.mtimeMs);
							if (!this.inFlightFingerprints.has(fp)) {
								this.processedFingerprints.add(fp);
							}
						} catch {}
					} else if (recursive && entry.isDirectory()) {
						walk(full, depth + 1);
					}
				}
			} catch {}
		};
		walk(dirPath, 0);
	}

	private makeFingerprint(ruleId: string, filePath: string, size: number, mtimeMs: number): string {
		const prefix = ruleId ? `${ruleId}::` : '';
		return `${prefix}${normalizeWinPath(filePath)}|${size}|${Math.floor(mtimeMs)}`;
	}

	private isProcessedFingerprint(ruleId: string, filePath: string, size: number, mtimeMs: number): boolean {
		const scoped = this.makeFingerprint(ruleId, filePath, size, mtimeMs);
		if (this.processedFingerprints.has(scoped)) return true;
		if (ruleId) {
			const globalFp = this.makeFingerprint('', filePath, size, mtimeMs);
			if (this.processedFingerprints.has(globalFp)) return true;
		}
		return false;
	}

	private syncTimer(): void {
		const hasEnabled = this.rules.some((r) => r.enabled);
		if (hasEnabled && !this.timer) {
			this.timer = setInterval(() => {
				void this.scanOnce();
			}, 2500);
			if (typeof this.timer.unref === 'function') {
				this.timer.unref();
			}
		} else if (!hasEnabled && this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	public stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		this.pending.clear();
	}

	public async scanOnce(now = Date.now()): Promise<string[]> {
		if (this.scanning) return [];
		this.scanning = true;
		const triggered: string[] = [];
		try {
			const seenNow = new Set<string>();
			for (const rule of this.rules) {
				if (!rule.enabled) continue;
				const check = validateWatchFolderRule(rule);
				if (!check.valid) continue;
				const candidates = await this.listCandidateFiles(rule.watchDir, rule.workflow, Boolean(rule.recursive), rule.id);
				const stableMs = Math.max(1000, (rule.stableSeconds || 3) * 1000);

				for (const item of candidates) {
					const { fullPath, stat: st, fp } = item;
					const key = `${rule.id}::${normalizeWinPath(fullPath)}`;
					seenNow.add(key);
					if (this.isProcessedFingerprint(rule.id, fullPath, st.size, st.mtimeMs) || this.inFlightFingerprints.has(fp)) {
						this.pending.delete(key);
						continue;
					}
					if ((this.failedAttempts.get(fp) || 0) >= 3) {
						this.pending.delete(key);
						continue;
					}

					const prev = this.pending.get(key);
					if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) {
						this.pending.set(key, { size: st.size, mtimeMs: st.mtimeMs, stableSince: now });
					} else if (now - prev.stableSince >= stableMs) {
						this.inFlightFingerprints.add(fp);
						try {
							await this.onTrigger(fullPath, rule);
							this.pending.delete(key);
							this.failedAttempts.delete(fp);
							this.processedFingerprints.add(fp);
							if (this.processedFingerprints.size > 50000) {
								// Prefer evicting fingerprints whose files no longer exist on disk
								for (const oldFp of [...this.processedFingerprints]) {
									if (this.processedFingerprints.size <= 40000) break;
									const sep = oldFp.indexOf('::');
									const rest = sep >= 0 ? oldFp.slice(sep + 2) : oldFp;
									const pipe = rest.indexOf('|');
									const oldPath = pipe >= 0 ? rest.slice(0, pipe) : '';
									if (!oldPath || !fs.existsSync(oldPath)) {
										this.processedFingerprints.delete(oldFp);
									}
								}
								while (this.processedFingerprints.size > 50000) {
									const first = this.processedFingerprints.values().next().value;
									if (!first) break;
									this.processedFingerprints.delete(first);
								}
							}
							triggered.push(fullPath);
						} catch (err) {
							// Keep eligible for automatic retry on subsequent scan ticks (up to 3 attempts)
							const nextAttempts = (this.failedAttempts.get(fp) || 0) + 1;
							this.failedAttempts.set(fp, nextAttempts);
							if (this.failedAttempts.size > 5000) {
								const oldestKey = this.failedAttempts.keys().next().value;
								if (oldestKey) this.failedAttempts.delete(oldestKey);
							}
							if (nextAttempts >= 3) {
								this.pending.delete(key);
								try {
									this.onGiveUp?.(fullPath, rule, err);
								} catch {}
							}
						} finally {
							this.inFlightFingerprints.delete(fp);
						}
					}
				}
			}

			for (const key of [...this.pending.keys()]) {
				if (!seenNow.has(key)) {
					this.pending.delete(key);
				}
			}
		} finally {
			this.scanning = false;
		}
		return triggered;
	}

	private async listCandidateFiles(
		rootDir: string,
		workflow: KomorebiWorkflow,
		recursive: boolean,
		ruleId = '',
		depth = 0,
		out: Array<{ fullPath: string; stat: fs.Stats; fp: string }> = [],
		budget = { visited: 0 },
	): Promise<Array<{ fullPath: string; stat: fs.Stats; fp: string }>> {
		if (depth > 4 || out.length >= 1000 || budget.visited >= 20000) return out;
		try {
			const entries = await fsPromise.readdir(rootDir, { withFileTypes: true });
			for (const entry of entries) {
				if (out.length >= 1000 || budget.visited >= 20000) break;
				budget.visited++;
				const full = path.join(rootDir, entry.name);
				if (entry.isFile()) {
					// Filter media extensions AND skip already-processed / abandoned files BEFORE applying the 1000-candidate cap
					if (!isKomorebiDroppablePath(workflow, full)) continue;
					let st: fs.Stats;
					try {
						st = await fsPromise.stat(full);
					} catch {
						continue;
					}
					if (!st.isFile() || st.size <= 0) continue;
					const fp = this.makeFingerprint(ruleId, full, st.size, st.mtimeMs);
					if (this.isProcessedFingerprint(ruleId, full, st.size, st.mtimeMs) || this.inFlightFingerprints.has(fp) || (this.failedAttempts.get(fp) || 0) >= 3) {
						continue;
					}
					out.push({ fullPath: full, stat: st, fp });
				} else if (recursive && entry.isDirectory()) {
					await this.listCandidateFiles(full, workflow, true, ruleId, depth + 1, out, budget);
				}
			}
		} catch {}
		return out;
	}
}
