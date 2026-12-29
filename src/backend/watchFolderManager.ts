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
	filePath: string;
	size: number;
	mtimeMs: number;
	stableSince: number;
}

interface ScanCursor {
	watchDir: string;
	recursive: boolean;
	dirQueue: Array<{ dir: string; depth: number }>;
	currentDir: { dir: string; depth: number; entries: fs.Dirent[]; index: number } | null;
	cycleSeenKeys: Set<string>;
}

export interface WatchFolderManagerOptions {
	maxEntriesPerTick?: number;
	maxCandidatesPerTick?: number;
}

export class WatchFolderManager {
	private rules: WatchFolderRule[] = [];
	private timer: ReturnType<typeof setInterval> | null = null;
	private scanning = false;
	private rulesGeneration = 0;
	private pending: Map<string, PendingEntry> = new Map();
	private scanCursors: Map<string, ScanCursor> = new Map();
	private processedFingerprints: Set<string> = new Set();
	private inFlightFingerprints: Set<string> = new Set();
	private failedAttempts: Map<string, number> = new Map();
	private readonly maxEntriesPerTick: number;
	private readonly maxCandidatesPerTick: number;
	private onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>;
	private onGiveUp?: (filePath: string, rule: WatchFolderRule, error: unknown) => void;

	constructor(
		onTrigger: (filePath: string, rule: WatchFolderRule) => Promise<void>,
		onGiveUp?: (filePath: string, rule: WatchFolderRule, error: unknown) => void,
		options?: WatchFolderManagerOptions,
	) {
		this.onTrigger = onTrigger;
		this.onGiveUp = onGiveUp;
		this.maxEntriesPerTick = Math.max(10, Number(options?.maxEntriesPerTick) || 20000);
		this.maxCandidatesPerTick = Math.max(1, Number(options?.maxCandidatesPerTick) || 1000);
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
		const prevById = new Map(this.rules.map((r) => [r.id, r]));
		this.rules = validRules;
		this.rulesGeneration++;
		// Prune stale per-rule state for removed, disabled, or in-place modified rules
		const activeById = new Map(validRules.filter((r) => r.enabled).map((r) => [r.id, r]));
		const dirChangedIds = new Set<string>();
		const scopeChangedIds = new Set<string>();
		for (const [ruleId, rule] of activeById.entries()) {
			const prev = prevById.get(ruleId);
			if (!prev) continue;
			const dirChanged = normalizeWinPath(prev.watchDir) !== normalizeWinPath(rule.watchDir);
			if (dirChanged) {
				dirChangedIds.add(ruleId);
				scopeChangedIds.add(ruleId);
			} else if (Boolean(prev.recursive) !== Boolean(rule.recursive) || prev.workflow !== rule.workflow) {
				scopeChangedIds.add(ruleId);
			}
		}
		const extractRuleId = (key: string): string | null => {
			const sepIdx = key.indexOf('::');
			return sepIdx > 0 ? key.slice(0, sepIdx) : null;
		};
		for (const key of [...this.pending.keys()]) {
			const rid = extractRuleId(key);
			if (rid && (!activeById.has(rid) || scopeChangedIds.has(rid))) {
				this.pending.delete(key);
			}
		}
		for (const fp of [...this.processedFingerprints]) {
			const rid = extractRuleId(fp);
			if (rid && (!activeById.has(rid) || dirChangedIds.has(rid))) {
				this.processedFingerprints.delete(fp);
			}
		}
		for (const fp of [...this.failedAttempts.keys()]) {
			const rid = extractRuleId(fp);
			if (rid && (!activeById.has(rid) || scopeChangedIds.has(rid))) {
				this.failedAttempts.delete(fp);
			}
		}
		for (const [ruleId, cursor] of [...this.scanCursors.entries()]) {
			const active = activeById.get(ruleId);
			if (
				!active
				|| normalizeWinPath(active.watchDir) !== normalizeWinPath(cursor.watchDir)
				|| Boolean(active.recursive) !== cursor.recursive
				|| scopeChangedIds.has(ruleId)
			) {
				this.scanCursors.delete(ruleId);
			}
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

	public markExistingFilesAsSeen(
		dirPath: string,
		recursive = false,
		maxDepth = 4,
		ruleId = '',
		workflow?: KomorebiWorkflow,
	): void {
		const effectiveWorkflow = workflow || (ruleId ? this.rules.find((r) => r.id === ruleId)?.workflow : undefined);
		// Only count matched media files toward the safety cap so directories with 20k+ non-media files never truncate baseline coverage
		const MAX_BASELINE_MEDIA = 200000;
		const marked = { count: 0 };
		const walk = (currDir: string, depth: number) => {
			if (depth > maxDepth || marked.count >= MAX_BASELINE_MEDIA) return;
			try {
				if (!fs.existsSync(currDir)) return;
				for (const entry of fs.readdirSync(currDir, { withFileTypes: true })) {
					if (marked.count >= MAX_BASELINE_MEDIA) break;
					const full = path.join(currDir, entry.name);
					if (entry.isFile()) {
						if (effectiveWorkflow && !isKomorebiDroppablePath(effectiveWorkflow, full)) {
							continue;
						}
						const norm = normalizeWinPath(full);
						if (this.isPathPending(norm, ruleId)) {
							continue;
						}
						try {
							const st = fs.statSync(full);
							const fp = this.makeFingerprint(ruleId, full, st.size, st.mtimeMs);
							if (!this.inFlightFingerprints.has(fp)) {
								this.processedFingerprints.add(fp);
								marked.count++;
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
		this.rulesGeneration++;
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		this.pending.clear();
		this.scanCursors.clear();
	}

	private isRuleStillActive(rule: WatchFolderRule): boolean {
		return this.rules.some((r) => (
			r.id === rule.id
			&& r.enabled
			&& normalizeWinPath(r.watchDir) === normalizeWinPath(rule.watchDir)
			&& Boolean(r.recursive) === Boolean(rule.recursive)
		));
	}

	private pruneDeletedProcessedFingerprints(): void {
		if (this.processedFingerprints.size <= 50000) return;
		const activeIds = new Set(this.rules.filter((r) => r.enabled).map((r) => r.id));
		// Only prune entries whose rule is inactive or whose file no longer exists on disk
		// (never FIFO-evict live on-disk files, which would cause an infinite re-transcode loop).
		for (const oldFp of [...this.processedFingerprints]) {
			if (this.processedFingerprints.size <= 40000) break;
			const sep = oldFp.indexOf('::');
			if (sep > 0 && !activeIds.has(oldFp.slice(0, sep))) {
				this.processedFingerprints.delete(oldFp);
				continue;
			}
			const rest = sep >= 0 ? oldFp.slice(sep + 2) : oldFp;
			const pipe = rest.indexOf('|');
			const oldPath = pipe >= 0 ? rest.slice(0, pipe) : '';
			if (!oldPath || !fs.existsSync(oldPath)) {
				this.processedFingerprints.delete(oldFp);
			}
		}
	}

	private async processCandidate(
		rule: WatchFolderRule,
		fullPath: string,
		st: fs.Stats,
		fp: string,
		now: number,
		stableMs: number,
		gen: number,
		triggered: string[],
	): Promise<void> {
		if (this.rulesGeneration !== gen && !this.isRuleStillActive(rule)) return;
		const key = `${rule.id}::${normalizeWinPath(fullPath)}`;
		if (this.isProcessedFingerprint(rule.id, fullPath, st.size, st.mtimeMs) || this.inFlightFingerprints.has(fp)) {
			this.pending.delete(key);
			return;
		}
		if ((this.failedAttempts.get(fp) || 0) >= 3) {
			this.pending.delete(key);
			return;
		}

		const prev = this.pending.get(key);
		if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) {
			this.pending.set(key, { filePath: fullPath, size: st.size, mtimeMs: st.mtimeMs, stableSince: now });
		} else if (now - prev.stableSince >= stableMs) {
			this.inFlightFingerprints.add(fp);
			try {
				await this.onTrigger(fullPath, rule);
				this.pending.delete(key);
				this.failedAttempts.delete(fp);
				if (this.isRuleStillActive(rule)) {
					this.processedFingerprints.add(fp);
					this.pruneDeletedProcessedFingerprints();
				}
				triggered.push(fullPath);
			} catch (err) {
				if (this.isRuleStillActive(rule)) {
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
				}
			} finally {
				this.inFlightFingerprints.delete(fp);
			}
		}
	}

	public async scanOnce(now = Date.now()): Promise<string[]> {
		if (this.scanning) return [];
		this.scanning = true;
		const triggered: string[] = [];
		const gen = this.rulesGeneration;
		const rulesSnapshot = this.rules.filter((r) => r.enabled).map((r) => ({ ...r }));
		try {
			for (const rule of rulesSnapshot) {
				if (!this.isRuleStillActive(rule)) continue;
				const check = validateWatchFolderRule(rule);
				if (!check.valid) continue;
				const stableMs = Math.max(1000, (rule.stableSeconds || 3) * 1000);
				const { candidates, cycleCompleted, cycleSeenKeys } = await this.scanRuleSlice(rule);
				if (!this.isRuleStillActive(rule)) continue;

				const processedKeysThisTick = new Set<string>();
				for (const item of candidates) {
					if (!this.isRuleStillActive(rule)) break;
					const key = `${rule.id}::${normalizeWinPath(item.fullPath)}`;
					processedKeysThisTick.add(key);
					await this.processCandidate(rule, item.fullPath, item.stat, item.fp, now, stableMs, gen, triggered);
				}

				// Re-check previously discovered pending files for this rule so multi-tick sweeps still trigger promptly once stable
				const rulePrefix = `${rule.id}::`;
				const normRuleWatchDir = normalizeWinPath(rule.watchDir);
				for (const [key, entry] of [...this.pending.entries()]) {
					if (!key.startsWith(rulePrefix) || processedKeysThisTick.has(key)) continue;
					if (!this.isRuleStillActive(rule)) break;
					const normParent = normalizeWinPath(path.dirname(entry.filePath));
					const inScope = rule.recursive
						? (normParent === normRuleWatchDir || normParent.startsWith(normRuleWatchDir + path.sep))
						: normParent === normRuleWatchDir;
					if (!inScope || !isKomorebiDroppablePath(rule.workflow, entry.filePath)) {
						this.pending.delete(key);
						continue;
					}
					let st: fs.Stats;
					try {
						st = await fsPromise.stat(entry.filePath);
					} catch {
						this.pending.delete(key);
						continue;
					}
					if (!st.isFile() || st.size <= 0) {
						this.pending.delete(key);
						continue;
					}
					const fp = this.makeFingerprint(rule.id, entry.filePath, st.size, st.mtimeMs);
					await this.processCandidate(rule, entry.filePath, st, fp, now, stableMs, gen, triggered);
				}

				// Only prune unseen pending entries once a full directory cycle for this rule completes
				if (cycleCompleted && this.isRuleStillActive(rule)) {
					for (const key of [...this.pending.keys()]) {
						if (key.startsWith(rulePrefix) && !cycleSeenKeys.has(key)) {
							this.pending.delete(key);
						}
					}
				}
			}
		} finally {
			this.scanning = false;
		}
		return triggered;
	}

	private async scanRuleSlice(
		rule: WatchFolderRule,
	): Promise<{
		candidates: Array<{ fullPath: string; stat: fs.Stats; fp: string }>;
		cycleCompleted: boolean;
		cycleSeenKeys: Set<string>;
	}> {
		const recursive = Boolean(rule.recursive);
		let cursor = this.scanCursors.get(rule.id);
		if (
			!cursor
			|| normalizeWinPath(cursor.watchDir) !== normalizeWinPath(rule.watchDir)
			|| cursor.recursive !== recursive
		) {
			cursor = {
				watchDir: rule.watchDir,
				recursive,
				dirQueue: [{ dir: rule.watchDir, depth: 0 }],
				currentDir: null,
				cycleSeenKeys: new Set<string>(),
			};
			this.scanCursors.set(rule.id, cursor);
		}

		const candidates: Array<{ fullPath: string; stat: fs.Stats; fp: string }> = [];
		let visited = 0;
		const maxDepth = 4;

		while (visited < this.maxEntriesPerTick && candidates.length < this.maxCandidatesPerTick) {
			if (!cursor.currentDir) {
				const next = cursor.dirQueue.shift();
				if (!next) {
					break;
				}
				if (next.depth > maxDepth) {
					continue;
				}
				try {
					const entries = await fsPromise.readdir(next.dir, { withFileTypes: true });
					cursor.currentDir = { dir: next.dir, depth: next.depth, entries, index: 0 };
				} catch {
					continue;
				}
			}

			const cur = cursor.currentDir;
			while (
				cur.index < cur.entries.length
				&& visited < this.maxEntriesPerTick
				&& candidates.length < this.maxCandidatesPerTick
			) {
				const entry = cur.entries[cur.index++];
				visited++;
				const full = path.join(cur.dir, entry.name);
				if (entry.isFile()) {
					if (!isKomorebiDroppablePath(rule.workflow, full)) continue;
					const key = `${rule.id}::${normalizeWinPath(full)}`;
					cursor.cycleSeenKeys.add(key);
					let st: fs.Stats;
					try {
						st = await fsPromise.stat(full);
					} catch {
						continue;
					}
					if (!st.isFile() || st.size <= 0) continue;
					const fp = this.makeFingerprint(rule.id, full, st.size, st.mtimeMs);
					if (
						this.isProcessedFingerprint(rule.id, full, st.size, st.mtimeMs)
						|| this.inFlightFingerprints.has(fp)
						|| (this.failedAttempts.get(fp) || 0) >= 3
					) {
						continue;
					}
					candidates.push({ fullPath: full, stat: st, fp });
				} else if (recursive && entry.isDirectory() && cur.depth < maxDepth) {
					cursor.dirQueue.push({ dir: full, depth: cur.depth + 1 });
				}
			}

			if (cur.index >= cur.entries.length) {
				cursor.currentDir = null;
			}
		}

		const cycleCompleted = !cursor.currentDir && cursor.dirQueue.length === 0;
		const cycleSeenKeys = cursor.cycleSeenKeys;
		if (cycleCompleted) {
			this.scanCursors.delete(rule.id);
		}
		return { candidates, cycleCompleted, cycleSeenKeys };
	}
}
