import fs from 'fs';
import fsPromise from 'fs/promises';
import path from 'path';
import { isKomorebiDroppablePath } from '@common/mediaExtensions';
import type { KomorebiVideoPreset, KomorebiWorkflow } from '@common/komorebiPresets';

export interface WatchFolderRule {
	id: string;
	enabled: boolean;
	watchDir: string;
	outputDir: string;
	workflow: KomorebiWorkflow;
	profileName?: string;
	videoPreset?: Partial<KomorebiVideoPreset>;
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
	if (/^\\\\/.test(watchRaw) || /^\\\\/.test(outRaw)) {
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
	private onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>;

	constructor(onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>) {
		this.onTrigger = onTrigger;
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
		this.syncTimer();
		return this.getRules();
	}

	public markExistingFilesAsSeen(dirPath: string): void {
		try {
			if (!fs.existsSync(dirPath)) return;
			for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
				if (!entry.isFile()) continue;
				const full = path.join(dirPath, entry.name);
				try {
					const st = fs.statSync(full);
					this.processedFingerprints.add(this.makeFingerprint(full, st.size, st.mtimeMs));
				} catch {}
			}
		} catch {}
	}

	private makeFingerprint(filePath: string, size: number, mtimeMs: number): string {
		return `${normalizeWinPath(filePath)}|${size}|${Math.floor(mtimeMs)}`;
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
				const files = await this.listCandidateFiles(rule.watchDir, Boolean(rule.recursive));
				const stableMs = Math.max(1000, (rule.stableSeconds || 3) * 1000);

				for (const fullPath of files) {
					if (!isKomorebiDroppablePath(rule.workflow, fullPath)) continue;
					let st: fs.Stats;
					try {
						st = await fsPromise.stat(fullPath);
					} catch {
						continue;
					}
					if (!st.isFile() || st.size <= 0) continue;

					const key = `${rule.id}::${normalizeWinPath(fullPath)}`;
					seenNow.add(key);
					const fp = this.makeFingerprint(fullPath, st.size, st.mtimeMs);
					if (this.processedFingerprints.has(fp)) {
						this.pending.delete(key);
						continue;
					}

					const prev = this.pending.get(key);
					if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) {
						this.pending.set(key, { size: st.size, mtimeMs: st.mtimeMs, stableSince: now });
					} else if (now - prev.stableSince >= stableMs) {
						this.pending.delete(key);
						this.processedFingerprints.add(fp);
						if (this.processedFingerprints.size > 5000) {
							const first = this.processedFingerprints.values().next().value;
							if (first) this.processedFingerprints.delete(first);
						}
						try {
							await this.onTrigger(fullPath, rule);
							triggered.push(fullPath);
						} catch {}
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

	private async listCandidateFiles(rootDir: string, recursive: boolean, depth = 0): Promise<string[]> {
		if (depth > 4) return [];
		const out: string[] = [];
		try {
			const entries = await fsPromise.readdir(rootDir, { withFileTypes: true });
			for (const entry of entries) {
				if (out.length >= 200) break;
				const full = path.join(rootDir, entry.name);
				if (entry.isFile()) {
					out.push(full);
				} else if (recursive && entry.isDirectory()) {
					out.push(...await this.listCandidateFiles(full, true, depth + 1));
				}
			}
		} catch {}
		return out;
	}
}
