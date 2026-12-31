import CryptoJS from 'crypto-js';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import os from 'os';
import fs from 'fs';
import fsPromise from 'fs/promises';
import { utimes } from 'utimes';
import path from 'path';
import { spawn } from 'child_process';
import { ServiceTask, TaskStatus, OutputParams, FFBoxServiceEvent, Notification, NotificationLevel, FFmpegProgress, WorkingStatus, FFBoxServiceInterface, FFmpegInfo, FFmpegCodecDetail, FFmpegFilterDetail, FFmpegMuxerDetail, FFmpegDemuxerDetail, NcmTaskParams, InputInfo } from '@common/types';
import i11n from '@common/i11n/i11n';
import { genTaskOutputFiles, getFFmpegParaArray } from '@common/getFFmpegParaArray';
import {
	buildKomorebiAudioParams,
	buildKomorebiFFmpegArgs,
	buildKomorebiRemuxFallbackParams,
	buildKomorebiRemuxParams,
	buildKomorebiVideoParams,
	buildNcmDumpArgs,
	clearKomorebiCpuFallbackState,
	clearKomorebiRemuxFallbackState,
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
	detectKomorebiHdrTransfer,
	getKomorebiHdrToSdrFilter,
	getKomorebiMediaHints,
	getKomorebiVideoAudioBitrateKbps,
	isKomorebiHardwareEncoderName,
	komorebiHardwareEncoderCandidates,
	KomorebiEncodeSpeed,
	KomorebiVideoCodec,
	type KomorebiAmfRateControlFallback,
	type KomorebiColorConfig,
	type KomorebiVideoPreset,
	resolveKomorebiVideoEncoder,
	shouldKomorebiRemuxTranscode,
} from '@common/komorebiPresets';
import {
	computeTargetSizeVideoBitrateKbps,
	formatTrimSeconds,
	parseAndValidateTrimRange,
	validateAndFixKomorebiAudioPreset,
	validateAndFixKomorebiRemuxPreset,
	validateAndFixKomorebiVideoPreset,
	SUPPORTED_EXTERNAL_SUBTITLE_EXTS,
} from '@common/komorebiValidator';
import { parseCropDetectOutput, type KomorebiCropDetectResult } from '@common/komorebiDoctor';
import localConfig from '@common/localConfig';
import { parseFFmpegCodecsToCodecsList, parseFFmpegMuDeMuxersToList } from '@common/params/parser';
import { getInitialServiceTask, TypedEventEmitter, replaceOutputParams, randomString, getOutputDuration, parseTimeString, getOutputFileTime } from '@common/utils';
import { getMachineId, log } from './utils';
import { FFmpeg, getKomorebiArgsRateControlMode, isKomorebiAmfInitializationMessage, isKomorebiAmfRateControlFailure, isKomorebiHwDecodeFailureMessage, isKomorebiNvencBFrameFailureMessage, shouldKomorebiCpuFallback } from './FFmpegInvoke';
import { NcmDump } from './NcmDumpInvoke';
import { webhookManager } from './utils/webhookManager';
import { resolveSafeUploadPath } from './uiBridge';
import { WatchFolderManager, validateWatchFolderRule, type WatchFolderRule } from './watchFolderManager';

const MAX_CMD_DATA_CHARS = 512 * 1024;
const REMUX_NON_MUX_BLOCKERS = [
	/no such file or directory/i,
	/error opening input/i,
	/permission denied/i,
	/no space left on device/i,
	/cannot edit existing files in-place/i,
	/ffmpeg 启动失败/i,
];

export interface FFBoxServerEvent {
	serverReady: () => void;
	serverError: (arg: { error: Error }) => void;
	serverClose: () => void;
}

type FFmpegCodecsOverview = {
	videoCodecs: { name: string; description: string; encoders: string[] }[];
	audioCodecs: { name: string; description: string; encoders: string[] }[];
};

type FFmpegFormatsOverview = {
	muxers: { name: string; description: string }[];
	demuxers: { name: string; description: string; isDevice: boolean }[];
};

type FFmpegFiltersOverview = {
	name: string;
	inputType: string;
	outputType: string;
	description: string;
}[];

export class FFBoxService extends (EventEmitter as new () => TypedEventEmitter<FFBoxServiceEvent & FFBoxServerEvent>) implements FFBoxServiceInterface {
	public tasklist: ServiceTask[] = [];
	private latestTaskId = 0;
	public workingStatus: WorkingStatus = WorkingStatus.idle;
	public ffmpegPath = '';
	public ncmdumpPath = '';
	public ffmpegInfo: FFmpegInfo = { version: '', scanning: false, videoEncodersCount: 0, audioEncodersCount: 0, filtersCount: 0, muxersCount: 0, demuxersCount: 0, availableHardwareEncoders: [], hardwareProbed: false };
	public ffmpegCodecs: { video: FFmpegCodecDetail[], audio: FFmpegCodecDetail[]; } = { video: [], audio: [] };
	public ffmpegFormats: { muxer: FFmpegMuxerDetail[], demuxer: FFmpegDemuxerDetail[]; } = { muxer: [], demuxer: [] };
	public ffmpegFilters: FFmpegFilterDetail[] = [];
	public notifications: Notification[] = [];
	private latestNotificationId = 0;
	private recentNotifications: Map<string, number> = new Map();
	public functionLevel = 100;
	public machineId: string;
	private ffmpegScanToken = 0;
	private ffmpegInitRetryCount = 0;
	private availableHardwareEncoders: string[] = [];
	private amfFallbackModeByEncoder: Map<string, KomorebiAmfRateControlFallback> = new Map();
	private hardwareProbePromise: Promise<void> | null = null;
	private lastAutoHardwareReprobeAt = 0;
	private readyPromise: Promise<void> = Promise.resolve();
	private startingTaskIds: Set<number> = new Set();
	private resumingTaskIds: Set<number> = new Set();
	private taskRunTokens: Map<number, number> = new Map();
	private taskRunSeq = 0;
	private activeNcmRunTokens: Map<number, number> = new Map();
	private ncmRunSeq = 0;
	private reservedNcmOutputs: Set<string> = new Set();
	private fallbackRetryTimers: Map<number, ReturnType<typeof setTimeout>> = new Map();
	private mergeUploadInFlight: Map<string, Promise<void>> = new Map();
	private progressOutputSizeProbe: Map<number, { checkedAt: number; sizeKb: number }> = new Map();
	private reservedOutputPaths: Map<number, string[]> = new Map();
	private lastProgressWebhookAt: Map<number, number> = new Map();
	private watchFolderManager: WatchFolderManager;
	// 设置部分
	private maxThreads = 2;
	private customFFmpegPath: string;
	private preserveUnfinishedTasks = true;
	private deleteFinishedTasks = false;
	// 帧扫描状态跟踪：key = `${id}_${fileIndex}_${videoStreamIndex}_${filePath}`
	private frameScanStatus: Map<string, {
		status: 'scanning' | 'completed';
		promise?: Promise<void>;
		ffmpeg?: FFmpeg;
	}> = new Map();

	private resolveTaskInputFilePath(task: ServiceTask | undefined, rawPath: string): string {
		const cleaned = String(rawPath || '').trim();
		if (!cleaned) return '';
		if (task?.remoteTask) {
			const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
			const safe = resolveSafeUploadPath(cleaned, uploadDir);
			if (!safe) {
				throw new Error('Invalid remote input file path');
			}
			return safe;
		}
		return path.resolve(cleaned);
	}

	private getCompiledVideoEncoderNames(): string[] {
		return (this.ffmpegCodecs?.video || []).flatMap((codec) => codec.encoders.map((encoder) => encoder.name));
	}

	private getAvailableEncoderNames(): string[] {
		const compiled = this.getCompiledVideoEncoderNames();
		if (this.ffmpegInfo.hardwareProbed) {
			const nonHardware = compiled.filter((name) => !isKomorebiHardwareEncoderName(name));
			return [...new Set([...nonHardware, ...this.availableHardwareEncoders])];
		}
		return compiled;
	}

	private probeSingleHardwareEncoder(encoderName: string, timeoutMs = 5000): Promise<boolean> {
		return new Promise((resolve) => {
			if (!this.ffmpegPath) {
				resolve(false);
				return;
			}
			let settled = false;
			let child: ReturnType<typeof spawn> | undefined;
			const finish = (ok: boolean) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				resolve(ok);
			};
			const timer = setTimeout(() => {
				try {
					child?.kill();
				} catch {}
				finish(false);
			}, timeoutMs);
			try {
				child = spawn(this.ffmpegPath, [
					'-hide_banner',
					'-loglevel', 'error',
					'-f', 'lavfi',
					'-i', 'color=c=black:s=256x256:d=0.04',
					'-frames:v', '1',
					'-pix_fmt', 'nv12',
					'-c:v', encoderName,
					'-f', 'null',
					'-',
				], {
					detached: false,
					shell: false,
					windowsHide: true,
				});
				child.on('error', () => finish(false));
				child.on('close', (code) => finish(code === 0));
			} catch {
				finish(false);
			}
		});
	}

	private probeHardwareEncoders(scanToken: number): Promise<void> {
		this.amfFallbackModeByEncoder.clear();
		const probingPath = this.ffmpegPath;
		const isCurrent = () => scanToken === this.ffmpegScanToken && probingPath === this.ffmpegPath;
		const compiledSet = new Set(this.getCompiledVideoEncoderNames());
		const candidates = komorebiHardwareEncoderCandidates.filter((name) => compiledSet.has(name));
		const task = (async () => {
			if (!candidates.length) {
				if (isCurrent()) {
					this.availableHardwareEncoders = [];
					this.ffmpegInfo.availableHardwareEncoders = [];
					this.ffmpegInfo.hardwareProbed = true;
					this.emitFFmpegInfo();
				}
				return;
			}
			// 限制探针并发为 2，防止消费级显卡（NVENC 会话上限/冷启动）同时拉起 9 路 FFmpeg 导致整批误判不可用
			const results: Array<{ name: string; ok: boolean }> = [];
			const concurrency = 2;
			let cursor = 0;
			const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
				while (cursor < candidates.length) {
					const idx = cursor++;
					const name = candidates[idx];
					const ok = await this.probeSingleHardwareEncoder(name);
					results[idx] = { name, ok };
				}
			});
			await Promise.all(workers);
			if (!isCurrent()) {
				return;
			}
			this.availableHardwareEncoders = results.filter((item) => item.ok).map((item) => item.name);
			this.ffmpegInfo.availableHardwareEncoders = [...this.availableHardwareEncoders];
			this.ffmpegInfo.hardwareProbed = true;
			log.info(`硬件编码器实机探针完成：可用 [${this.availableHardwareEncoders.join(', ') || '无（仅 CPU）'}]`);
			this.emitFFmpegInfo();
		})();
		this.hardwareProbePromise = task;
		task.finally(() => {
			if (this.hardwareProbePromise === task) {
				this.hardwareProbePromise = null;
			}
		});
		return task;
	}

	private async canExecute(filePath: string): Promise<boolean> {
		try {
			await fsPromise.access(filePath, fs.constants.X_OK);
			const stat = await fsPromise.stat(filePath);
			return stat.isFile();
		} catch {
			return false;
		}
	}

	private getBundledToolCandidates(exeName: string): string[] {
		const candidates = [
			path.join(process.execPath, '..', exeName),
			process.resourcesPath ? path.join(process.resourcesPath, exeName) : '',
			process.resourcesPath ? path.join(process.resourcesPath, '..', exeName) : '',
			path.join(process.cwd(), exeName),
			path.join(__dirname, exeName),
			path.resolve(process.cwd(), 'tools', exeName),
			path.resolve(__dirname, '..', '..', 'tools', exeName),
			path.resolve(__dirname, '..', '..', '..', 'tools', exeName),
		].filter(Boolean);
		return [...new Set(candidates)];
	}

	private async firstExecutable(candidates: string[], fallback: string): Promise<string> {
		for (const candidate of candidates) {
			if (candidate && await this.canExecute(candidate)) {
				return candidate;
			}
		}
		return fallback;
	}

	private getPrimaryInputInfo(task: ServiceTask): InputInfo | undefined {
		return task.before?.[0];
	}

	public getMaxThreads(): number {
		return this.maxThreads;
	}

	public async reprobeHardwareEncoders(): Promise<string[]> {
		await this.readyPromise;
		if (!this.ffmpegPath) {
			return [];
		}
		this.ffmpegInfo.scanning = true;
		this.emitFFmpegInfo();
		await this.probeHardwareEncoders(this.ffmpegScanToken);
		this.ffmpegInfo.scanning = false;
		this.emitFFmpegInfo();
		return [...(this.ffmpegInfo.availableHardwareEncoders || [])];
	}

	private runFfmpegCapture(args: string[], timeoutMs = 12000): Promise<{ code: number; stdout: string; stderr: string }> {
		return new Promise((resolve) => {
			if (!this.ffmpegPath) {
				resolve({ code: -1, stdout: '', stderr: 'FFmpeg path not ready' });
				return;
			}
			let stdout = '';
			let stderr = '';
			let settled = false;
			let child: ReturnType<typeof spawn> | null = null;
			const finish = (code: number) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve({ code, stdout, stderr });
			};
			const timer = setTimeout(() => {
				try {
					child?.kill('SIGKILL');
				} catch {}
				finish(-1);
			}, timeoutMs);
			try {
				child = spawn(this.ffmpegPath, args, {
					detached: false,
					shell: false,
					windowsHide: true,
				});
				child.stdout?.on('data', (chunk) => {
					if (stdout.length < 256 * 1024) stdout += chunk.toString('utf8');
				});
				child.stderr?.on('data', (chunk) => {
					if (stderr.length < 512 * 1024) stderr += chunk.toString('utf8');
				});
				child.on('error', (err) => {
					stderr += `\n${err.message}`;
					finish(-1);
				});
				child.on('close', (code) => finish(code ?? -1));
			} catch (err: any) {
				stderr += `\n${err?.message || err}`;
				finish(-1);
			}
		});
	}

	public async detectCropBars(options: {
		taskId?: number;
		filePath?: string;
		durationSec?: number;
		sourceWidth?: number;
		sourceHeight?: number;
	}): Promise<KomorebiCropDetectResult> {
		await this.readyPromise;
		let targetPath = options.filePath?.trim() || '';
		let dur = options.durationSec;
		let srcW = options.sourceWidth;
		let srcH = options.sourceHeight;

		let taskRef: ServiceTask | undefined;
		if (options.taskId !== undefined) {
			const task = this.tasklist[options.taskId];
			if (task) {
				taskRef = task;
				if (!targetPath) {
					targetPath = task.after?.input?.files?.[0]?.filePath || '';
				}
				const hints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
				dur = dur || hints.durationSec;
				srcW = srcW || hints.videoWidth;
				srcH = srcH || hints.videoHeight;
			}
		}

		if (!targetPath) {
			throw new Error('Missing input file path for crop detection');
		}
		const resolvedPath = this.resolveTaskInputFilePath(taskRef, targetPath);
		const stat = await fsPromise.stat(resolvedPath);
		if (!stat.isFile()) {
			throw new Error('Input path is not a file');
		}

		if (!Number.isFinite(dur) || dur! <= 0) {
			const probe = await this.runFfmpegCapture(['-hide_banner', '-i', resolvedPath], 8000);
			const m = probe.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
			if (m) {
				dur = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
			}
		}

		const safeDur = Number.isFinite(dur) && dur! > 0 ? dur! : 2;
		const samplePoints = safeDur >= 6
			? [0.15, 0.35, 0.55, 0.75, 0.85].map((ratio) => Math.max(0, Math.round(safeDur * ratio * 10) / 10))
			: [0];

		const runs = await Promise.all(samplePoints.map((startSec) => this.runFfmpegCapture([
			'-hide_banner',
			'-loglevel', 'info',
			...(startSec > 0 ? ['-ss', String(startSec)] : []),
			'-i', resolvedPath,
			'-frames:v', '12',
			'-vf', 'showinfo,cropdetect=limit=0.094:round=2:reset=0',
			'-an', '-sn', '-dn',
			'-f', 'null',
			'-',
		], 10000)));

		const combinedStderr = runs.map((r) => r.stderr).join('\n');
		// Prefer FFmpeg's actual decoded post-autorotate frame dimensions from showinfo when available
		const showinfoSize = combinedStderr.match(/\bs:(\d+)x(\d+)\b/);
		if (showinfoSize) {
			const parsedW = Number(showinfoSize[1]);
			const parsedH = Number(showinfoSize[2]);
			if (parsedW >= 16 && parsedH >= 16) {
				srcW = parsedW;
				srcH = parsedH;
			}
		}
		return parseCropDetectOutput(combinedStderr, srcW, srcH);
	}

	public async convertSubtitleToUtf8(subtitlePath: string): Promise<{ utf8Path: string; detectedEncoding: string }> {
		const cleaned = String(subtitlePath || '').trim().replace(/^["']|["']$/g, '');
		if (!cleaned) {
			throw new Error('Missing subtitle path');
		}
		const resolved = path.resolve(cleaned);
		const ext = path.extname(resolved).toLowerCase();
		if (!SUPPORTED_EXTERNAL_SUBTITLE_EXTS.has(ext)) {
			throw new Error(`Unsupported subtitle extension: ${ext}`);
		}
		const stat = await fsPromise.stat(resolved);
		if (!stat.isFile() || stat.size > 20 * 1024 * 1024) {
			throw new Error('Subtitle file invalid or exceeds 20 MiB limit');
		}
		const rawBuf = await fsPromise.readFile(resolved);
		let decoded = '';
		let detectedEncoding = 'utf-8';

		if (rawBuf.length >= 2 && rawBuf[0] === 0xFF && rawBuf[1] === 0xFE) {
			decoded = new TextDecoder('utf-16le').decode(rawBuf.subarray(2));
			detectedEncoding = 'utf-16le';
		} else if (rawBuf.length >= 2 && rawBuf[0] === 0xFE && rawBuf[1] === 0xFF) {
			decoded = new TextDecoder('utf-16be').decode(rawBuf.subarray(2));
			detectedEncoding = 'utf-16be';
		} else if (rawBuf.length >= 3 && rawBuf[0] === 0xEF && rawBuf[1] === 0xBB && rawBuf[2] === 0xBF) {
			decoded = new TextDecoder('utf-8').decode(rawBuf.subarray(3));
			detectedEncoding = 'utf-8-bom';
		} else {
			let ok = false;
			try {
				decoded = new TextDecoder('utf-8', { fatal: true }).decode(rawBuf);
				detectedEncoding = 'utf-8';
				ok = true;
			} catch {}
			if (!ok) {
				for (const enc of ['gb18030', 'gbk', 'big5', 'shift_jis', 'windows-1252']) {
					try {
						decoded = new TextDecoder(enc, { fatal: true }).decode(rawBuf);
						detectedEncoding = enc;
						ok = true;
						break;
					} catch {}
				}
			}
			if (!ok) {
				decoded = rawBuf.toString('latin1');
				detectedEncoding = 'latin1';
			}
		}

		const outDir = path.join(os.tmpdir(), 'komorebi-utf8-subs');
		await fsPromise.mkdir(outDir, { recursive: true });
		const hash = crypto.createHash('sha1').update(resolved).digest('hex').slice(0, 12);
		const safeBase = path.basename(resolved, ext).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_').slice(0, 48) || 'subtitle';
		const utf8Path = path.join(outDir, `${safeBase}_${hash}_utf8${ext}`);
		await fsPromise.writeFile(utf8Path, decoded, 'utf8');
		return { utf8Path, detectedEncoding };
	}

	private async extractSinglePreviewJpeg(options: {
		inputPath: string;
		outputJpg: string;
		timestampSec: number;
		applyHdrToneMap: boolean;
		hdrTransfer?: 'smpte2084' | 'arib-std-b67';
		color?: KomorebiColorConfig;
		captureShowInfo?: boolean;
	}): Promise<{ ok: boolean; stderr: string; sourceWidth?: number; sourceHeight?: number; toneMapped: boolean }> {
		const scalePart = 'scale=min(1280\\,iw):-2';
		const infoPrefix = options.captureShowInfo ? 'showinfo,' : '';
		const logLevel = options.captureShowInfo ? 'info' : 'error';
		const buildArgs = (vf: string) => [
			'-y', '-hide_banner', '-loglevel', logLevel,
			...(options.timestampSec > 0 ? ['-ss', String(options.timestampSec)] : []),
			'-i', options.inputPath,
			'-frames:v', '1',
			'-vf', vf,
			'-q:v', '3',
			options.outputJpg,
		];
		const parseDims = (stderr: string) => {
			const m = stderr.match(/\bs:(\d+)x(\d+)\b/);
			if (!m) return {};
			const w = Number(m[1]);
			const h = Number(m[2]);
			return w >= 16 && h >= 16 ? { sourceWidth: w, sourceHeight: h } : {};
		};

		if (options.applyHdrToneMap) {
			const hdrVf = `${infoPrefix}${getKomorebiHdrToSdrFilter(options.color, options.hdrTransfer)},${scalePart}`;
			const hdrRun = await this.runFfmpegCapture(buildArgs(hdrVf), 18000);
			if (hdrRun.code === 0 && fs.existsSync(options.outputJpg) && fs.statSync(options.outputJpg).size > 0) {
				return { ok: true, stderr: hdrRun.stderr, ...parseDims(hdrRun.stderr), toneMapped: true };
			}
		}

		const plainRun = await this.runFfmpegCapture(buildArgs(`${infoPrefix}${scalePart}`), 15000);
		const ok = plainRun.code === 0 && fs.existsSync(options.outputJpg) && fs.statSync(options.outputJpg).size > 0;
		return { ok, stderr: plainRun.stderr, ...parseDims(plainRun.stderr), toneMapped: false };
	}

	private extractCompactFfmpegError(stderr: string): string {
		const lines = String(stderr || '')
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean);
		const keyLines = lines.filter((l) => /(?:Svt\[error\]|Error|Invalid|Impossible|No such filter|Could not open|failed)/i.test(l));
		if (keyLines.length) {
			return keyLines.slice(0, 6).join('\n').slice(0, 800);
		}
		return String(stderr || '').trim().slice(-600);
	}

	public async extractPreviewFrame(options: {
		taskId?: number;
		filePath?: string;
		timestampSec?: number;
		hdrPreview?: 'auto' | 'tonemap' | 'raw';
		tonemapAlgorithm?: KomorebiColorConfig['tonemapAlgorithm'];
		tonemapPeakNits?: number;
	}): Promise<{
		dataUrl: string;
		timestampSec: number;
		sourceWidth?: number;
		sourceHeight?: number;
		isHdr?: boolean;
		hdrToneMapped?: boolean;
	}> {
		await this.readyPromise;
		let targetPath = options.filePath?.trim() || '';
		let dur = 0;
		let isHdr = false;
		let hdrTransfer: 'smpte2084' | 'arib-std-b67' | undefined;
		let hintW: number | undefined;
		let hintH: number | undefined;
		let taskRef: ServiceTask | undefined;
		if (options.taskId !== undefined) {
			const task = this.tasklist[options.taskId];
			if (task) {
				taskRef = task;
				if (!targetPath) targetPath = task.after?.input?.files?.[0]?.filePath || '';
				const hints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
				dur = hints.durationSec || 0;
				isHdr = Boolean(hints.videoIsHdr);
				hdrTransfer = hints.videoHdrTransfer;
				hintW = hints.videoWidth;
				hintH = hints.videoHeight;
			}
		}
		if (!targetPath) throw new Error('Missing input file path for frame extraction');
		const resolved = this.resolveTaskInputFilePath(taskRef, targetPath);
		const stat = await fsPromise.stat(resolved);
		if (!stat.isFile()) throw new Error('Input path is not a file');

		if (!isHdr && options.hdrPreview !== 'raw' && options.taskId === undefined) {
			const probe = await this.runFfmpegCapture(['-hide_banner', '-i', resolved], 8000);
			const hdrInfo = detectKomorebiHdrTransfer(probe.stderr);
			isHdr = hdrInfo.isHdr;
			hdrTransfer = hdrInfo.transfer;
		}

		const safeTs = Number.isFinite(options.timestampSec) && options.timestampSec! >= 0
			? (dur > 0 ? Math.min(Math.max(0, dur - 0.1), options.timestampSec!) : options.timestampSec!)
			: (dur > 2 ? Math.round(dur * 0.35 * 10) / 10 : 0);

		const shouldToneMap = options.hdrPreview === 'tonemap' || (options.hdrPreview !== 'raw' && isHdr);
		const colorCfg: KomorebiColorConfig | undefined = (options.tonemapAlgorithm || options.tonemapPeakNits)
			? {
				tonemapAlgorithm: options.tonemapAlgorithm,
				tonemapPeakNits: options.tonemapPeakNits,
			}
			: undefined;

		const tmpDir = await fsPromise.mkdtemp(path.join(os.tmpdir(), 'komorebi-frame-'));
		try {
			const outJpg = path.join(tmpDir, 'frame.jpg');
			const extracted = await this.extractSinglePreviewJpeg({
				inputPath: resolved,
				outputJpg: outJpg,
				timestampSec: safeTs,
				applyHdrToneMap: shouldToneMap,
				hdrTransfer,
				color: colorCfg,
				captureShowInfo: true,
			});
			if (!extracted.ok) {
				throw new Error(this.extractCompactFfmpegError(extracted.stderr) || 'Frame extraction failed');
			}
			const buf = await fsPromise.readFile(outJpg);
			return {
				dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
				timestampSec: safeTs,
				sourceWidth: extracted.sourceWidth || hintW,
				sourceHeight: extracted.sourceHeight || hintH,
				isHdr,
				hdrToneMapped: extracted.toneMapped,
			};
		} finally {
			await fsPromise.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
		}
	}

	public async runPreviewEncode(options: {
		taskId?: number;
		filePath?: string;
		preset: KomorebiVideoPreset;
		startSec?: number;
		durationSec?: number;
		computeVmaf?: boolean;
	}): Promise<{
		beforeDataUrl: string;
		afterDataUrl: string;
		startSec: number;
		durationSec: number;
		clipBytes: number;
		sourceBytes: number;
		projectedFullBytes: number;
		projectedRatio: number;
		ssim?: number;
		psnr?: number;
		vmaf?: number;
		encodeMs: number;
	}> {
		await this.readyPromise;
		let targetPath = options.filePath?.trim() || '';
		let inputInfo: InputInfo | undefined;
		let taskRef: ServiceTask | undefined;
		if (options.taskId !== undefined) {
			const task = this.tasklist[options.taskId];
			if (task) {
				taskRef = task;
				if (!targetPath) targetPath = task.after?.input?.files?.[0]?.filePath || '';
				inputInfo = this.getPrimaryInputInfo(task);
			}
		}
		if (!targetPath) throw new Error('Missing input file path for preview encode');
		const resolved = this.resolveTaskInputFilePath(taskRef, targetPath);
		const stat = await fsPromise.stat(resolved);
		if (!stat.isFile()) throw new Error('Input path is not a file');

		const hints = getKomorebiMediaHints(inputInfo);
		let probedDuration = hints.durationSec || inputInfo?.duration || 0;
		if (!probedDuration || !inputInfo) {
			const probe = await this.runFfmpegCapture(['-hide_banner', '-i', resolved], 8000);
			if (!probedDuration) {
				const m = probe.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
				if (m) probedDuration = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
			}
			const probeHdr = detectKomorebiHdrTransfer(probe.stderr);
			if (!hints.videoIsHdr && probeHdr.isHdr) {
				hints.videoIsHdr = true;
				hints.videoHdrTransfer = probeHdr.transfer;
			}
		}
		const fullDuration = probedDuration > 0 ? probedDuration : 10;
		const origTrim = parseAndValidateTrimRange(options.preset?.trimStart, options.preset?.trimEnd, fullDuration);
		const finalExportDuration = origTrim.durationSec
			?? (origTrim.startSec ? Math.max(0.5, fullDuration - origTrim.startSec) : fullDuration);
		const clipDur = Math.max(1, Math.min(10, Number(options.durationSec) || 5, fullDuration));
		const defaultStart = fullDuration > clipDur + 2 ? Math.round(fullDuration * 0.35 * 10) / 10 : 0;
		const startSec = Math.max(
			0,
			Math.min(
				Math.max(0, fullDuration - clipDur),
				Number.isFinite(options.startSec) ? options.startSec! : defaultStart,
			),
		);

		const mergedPreset: KomorebiVideoPreset = {
			...defaultKomorebiVideoPreset,
			...options.preset,
			twoPass: false,
			trimStart: formatTrimSeconds(startSec),
			trimEnd: formatTrimSeconds(startSec + clipDur),
		};
		// 按目标体积（target-size）试压时，必须用正式导出的总时长（而非 5 秒样片时长）换算等效视频码率
		if (
			mergedPreset.rateControlMode === 'target-size'
			&& typeof mergedPreset.targetSizeMB === 'number'
			&& mergedPreset.targetSizeMB > 0
		) {
			const previewSpeed = typeof mergedPreset.playbackSpeed === 'number' && Number.isFinite(mergedPreset.playbackSpeed) && mergedPreset.playbackSpeed > 0
				? Math.max(0.25, Math.min(4, mergedPreset.playbackSpeed))
				: 1;
			const effExportDur = Math.max(0.5, finalExportDuration / previewSpeed);
			const audioKbps = mergedPreset.audioSource === 'none'
				? 0
				: (getKomorebiVideoAudioBitrateKbps(mergedPreset, hints) || 128);
			const targetVbrKbps = computeTargetSizeVideoBitrateKbps(mergedPreset.targetSizeMB, effExportDur, audioKbps).videoKbps;
			mergedPreset.rateControlMode = 'vbr';
			mergedPreset.targetVideoBitrateKbps = targetVbrKbps;
		}
		const encoderNames = this.getAvailableEncoderNames();
		const { preset: validatedPreset } = validateAndFixKomorebiVideoPreset(mergedPreset, {
			mediaHints: hints,
			availableEncoders: encoderNames,
			sourceDurationSec: fullDuration,
		});

		const tmpDir = await fsPromise.mkdtemp(path.join(os.tmpdir(), 'komorebi-preview-'));
		const startedAt = Date.now();
		try {
			const ext = validatedPreset.container === 'gif' ? 'gif' : (validatedPreset.container || 'mp4');
			const outClip = path.join(tmpDir, `preview.${ext}`);
			const beforePng = path.join(tmpDir, 'before.jpg');
			const afterPng = path.join(tmpDir, 'after.jpg');

			const params = buildKomorebiVideoParams([resolved], validatedPreset);
			const previewEncoder = resolveKomorebiVideoEncoder(
				validatedPreset.codec,
				encoderNames,
				false,
				validatedPreset.hardwareEncoder || 'auto',
			);
			const sessionAmfFallback = previewEncoder.endsWith('_amf')
				? this.amfFallbackModeByEncoder.get(previewEncoder)
				: undefined;
			let args = buildKomorebiFFmpegArgs(
				params,
				outClip,
				encoderNames,
				false,
				hints,
				undefined,
				sessionAmfFallback ? { amfRateControlFallback: sessionAmfFallback } : undefined,
			);
			let enc = await this.runFfmpegCapture(args, 45000);
			if (enc.code !== 0 && previewEncoder.endsWith('_amf')) {
				const usedRc = getKomorebiArgsRateControlMode(args || []);
				if (usedRc === 'qvbr') {
					args = buildKomorebiFFmpegArgs(params, outClip, encoderNames, false, hints, undefined, { amfRateControlFallback: 'cqp' });
					enc = await this.runFfmpegCapture(args, 45000);
					if (enc.code === 0) {
						this.amfFallbackModeByEncoder.set(previewEncoder, 'cqp');
					}
				}
				if (enc.code !== 0 && (usedRc === 'qvbr' || usedRc === 'cqp') && validatedPreset.rateControlMode !== 'cqp') {
					args = buildKomorebiFFmpegArgs(params, outClip, encoderNames, false, hints, undefined, { amfRateControlFallback: 'vbr' });
					enc = await this.runFfmpegCapture(args, 45000);
					if (enc.code === 0) {
						this.amfFallbackModeByEncoder.set(previewEncoder, 'vbr');
					}
				}
			}
			if (enc.code !== 0) {
				// Retry safely with CPU fallback for preview stability
				args = buildKomorebiFFmpegArgs(params, outClip, [], true, hints);
				enc = await this.runFfmpegCapture(args, 60000);
			}
			if (enc.code !== 0 || !fs.existsSync(outClip) || fs.statSync(outClip).size <= 0) {
				throw new Error(this.extractCompactFfmpegError(enc.stderr) || 'Preview encode failed');
			}
			const encodeMs = Date.now() - startedAt;
			const clipStat = await fsPromise.stat(outClip);
			const clipBytes = clipStat.size;

			// Compute projected full output size based on actual sampled clip duration vs final export duration
			const speed = validatedPreset.playbackSpeed && validatedPreset.playbackSpeed > 0 ? validatedPreset.playbackSpeed : 1;
			const actualClipDur = Math.max(0.5, Math.min(clipDur, Math.max(0.5, fullDuration - startSec)));
			const scaleFactor = finalExportDuration / actualClipDur;
			const projectedFullBytes = Math.max(clipBytes, Math.round(clipBytes * scaleFactor));
			const sourceBytes = stat.size;
			const projectedRatio = sourceBytes > 0 ? projectedFullBytes / sourceBytes : 1;

			// Extract matched midpoint comparison frames (with HDR->SDR tone-mapping when frame is HDR so A/B comparison looks accurate on SDR monitors)
			const midOffsetSource = Math.min(Math.max(0, fullDuration - 0.1), startSec + actualClipDur * 0.5);
			const encodedDur = Math.max(0.1, actualClipDur / speed);
			const midOffsetAfter = Math.min(Math.max(0, encodedDur - 0.05), encodedDur * 0.5);
			const sourceIsHdr = Boolean(hints.videoIsHdr);
			const afterLikelyHdr = sourceIsHdr && !validatedPreset.hdrToSdr && validatedPreset.pixelFormat !== '8bit' && validatedPreset.container !== 'gif';
			await Promise.all([
				this.extractSinglePreviewJpeg({
					inputPath: resolved,
					outputJpg: beforePng,
					timestampSec: midOffsetSource,
					applyHdrToneMap: sourceIsHdr,
					hdrTransfer: hints.videoHdrTransfer,
					color: validatedPreset.color,
				}),
				this.extractSinglePreviewJpeg({
					inputPath: outClip,
					outputJpg: afterPng,
					timestampSec: midOffsetAfter > 0.05 ? midOffsetAfter : 0,
					applyHdrToneMap: afterLikelyHdr,
					hdrTransfer: hints.videoHdrTransfer,
					color: validatedPreset.color,
				}),
			]);

			const beforeDataUrl = fs.existsSync(beforePng)
				? `data:image/jpeg;base64,${(await fsPromise.readFile(beforePng)).toString('base64')}`
				: '';
			const afterDataUrl = fs.existsSync(afterPng)
				? `data:image/jpeg;base64,${(await fsPromise.readFile(afterPng)).toString('base64')}`
				: '';

			// Compute SSIM & PSNR (and optional VMAF) when temporal/spatial/color alignment matches
			let ssim: number | undefined;
			let psnr: number | undefined;
			let vmaf: number | undefined;
			const fpsChanged = Boolean(validatedPreset.frameRate && validatedPreset.frameRate !== 'auto');
			const aligned = validatedPreset.container !== 'gif'
				&& validatedPreset.container !== 'amv'
				&& !validatedPreset.hdrToSdr
				&& !fpsChanged
				&& Math.abs(speed - 1) < 0.01
				&& (!validatedPreset.rotate || validatedPreset.rotate === 'none')
				&& (!validatedPreset.flip || validatedPreset.flip === 'none')
				&& !validatedPreset.cropRect
				&& (!validatedPreset.privacyBoxes || validatedPreset.privacyBoxes.length === 0);

			if (aligned) {
				const runMetrics = async (withVmaf: boolean) => {
					const metricFilter = withVmaf
						? '[0:v]setpts=PTS-STARTPTS[d0];[1:v]setpts=PTS-STARTPTS[r0];[r0][d0]scale2ref=flags=bicubic[ref][dist];[dist]split=3[d1][d2][d3];[ref]split=3[r1][r2][r3];[d1][r1]ssim;[d2][r2]psnr;[d3][r3]libvmaf=n_threads=4'
						: '[0:v]setpts=PTS-STARTPTS[d0];[1:v]setpts=PTS-STARTPTS[r0];[r0][d0]scale2ref=flags=bicubic[ref][dist];[dist]split=2[d1][d2];[ref]split=2[r1][r2];[d1][r1]ssim;[d2][r2]psnr';
					return this.runFfmpegCapture([
						'-hide_banner', '-loglevel', 'info',
						'-i', outClip,
						...(startSec > 0 ? ['-ss', String(startSec)] : []),
						'-t', String(clipDur),
						'-i', resolved,
						'-filter_complex', metricFilter,
						'-an', '-f', 'null', '-',
					], withVmaf ? 45000 : 20000);
				};
				let metricRun = await runMetrics(Boolean(options.computeVmaf));
				if (options.computeVmaf && metricRun.code !== 0) {
					metricRun = await runMetrics(false);
				}
				const ssimMatch = metricRun.stderr.match(/SSIM\b[^\r\n]*?\bAll:([0-9.]+)/i);
				const psnrMatch = metricRun.stderr.match(/PSNR\b[^\r\n]*?\baverage:([0-9.]+|inf)/i);
				const vmafMatch = metricRun.stderr.match(/VMAF score:\s*([0-9.]+)/i);
				if (ssimMatch) ssim = Number(ssimMatch[1]);
				if (psnrMatch) psnr = psnrMatch[1].toLowerCase() === 'inf' ? 99 : Number(psnrMatch[1]);
				if (vmafMatch) vmaf = Number(vmafMatch[1]);
			}

			return {
				beforeDataUrl,
				afterDataUrl,
				startSec,
				durationSec: clipDur,
				clipBytes,
				sourceBytes,
				projectedFullBytes,
				projectedRatio,
				ssim,
				psnr,
				vmaf,
				encodeMs,
			};
		} finally {
			await fsPromise.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
		}
	}

	public async concatMediaFiles(options: {
		inputs: string[];
		outputPath?: string;
		reencodeFallback?: boolean;
	}): Promise<{ outputPath: string; mode: 'copy' | 'reencode'; outputBytes: number }> {
		await this.readyPromise;
		const cleaned = (options.inputs || []).map((p) => String(p || '').trim()).filter(Boolean);
		if (cleaned.length < 2) {
			throw new Error('At least 2 input files are required for concatenation');
		}
		const resolvedInputs: string[] = [];
		for (const raw of cleaned) {
			const full = path.resolve(raw);
			const st = await fsPromise.stat(full);
			if (!st.isFile()) throw new Error(`Not a valid file: ${full}`);
			resolvedInputs.push(full);
		}

		const firstParsed = path.parse(resolvedInputs[0]);
		const defaultOut = this.getUniqueOutputPath(path.join(firstParsed.dir, `${firstParsed.name}_merged${firstParsed.ext || '.mp4'}`));
		let finalOutput = options.outputPath?.trim() ? path.resolve(options.outputPath.trim()) : defaultOut;
		if (resolvedInputs.some((inp) => this.normalizeComparePath(inp) === this.normalizeComparePath(finalOutput))) {
			const p = path.parse(finalOutput);
			finalOutput = this.getUniqueOutputPath(path.join(p.dir, `${p.name}_merged_${Date.now()}${p.ext || '.mp4'}`));
		}
		await fsPromise.mkdir(path.dirname(finalOutput), { recursive: true });

		const tmpDir = await fsPromise.mkdtemp(path.join(os.tmpdir(), 'komorebi-concat-'));
		try {
			const finalExt = path.extname(finalOutput) || '.mp4';
			const lowerExt = finalExt.toLowerCase();
			const audioOnlyExts = new Set(['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.opus', '.wma', '.ac3', '.mp2']);

			// 先探测所有输入段的音视频流拓扑与编码，流不匹配（如第 1 段无音轨、第 2 段有音轨）时禁止走直拷以免成品整段无声
			const probes = await Promise.all(resolvedInputs.map(async (inp) => {
				const pr = await this.runFfmpegCapture(['-hide_banner', '-i', inp], 8000);
				const videoLine = pr.stderr.match(/Stream #\d+:\d+[^\r\n]*Video:[^\r\n]*/i)?.[0] || '';
				const audioLine = pr.stderr.match(/Stream #\d+:\d+[^\r\n]*Audio:[^\r\n]*/i)?.[0] || '';
				const hasVideo = Boolean(videoLine) && !/\(attached pic\)/i.test(videoLine);
				const hasAudio = Boolean(audioLine);
				const videoCodec = hasVideo ? (videoLine.match(/Video:\s*([a-zA-Z0-9_+-]+)/i)?.[1]?.toLowerCase() || '') : '';
				const audioCodec = hasAudio ? (audioLine.match(/Audio:\s*([a-zA-Z0-9_+-]+)/i)?.[1]?.toLowerCase() || '') : '';
				const durMatch = pr.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
				const durationSec = durMatch ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]) : 1;
				const dimMatch = videoLine.match(/,\s*(\d{2,5})x(\d{2,5})\b/);
				let width = dimMatch ? Number(dimMatch[1]) : 0;
				let height = dimMatch ? Number(dimMatch[2]) : 0;
				const rotMatch = pr.stderr.match(/rotation of\s*(-?\d+(?:\.\d+)?)\s*degrees/i);
				if (rotMatch && (Math.abs(Math.round(Number(rotMatch[1]))) % 180 === 90)) {
					[width, height] = [height, width];
				}
				const fpsMatch = pr.stderr.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)\b/);
				const fps = fpsMatch ? Math.max(15, Math.min(60, Math.round(Number(fpsMatch[1])))) : 30;
				return { hasVideo, hasAudio, videoCodec, audioCodec, durationSec: Math.max(0.2, durationSec), width, height, fps };
			}));

			const firstProbe = probes[0];
			const streamsCompatibleForCopy = probes.every((p) => (
				p.hasVideo === firstProbe.hasVideo
				&& p.hasAudio === firstProbe.hasAudio
				&& (!firstProbe.hasVideo || (p.videoCodec === firstProbe.videoCodec && p.width === firstProbe.width && p.height === firstProbe.height))
				&& (!firstProbe.hasAudio || p.audioCodec === firstProbe.audioCodec)
			));

			if (streamsCompatibleForCopy) {
				const tmpCopyOut = path.join(tmpDir, `merged_copy${finalExt}`);
				const listPath = path.join(tmpDir, 'concat_list.txt');
				const listBody = resolvedInputs
					.map((f) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
					.join('\n');
				await fsPromise.writeFile(listPath, listBody, 'utf8');

				// 1. Try instant lossless stream-copy concat into temp file, then move atomically
				const copyRun = await this.runFfmpegCapture([
					'-y', '-hide_banner', '-loglevel', 'error',
					'-f', 'concat', '-safe', '0',
					'-i', listPath,
					'-c', 'copy',
					...(lowerExt === '.mp4' ? ['-movflags', '+faststart'] : []),
					tmpCopyOut,
				], 120000);

				if (copyRun.code === 0 && fs.existsSync(tmpCopyOut) && fs.statSync(tmpCopyOut).size > 0) {
					await this.moveFileSafe(tmpCopyOut, finalOutput);
					return { outputPath: finalOutput, mode: 'copy', outputBytes: fs.statSync(finalOutput).size };
				}
				if (options.reencodeFallback === false) {
					throw new Error(copyRun.stderr.slice(-500) || 'Lossless concat failed');
				}
			} else if (options.reencodeFallback === false) {
				throw new Error('Concat inputs have mismatched audio/video streams and require re-encoding');
			}

			// 2. Fallback: unified re-encode concat preserving audio & first video's orientation/resolution/fps
			const anyVideo = probes.some((p) => p.hasVideo) && !audioOnlyExts.has(lowerExt);
			const anyAudio = probes.some((p) => p.hasAudio);
			if (!anyVideo && !anyAudio) {
				throw new Error('No decodable video or audio streams found in concat inputs');
			}
			const firstVideoProbe = probes.find((p) => p.hasVideo && p.width >= 16 && p.height >= 16);
			const targetW = firstVideoProbe ? Math.max(2, Math.floor(firstVideoProbe.width / 2) * 2) : 1920;
			const targetH = firstVideoProbe ? Math.max(2, Math.floor(firstVideoProbe.height / 2) * 2) : 1080;
			const targetFps = firstVideoProbe?.fps || 30;

			const tmpReencOut = path.join(tmpDir, `merged_reenc${finalExt}`);
			const reencArgs: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];
			for (const inp of resolvedInputs) {
				reencArgs.push('-i', inp);
			}
			const n = resolvedInputs.length;
			const filterParts: string[] = [];
			const concatInputs: string[] = [];
			for (let idx = 0; idx < n; idx++) {
				const p = probes[idx];
				if (anyVideo) {
					if (p.hasVideo) {
						filterParts.push(`[${idx}:v:0]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${targetFps},format=yuv420p,setpts=PTS-STARTPTS[v${idx}]`);
					} else {
						filterParts.push(`color=c=black:s=${targetW}x${targetH}:r=${targetFps}:d=${p.durationSec.toFixed(3)},format=yuv420p[v${idx}]`);
					}
					concatInputs.push(`[v${idx}]`);
				}
				if (anyAudio) {
					if (p.hasAudio) {
						filterParts.push(`[${idx}:a:0]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${idx}]`);
					} else {
						filterParts.push(`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${p.durationSec.toFixed(3)},asetpts=PTS-STARTPTS[a${idx}]`);
					}
					concatInputs.push(`[a${idx}]`);
				}
			}
			const vFlag = anyVideo ? 1 : 0;
			const aFlag = anyAudio ? 1 : 0;
			const outLabels = `${anyVideo ? '[vout]' : ''}${anyAudio ? '[aout]' : ''}`;
			const fc = `${filterParts.join(';')};${concatInputs.join('')}concat=n=${n}:v=${vFlag}:a=${aFlag}${outLabels}`;
			reencArgs.push('-filter_complex', fc);
			if (anyVideo) {
				if (lowerExt === '.webm') {
					reencArgs.push('-map', '[vout]', '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p');
				} else if (lowerExt === '.ogv') {
					reencArgs.push('-map', '[vout]', '-c:v', 'libtheora', '-q:v', '7', '-pix_fmt', 'yuv420p');
				} else {
					reencArgs.push('-map', '[vout]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
				}
			}
			if (anyAudio) {
				if (lowerExt === '.webm' || lowerExt === '.opus') {
					reencArgs.push('-map', '[aout]', '-c:a', 'libopus', '-b:a', '128k');
				} else if (lowerExt === '.mp3') {
					reencArgs.push('-map', '[aout]', '-c:a', 'libmp3lame', '-b:a', '192k');
				} else if (lowerExt === '.flac') {
					reencArgs.push('-map', '[aout]', '-c:a', 'flac');
				} else if (lowerExt === '.wav') {
					reencArgs.push('-map', '[aout]', '-c:a', 'pcm_s16le');
				} else if (lowerExt === '.ogg' || lowerExt === '.ogv') {
					reencArgs.push('-map', '[aout]', '-c:a', 'libvorbis', '-q:a', '5');
				} else if (lowerExt === '.wma') {
					reencArgs.push('-map', '[aout]', '-c:a', 'wmav2', '-b:a', '192k', '-ac', '2', '-ar', '48000');
				} else if (lowerExt === '.ac3') {
					reencArgs.push('-map', '[aout]', '-c:a', 'ac3', '-b:a', '192k');
				} else if (lowerExt === '.mp2') {
					reencArgs.push('-map', '[aout]', '-c:a', 'mp2', '-b:a', '192k');
				} else {
					reencArgs.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
				}
			}
			if (lowerExt === '.mp4' || lowerExt === '.m4a' || lowerExt === '.mov') {
				reencArgs.push('-movflags', '+faststart');
			}
			reencArgs.push(tmpReencOut);
			const reencRun = await this.runFfmpegCapture(reencArgs, 300000);
			if (reencRun.code !== 0 || !fs.existsSync(tmpReencOut) || fs.statSync(tmpReencOut).size <= 0) {
				throw new Error(reencRun.stderr.slice(-500) || 'Concat re-encode failed');
			}
			await this.moveFileSafe(tmpReencOut, finalOutput);
			return { outputPath: finalOutput, mode: 'reencode', outputBytes: fs.statSync(finalOutput).size };
		} finally {
			await fsPromise.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
		}
	}

	public async extractEmbeddedSubtitles(options: {
		taskId?: number;
		filePath?: string;
		outputDir?: string;
	}): Promise<{ extracted: Array<{ index: number; codec: string; outputPath: string }> }> {
		await this.readyPromise;
		let targetPath = options.filePath?.trim() || '';
		const taskRef = options.taskId !== undefined ? this.tasklist[options.taskId] : undefined;
		const streams = taskRef ? (this.getPrimaryInputInfo(taskRef)?.streams || []) : [];
		if (taskRef && !targetPath) {
			targetPath = taskRef.after?.input?.files?.[0]?.filePath || '';
		}
		if (!targetPath) throw new Error('Missing input file path for subtitle extraction');
		const resolved = this.resolveTaskInputFilePath(taskRef, targetPath);
		const stat = await fsPromise.stat(resolved);
		if (!stat.isFile()) throw new Error('Input path is not a file');

		// Fallback probe via ffmpeg -i if stream metadata wasn't cached
		const subList: Array<{ subIdx: number; codec: string }> = [];
		const cachedSubs = streams.filter((s) => `${s.type || ''}`.toLowerCase() === 'subtitle');
		if (cachedSubs.length) {
			cachedSubs.forEach((s, idx) => subList.push({ subIdx: idx, codec: (s.codec || 'srt').toLowerCase() }));
		} else {
			const probe = await this.runFfmpegCapture(['-hide_banner', '-i', resolved], 10000);
			let idx = 0;
			for (const m of probe.stderr.matchAll(/Stream #\d+:\d+[^\r\n]*Subtitle:\s*([a-zA-Z0-9_]+)/gi)) {
				subList.push({ subIdx: idx++, codec: m[1].toLowerCase() });
			}
		}

		if (!subList.length) {
			return { extracted: [] };
		}

		const parsed = path.parse(resolved);
		const outDir = options.outputDir?.trim() ? path.resolve(options.outputDir.trim()) : parsed.dir;
		await fsPromise.mkdir(outDir, { recursive: true });

		const extracted: Array<{ index: number; codec: string; outputPath: string }> = [];
		for (const sub of subList) {
			const isAss = sub.codec === 'ass' || sub.codec === 'ssa';
			const isVtt = sub.codec === 'webvtt';
			const isPgs = sub.codec === 'hdmv_pgs_subtitle' || sub.codec === 'pgssub';
			const isBitmapMks = sub.codec === 'dvd_subtitle' || sub.codec === 'dvb_subtitle' || sub.codec === 'xsub';
			const outExt = isAss ? '.ass' : isVtt ? '.vtt' : isPgs ? '.sup' : isBitmapMks ? '.mks' : '.srt';
			const outCodec = (isAss || isPgs || isBitmapMks) ? 'copy' : isVtt ? 'webvtt' : 'srt';
			const outFile = path.join(outDir, `${parsed.name}.sub${sub.subIdx}${outExt}`);
			const run = await this.runFfmpegCapture([
				'-y', '-hide_banner', '-loglevel', 'error',
				'-i', resolved,
				'-map', `0:s:${sub.subIdx}`,
				'-c:s', outCodec,
				outFile,
			], 30000);
			if (run.code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 0) {
				extracted.push({ index: sub.subIdx, codec: sub.codec, outputPath: outFile });
			} else {
				await fsPromise.rm(outFile, { force: true }).catch(() => {});
			}
		}
		return { extracted };
	}

	public async generateContactSheet(options: {
		taskId?: number;
		filePath?: string;
		cols?: number;
		rows?: number;
		outputPath?: string;
	}): Promise<{ outputPath: string; bytes: number; dataUrl: string }> {
		await this.readyPromise;
		let targetPath = options.filePath?.trim() || '';
		let dur = 0;
		let isHdr = false;
		let hdrTransfer: 'smpte2084' | 'arib-std-b67' | undefined;
		let taskRef: ServiceTask | undefined;
		if (options.taskId !== undefined) {
			const task = this.tasklist[options.taskId];
			if (task) {
				taskRef = task;
				if (!targetPath) targetPath = task.after?.input?.files?.[0]?.filePath || '';
				const hints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
				dur = hints.durationSec || this.getPrimaryInputInfo(task)?.duration || 0;
				isHdr = Boolean(hints.videoIsHdr);
				hdrTransfer = hints.videoHdrTransfer;
			}
		}
		if (!targetPath) throw new Error('Missing input file path for contact sheet');
		const resolved = this.resolveTaskInputFilePath(taskRef, targetPath);
		const stat = await fsPromise.stat(resolved);
		if (!stat.isFile()) throw new Error('Input path is not a file');

		if (!dur || dur <= 0 || (!isHdr && !taskRef)) {
			const probe = await this.runFfmpegCapture(['-hide_banner', '-i', resolved], 10000);
			if (!dur || dur <= 0) {
				const m = probe.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
				if (m) dur = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
			}
			const sheetHdr = detectKomorebiHdrTransfer(probe.stderr);
			if (!isHdr && sheetHdr.isHdr) {
				isHdr = true;
				hdrTransfer = sheetHdr.transfer;
			}
		}
		const safeDur = Math.max(0.2, dur || 10);
		const cols = Math.max(2, Math.min(6, Math.round(Number(options.cols) || 4)));
		const rows = Math.max(2, Math.min(6, Math.round(Number(options.rows) || 4)));
		const totalTiles = cols * rows;
		const fpsExpr = `${totalTiles}/${safeDur.toFixed(3)}`;

		const parsed = path.parse(resolved);
		let finalOutput = options.outputPath?.trim()
			? path.resolve(options.outputPath.trim())
			: path.join(parsed.dir, `${parsed.name}_sheet_${cols}x${rows}.jpg`);
		if (this.normalizeComparePath(finalOutput) === this.normalizeComparePath(resolved)) {
			finalOutput = path.join(parsed.dir, `${parsed.name}_sheet_${cols}x${rows}.jpg`);
		}
		await fsPromise.mkdir(path.dirname(finalOutput), { recursive: true });

		const fastInputArgs = safeDur > 30 ? ['-skip_frame', 'nokey'] : [];
		const baseTail = `scale=320:-2,tile=${cols}x${rows}:padding=4:margin=6:color=black`;
		const buildArgs = (useHdr: boolean) => [
			'-y', '-hide_banner', '-loglevel', 'error',
			...fastInputArgs,
			'-i', resolved,
			'-vf', useHdr ? `fps=${fpsExpr},${getKomorebiHdrToSdrFilter(undefined, hdrTransfer)},${baseTail}` : `fps=${fpsExpr},${baseTail}`,
			'-frames:v', '1',
			'-q:v', '3',
			finalOutput,
		];
		let run = await this.runFfmpegCapture(buildArgs(isHdr), 60000);
		if (isHdr && (run.code !== 0 || !fs.existsSync(finalOutput) || fs.statSync(finalOutput).size <= 0)) {
			run = await this.runFfmpegCapture(buildArgs(false), 60000);
		}
		if (run.code !== 0 || !fs.existsSync(finalOutput)) {
			throw new Error(run.stderr.slice(-500) || 'Contact sheet generation failed');
		}
		const buf = await fsPromise.readFile(finalOutput);
		return {
			outputPath: finalOutput,
			bytes: buf.length,
			dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
		};
	}

	private normalizeKomorebiTaskBeforeStart(id: number, task: ServiceTask): void {
		const preset = task.after.extra?.komorebiPreset;
		if (task.after.extra?.komorebiWorkflow !== 'remux' || !preset || task.after.extra?.komorebiFallbackTried) {
			return;
		}
		const hints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
		const reason = shouldKomorebiRemuxTranscode(preset.container, hints);
		if (!reason) {
			return;
		}
		if (reason === 'video') {
			task.after.extra.komorebiFallbackTried = true;
			this.setNotification(id, `任务「${task.taskName}」的源视频编码与 ${preset.container.toUpperCase()} 容器不兼容，已自动切换为高保真转码。`, NotificationLevel.warning);
		} else {
			// 纯音频不兼容时不要预设 komorebiFallbackTried，保留秒级无损 -c:v copy + 音频重编码路径
			this.setNotification(id, `任务「${task.taskName}」的源音频编码与 ${preset.container.toUpperCase()} 容器不兼容，将保持视频流无损直拷并仅转换音频。`, NotificationLevel.info);
		}
	}

	private async waitForKomorebiMetadata(id: number, task: ServiceTask): Promise<void> {
		if (!task.after.extra?.komorebiWorkflow || this.getPrimaryInputInfo(task)?.streams?.length) {
			return;
		}
		await Promise.race([
			Promise.allSettled(this.getFileMetadata(id, task)),
			new Promise((resolve) => setTimeout(resolve, 1200)),
		]);
	}

	private getKomorebiEncodeSpeed(task: ServiceTask): KomorebiEncodeSpeed {
		const speed = task.after.extra?.komorebiPreset?.encodeSpeed;
		return speed === 'fast' || speed === 'low' ? speed : 'balanced';
	}

	private applyKomorebiThreadLimit(args: string[], task: ServiceTask): string[] {
		if (args.includes('-threads')) {
			return args;
		}
		const speed = this.getKomorebiEncodeSpeed(task);
		if (speed === 'fast') {
			return args;
		}
		const usesHardwareEncoder = args.some((arg) => isKomorebiHardwareEncoderName(arg));
		const cpuCount = Math.max(2, os.cpus().length);
		if (usesHardwareEncoder) {
			// GPU 编码在 balanced 档位不限制 CPU 线程，防止解码/滤镜/音频供给饿死 GPU；
			// low 档位仅做温和限制以降低系统占用同时保持 GPU 吞吐。
			if (speed !== 'low') {
				return args;
			}
			const hwThreadCount = Math.max(2, Math.floor(cpuCount / 2));
			const outputIndex = args[args.length - 1] === '-y' ? args.length - 2 : args.length - 1;
			args.splice(Math.max(0, outputIndex), 0, '-threads', `${hwThreadCount}`);
			return args;
		}
		if (this.maxThreads <= 1 && speed !== 'low') {
			return args;
		}
		const threadCount = speed === 'low'
			? Math.max(1, Math.min(4, Math.floor(cpuCount / 4)))
			: Math.max(1, Math.floor((cpuCount - 1) / this.maxThreads));
		const outputIndex = args[args.length - 1] === '-y' ? args.length - 2 : args.length - 1;
		args.splice(Math.max(0, outputIndex), 0, '-threads', `${threadCount}`);
		return args;
	}

	private sanitizeKomorebiTaskPreset(task: ServiceTask, mediaHints: ReturnType<typeof getKomorebiMediaHints>): void {
		const extra = task.after.extra;
		const workflow = extra?.komorebiWorkflow;
		const preset = extra?.komorebiPreset;
		if (!workflow || !preset || workflow === 'ncm') {
			return;
		}
		const sourceDurationSec = this.getPrimaryInputInfo(task)?.duration;
		const ctx = {
			mediaHints,
			availableEncoders: this.getAvailableEncoderNames(),
			sourceDurationSec: Number.isFinite(sourceDurationSec) && sourceDurationSec! > 0 ? sourceDurationSec : undefined,
		};
		let result: { preset: any; corrections: Array<{ code: string; field: string; from?: string; to?: string }> } | undefined;
		if (workflow === 'video-compress') {
			result = validateAndFixKomorebiVideoPreset(preset, ctx);
		} else if (workflow === 'audio-convert') {
			result = validateAndFixKomorebiAudioPreset(preset, ctx);
		} else if (workflow === 'remux') {
			result = validateAndFixKomorebiRemuxPreset(preset, ctx);
		}
		if (result && result.corrections.length > 0) {
			extra.komorebiPreset = result.preset;
			const summary = result.corrections
				.map((c) => `${c.field}${c.from ? `(${c.from}->${c.to ?? ''})` : ''}`)
				.join(', ');
			log.info(`任务 ${task.taskName || task.outputFiles?.[0] || 'unnamed'} 触发后端参数自动纠错: ${summary}`);
		}
	}

	private cleanupTwoPassState(task: ServiceTask): void {
		const dir = task.after?.extra?.komorebiTwoPassDir;
		if (typeof dir === 'string' && dir) {
			void fsPromise.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
		if (task.after?.extra) {
			delete task.after.extra.komorebiTwoPassStage;
			delete task.after.extra.komorebiTwoPassDir;
			delete task.after.extra.komorebiTwoPassPrefix;
		}
	}

	private prepareCpuTwoPassIfNeeded(id: number, task: ServiceTask, forceCpu: boolean): { pass: 1 | 2; logFilePrefix: string } | undefined {
		const extra = task.after?.extra;
		const preset = extra?.komorebiPreset as KomorebiVideoPreset | undefined;
		if (extra?.komorebiWorkflow !== 'video-compress' || !preset?.twoPass) {
			return undefined;
		}
		if (preset.rateControlMode !== 'vbr' && preset.rateControlMode !== 'cbr' && preset.rateControlMode !== 'target-size') {
			return undefined;
		}
		const excluded = Array.isArray(extra.komorebiExcludedEncoders) ? extra.komorebiExcludedEncoders : [];
		const resolved = resolveKomorebiVideoEncoder(preset.codec, this.getAvailableEncoderNames(), forceCpu, preset.hardwareEncoder || 'auto', excluded);
		if (!['libx264', 'libx265', 'libvpx-vp9', 'libsvtav1'].includes(resolved)) {
			return undefined;
		}
		if (!extra.komorebiTwoPassStage) {
			const dir = path.join(os.tmpdir(), 'komorebi-2pass', `task-${id}-${randomString(6)}`);
			fs.mkdirSync(dir, { recursive: true });
			extra.komorebiTwoPassDir = dir;
			extra.komorebiTwoPassPrefix = path.join(dir, 'passlog');
			extra.komorebiTwoPassStage = 1;
		}
		return {
			pass: extra.komorebiTwoPassStage === 2 ? 2 : 1,
			logFilePrefix: extra.komorebiTwoPassPrefix,
		};
	}

	private resolveSessionAmfFallback(taskAfter: OutputParams, forceCpu: boolean): KomorebiAmfRateControlFallback | undefined {
		const explicit = taskAfter.extra?.komorebiAmfRateControlFallback as KomorebiAmfRateControlFallback | undefined;
		if (explicit) {
			return explicit;
		}
		if (forceCpu) {
			return undefined;
		}
		const workflow = taskAfter.extra?.komorebiWorkflow;
		let codec: KomorebiVideoCodec | undefined;
		let requestedVendor: 'auto' | 'nvidia' | 'intel' | 'amd' | 'cpu' = 'auto';
		if (workflow === 'video-compress') {
			const preset = taskAfter.extra?.komorebiPreset;
			codec = preset?.codec;
			requestedVendor = preset?.hardwareEncoder || 'auto';
		} else if (workflow === 'remux') {
			const container = taskAfter.extra?.komorebiPreset?.container;
			codec = container === 'webm' ? 'av1' : 'h264';
		}
		if (!codec) {
			return undefined;
		}
		const excluded = Array.isArray(taskAfter.extra?.komorebiExcludedEncoders) ? taskAfter.extra.komorebiExcludedEncoders : [];
		const resolved = resolveKomorebiVideoEncoder(codec, this.getAvailableEncoderNames(), false, requestedVendor, excluded);
		return resolved.endsWith('_amf') ? this.amfFallbackModeByEncoder.get(resolved) : undefined;
	}

	private buildTaskFFmpegArgs(task: ServiceTask, forceCpu = false, twoPassStage?: { pass: 1 | 2; logFilePrefix: string }): string[] {
		const outputFile = task.outputFiles?.[0];
		if (outputFile && task.after.extra?.komorebiWorkflow) {
			const mediaHints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
			this.sanitizeKomorebiTaskPreset(task, mediaHints);
			const amfRateControlFallback = this.resolveSessionAmfFallback(task.after, forceCpu);
			const buildOpts = (twoPassStage || amfRateControlFallback)
				? { ...(twoPassStage ? { twoPassStage } : {}), ...(amfRateControlFallback ? { amfRateControlFallback } : {}) }
				: undefined;
			const args = buildKomorebiFFmpegArgs(
				task.after,
				outputFile,
				this.getAvailableEncoderNames(),
				forceCpu,
				mediaHints,
				undefined,
				buildOpts,
			);
			if (args) {
				return this.applyKomorebiThreadLimit(args, task);
			}
		}
		return getFFmpegParaArray({ outputParams: task.after, overrideFilePaths: task.outputFiles });
	}

	public sanitizeRemoteOutputParams(raw: OutputParams): OutputParams {
		const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
		const cloned: OutputParams = JSON.parse(JSON.stringify(raw || {}));
		if (Array.isArray(cloned.input?.files)) {
			for (const f of cloned.input.files) {
				if (f && typeof f === 'object') {
					f.custom = '';
				}
			}
		}
		if (Array.isArray(cloned.outputs)) {
			for (const out of cloned.outputs) {
				if (out?.video) out.video.custom = '';
				if (out?.audio) out.audio.custom = '';
				if (out?.mux) out.mux.custom = '';
			}
		}
		const preset = cloned.extra?.komorebiPreset;
		if (preset && typeof preset === 'object') {
			preset.extraFfmpegArgs = '';
			if (preset.externalSubtitlePath || preset.burnSubtitleMode === 'external') {
				const rawSub = String(preset.externalSubtitlePath || '').trim();
				const safeSub = rawSub ? resolveSafeUploadPath(path.basename(rawSub), uploadDir) : null;
				if (safeSub && fs.existsSync(safeSub)) {
					preset.externalSubtitlePath = safeSub;
				} else {
					preset.externalSubtitlePath = '';
					if (preset.burnSubtitleMode === 'external') {
						preset.burnSubtitleMode = 'none';
					}
				}
			}
			if (preset.watermark?.imagePath || preset.watermark?.mode === 'image') {
				const rawImg = String(preset.watermark?.imagePath || '').trim();
				const safeImg = rawImg ? resolveSafeUploadPath(path.basename(rawImg), uploadDir) : null;
				if (safeImg && fs.existsSync(safeImg)) {
					preset.watermark.imagePath = safeImg;
				} else {
					if (preset.watermark) {
						preset.watermark.imagePath = '';
						if (preset.watermark.mode === 'image') {
							preset.watermark.mode = 'none';
						}
					}
				}
			}
		}
		return cloned;
	}

	private buildRemoteTaskFFmpegArgs(task: ServiceTask, forceCpu = false, twoPassStage?: { pass: 1 | 2; logFilePrefix: string }): string[] {
		const remoteOutputFiles = task.outputFiles.map((fileBaseName) => `${os.tmpdir()}/FFBoxDownloadCache/${fileBaseName}`);
		const outputFile = remoteOutputFiles[0];
		const safeAfter = this.sanitizeRemoteOutputParams(task.after);
		if (outputFile && safeAfter.extra?.komorebiWorkflow) {
			const mediaHints = getKomorebiMediaHints(this.getPrimaryInputInfo(task));
			const proxyTask = { ...task, after: safeAfter };
			this.sanitizeKomorebiTaskPreset(proxyTask, mediaHints);
			const amfRateControlFallback = this.resolveSessionAmfFallback(safeAfter, forceCpu);
			const buildOpts = (twoPassStage || amfRateControlFallback)
				? { ...(twoPassStage ? { twoPassStage } : {}), ...(amfRateControlFallback ? { amfRateControlFallback } : {}) }
				: undefined;
			const args = buildKomorebiFFmpegArgs(
				safeAfter,
				outputFile,
				this.getAvailableEncoderNames(),
				forceCpu,
				mediaHints,
				`${os.tmpdir()}/FFBoxUploadCache`,
				buildOpts,
			);
			if (args) {
				return this.applyKomorebiThreadLimit(args, task);
			}
		}
		return getFFmpegParaArray({
			outputParams: safeAfter,
			inputDir: `${os.tmpdir()}/FFBoxUploadCache`,
			overrideFilePaths: remoteOutputFiles,
		});
	}

	private coerceProgressStatus(status: FFmpegProgress, previous?: FFmpegProgress): FFmpegProgress {
		const fallback = previous || { frame: 0, fps: 0, q: 0, size: 0, time: 0, bitrate: 0, speed: 0 };
		const read = (key: keyof FFmpegProgress) => {
			const value = status[key];
			if (Number.isFinite(value) && value >= 0) {
				return value;
			}
			return Number.isFinite(fallback[key]) ? fallback[key] : 0;
		};
		return {
			frame: read('frame'),
			fps: read('fps'),
			q: Number.isFinite(status.q) ? status.q : fallback.q,
			size: read('size'),
			time: read('time'),
			bitrate: read('bitrate'),
			speed: read('speed'),
		};
	}

	private getTaskOutputPaths(task: ServiceTask): string[] {
		return (task.outputFiles || [])
			.map((outputFile) => task.remoteTask ? path.join(os.tmpdir(), 'FFBoxDownloadCache', outputFile) : outputFile)
			.filter(Boolean);
	}

	private trimProgressLog(task: ServiceTask): void {
		const maxPoints = 900;
		const compactAt = 1200;
		for (const key of ['time', 'frame', 'size'] as const) {
			const log = task.progressLog[key];
			if (log.length <= compactAt) {
				continue;
			}
			log.splice(1, Math.max(0, log.length - maxPoints));
		}
	}

	private probeTaskOutputSizeKb(id: number, task: ServiceTask, force = false): number {
		const now = Date.now();
		const cached = this.progressOutputSizeProbe.get(id);
		if (!force && cached && now - cached.checkedAt < 800) {
			return cached.sizeKb;
		}
		let sizeKb = 0;
		let hasOutput = false;
		for (const outputPath of this.getTaskOutputPaths(task)) {
			try {
				const stat = fs.statSync(outputPath);
				if (stat.isFile()) {
					sizeKb += stat.size / 1000;
					hasOutput = true;
				}
			} catch {}
		}
		const result = hasOutput ? sizeKb : cached?.sizeKb ?? 0;
		this.progressOutputSizeProbe.set(id, { checkedAt: now, sizeKb: result });
		return result;
	}

	private appendProgressStatus(id: number, task: ServiceTask, status: FFmpegProgress): void {
		const progressLog = task.progressLog;
		const time = new Date().getTime() / 1000 - progressLog.lastStarted + progressLog.elapsed;
		const lastValue = (log: Array<[number, number]>) => log.length ? log[log.length - 1][1] : 0;
		const lastLogTime = progressLog.time.length ? progressLog.time[progressLog.time.length - 1][0] : 0;
		const previousSize = lastValue(progressLog.size);
		const previousMediaTime = lastValue(progressLog.time);
		const previous: FFmpegProgress = {
			frame: lastValue(progressLog.frame),
			fps: 0,
			q: 0,
			size: previousSize,
			time: previousMediaTime,
			bitrate: previousMediaTime > 0 && previousSize > 0 ? previousSize * 8 / previousMediaTime : 0,
			speed: 0,
		};
		let safeStatus: FFmpegProgress;
		try {
			safeStatus = this.coerceProgressStatus(status, previous);
			const probedOutputSize = this.probeTaskOutputSizeKb(id, task);
			if (probedOutputSize > safeStatus.size) {
				safeStatus.size = probedOutputSize;
			}
			const realDelta = time - lastLogTime;
			const mediaDelta = safeStatus.time - previousMediaTime;
			const sizeDelta = safeStatus.size - previousSize;
			if ((!Number.isFinite(status.speed) || status.speed < 0) && mediaDelta > 0 && realDelta > 0) {
				safeStatus.speed = mediaDelta / realDelta;
			}
			if (!Number.isFinite(status.bitrate) || status.bitrate < 0) {
				if (mediaDelta > 0 && sizeDelta > 0) {
					safeStatus.bitrate = sizeDelta * 8 / mediaDelta;
				} else if (safeStatus.time > 0 && safeStatus.size > 0) {
					safeStatus.bitrate = safeStatus.size * 8 / safeStatus.time;
				}
			}
			for (const parameter of ['time', 'frame', 'size']) {
				const _parameter = parameter as 'time' | 'frame' | 'size';
				progressLog[_parameter].push([time, safeStatus[_parameter]]);
			}
			this.trimProgressLog(task);
		} catch (error) {
			log.warn(`[任务 ${id}] 忽略异常进度数据：${error}`);
			safeStatus = previous;
		}
		this.emit('progressUpdate', {
			taskId: id,
			time,
			status: safeStatus,
		});
		const nowMs = Date.now();
		const lastWebhookMs = this.lastProgressWebhookAt.get(id) || 0;
		if (nowMs - lastWebhookMs >= 3000) {
			this.lastProgressWebhookAt.set(id, nowMs);
			webhookManager.triggerTaskEvent('task.progress', id, { taskId: id, progress: safeStatus });
		}
	}

	private appendFinalProgressStatus(id: number, task: ServiceTask): void {
		const lastValue = (log: Array<[number, number]>) => log.length ? log[log.length - 1][1] : 0;
		const elapsed = Math.max(0.001, new Date().getTime() / 1000 - task.progressLog.lastStarted + task.progressLog.elapsed);
		const outputDuration = getOutputDuration(task);
		const mediaTime = Number.isFinite(outputDuration) && outputDuration > 0 ? outputDuration : lastValue(task.progressLog.time);
		const finalSize = Math.max(lastValue(task.progressLog.size), this.probeTaskOutputSizeKb(id, task, true));
		this.appendProgressStatus(id, task, {
			frame: lastValue(task.progressLog.frame),
			fps: 0,
			q: 0,
			size: finalSize,
			time: mediaTime,
			bitrate: mediaTime > 0 && finalSize > 0 ? finalSize * 8 / mediaTime : 0,
			speed: mediaTime > 0 ? mediaTime / elapsed : 0,
		});
	}

	constructor() {
		super();
		log.info('正在初始化 FFBox 服务。');
		this.watchFolderManager = new WatchFolderManager(async (filePath, rule) => {
			let taskParams: OutputParams;
			if (rule.workflow === 'audio-convert') {
				taskParams = buildKomorebiAudioParams([filePath], {
					...defaultKomorebiAudioPreset,
					...(rule.audioPreset || {}),
					outputDir: rule.outputDir,
				});
			} else if (rule.workflow === 'remux') {
				taskParams = buildKomorebiRemuxParams([filePath], {
					...defaultKomorebiRemuxPreset,
					...(rule.remuxPreset || {}),
					outputDir: rule.outputDir,
				});
			} else {
				const preset: KomorebiVideoPreset = {
					...defaultKomorebiVideoPreset,
					...(rule.videoPreset || {}),
					outputDir: rule.outputDir,
				};
				taskParams = buildKomorebiVideoParams([filePath], preset);
			}
			const taskId = await this.taskAdd(path.basename(filePath), taskParams);
			await this.taskReady(taskId);
			// 仅启动当前监控入队的任务，不调用全局 queueStart()，避免误把用户手动暂停的旧任务重新排队恢复
			if (this.workingStatus === WorkingStatus.idle) {
				this.workingStatus = WorkingStatus.running;
				const runningCount = this.queueAssign();
				if (runningCount) {
					this.emit('workingStatusUpdate', { value: 'start' });
					webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
				}
			} else {
				this.queueAssign();
			}
			this.setNotification(taskId, `监控文件夹自动入队：${path.basename(filePath)}`, NotificationLevel.info);
		}, (filePath, _rule, error) => {
			const detail = error instanceof Error ? error.message : String(error || '未知错误');
			log.warn(`监控文件夹连续 3 次自动入队失败，已停止重试：${filePath} (${detail})`);
			this.setNotification(undefined, `监控文件夹连续 3 次自动入队失败，已跳过「${path.basename(filePath)}」：${detail}`, NotificationLevel.error);
		});
		this.readyPromise = new Promise<void>((resolve) => {
			setTimeout(async () => {
				try {
					await this.initActivationInfo();
					await this.initSettings();
					await webhookManager.load();
				} catch (error) {
					log.error('初始化 FFBox 服务异常', error);
				} finally {
					resolve();
				}
			}, 0);
		});
	}

	private async initActivationInfo() {
		this.machineId = getMachineId();
		const activationCode = await localConfig.get('userInfo.activationCode') as string;
		let result;
		if (activationCode) {
			result = this.activate(activationCode);
		}
		this.functionLevel = 100;
		log.info(activationCode ? (result ? '已读取激活信息' : '激活信息无效') : '未读取到激活信息');
	}

	/**
	 * 从本地存储初始化设置
	 */
	public async initSettings(): Promise<void> {
		const currentMaxThreads = (await localConfig.get('service.maxThreads') as number) || 2;
		this.maxThreads = Math.max(1, currentMaxThreads);
		log.info(`设定最大同时运行任务数为 ${this.maxThreads}`);

		const customFFmpegPath = await localConfig.get('service.customFFmpegPath');
		// 发生了变更，或者初始化时 ffmpegPath 为空（如果之前已经初始化过，那么 customFFmpegPath 两者之一不为空）
		if (this.customFFmpegPath !== customFFmpegPath || !this.ffmpegPath && !customFFmpegPath) {
			this.customFFmpegPath = customFFmpegPath as any || undefined;
			await this.initFFmpeg();
		}
		this.customFFmpegPath = customFFmpegPath as any || undefined;
		await this.initNcmdump();

		this.preserveUnfinishedTasks = await localConfig.get('service.preserveUnfinishedTasks') === false ? false : true;
		const lastStatusTasks = await localConfig.get('lastStatus.tasks') as Array<{ kind?: 'ffmpeg' | 'ncm'; remoteTask?: boolean; taskName: string; after?: OutputParams; ncm?: NcmTaskParams; }>;
		if (this.preserveUnfinishedTasks) {
			try {
				if (lastStatusTasks.length) {
					this.setNotification(undefined, `服务器上次退出时有未完成任务 ${lastStatusTasks.length} 个，正在重新添加到任务列表`, NotificationLevel.info);
				}
				log.info(`正在恢复上次退出时未完成的 ${lastStatusTasks.length} 个任务`);
				const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
				for (const saved of lastStatusTasks) {
					if (saved.kind === 'ncm' && saved.ncm) {
						await this.taskAddNcm(saved.ncm);
					} else if (saved.after) {
						const isRemote = Boolean(saved.remoteTask);
						const restoredId = await this.taskAdd(saved.taskName, saved.after, isRemote);
						if (isRemote) {
							const restored = this.tasklist[restoredId];
							if (restored) {
								const inputFiles = restored.after?.input?.files || [];
								const allCached = inputFiles.length > 0 && inputFiles.every((f) => {
									const safe = f?.filePath ? resolveSafeUploadPath(f.filePath, uploadDir) : null;
									return Boolean(safe && fs.existsSync(safe));
								});
								if (allCached) {
									restored.status = TaskStatus.idle;
									this.getFileMetadata(restoredId, restored);
								} else {
									restored.status = TaskStatus.error;
									restored.errorInfo.push('远程上传缓存文件已缺失，请重新上传后再启动。');
								}
								this.emitTaskUpdate(restoredId, restored);
							}
						}
					}
				}
				await localConfig.set('lastStatus.tasks', []);
			} catch (error) {}
		} else {
			try {
				if (lastStatusTasks.length) {
					await localConfig.set('lastStatus.tasks', []);
				}
			} catch (error) {}
		}

		this.deleteFinishedTasks = await localConfig.get('service.deleteFinishedTasks') === true ? true : false;
		try {
			const storedRules = await localConfig.get('service.watchFolders') as WatchFolderRule[] | undefined;
			if (Array.isArray(storedRules)) {
				const saved = this.watchFolderManager.setRules(storedRules);
				for (const r of saved) {
					if (r.enabled && r.watchDir) {
						this.watchFolderManager.markExistingFilesAsSeen(r.watchDir, Boolean(r.recursive), 4, r.id, r.workflow);
					}
				}
			}
		} catch (err) {
			log.warn('加载监控文件夹规则失败', err);
		}
	}

	public getWatchFolders(): WatchFolderRule[] {
		return this.watchFolderManager.getRules();
	}

	public async setWatchFolders(rules: WatchFolderRule[]): Promise<WatchFolderRule[]> {
		const rawList = Array.isArray(rules) ? rules.slice(0, 5) : [];
		// 先全量校验，任何一条启用规则不合法时直接抛出，避免提前污染基线状态
		for (const r of rawList) {
			if (r?.enabled) {
				const check = validateWatchFolderRule(r);
				if (!check.valid) {
					throw new Error(check.error || 'Invalid watch folder rule');
				}
			}
		}
		const prevRules = this.watchFolderManager.getRules();
		const prevById = new Map(prevRules.map((r) => [r.id, r]));
		const normalizeDir = (d: string) => path.resolve(String(d || '').trim()).replace(/[\\/]+$/, '').toLowerCase();
		const saved = this.watchFolderManager.setRules(rawList);
		for (const r of saved) {
			if (!r.enabled || !r.watchDir?.trim()) continue;
			const prev = r.id ? prevById.get(r.id) : undefined;
			const dirChanged = !prev || normalizeDir(prev.watchDir) !== normalizeDir(r.watchDir);
			const newlyEnabled = !prev || !prev.enabled;
			const recursiveExpanded = Boolean(r.recursive) && !prev?.recursive;
			// 仅对新增、刚启用、更换目录或新开启递归的规则建立初始基线，原样重保存绝不吞掉正在等待稳定的新文件
			if (newlyEnabled || dirChanged || recursiveExpanded) {
				this.watchFolderManager.markExistingFilesAsSeen(r.watchDir, Boolean(r.recursive), 4, r.id, r.workflow);
			}
		}
		await localConfig.set('service.watchFolders', saved);
		return saved;
	}

	public stopWatchFolders(): void {
		this.watchFolderManager.stop();
	}

	/**
	 * 检测 ffmpeg 版本，并 emit ffmpegInfo
	 * @emits ffmpegInfo
	 */
	private async initNcmdump(): Promise<void> {
		const exeName = process.platform === 'win32' ? 'ncmdump.exe' : 'ncmdump';
		this.ncmdumpPath = await this.firstExecutable(this.getBundledToolCandidates(exeName), 'ncmdump');
		if (this.ncmdumpPath === 'ncmdump') {
			this.setNotification(undefined, '未在应用目录中发现 ncmdump，将回退使用 PATH 中的 ncmdump。NCM 转换需要可执行文件可用。', NotificationLevel.warning);
		} else {
			log.info(`已发现 ncmdump：${this.ncmdumpPath}`);
		}
	}

	public async initFFmpeg(ignoreCustomPath = false): Promise<void> {
		const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
		const systemCandidates = process.platform === 'darwin' ? ['/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg'] : [];
		const autoFFmpegPath = await this.firstExecutable([...this.getBundledToolCandidates(exeName), ...systemCandidates], 'ffmpeg');
		const requestedCustomPath = ignoreCustomPath ? undefined : this.customFFmpegPath;
		if (requestedCustomPath) {
			if (await this.canExecute(requestedCustomPath)) {
				log.info(`已手动指定 ffmpeg 路径为 ${requestedCustomPath}，检查版本。`);
				this.ffmpegPath = requestedCustomPath;
			} else {
				this.setNotification(undefined, `指定的 FFmpeg 路径不可用，已自动回退到内置 FFmpeg：${requestedCustomPath}`, NotificationLevel.warning);
				this.ffmpegPath = autoFFmpegPath;
			}
		} else {
			log.info('检查 FFmpeg 路径和版本。');
			this.ffmpegPath = autoFFmpegPath;
		}
		if (this.ffmpegPath === 'ffmpeg') {
			this.setNotification(undefined, '未在应用目录中发现内置 FFmpeg，将回退使用 PATH 中的 ffmpeg。请确认安装包包含 tools/ffmpeg.exe。', NotificationLevel.warning);
		}
		this.ffmpegInfo = { version: '', scanning: true, videoEncodersCount: 0, audioEncodersCount: 0, muxersCount: 0, demuxersCount: 0, filtersCount: 0, availableHardwareEncoders: [], hardwareProbed: false };
		this.availableHardwareEncoders = [];
		this.emitFFmpegInfo();
		const probingPath = this.ffmpegPath;
		const scanToken = ++this.ffmpegScanToken;
		let versionSettled = false;
		const ffmpeg = new FFmpeg(this.ffmpegPath, 1);
		ffmpeg.on('version', async ({ content }) => {
			if (scanToken !== this.ffmpegScanToken || this.ffmpegPath !== probingPath) {
				return;
			}
			versionSettled = true;
			if (content) {
				this.ffmpegInitRetryCount = 0;
				this.ffmpegInfo.version = content;
				const storedFFmpegInfo = await localConfig.get('ffmpegInfo') as any;
				const cacheMatches = storedFFmpegInfo?.version === content
					&& (!storedFFmpegInfo?.ffmpegPath || storedFFmpegInfo.ffmpegPath === this.ffmpegPath);
				if (cacheMatches) {
					try {
						this.ffmpegInfo.audioEncodersCount = storedFFmpegInfo.audioEncodersCount ?? 0;
						this.ffmpegInfo.videoEncodersCount = storedFFmpegInfo.videoEncodersCount ?? 0;
						this.ffmpegInfo.muxersCount = storedFFmpegInfo.muxersCount ?? 0;
						this.ffmpegInfo.demuxersCount = storedFFmpegInfo.demuxersCount ?? 0;
						this.ffmpegInfo.filtersCount = storedFFmpegInfo.filtersCount ?? 0;
						this.ffmpegCodecs = {
							video: JSON.parse(storedFFmpegInfo.videoCodecs),
							audio: JSON.parse(storedFFmpegInfo.audioCodecs),
						};
						this.ffmpegFormats = {
							muxer: JSON.parse(storedFFmpegInfo.muxers),
							demuxer: JSON.parse(storedFFmpegInfo.demuxers),
						};
						this.ffmpegFilters = JSON.parse(storedFFmpegInfo.filters) || [];
						parseFFmpegCodecsToCodecsList(this.ffmpegCodecs);
						parseFFmpegMuDeMuxersToList(this.ffmpegFormats);
						log.info(`已获取 FFmpeg 路径 ${this.ffmpegPath} 版本 ${content}。已从缓存中加载编码器和滤镜。`);
						this.ffmpegInfo.scanning = false;
						this.emitFFmpegInfo();
						void this.probeHardwareEncoders(scanToken);
					} catch (error) {
						log.info(`已获取 FFmpeg 路径 ${this.ffmpegPath} 版本 ${content}。缓存中的编码器和滤镜不可用，即将获取编码器信息。`);
						setTimeout(() => {
							this.getFFmpegCodecsAndFilters(scanToken);
						}, 100);
					}
				} else {
					log.info(`已获取 FFmpeg 路径 ${this.ffmpegPath} 版本 ${content}。即将获取编码器信息。`);
					setTimeout(() => {
						this.getFFmpegCodecsAndFilters(scanToken);
					}, 100);
				}
			} else {
				if (requestedCustomPath && autoFFmpegPath !== requestedCustomPath) {
					this.setNotification(undefined, `指定的 FFmpeg 无法启动，已自动回退到内置 FFmpeg：${requestedCustomPath}`, NotificationLevel.warning);
					this.ffmpegInitRetryCount = 0;
					this.initFFmpeg(true);
					return;
				}
				this.ffmpegInfo.version = '';
				this.ffmpegInfo.scanning = false;
				this.emitFFmpegInfo();
			}
		});
		setTimeout(() => {
			if (versionSettled || scanToken !== this.ffmpegScanToken || this.ffmpegPath !== probingPath) {
				return;
			}
			if (!this.ffmpegInfo.version) {
				if (requestedCustomPath && autoFFmpegPath !== requestedCustomPath) {
					ffmpeg.forceKill(() => {});
					this.setNotification(undefined, `指定的 FFmpeg 没有返回版本信息，已自动回退到内置 FFmpeg：${requestedCustomPath}`, NotificationLevel.warning);
					this.ffmpegInitRetryCount = 0;
					this.initFFmpeg(true);
					return;
				}
				if (this.ffmpegInitRetryCount < 2) {
					this.ffmpegInitRetryCount++;
					log.error(`在检查 ffmpeg 版本时超时未收到输出，第 ${this.ffmpegInitRetryCount} 次重试。`);
					ffmpeg.forceKill(() => {});
					this.initFFmpeg(ignoreCustomPath);
				} else {
					log.error('多次检查 FFmpeg 版本无响应，停止重试。');
					ffmpeg.forceKill(() => {});
					this.ffmpegInfo.version = '';
					this.ffmpegInfo.scanning = false;
					this.emitFFmpegInfo();
				}
			}
		}, 3000);
	}

	private readFFmpegOverview<T>(mode: 3 | 4 | 5, params: string[], eventName: 'codecs' | 'formats' | 'filters', timeoutMs = 15000): Promise<T> {
		return new Promise((resolve, reject) => {
			const ffmpeg = new FFmpeg(this.ffmpegPath, mode, params);
			let settled = false;
			let timer: NodeJS.Timeout;
			const finish = (error?: Error, result?: T) => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				if (error) {
					reject(error);
				} else {
					resolve(result as T);
				}
			};
			timer = setTimeout(() => {
				ffmpeg.forceKill(() => {});
				finish(new Error(`FFmpeg ${params.join(' ')} 扫描超时`));
			}, timeoutMs);
			ffmpeg.once(eventName as any, (result: T) => {
				finish(undefined, result);
			});
			ffmpeg.once('closed', (errorCode) => {
				if (!settled && errorCode) {
					finish(new Error(`FFmpeg ${params.join(' ')} 退出失败（code=${errorCode}）`));
				}
			});
		});
	}

	public async getFFmpegCodecsAndFilters(scanToken = ++this.ffmpegScanToken): Promise<void> {
		const scanningPath = this.ffmpegPath;
		const isCurrentScan = () => scanToken === this.ffmpegScanToken && scanningPath === this.ffmpegPath;
		this.ffmpegInfo.scanning = true;
		this.emitFFmpegInfo();
		try {
			const codecsResult = await this.readFFmpegOverview<FFmpegCodecsOverview>(3, ['-codecs'], 'codecs');
			if (!isCurrentScan()) {
				return;
			}
			let videoEncodersCount = 0;
			let audioEncodersCount = 0;
			const videoFinalResult: FFmpegCodecDetail[] = codecsResult.videoCodecs.map((codec) => {
				const encoderNames = codec.encoders.length ? codec.encoders : [codec.name];
				videoEncodersCount += encoderNames.length;
				return {
					name: codec.name,
					description: codec.description,
					encoders: encoderNames.map((name) => ({ name, options: [] })),
				};
			});
			const audioFinalResult: FFmpegCodecDetail[] = codecsResult.audioCodecs.map((codec) => {
				const encoderNames = codec.encoders.length ? codec.encoders : [codec.name];
				audioEncodersCount += encoderNames.length;
				return {
					name: codec.name,
					description: codec.description,
					encoders: encoderNames.map((name) => ({ name, options: [] })),
				};
			});
			this.ffmpegCodecs = { video: videoFinalResult, audio: audioFinalResult };
			this.ffmpegInfo.videoEncodersCount = videoEncodersCount;
			this.ffmpegInfo.audioEncodersCount = audioEncodersCount;
			parseFFmpegCodecsToCodecsList(this.ffmpegCodecs);
			this.emitFFmpegInfo();

			const formatsResult = await this.readFFmpegOverview<FFmpegFormatsOverview>(4, ['-formats'], 'formats');
			if (!isCurrentScan()) {
				return;
			}
			const muxerFinalResult: FFmpegMuxerDetail[] = formatsResult.muxers.map((muxer) => ({
				name: muxer.name,
				description: muxer.description,
				extensions: muxer.name.includes(',') ? muxer.name.split(',').map((item) => item.trim()).filter(Boolean) : [],
				options: [],
			}));
			const demuxerFinalResult: FFmpegDemuxerDetail[] = formatsResult.demuxers.map((demuxer) => ({
				name: demuxer.name,
				description: demuxer.description,
				extensions: demuxer.name.includes(',') ? demuxer.name.split(',').map((item) => item.trim()).filter(Boolean) : [],
				isDevice: demuxer.isDevice,
				options: [],
			}));
			this.ffmpegFormats = { muxer: muxerFinalResult, demuxer: demuxerFinalResult };
			this.ffmpegInfo.muxersCount = muxerFinalResult.length;
			this.ffmpegInfo.demuxersCount = demuxerFinalResult.length;
			parseFFmpegMuDeMuxersToList(this.ffmpegFormats);
			this.emitFFmpegInfo();

			const filtersResult = await this.readFFmpegOverview<FFmpegFiltersOverview>(5, ['-filters'], 'filters');
			if (!isCurrentScan()) {
				return;
			}
			this.ffmpegFilters = filtersResult.map((filter) => ({
				name: filter.name,
				description: filter.description,
				inputType: filter.inputType,
				outputType: filter.outputType,
				options: [],
			}));
			this.ffmpegInfo.filtersCount = this.ffmpegFilters.length;
			this.ffmpegInfo.scanning = false;
			this.emitFFmpegInfo();
			log.info(`FFmpeg 能力概览扫描完成：视频编码器 ${videoEncodersCount}，音频编码器 ${audioEncodersCount}，复用器 ${muxerFinalResult.length}，解复用器 ${demuxerFinalResult.length}，滤镜 ${this.ffmpegFilters.length}。`);

			await localConfig.set('ffmpegInfo', {
				ffmpegPath: this.ffmpegPath,
				version: this.ffmpegInfo.version,
				audioEncodersCount: this.ffmpegInfo.audioEncodersCount,
				videoEncodersCount: this.ffmpegInfo.videoEncodersCount,
				muxersCount: this.ffmpegInfo.muxersCount,
				demuxersCount: this.ffmpegInfo.demuxersCount,
				filtersCount: this.ffmpegInfo.filtersCount,
				videoCodecs: JSON.stringify(this.ffmpegCodecs.video),
				audioCodecs: JSON.stringify(this.ffmpegCodecs.audio),
				muxers: JSON.stringify(this.ffmpegFormats.muxer),
				demuxers: JSON.stringify(this.ffmpegFormats.demuxer),
				filters: JSON.stringify(this.ffmpegFilters),
			});
			await this.probeHardwareEncoders(scanToken);
		} catch (error) {
			if (isCurrentScan()) {
				this.ffmpegInfo.scanning = false;
				this.emitFFmpegInfo();
			}
			log.error(`FFmpeg 能力扫描失败：${error instanceof Error ? error.message : error}`);
		}
	}

	/**
	 * 向所有客户端更新当前 ffmpeg 版本
	 * @emits ffmpegInfo
	 */
	private emitFFmpegInfo(): void {
		this.emit('ffmpegInfo', this.ffmpegInfo);
	}

	/**
	 * 向所有客户端更新单个任务
	 * @param id 任务 id
	 * @param task 直接传入 task 可减少一次内存查找
	 */
	private emitTaskUpdate(id: number, task?: ServiceTask): void {
		const _task = task || this.tasklist[id];
		if (_task) {
			this.emit('taskUpdate', {
				taskId: id,
				task: {
					kind: _task.kind ?? 'ffmpeg',
					taskName: _task.taskName,
					before: _task.before,
					after: _task.after,
					ncm: _task.ncm,
					paraArray: _task.paraArray,
					status: _task.status,
					progressLog: _task.progressLog,
					// cmdData: _task.cmdData,
					errorInfo: _task.errorInfo,
					outputFiles: _task.outputFiles,
				} as any,
			});
		}
	}

	/**
	 * 新增任务
	 * @param isRemote 该值由 uiBridge 传入，前端无法指定
	 * @emits tasklistUpdate
	 */
	public taskAdd(taskName: string, outputParams: OutputParams, isRemote?: boolean): Promise<number> {
		const id = this.latestTaskId++;
		const firstFilePath = outputParams.input.files?.[0]?.filePath;
		const task = getInitialServiceTask(taskName, outputParams);
		task.kind = 'ffmpeg';

		// 更新命令行参数
		if (isRemote) {
			task.outputFiles = genTaskOutputFiles(task.after, ``);
			task.paraArray = this.buildRemoteTaskFFmpegArgs(task);
			task.status = TaskStatus.initializing;
			task.remoteTask = true;
		} else {
			task.outputFiles = genTaskOutputFiles(task.after);
			task.paraArray = this.buildTaskFFmpegArgs(task);
			if (firstFilePath?.length) {
				this.getFileMetadata(id, task);
			}
		}
	
		log.info(`[任务 ${id}] 新增任务：${taskName}（${firstFilePath ? '单输入普通任务' : '多输入/网络任务'}）。`);
		this.tasklist[id] = task;
		this.emit('tasklistUpdate', { content: Object.keys(this.tasklist).map(Number) });

		webhookManager.triggerTaskEvent('task.created', id, { taskId: id, task: this.tasklist[id] as any }).catch(() => {});
		webhookManager.triggerGlobalEvent('tasklist.added', { taskId: id, task: this.tasklist[id] as any }).catch(() => {});
		webhookManager.triggerGlobalEvent('tasklist.changed', { taskIds: Object.keys(this.tasklist).map(Number) });

		return Promise.resolve(id);
	}

	/**
	 * 新增任务时调用 FFmpeg 获取输入文件信息、文件时间（仅本地模式在此处读取时间，远程模式在 mergeUploaded 接收时间）
	 */
	public taskAddNcm(params: NcmTaskParams): Promise<number> {
		const inputs = params.inputs.map((input) => input.trim()).filter(Boolean);
		if (!inputs.length) {
			this.setNotification(undefined, 'NCM 转换需要至少一个输入文件。', NotificationLevel.warning);
			return Promise.resolve(-1);
		}
		const normalizedParams: NcmTaskParams = {
			inputs,
			outputDir: params.outputDir?.trim() || undefined,
			outputNameTemplate: params.outputNameTemplate?.trim() || undefined,
			recursive: !!params.recursive,
			deleteSource: !!params.deleteSource,
			targetFormat: params.targetFormat || 'auto',
			qualityMode: params.qualityMode || 'copy',
		};
		const id = this.latestTaskId++;
		const task = getInitialServiceTask(
			inputs.length === 1 ? `NCM 转换：${path.basename(inputs[0])}` : `NCM 批量转换：${inputs.length} 项`,
		);
		task.kind = 'ncm';
		task.ncm = normalizedParams;
		task.after.input.files = inputs.map((filePath) => ({
			filePath,
			demuxer: 'ncm',
			hwaccel: '不使用',
			detail: {},
		}));
		task.paraArray = [this.ncmdumpPath || 'ncmdump', ...buildNcmDumpArgs(normalizedParams)];
		this.tasklist[id] = task;
		this.emit('tasklistUpdate', { content: Object.keys(this.tasklist).map(Number) });
		this.emitTaskUpdate(id, task);
		webhookManager.triggerTaskEvent('task.created', id, { taskId: id, task: this.tasklist[id] as any }).catch(() => {});
		webhookManager.triggerGlobalEvent('tasklist.added', { taskId: id, task: this.tasklist[id] as any }).catch(() => {});
		webhookManager.triggerGlobalEvent('tasklist.changed', { taskIds: Object.keys(this.tasklist).map(Number) });
		return Promise.resolve(id);
	}

	public async setNcmParameters(ids: number[], params: NcmTaskParams): Promise<void> {
		for (const id of ids) {
			const task = this.tasklist[id];
			if (!task || task.kind !== 'ncm' || !task.ncm || task.status === TaskStatus.running) {
				continue;
			}
			task.ncm = {
				...task.ncm,
				outputDir: params.outputDir?.trim() || undefined,
				outputNameTemplate: params.outputNameTemplate?.trim() || undefined,
				recursive: !!params.recursive,
				deleteSource: !!params.deleteSource,
				targetFormat: params.targetFormat || 'auto',
				qualityMode: params.qualityMode || 'copy',
			};
			if (task.status === TaskStatus.finished || task.status === TaskStatus.error) {
				task.status = TaskStatus.idle;
				task.errorInfo = [];
				task.progressLog = { time: [], frame: [], size: [], lastStarted: 0, elapsed: 0, lastPaused: 0 };
			}
			task.paraArray = [this.ncmdumpPath || 'ncmdump', ...buildNcmDumpArgs(task.ncm)];
			this.emitTaskUpdate(id, task);
		}
	}

	private getFileMetadata(id: number, task: ServiceTask): Promise<any>[] {
		// FFmpeg 读取媒体信息
		log.info(`[任务 ${id}] 读取输入媒体信息。`);
		const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
		const filePromises = (task.after.input.files || []).map((file, inputIndex) => {
			const filePath = file.filePath;
			const realFilePath = task.remoteTask ? resolveSafeUploadPath(filePath, uploadDir) : filePath;
			if (!realFilePath) {
				return Promise.resolve([0, 0]);
			}
			const promise1 = new Promise((resolve) => {
				const ffmpeg = new FFmpeg(this.ffmpegPath, 2, ['-hide_banner', '-i', realFilePath, '-f', 'null']);
				let resolved = false;
				const finish = (timedOut = false) => {
					if (!resolved) {
						resolved = true;
						clearTimeout(timer);
						if (timedOut) {
							ffmpeg.forceKill(() => {});
						}
						resolve(0);
					}
				};
				ffmpeg.on('metadata', ({ content }) => {
					if (content[0]) {
						task.before[inputIndex] = { ...task.before[inputIndex], ...content[0] };	// 目前的逻辑是即使是多输入也是逐个输入跑 metadata
					}
					finish();
				});
				ffmpeg.on('closed', () => finish());
				const timer = setTimeout(() => finish(true), 5000);
			})
			const promise2 = new Promise(async (resolve) => {
				if (!task.remoteTask) {
					try {
						await fsPromise.access(realFilePath, fs.constants.R_OK);
						const { atime, birthtime, mtime, size } = fs.statSync(realFilePath);
						task.before[inputIndex] = {
							...task.before[inputIndex],
							size,
							accessTime: atime.getTime(),
							createTime: birthtime.getTime(),
							modifyTime: mtime.getTime(),
						};
					} catch {}
					resolve(0);
				}
				resolve(0);
	
			});
			return new Promise((resolve) => {
				Promise.allSettled([promise1, promise2]).then(() => resolve([promise1, promise2]));
			})
		});

		Promise.allSettled(filePromises).then(() => this.emitTaskUpdate(id, task));
		return filePromises;
	}

	public async refreshTaskMetadata(id: number): Promise<InputInfo[]> {
		const task = this.tasklist[id];
		if (!task || task.kind !== 'ffmpeg') {
			return [];
		}
		await Promise.allSettled(this.getFileMetadata(id, task));
		return task.before || [];
	}

	/**
	 * 对于远程文件，上传完成后调用此函数合并文件
	 * 前端无论检查到已缓存还是未缓存都使用相同的参数调用。前端和后端各自判断文件是否已上传过。若使用过，前端不再上传，后端不再进行分片读取合并
	 * @param fileBaseName 文件名参数不包含 hash，仅用于作为 input.files[].filePath 最终文件名的一部分供用户识别。相同 hash 但文件名不同的话，服务器会保留多份
	 * @param inputName 在新建任务上传文件之前，或添加输入文件上传之前，hash 尚未得知，因此前端应发起修改输入参数的调用，生成这个上传文件的一个临时占位符。上传完毕后，往 inputName 传入生成的占位符，以便后端将其替换为真实文件名
	 * @emits taskUpdate
	 */
	public async mergeUploaded(id: number, hashs: string[], fileBaseName: string, inputName: string, fileTime?: { accessTime: number, createTime: number, modifyTime: number }): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			return;
		}
		const failMerge = (msg: string): never => {
			this.setNotification(id, `${task.taskName}：${msg}`, NotificationLevel.error);
			if (this.tasklist[id] === task && task.status === TaskStatus.initializing) {
				task.status = TaskStatus.error;
				task.errorInfo.push(msg);
				this.emitTaskUpdate(id, task);
			}
			throw new Error(msg);
		};
		if (!Array.isArray(hashs) || !hashs.length || hashs.some((h) => typeof h !== 'string')) {
			failMerge('无效的上传分片列表');
		}
		const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
		await fsPromise.mkdir(uploadDir, { recursive: true });
		const sourcePaths: string[] = [];
		for (const hash of hashs) {
			const safeSource = resolveSafeUploadPath(hash, uploadDir);
			if (!safeSource) {
				failMerge('包含非法分片标识');
			}
			sourcePaths.push(safeSource!);
		}
		const concatedHash = CryptoJS.enc.Utf8.parse(hashs.join(''));
		const fileHash = CryptoJS.SHA1(concatedHash).toString();
		const cleanedRawBase = path.basename(String(fileBaseName || 'upload').replace(/\\/g, '/'))
			.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
			.replace(/[. ]+$/g, '');
		const ext = path.extname(cleanedRawBase).slice(0, 16);
		const stem = path.basename(cleanedRawBase, path.extname(cleanedRawBase)).slice(0, 80) || 'upload';
		const safeBase = `${stem}${ext}`;
		const destName = `${safeBase}⬝${fileHash}`;
		const destPath = resolveSafeUploadPath(destName, uploadDir);
		if (!destPath) {
			failMerge('目标文件名非法');
		}

		const runMerge = async () => {
			let fileExists = false;
			try {
				await fsPromise.access(destPath, fs.constants.R_OK);
				fileExists = true;
			} catch {}
			if (fileExists) {
				return;
			}
			// 若已有同内容（同 fileHash）不同文件名的已合并文件，直接复用拷贝，避免并发共享分片被前序清理导致失败
			try {
				const existingEntries = await fsPromise.readdir(uploadDir);
				const hashSuffix = `⬝${fileHash}`;
				const siblingName = existingEntries.find((name) => name.endsWith(hashSuffix) && !name.includes('.merging.'));
				if (siblingName) {
					const siblingPath = resolveSafeUploadPath(siblingName, uploadDir);
					if (siblingPath && siblingPath !== destPath) {
						const tempCopy = `${destPath}.merging.${crypto.randomUUID()}`;
						await fsPromise.copyFile(siblingPath, tempCopy);
						await fsPromise.rename(tempCopy, destPath);
						return;
					}
				}
			} catch {}
			const tempPath = `${destPath}.merging.${crypto.randomUUID()}`;
			const writeStream = fs.createWriteStream(tempPath);
			let writeStreamError: Error | null = null;
			writeStream.on('error', (err) => {
				writeStreamError = err;
			});
			try {
				for (const source of sourcePaths) {
					if (writeStreamError) throw writeStreamError;
					await new Promise<void>((resolve, reject) => {
						const readStream = fs.createReadStream(source);
						const onWriteErr = (err: Error) => {
							readStream.destroy();
							reject(err);
						};
						writeStream.once('error', onWriteErr);
						readStream.on('error', (err) => {
							writeStream.off('error', onWriteErr);
							reject(err);
						});
						readStream.on('end', () => {
							writeStream.off('error', onWriteErr);
							resolve();
						});
						readStream.pipe(writeStream, { end: false });
					});
				}
				if (writeStreamError) throw writeStreamError;
				await new Promise<void>((resolve, reject) => {
					writeStream.once('error', reject);
					writeStream.end(() => resolve());
				});
				if (writeStreamError) throw writeStreamError;
				await fsPromise.rename(tempPath, destPath);
				// 若同时还有其他远程任务处于 initializing（可能因 SHA-1 分片去重共享分片），先保留原始分片避免误删导致并发合并失败
				const hasOtherInitializingRemote = Object.entries(this.tasklist).some(([otherId, otherTask]) => (
					Number(otherId) !== id
					&& !!otherTask
					&& !!otherTask.remoteTask
					&& otherTask.status === TaskStatus.initializing
				));
				if (!hasOtherInitializingRemote) {
					for (const source of sourcePaths) {
						await fsPromise.rm(source, { force: true }).catch(() => {});
					}
				}
			} catch (err) {
				writeStream.destroy();
				await fsPromise.rm(tempPath, { force: true }).catch(() => {});
				throw err;
			}
		};

		const existing = this.mergeUploadInFlight.get(fileHash);
		const activePromise = existing ? existing.then(runMerge) : runMerge();
		const tracked = activePromise.catch(() => {});
		this.mergeUploadInFlight.set(fileHash, tracked);
		try {
			await activePromise;
		} catch (err) {
			const errMsg = `合并文件写入失败${err instanceof Error && err.message ? `（${err.message}）` : ''}`;
			failMerge(errMsg);
		} finally {
			if (this.mergeUploadInFlight.get(fileHash) === tracked) {
				this.mergeUploadInFlight.delete(fileHash);
			}
		}

		if (this.tasklist[id] !== task) {
			return;
		}
		// 将 inputName 占位符改成 destName 真实文件名
		const inputIndex = task.after.input.files.findIndex((file) => file.filePath === inputName);
		if (inputIndex >= 0) {
			task.after.input.files[inputIndex].filePath = destName;
			if (fileTime) {
				task.before[inputIndex] = {
					accessTime: fileTime.accessTime,
					createTime: fileTime.createTime,
					modifyTime: fileTime.modifyTime,
				} as any;
			}
		}
		task.paraArray = this.buildRemoteTaskFFmpegArgs(task);
		this.setNotification(id, `任务「${task.taskName}」输入文件「${safeBase}」上传完成`, NotificationLevel.info);
		this.emitTaskUpdate(id, task);
	}

	/**
	 * 切换任务状态的初始化或待命状态
	 */
	public async setUploadStatus(id: number, isUploading: boolean): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			return;
		}
		if (isUploading && task.status === TaskStatus.idle) {
			task.status = TaskStatus.initializing;
			this.emitTaskUpdate(id, task);
		} else if (!isUploading && task.status === TaskStatus.initializing) {
			task.status = TaskStatus.idle;
			this.emitTaskUpdate(id, task);
			setTimeout(() => {
				if (this.tasklist[id] !== task || task.status === TaskStatus.deleted) {
					return;
				}
				this.getFileMetadata(id, task);
			}, 150);	// 正常顺序是 mergeUploaded -> setUploadStatus，但函数并不等待而是接连调用，再考虑网络因素，稍微等待再 getFileMetadata 可避免输入文件名还没改过来就进行信息读取
		}
	}

	/**
	 * 获取、清除指定目录的缓存大小和文件数量（不递归）
	 */
	public async getCacheInfo(needDelete: boolean) {
		const uploadDir = path.join(os.tmpdir(), 'FFBoxUploadCache');
		const downloadDir = path.join(os.tmpdir(), 'FFBoxDownloadCache');
		const protectedUploads = new Set<string>();
		const protectedDownloads = new Set<string>();
		let hasInitializingRemote = false;
		if (needDelete) {
			for (const task of Object.values(this.tasklist)) {
				if (!task?.remoteTask) continue;
				if (task.status === TaskStatus.initializing) {
					hasInitializingRemote = true;
				}
				if ([TaskStatus.initializing, TaskStatus.idle, TaskStatus.idle_queued, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.running, TaskStatus.stopping].includes(task.status)) {
					for (const f of task.after?.input?.files || []) {
						if (f?.filePath) protectedUploads.add(path.basename(f.filePath).toLowerCase());
					}
					for (const out of task.outputFiles || []) {
						if (out) protectedDownloads.add(path.basename(out).toLowerCase());
					}
				}
			}
		}
		const scanDir = async (dir: string, protectedSet: Set<string>, isUploadDir: boolean) => {
			let size = 0;
			let count = 0;
			let entries: string[] = [];
			try {
				entries = await fs.promises.readdir(dir);
			} catch {
				return { count, size };
			}
			for (const file of entries) {
				const filePath = path.join(dir, file);
				try {
					const stat = await fs.promises.lstat(filePath);
					if (!stat.isFile()) continue;
					size += stat.size;
					count++;
					const isInFlightUploadArtifact = isUploadDir
						&& (file.includes('.merging.') || (hasInitializingRemote && !file.includes('⬝')));
					if (needDelete && !protectedSet.has(file.toLowerCase()) && !isInFlightUploadArtifact) {
						await fs.promises.unlink(filePath);
					}
				} catch (err) {
					log.warn(`缓存文件处理失败（跳过）: ${filePath}`, err);
				}
			}
			return { count, size };
		};
		const up = await scanDir(uploadDir, protectedUploads, true);
		const down = await scanDir(downloadDir, protectedDownloads, false);
		return { uploadCount: up.count, uploadSize: up.size, downloadCount: down.count, downloadSize: down.size };
	}

	/**
	 * 【initializing / idle / idle_queued / finished / error】 => 【deleted】
	 * @param id 任务 id
	 * @emits tasklistUpdate
	 */
	public async taskDelete(id: number): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			log.error(`[任务 ${id}] 删除：任务不存在！`);
			return;
		}
		if (!task || !([TaskStatus.initializing, TaskStatus.idle, TaskStatus.idle_queued, TaskStatus.finished, TaskStatus.error].includes(task.status))) {
			log.error(`[任务 ${id}] 删除：任务当前状态为 ${task.status}，操作不合法但允许执行！`);
		} else {
			log.info(`[任务 ${id}] 删除任务。`);
		}
		this.startingTaskIds.delete(id);
		this.resumingTaskIds.delete(id);
		this.taskRunTokens.delete(id);
		this.activeNcmRunTokens.delete(id);
		this.cancelFallbackRetry(id);
		this.cleanupTwoPassState(task);
		this.reservedOutputPaths.delete(id);
		this.lastProgressWebhookAt.delete(id);
		const throttleTimer = this.cmdUpdateThrottleTimers.get(id);
		if (throttleTimer) {
			clearTimeout(throttleTimer.timer);
			this.cmdUpdateThrottleTimers.delete(id);
		}
		if (task.ffmpeg) {
			const runningProc = task.ffmpeg;
			task.ffmpeg = null;
			try {
				runningProc.forceKill(() => {});
			} catch (error) {
				log.warn(`[任务 ${id}] 删除时结束子进程失败：${error}`);
			}
		}
		task.status = TaskStatus.deleted;
		delete this.tasklist[id];
		this.progressOutputSizeProbe.delete(id);

		// 清理帧扫描状态并终止仍在运行的帧扫描进程
		for (const [key, entry] of this.frameScanStatus.entries()) {
			if (key.startsWith(`${id}_`)) {
				if (entry.ffmpeg) {
					try {
						entry.ffmpeg.forceKill(() => {});
					} catch {}
				}
				this.frameScanStatus.delete(key);
			}
		}

		this.emit('tasklistUpdate', { content: Object.keys(this.tasklist).map(Number) });

		webhookManager.triggerTaskEvent('task.deleted', id, { taskId: id });
		webhookManager.triggerGlobalEvent('tasklist.removed', { taskId: id });
		webhookManager.triggerGlobalEvent('tasklist.changed', { taskIds: Object.keys(this.tasklist).map(Number) });
		this.queueAssign();
		this.storeUnfinishedTask();
	}

	/**
	 * 启动单个任务
	 * 【idle / idle_queued / error】 => 【running】 => 【finished / error】
	 * @param id 任务 id
	 * @emits taskUpdate
	 */
	private extractUsedVideoEncoder(args: string[] = []): string | undefined {
		const index = args.indexOf('-c:v');
		if (index >= 0 && args[index + 1]) {
			return args[index + 1];
		}
		return undefined;
	}

	private getKomorebiTaskTargetCodec(task: ServiceTask): KomorebiVideoCodec | undefined {
		const workflow = task.after.extra?.komorebiWorkflow;
		const preset = task.after.extra?.komorebiPreset;
		if (workflow === 'video-compress' && preset?.codec) {
			return preset.codec as KomorebiVideoCodec;
		}
		if (workflow === 'remux' && preset?.container) {
			return preset.container === 'amv' ? 'amv' : preset.container === 'webm' ? 'av1' : 'h264';
		}
		return undefined;
	}

	private cancelFallbackRetry(id: number): void {
		const timer = this.fallbackRetryTimers.get(id);
		if (timer) {
			clearTimeout(timer);
			this.fallbackRetryTimers.delete(id);
			this.startingTaskIds.delete(id);
		}
	}

	private scheduleFallbackRetry(id: number, task: ServiceTask): void {
		this.cancelFallbackRetry(id);
		// 保持 running + startingTaskIds 占位，避免 queueStart / queueAssign 在定时窗口内抢占或重置回退标记
		task.status = TaskStatus.running;
		this.startingTaskIds.add(id);
		this.emitTaskUpdate(id, task);
		const timer = setTimeout(() => {
			this.fallbackRetryTimers.delete(id);
			this.startingTaskIds.delete(id);
			if (this.tasklist[id] !== task || task.status !== TaskStatus.running) {
				return;
			}
			void this.taskStart(id, { preserveCmdLog: true, isFallbackRetry: true });
		}, 0);
		this.fallbackRetryTimers.set(id, timer);
	}

	private normalizeComparePath(filePath: string): string {
		const resolved = path.resolve(filePath);
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	}

	private async ensureSafeDistinctLocalOutputs(id: number, task: ServiceTask): Promise<void> {
		const reserved = new Set<string>();
		for (const input of task.after.input?.files || []) {
			if (input?.filePath) {
				reserved.add(this.normalizeComparePath(input.filePath));
				try {
					const real = await fsPromise.realpath(input.filePath);
					reserved.add(this.normalizeComparePath(real));
				} catch {}
			}
		}
		for (const [otherId, paths] of this.reservedOutputPaths.entries()) {
			if (otherId === id) continue;
			for (const p of paths) {
				if (p) reserved.add(this.normalizeComparePath(p));
			}
		}
		for (const [otherIdStr, otherTask] of Object.entries(this.tasklist)) {
			if (Number(otherIdStr) === id || !otherTask || otherTask.remoteTask) continue;
			if ([TaskStatus.running, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.stopping, TaskStatus.finished].includes(otherTask.status)) {
				for (const out of otherTask.outputFiles || []) {
					if (out) reserved.add(this.normalizeComparePath(out));
				}
			}
		}

		const safeOutputs: string[] = [];
		for (const rawOut of task.outputFiles || []) {
			if (!rawOut) {
				safeOutputs.push(rawOut);
				continue;
			}
			let candidate = rawOut;
			let compareKey = this.normalizeComparePath(candidate);
			if (reserved.has(compareKey)) {
				const parsed = path.parse(candidate);
				let suffix = 1;
				do {
					candidate = path.join(parsed.dir, `${parsed.name}_out${suffix > 1 ? suffix : ''}${parsed.ext}`);
					compareKey = this.normalizeComparePath(candidate);
					suffix++;
				} while (reserved.has(compareKey) || fs.existsSync(candidate));
				log.warn(`[任务 ${id}] 输出路径与输入文件或其他任务冲突，已自动调整为：${candidate}`);
				this.setNotification(id, `任务「${task.taskName}」输出路径与源文件或已有输出冲突，已自动改为「${path.basename(candidate)}」以保护文件。`, NotificationLevel.warning);
			}
			reserved.add(compareKey);
			safeOutputs.push(candidate);
		}
		// 同步占位，防止并发任务在同一事件循环间隙抢占相同输出路径
		this.reservedOutputPaths.set(id, [...safeOutputs]);
		for (const candidate of safeOutputs) {
			if (!candidate) continue;
			const outDir = path.dirname(candidate);
			if (outDir && outDir !== '.') {
				await fsPromise.mkdir(outDir, { recursive: true }).catch(() => {});
			}
		}
		task.outputFiles = safeOutputs;
	}

	public async taskStart(id: number, options?: { preserveCmdLog?: boolean; isFallbackRetry?: boolean }): Promise<void> {
		if (!options?.isFallbackRetry) {
			this.cancelFallbackRetry(id);
		}
		const initialTask = this.tasklist[id];
		if (!initialTask) {
			log.error(`[任务 ${id}] 启动：任务不存在！`);
			return;
		}
		if (initialTask.status === TaskStatus.stopping) {
			log.warn(`[任务 ${id}] 正在停止中，拒绝启动请求。`);
			return;
		}
		if (
			this.startingTaskIds.has(id)
			|| this.activeNcmRunTokens.has(id)
			|| (initialTask.status === TaskStatus.running && initialTask.ffmpeg)
		) {
			log.warn(`[任务 ${id}] 已处于启动或运行中，忽略重复启动请求。`);
			return;
		}
		// 同步占位必须在首个 await（含 readyPromise）之前完成，防止并发调用或 queueAssign 超额派发
		this.startingTaskIds.add(id);
		const runToken = ++this.taskRunSeq;
		this.taskRunTokens.set(id, runToken);
		let handedOffToNcm = false;
		try {
			await this.readyPromise;
			const task = this.tasklist[id];
			if (
				!task
				|| task !== initialTask
				|| this.taskRunTokens.get(id) !== runToken
				|| [TaskStatus.deleted, TaskStatus.stopping, TaskStatus.paused, TaskStatus.paused_queued].includes(task.status)
			) {
				log.info(`[任务 ${id}] 在等待服务就绪期间状态已变更为 ${task?.status} 或已被取消，取消启动。`);
				return;
			}
			if (!options?.isFallbackRetry && !([TaskStatus.idle, TaskStatus.idle_queued, TaskStatus.error].includes(task.status))) {
				log.error(`[任务 ${id}] 启动：任务当前状态为 ${task.status}，操作不合法但允许执行！`);
			} else {
				log.info(`[任务 ${id}] 启动。`);
			}
			task.status = TaskStatus.running;
			if (!options?.isFallbackRetry) {
				task.progressLog = {
					time: [],
					frame: [],
					size: [],
					lastStarted: new Date().getTime() / 1000,
					elapsed: 0,
					lastPaused: new Date().getTime() / 1000,
				};
				this.progressOutputSizeProbe.delete(id);
				this.emit('progressUpdate', {
					taskId: id,
					time: new Date().getTime() / 1000,
				});
			}
			if (!options?.preserveCmdLog) {
				this.setCmdText(id, '', false);
				// 全新手动启动时清理历史 GPU/转封装回退及 2-Pass 残留标记，避免偶发失败永久污染该任务
				this.cleanupTwoPassState(task);
				clearKomorebiCpuFallbackState(task.after);
				clearKomorebiRemuxFallbackState(task.after);
				if (task.after.extra) {
					delete task.after.extra.komorebiAmvSilentAudioFallback;
				}
			}
			if (task.kind === 'ncm') {
				handedOffToNcm = true;
				// 保持 startingTaskIds 占位直至 startNcmTask 完成初始化或退出
				void this.startNcmTask(id, task).finally(() => {
					this.startingTaskIds.delete(id);
				});
				return;
			}
			const requestedHwVendor = task.after.extra?.komorebiPreset?.hardwareEncoder || 'auto';
			if (
				!this.hardwareProbePromise
				&& this.ffmpegInfo.hardwareProbed
				&& this.availableHardwareEncoders.length === 0
				&& requestedHwVendor !== 'cpu'
				&& Date.now() - this.lastAutoHardwareReprobeAt > 60_000
			) {
				this.lastAutoHardwareReprobeAt = Date.now();
				void this.probeHardwareEncoders(this.ffmpegScanToken);
			}
			if (this.hardwareProbePromise) {
				await Promise.race([
					this.hardwareProbePromise.catch(() => {}),
					new Promise((resolve) => setTimeout(resolve, 4500)),
				]);
			}
			await this.waitForKomorebiMetadata(id, task);
			// 在异步等待期间如果任务被删除、暂停、停止或重置，立即中止，避免产生孤儿进程
			if (this.tasklist[id] !== task || this.taskRunTokens.get(id) !== runToken || task.status !== TaskStatus.running) {
				log.info(`[任务 ${id}] 在启动准备期间状态已变更为 ${task.status}，取消拉起 FFmpeg。`);
				return;
			}
			this.normalizeKomorebiTaskBeforeStart(id, task);
			let newFFmpeg: FFmpeg;
			if (task.remoteTask) {
				await fsPromise.mkdir(path.join(os.tmpdir(), 'FFBoxDownloadCache'), { recursive: true }).catch(() => {});
				if (this.tasklist[id] !== task || this.taskRunTokens.get(id) !== runToken || task.status !== TaskStatus.running) {
					log.info(`[任务 ${id}] 在创建远程输出缓存目录后状态已变更为 ${task.status}，取消拉起 FFmpeg。`);
					return;
				}
				const twoPassStage = this.prepareCpuTwoPassIfNeeded(id, task, !!task.after.extra?.komorebiCpuFallbackTried);
				if (twoPassStage?.pass === 1) {
					this.setCmdText(id, '\n[Komorebi 2-Pass] Stage 1/2: Analyzing scene complexity...\n', true);
				} else if (twoPassStage?.pass === 2) {
					this.setCmdText(id, '\n[Komorebi 2-Pass] Stage 2/2: Encoding final video with optimal bitrate distribution...\n', true);
				}
				const remoteArgs = this.buildRemoteTaskFFmpegArgs(task, !!task.after.extra?.komorebiCpuFallbackTried, twoPassStage);
				task.paraArray = remoteArgs;
				newFFmpeg = new FFmpeg(
					this.ffmpegPath,
					0,
					remoteArgs
				);
			} else {
				if (!task.after.extra?.komorebiTwoPassStage) {
					task.outputFiles = genTaskOutputFiles(task.after);
					await this.ensureSafeDistinctLocalOutputs(id, task);
					if (this.tasklist[id] !== task || this.taskRunTokens.get(id) !== runToken || task.status !== TaskStatus.running) {
						this.reservedOutputPaths.delete(id);
						log.info(`[任务 ${id}] 在校验本地输出路径后状态已变更为 ${task.status}，取消拉起 FFmpeg。`);
						return;
					}
				}
				const twoPassStage = this.prepareCpuTwoPassIfNeeded(id, task, !!task.after.extra?.komorebiCpuFallbackTried);
				if (twoPassStage?.pass === 1) {
					this.setCmdText(id, '\n[Komorebi 2-Pass] Stage 1/2: Analyzing scene complexity...\n', true);
				} else if (twoPassStage?.pass === 2) {
					this.setCmdText(id, '\n[Komorebi 2-Pass] Stage 2/2: Encoding final video with optimal bitrate distribution...\n', true);
				}
				const args = this.buildTaskFFmpegArgs(task, !!task.after.extra?.komorebiCpuFallbackTried, twoPassStage);
				task.paraArray = args;
				newFFmpeg = new FFmpeg(this.ffmpegPath, 0, args);
			}
			const usedVideoEncoder = this.extractUsedVideoEncoder(task.paraArray);
			if (task.after.extra) {
				task.after.extra.komorebiActiveEncoder = usedVideoEncoder;
			}
			newFFmpeg.on('closed', async (errorCode, runningResult) => {
				try {
					if (
						this.tasklist[id] !== task
						|| task.status === TaskStatus.deleted
						|| (task.ffmpeg !== newFFmpeg && this.taskRunTokens.get(id) !== runToken)
					) {
						if (this.taskRunTokens.get(id) === runToken) {
							this.reservedOutputPaths.delete(id);
						}
						return;
					}
					if (this.taskRunTokens.get(id) === runToken) {
						this.taskRunTokens.delete(id);
					}
					task.ffmpeg = null;
					if (errorCode) {
						const combinedMsgText = newFFmpeg.messages.map((m) => `${m.message}\n${m.translatedMessage || ''}`).join('\n');
						const isStopping = task.status === TaskStatus.stopping;
						const hasRemuxBlocker = REMUX_NON_MUX_BLOCKERS.some((pattern) => pattern.test(combinedMsgText));
						if (
							!isStopping &&
							!task.after.extra?.komorebiAmvSilentAudioFallback &&
							/AMV files only support 2 streams/i.test(combinedMsgText)
						) {
							this.setCmdText(id, '\nSource video has no audio track for AMV; retrying with silent mono audio.\n');
							task.after.extra = { ...(task.after.extra || {}), komorebiAmvSilentAudioFallback: true };
							this.scheduleFallbackRetry(id, task);
							return;
						}
						if (
							task.after.extra?.komorebiRemuxFallback &&
							!task.after.extra?.komorebiFallbackTried &&
							!isStopping &&
							!hasRemuxBlocker
						) {
							this.setCmdText(id, '\nDirect stream copy failed; retrying with high-fidelity transcode.\n');
							this.setNotification(id, `任务「${task.taskName}」转封装失败，正在自动切换为高保真转码重试。`, NotificationLevel.warning);
							task.after = buildKomorebiRemuxFallbackParams(task.after);
							this.scheduleFallbackRetry(id, task);
							return;
						}
						// 阶段 0：AMD AMF 在 QVBR 模式下明确报编码器初始化失败（如 Adrenalin 驱动回归）-> 优先保留同卡与零拷贝，先切 CQP
						const usedAmfRc = getKomorebiArgsRateControlMode(task.paraArray || []);
						if (
							task.after.extra?.komorebiCpuFallback &&
							usedVideoEncoder?.endsWith('_amf') &&
							usedAmfRc === 'qvbr' &&
							task.after.extra?.komorebiAmfRateControlFallback !== 'cqp' &&
							task.after.extra?.komorebiAmfRateControlFallback !== 'vbr' &&
							!isStopping &&
							isKomorebiAmfInitializationMessage(combinedMsgText)
						) {
							this.amfFallbackModeByEncoder.set(usedVideoEncoder, 'cqp');
							task.after.extra.komorebiAmfRateControlFallback = 'cqp';
							this.setCmdText(id, `\n${usedVideoEncoder} failed to initialize in QVBR mode; retrying on AMD GPU with CQP mode.\n`);
							this.setNotification(id, `任务「${task.taskName}」AMD 硬件编码（${usedVideoEncoder}）QVBR 模式初始化失败，正在自动切换同卡 CQP 模式重试。`, NotificationLevel.warning);
							this.scheduleFallbackRetry(id, task);
							return;
						}
						// 阶段 1：零拷贝硬解管线失败 -> 先降级为自动/软件解码 + 同一 GPU 编码器（不放弃 GPU）
						if (
							task.after.extra?.komorebiCpuFallback &&
							!task.after.extra?.komorebiHwDecodeFallbackTried &&
							isKomorebiHwDecodeFailureMessage(newFFmpeg.messages, task.paraArray || [], isStopping)
						) {
							this.setCmdText(id, `\nZero-copy hardware decode failed for ${usedVideoEncoder || 'GPU'}; retrying with standard decode + GPU encode.\n`);
							task.after.extra.komorebiHwDecodeFallbackTried = true;
							this.scheduleFallbackRetry(id, task);
							return;
						}
						// 阶段 2a：旧 N 卡（如 GTX 10 系）HEVC NVENC 不支持 B 帧 -> 去掉 -bf 继续用 NVENC
						if (
							task.after.extra?.komorebiCpuFallback &&
							usedVideoEncoder?.endsWith('_nvenc') &&
							!task.after.extra?.komorebiDisableNvencBFrames &&
							!isStopping &&
							isKomorebiNvencBFrameFailureMessage(combinedMsgText)
						) {
							this.setCmdText(id, `\n${usedVideoEncoder} rejected B-frame settings; retrying on GPU without B-frames.\n`);
							task.after.extra.komorebiDisableNvencBFrames = true;
							this.scheduleFallbackRetry(id, task);
							return;
						}
						// 阶段 2b：AMD AMF 码控级联回退（QVBR -> CQP -> 自适应 VBR），最大限度保住 AMD GPU 硬件编码
						if (
							task.after.extra?.komorebiCpuFallback &&
							usedVideoEncoder?.endsWith('_amf') &&
							isKomorebiAmfRateControlFailure(newFFmpeg.messages, task.paraArray || [], isStopping)
						) {
							if (
								usedAmfRc === 'qvbr' &&
								task.after.extra?.komorebiAmfRateControlFallback !== 'cqp' &&
								task.after.extra?.komorebiAmfRateControlFallback !== 'vbr'
							) {
								this.amfFallbackModeByEncoder.set(usedVideoEncoder, 'cqp');
								task.after.extra.komorebiAmfRateControlFallback = 'cqp';
								this.setCmdText(id, `\n${usedVideoEncoder} failed in QVBR mode; retrying on AMD GPU with CQP mode.\n`);
								this.setNotification(id, `任务「${task.taskName}」AMD 硬件编码（${usedVideoEncoder}）QVBR 模式初始化失败，正在自动切换同卡 CQP 模式重试。`, NotificationLevel.warning);
								this.scheduleFallbackRetry(id, task);
								return;
							}
							if (
								usedAmfRc === 'cqp' &&
								task.after.extra?.komorebiAmfRateControlFallback !== 'vbr' &&
								task.after.extra?.komorebiPreset?.rateControlMode !== 'cqp'
							) {
								this.amfFallbackModeByEncoder.set(usedVideoEncoder, 'vbr');
								task.after.extra.komorebiAmfRateControlFallback = 'vbr';
								this.setCmdText(id, `\n${usedVideoEncoder} failed in CQP mode; retrying on AMD GPU with adaptive VBR mode.\n`);
								this.setNotification(id, `任务「${task.taskName}」AMD 硬件编码（${usedVideoEncoder}）CQP 模式初始化失败，正在自动切换同卡 VBR 模式重试。`, NotificationLevel.warning);
								this.scheduleFallbackRetry(id, task);
								return;
							}
						}
						// 阶段 3：当前硬件编码器确实初始化失败 -> auto 模式下优先尝试下一个 GPU 厂商，无可用 GPU 再回退 CPU
						const currentVcodec = task.after.outputs?.[0]?.video?.vcodec;
						const targetCodec = this.getKomorebiTaskTargetCodec(task);
						const cpuFallbackCodec = targetCodec === 'av1' || currentVcodec?.includes('av1')
							? 'libsvtav1'
							: targetCodec === 'hevc' || currentVcodec?.includes('265') || currentVcodec?.includes('hevc')
								? 'libx265'
								: targetCodec === 'h264' || currentVcodec?.includes('264')
									? 'libx264'
									: undefined;
						if (
							task.after.extra?.komorebiCpuFallback &&
							!task.after.extra?.komorebiCpuFallbackTried &&
							cpuFallbackCodec &&
							shouldKomorebiCpuFallback(newFFmpeg.messages, task.paraArray || [], isStopping)
						) {
							const failedEncoder = usedVideoEncoder || currentVcodec || 'hardware';
							const excluded: string[] = Array.isArray(task.after.extra.komorebiExcludedEncoders)
								? [...task.after.extra.komorebiExcludedEncoders]
								: [];
							if (usedVideoEncoder && !excluded.includes(usedVideoEncoder)) {
								excluded.push(usedVideoEncoder);
							}
							task.after.extra.komorebiExcludedEncoders = excluded;
							const requestedVendor = task.after.extra?.komorebiPreset?.hardwareEncoder || 'auto';
							const nextCandidate = targetCodec
								? resolveKomorebiVideoEncoder(targetCodec, this.getAvailableEncoderNames(), false, requestedVendor, excluded)
								: cpuFallbackCodec;
							if (isKomorebiHardwareEncoderName(nextCandidate) && nextCandidate !== usedVideoEncoder) {
								this.setCmdText(id, `\nHardware encoder ${failedEncoder} failed; retrying with ${nextCandidate}.\n`);
								this.setNotification(id, `任务「${task.taskName}」硬件编码器 ${failedEncoder} 不可用，正在切换为 ${nextCandidate} 重试。`, NotificationLevel.warning);
								delete task.after.extra.komorebiHwDecodeFallbackTried;
								this.scheduleFallbackRetry(id, task);
								return;
							}
							this.setCmdText(id, `\nHardware encoder ${failedEncoder} failed; retrying with ${cpuFallbackCodec}.\n`);
							this.setNotification(id, `任务「${task.taskName}」硬件编码（${failedEncoder}）失败，正在切换 CPU 编码（${cpuFallbackCodec}）重试。`, NotificationLevel.warning);
							if (task.after.outputs?.[0]?.video) {
								task.after.outputs[0].video.vcodec = cpuFallbackCodec;
							}
							task.after.extra.komorebiCpuFallbackTried = true;
							this.scheduleFallbackRetry(id, task);
							return;
						}
						const errorMessages = newFFmpeg.messages.filter((message) => message.type === 'error').map((message) =>
							`\n${message.sender ? `【${message.sender}】` : ''}${message.translatedMessage ?? message.message}`
						);
						if (runningResult === 'failed') {
							log.error(`[任务 ${id}] 出错：${task.taskName}。`);
							this.setNotification(
								id,
								'任务「' + task.taskName + '」转码失败。' + errorMessages,
								NotificationLevel.error,
							);
						} else if (task.status == TaskStatus.stopping) {
							this.setNotification(id, '任务「' + task.taskName + '」已强制结束。', NotificationLevel.warning);
						} else {
							log.error(`[任务 ${id}] 异常终止：${task.taskName}。`);
							this.setNotification(id, '任务「' + task.taskName + '」异常终止。' + errorMessages, NotificationLevel.error);
						}
						const wasStopping = task.status === TaskStatus.stopping;
						this.cleanupTwoPassState(task);
						this.reservedOutputPaths.delete(id);
						task.status = TaskStatus.error;
						if (!wasStopping) {
							webhookManager.triggerTaskEvent('task.error', id, { taskId: id, task: task as any, error: errorMessages.join('\n') });
						}
					} else {
						if (task.status !== TaskStatus.stopping && task.after.extra?.komorebiTwoPassStage === 1) {
							log.info(`[任务 ${id}] 2-Pass 第 1 遍分析完成，准备启动第 2 遍编码。`);
							task.after.extra.komorebiTwoPassStage = 2;
							this.scheduleFallbackRetry(id, task);
							return;
						}
						this.cleanupTwoPassState(task);
						this.reservedOutputPaths.delete(id);
						if (task.status !== TaskStatus.stopping) {
							log.info(`[任务 ${id}] 完成：${task.taskName}。`);
							const hasTimeError: string[] = [];
							for (let i = 0; i < (task.remoteTask ? 0 : task.after.outputs.length); i++) {
								const output = task.after.outputs[i];
								const mux = output.mux;
								const outputFilePath = task.outputFiles[i];
								if (mux.keepFileTime) {
									try {
										const { accessTime, createTime, modifyTime, ok } = getOutputFileTime(task, i);
										if (ok) {
											log.info(`[任务 ${id}] 将按照首个输入文件的时间修改任务时间。新创建时间 ${new Date(createTime).toISOString()}；新修改时间 ${new Date(modifyTime).toISOString()}；新访问时间 ${new Date(accessTime).toISOString()}。`);
											await utimes(outputFilePath, { btime: createTime, mtime: modifyTime, atime: accessTime });
										} else {
											hasTimeError.push(i + 1 + '');
										}
									} catch {
										hasTimeError.push(i + 1 + '');
									}
								}
							}
							task.status = TaskStatus.finished;
							this.appendFinalProgressStatus(id, task);
							task.progressLog.elapsed += Math.max(0, new Date().getTime() / 1000 - task.progressLog.lastStarted);
							if (hasTimeError.length) {
								this.setNotification(id, `任务「${task.taskName}」已转码完成，但修改第 ${hasTimeError.join(' ')} 个文件时间失败。`, NotificationLevel.warning);
							} else {
								this.setNotification(id, `任务「${task.taskName}」已转码完成`, NotificationLevel.ok);
							}

							webhookManager.triggerTaskEvent('task.completed', id, { taskId: id, task: task as any });

							if (this.deleteFinishedTasks) {
								setTimeout(() => {
									void this.taskDelete(id);
								}, 0);
							}
						} else {
							this.setNotification(id, '任务「' + task.taskName + '」已正常中止。', NotificationLevel.warning);
						}
					}
					if ([TaskStatus.finished, TaskStatus.error, TaskStatus.deleted].includes(task.status)) {
						this.progressOutputSizeProbe.delete(id);
						this.lastProgressWebhookAt.delete(id);
					}
					this.emitTaskUpdate(id, task);
					this.queueAssign();
					this.storeUnfinishedTask();
				} catch (err) {
					log.error(`[任务 ${id}] 处理 FFmpeg 结束回调异常`, err);
				}
			});
			newFFmpeg.on('status', (status: FFmpegProgress) => {
				try {
					this.appendProgressStatus(id, task, status);
				} catch (error) {
					log.warn(`[任务 ${id}] 处理转码进度失败：${error}`);
				}
			});
			newFFmpeg.on('data', ({ content }) => {
				this.setCmdText(id, content);
			});
			newFFmpeg.on('warning', (warning) => {
				this.setNotification(id, task.taskName + '：' + warning.content, NotificationLevel.warning);
			});
			for (const parameter of ['time', 'frame', 'size']) {
				const _parameter = parameter as 'time' | 'frame' | 'size';
				task.progressLog[_parameter].push([new Date().getTime() / 1000 - task.progressLog.lastStarted, 0]);
			}
			task.ffmpeg = newFFmpeg;
			this.emitTaskUpdate(id, task);

			webhookManager.triggerTaskEvent('task.started', id, { taskId: id, task: this.tasklist[id] as any });

			if (this.workingStatus === WorkingStatus.idle) {
				this.workingStatus = WorkingStatus.running;
				this.emit('workingStatusUpdate', { value: 'start' });
				webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
			}
			this.storeUnfinishedTask();
		} finally {
			if (!handedOffToNcm) {
				this.startingTaskIds.delete(id);
			}
		}
	}

	/**
	 * 将单个任务进入排队状态（不会启动调度系统改变当前的执行/暂停状态）
	 * 【idle / paused】 => 【idle_queued / paused_queued】 => 【running】
	 * @param id 
	 */
	private async collectAllAudioFilesInDir(dirPath: string, audioExts: Set<string>, out: string[]): Promise<void> {
		try {
			const entries = await fsPromise.readdir(dirPath, { withFileTypes: true });
			for (const entry of entries) {
				const fullPath = path.join(dirPath, entry.name);
				if (entry.isDirectory()) {
					await this.collectAllAudioFilesInDir(fullPath, audioExts, out);
				} else if (entry.isFile()) {
					const ext = path.extname(entry.name).toLowerCase();
					if (audioExts.has(ext)) {
						out.push(fullPath);
					}
				}
			}
		} catch {}
	}

	private async collectNcmSourceFiles(params: NcmTaskParams): Promise<string[]> {
		const results: string[] = [];
		const walkDir = async (dirPath: string, recursive: boolean) => {
			try {
				const entries = await fsPromise.readdir(dirPath, { withFileTypes: true });
				for (const entry of entries) {
					const fullPath = path.join(dirPath, entry.name);
					if (entry.isDirectory()) {
						if (recursive) await walkDir(fullPath, true);
					} else if (entry.isFile() && entry.name.toLowerCase().endsWith('.ncm')) {
						results.push(fullPath);
					}
				}
			} catch {}
		};
		for (const input of params.inputs || []) {
			if (!input) continue;
			try {
				const stat = await fsPromise.stat(input);
				if (stat.isDirectory()) {
					await walkDir(input, !!params.recursive);
				} else if (stat.isFile() && input.toLowerCase().endsWith('.ncm')) {
					results.push(input);
				}
			} catch {}
		}
		return [...new Set(results)];
	}

	private async moveFileSafe(srcPath: string, destPath: string): Promise<void> {
		await fsPromise.mkdir(path.dirname(destPath), { recursive: true });
		try {
			await fsPromise.rename(srcPath, destPath);
		} catch (err: any) {
			if (err?.code === 'EXDEV') {
				await fsPromise.copyFile(srcPath, destPath);
				await fsPromise.rm(srcPath, { force: true }).catch(() => {});
				return;
			}
			throw err;
		}
	}

	public async claimUniqueOutputPath(desiredPath: string): Promise<string> {
		await fsPromise.mkdir(path.dirname(desiredPath), { recursive: true });
		const parsed = path.parse(desiredPath);
		for (let index = 1; index <= 10000; index++) {
			const candidate = index === 1
				? path.join(parsed.dir, `${parsed.name}${parsed.ext}`)
				: path.join(parsed.dir, `${parsed.name}_${index}${parsed.ext}`);
			const normKey = this.normalizeComparePath(candidate);
			if (this.reservedNcmOutputs.has(normKey)) {
				continue;
			}
			this.reservedNcmOutputs.add(normKey);
			try {
				const handle = await fsPromise.open(candidate, 'wx');
				await handle.close();
				return candidate;
			} catch (err: any) {
				this.reservedNcmOutputs.delete(normKey);
				if (err?.code === 'EEXIST') {
					continue;
				}
				throw err;
			}
		}
		throw new Error(`Unable to claim unique output path for ${desiredPath}`);
	}

	public async commitStagedFileToClaimedTarget(srcPath: string, claimedDest: string): Promise<void> {
		const normKey = this.normalizeComparePath(claimedDest);
		const siblingTmp = path.join(
			path.dirname(claimedDest),
			`.komorebi_tmp_${process.pid}_${crypto.randomUUID()}${path.extname(claimedDest) || '.tmp'}`,
		);
		let copied = false;
		try {
			try {
				await fsPromise.rename(srcPath, siblingTmp);
			} catch (err: any) {
				if (err?.code === 'EXDEV') {
					await fsPromise.copyFile(srcPath, siblingTmp);
					copied = true;
				} else {
					throw err;
				}
			}
			await fsPromise.rename(siblingTmp, claimedDest);
			if (copied) {
				await fsPromise.rm(srcPath, { force: true }).catch(() => {});
			}
		} catch (err) {
			await fsPromise.rm(siblingTmp, { force: true }).catch(() => {});
			await fsPromise.rm(claimedDest, { force: true }).catch(() => {});
			throw err;
		} finally {
			this.reservedNcmOutputs.delete(normKey);
		}
	}

	private async getTotalFileSizeKb(files: string[]): Promise<number> {
		let total = 0;
		for (const file of files) {
			try {
				const stat = await fsPromise.stat(file);
				total += stat.size;
			} catch {}
		}
		return total / 1000;
	}

	private getUniqueOutputPath(targetPath: string, sourcePath?: string): string {
		if (sourcePath && path.resolve(targetPath).toLowerCase() === path.resolve(sourcePath).toLowerCase()) {
			return sourcePath;
		}
		const parsed = path.parse(targetPath);
		let candidate = targetPath;
		let index = 2;
		while (fs.existsSync(candidate)) {
			candidate = path.join(parsed.dir, `${parsed.name}_${index}${parsed.ext}`);
			index++;
		}
		return candidate;
	}

	private sanitizeWinFileName(rawName: string): string {
		const cleaned = String(rawName || '')
			.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
			.replace(/[. ]+$/g, '');
		const parsed = path.parse(cleaned);
		const safeStem = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(parsed.name)
			? `${parsed.name}_`
			: parsed.name;
		return `${safeStem || 'output'}${parsed.ext}`;
	}

	private buildNcmCustomOutputPath(inputFile: string, params: NcmTaskParams, targetExt: string, fallbackSuffix = 'komorebi', targetDir?: string, sourceStemOverride?: string): string {
		const template = (params.outputNameTemplate || '').trim()
			.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
			.replace(/[. ]+$/g, '');
		const ext = targetExt.replace(/^\./, '');
		const destDir = targetDir || path.dirname(inputFile);
		const inputBase = sourceStemOverride || path.basename(inputFile, path.extname(inputFile));
		if (!template) {
			const name = fallbackSuffix ? `${inputBase}_${fallbackSuffix}.${ext}` : `${inputBase}.${ext}`;
			return path.join(destDir, this.sanitizeWinFileName(name));
		}
		const fileName = (template.includes('[fileext]') ? template : `${template}.[fileext]`)
			.replace(/\[filename\]/g, () => inputBase)
			.replace(/\[fileext\]/g, () => ext);
		return path.join(destDir, this.sanitizeWinFileName(fileName));
	}

	private buildNcmPostProcessArgs(inputFile: string, params: NcmTaskParams): string[] | undefined {
		const sourceExt = path.extname(inputFile).slice(1).toLowerCase();
		const requestedFormat = params.targetFormat || 'auto';
		const qualityMode = params.qualityMode || 'copy';
		const targetFormat = requestedFormat === 'auto'
			? (qualityMode === 'copy' ? sourceExt : 'mp3')
			: requestedFormat;
		if (qualityMode === 'copy' && (requestedFormat === 'auto' || targetFormat === sourceExt)) {
			return undefined;
		}
		// Never apply outputNameTemplate inside staging; use simple internal name and apply template ONCE on final move
		const outputFile = this.getUniqueOutputPath(
			path.join(path.dirname(inputFile), `${path.basename(inputFile, path.extname(inputFile))}_post.${targetFormat}`),
		);
		const args = ['-hide_banner', '-i', inputFile, '-vn', '-map_metadata', '0'];
		const bitrate = qualityMode === 'small' ? '128k' : qualityMode === 'standard' ? '192k' : '320k';
		if (targetFormat === 'flac') {
			args.push('-c:a', 'flac', '-compression_level', qualityMode === 'small' ? '12' : '8');
		} else if (targetFormat === 'wav') {
			args.push('-c:a', 'pcm_s16le');
		} else if (targetFormat === 'aac' || targetFormat === 'm4a') {
			args.push('-c:a', 'aac', '-b:a', bitrate);
		} else if (targetFormat === 'ogg') {
			args.push('-c:a', 'libvorbis', '-b:a', bitrate);
		} else if (targetFormat === 'opus') {
			args.push('-c:a', 'libopus', '-b:a', bitrate, '-vbr', 'on');
		} else if (targetFormat === 'wma') {
			args.push('-c:a', 'wmav2', '-b:a', bitrate, '-ac', '2', '-ar', '48000');
		} else if (targetFormat === 'ac3') {
			args.push('-c:a', 'ac3', '-b:a', bitrate);
		} else if (targetFormat === 'mp2') {
			args.push('-c:a', 'mp2', '-b:a', bitrate);
		} else {
			args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
		}
		args.push(outputFile, '-y');
		return args;
	}

	private async waitWhileTaskPaused(id: number, task: ServiceTask, runToken?: number): Promise<boolean> {
		while (
			this.tasklist[id] === task
			&& (runToken === undefined || this.activeNcmRunTokens.get(id) === runToken)
			&& (task.status === TaskStatus.paused || task.status === TaskStatus.paused_queued)
		) {
			await new Promise((resolve) => setTimeout(resolve, 150));
		}
		return this.tasklist[id] === task
			&& (runToken === undefined || this.activeNcmRunTokens.get(id) === runToken)
			&& task.status === TaskStatus.running;
	}

	private async runNcmPostProcessSingle(id: number, task: ServiceTask, stagedFile: string, runToken: number): Promise<{ ok: boolean; cancelled: boolean; outputFile?: string }> {
		if (!task.ncm) {
			return { ok: true, cancelled: false, outputFile: stagedFile };
		}
		if (!(await this.waitWhileTaskPaused(id, task, runToken))) {
			return { ok: false, cancelled: true };
		}
		const args = this.buildNcmPostProcessArgs(stagedFile, task.ncm);
		if (!args) {
			return { ok: true, cancelled: false, outputFile: stagedFile };
		}
		const outputFile = args[args.length - 2];
		this.setCmdText(id, `\nNCM post-process: ${this.ffmpegPath} ${args.join(' ')}\n`);
		task.paraArray = [...task.paraArray, '&&', this.ffmpegPath, ...args];
		const result = await new Promise<{ errorCode: number; runningResult?: 'success' | 'failed' }>((resolve) => {
			const ffmpeg = new FFmpeg(this.ffmpegPath, 0, args);
			task.ffmpeg = ffmpeg;
			ffmpeg.on('data', ({ content }) => this.setCmdText(id, content));
			ffmpeg.on('status', (status: FFmpegProgress) => {
				try {
					this.appendProgressStatus(id, task, status);
				} catch (error) {
					log.warn(`[任务 ${id}] 处理 NCM 后处理进度失败：${error}`);
				}
			});
			ffmpeg.on('closed', (errorCode, runningResult) => resolve({ errorCode, runningResult }));
		});
		task.ffmpeg = null;
		if (!(await this.waitWhileTaskPaused(id, task, runToken))) {
			await fsPromise.rm(outputFile, { force: true }).catch(() => {});
			return { ok: false, cancelled: true };
		}
		if (result.errorCode || result.runningResult === 'failed') {
			await fsPromise.rm(outputFile, { force: true }).catch(() => {});
			return { ok: false, cancelled: false };
		}
		if (path.resolve(outputFile).toLowerCase() !== path.resolve(stagedFile).toLowerCase()) {
			await fsPromise.rm(stagedFile, { force: true }).catch(() => {});
		}
		return { ok: true, cancelled: false, outputFile };
	}

	private async startNcmTask(id: number, task: ServiceTask): Promise<void> {
		if (!task.ncm) {
			task.status = TaskStatus.error;
			task.errorInfo.push('NCM task parameters are missing.');
			this.emitTaskUpdate(id, task);
			this.queueAssign();
			return;
		}
		const runToken = ++this.ncmRunSeq;
		this.activeNcmRunTokens.set(id, runToken);
		const ncmParams = task.ncm;
		const stagingDir = path.join(os.tmpdir(), 'KomorebiNcmStage', `task-${id}-${crypto.randomUUID()}`);
		try {
			try {
				await fsPromise.mkdir(stagingDir, { recursive: true });
			} catch (err) {
				task.status = TaskStatus.error;
				task.errorInfo.push(`Failed to create NCM staging dir: ${err}`);
				this.setNotification(id, `任务「${task.taskName}」创建临时目录失败。`, NotificationLevel.error);
				this.emitTaskUpdate(id, task);
				this.queueAssign();
				return;
			}
			const sourceNcmFiles = await this.collectNcmSourceFiles(ncmParams);
			if (this.tasklist[id] !== task || this.activeNcmRunTokens.get(id) !== runToken || task.status !== TaskStatus.running) {
				return;
			}
			if (!sourceNcmFiles.length) {
				task.status = TaskStatus.error;
				task.errorInfo.push('No valid NCM inputs provided.');
				this.setNotification(id, `任务「${task.taskName}」未找到可转换的 .ncm 文件。`, NotificationLevel.error);
				this.emitTaskUpdate(id, task);
				this.queueAssign();
				return;
			}

			task.progressLog.time.push([0, 0]);
			task.progressLog.frame.push([0, 0]);
			task.progressLog.size.push([0, 0]);
			this.emitTaskUpdate(id, task);
			webhookManager.triggerTaskEvent('task.started', id, { taskId: id, task: this.tasklist[id] as any });
			if (this.workingStatus === WorkingStatus.idle) {
				this.workingStatus = WorkingStatus.running;
				this.emit('workingStatusUpdate', { value: 'start' });
				webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
			}
			this.storeUnfinishedTask();

			const audioExts = new Set(['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.wma', '.ac3', '.mp2']);
			const customOutDir = ncmParams.outputDir?.trim();
			const dirInputs = (ncmParams.inputs || []).filter((inp) => inp && !inp.toLowerCase().endsWith('.ncm'));
			const movedOutputs: string[] = [];
			const succeededSourceFiles = new Set<string>();
			const failedErrors: string[] = [];
			let cancelled = false;

			for (let idx = 0; idx < sourceNcmFiles.length; idx++) {
				const srcNcm = sourceNcmFiles[idx];
				if (!(await this.waitWhileTaskPaused(id, task, runToken))) {
					cancelled = true;
					break;
				}
				const itemStageDir = path.join(stagingDir, `item-${idx}`);
				await fsPromise.mkdir(itemStageDir, { recursive: true });
				const itemArgs = [srcNcm, '-o', itemStageDir];
				task.paraArray = [this.ncmdumpPath || 'ncmdump', ...itemArgs];
				const dumpResult = await new Promise<{ errorCode: number; runningResult?: 'success' | 'failed'; messages: Array<{ type: string; message: string }> }>((resolve) => {
					const ncmdump = new NcmDump(this.ncmdumpPath || 'ncmdump', itemArgs);
					task.ffmpeg = ncmdump;
					// 首个子进程挂上后即可释放 startingTaskIds，允许暂停/恢复控制生效
					this.startingTaskIds.delete(id);
					ncmdump.on('data', ({ content }) => this.setCmdText(id, content));
					ncmdump.on('closed', (errorCode, runningResult) => resolve({ errorCode, runningResult, messages: ncmdump.messages }));
				});
				task.ffmpeg = null;

				if (!(await this.waitWhileTaskPaused(id, task, runToken))) {
					cancelled = true;
					break;
				}
				if (dumpResult.errorCode || dumpResult.runningResult === 'failed') {
					const errText = dumpResult.messages.filter((m) => m.type === 'error').map((m) => m.message).join('\n');
					failedErrors.push(`${path.basename(srcNcm)}: ${errText || `ncmdump exit ${dumpResult.errorCode}`}`);
					continue;
				}
				const itemFiles: string[] = [];
				await this.collectAllAudioFilesInDir(itemStageDir, audioExts, itemFiles);
				const dumpedFile = itemFiles[0];
				if (!dumpedFile) {
					failedErrors.push(`${path.basename(srcNcm)}: ncmdump produced no audio file`);
					continue;
				}
				const postRes = await this.runNcmPostProcessSingle(id, task, dumpedFile, runToken);
				task.ffmpeg = null;
				if (postRes.cancelled) {
					cancelled = true;
					break;
				}
				if (!postRes.ok || !postRes.outputFile) {
					failedErrors.push(`${path.basename(srcNcm)}: post-process failed`);
					continue;
				}
				const stat = await fsPromise.stat(postRes.outputFile).catch(() => null);
				if (!stat || !stat.isFile() || stat.size <= 0) {
					failedErrors.push(`${path.basename(srcNcm)}: empty output`);
					continue;
				}
				// 确定目标目录：若配置了自定义输出目录且来源属于递归子目录，则保留相对子目录结构
				let finalDir = customOutDir || path.dirname(srcNcm);
				if (customOutDir) {
					const matchedRoot = dirInputs.find((rootDir) => {
						const rel = path.relative(rootDir, path.dirname(srcNcm));
						return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
					});
					if (matchedRoot) {
						const relSub = path.relative(matchedRoot, path.dirname(srcNcm));
						if (relSub && relSub !== '.') {
							finalDir = path.join(customOutDir, relSub);
						}
					}
				}
				const sourceStem = path.basename(srcNcm, path.extname(srcNcm));
				const desiredPath = this.buildNcmCustomOutputPath(
					postRes.outputFile,
					ncmParams,
					path.extname(postRes.outputFile),
					'',
					finalDir,
					sourceStem,
				);
				if (
					this.tasklist[id] !== task
					|| this.activeNcmRunTokens.get(id) !== runToken
					|| task.status !== TaskStatus.running
				) {
					cancelled = true;
					break;
				}
				try {
					// 原子独占占位 + 同盘临时文件替换，彻底杜绝并发 NCM 任务同名覆盖成品
					const claimedPath = await this.claimUniqueOutputPath(desiredPath);
					await this.commitStagedFileToClaimedTarget(postRes.outputFile, claimedPath);
					const movedStat = await fsPromise.stat(claimedPath).catch(() => null);
					if (movedStat && movedStat.isFile() && movedStat.size > 0) {
						movedOutputs.push(claimedPath);
						succeededSourceFiles.add(srcNcm);
					} else {
						await fsPromise.rm(claimedPath, { force: true }).catch(() => {});
						failedErrors.push(`${path.basename(srcNcm)}: final move verification failed`);
					}
				} catch (moveErr) {
					failedErrors.push(`${path.basename(srcNcm)}: ${moveErr instanceof Error ? moveErr.message : String(moveErr)}`);
				}
			}

			const finalTaskStatus = task.status as TaskStatus;
			if (this.tasklist[id] !== task || this.activeNcmRunTokens.get(id) !== runToken || finalTaskStatus === TaskStatus.deleted) {
				return;
			}
			task.ffmpeg = null;
			if (cancelled || finalTaskStatus !== TaskStatus.running) {
				this.setNotification(id, `任务「${task.taskName}」已中止。`, NotificationLevel.warning);
			} else if (!movedOutputs.length) {
				task.status = TaskStatus.error;
				task.errorInfo.push(failedErrors.join('\n') || 'NCM conversion produced empty outputs.');
				this.setNotification(id, `任务「${task.taskName}」NCM 转换失败，源 NCM 文件已保留。`, NotificationLevel.error);
				webhookManager.triggerTaskEvent('task.error', id, { taskId: id, task: task as any, error: failedErrors.join('\n') || 'NCM conversion failed' });
			} else {
				// 严格 1:1 绑定：仅删除已确认对应成品独占落盘且体积 > 0 的源 NCM 文件
				if (ncmParams.deleteSource) {
					for (const srcNcm of succeededSourceFiles) {
						await fsPromise.rm(srcNcm, { force: true }).catch((err) => {
							log.warn(`[任务 ${id}] 删除源 NCM 文件失败：${srcNcm}`, err);
						});
					}
				}
				const finalElapsed = Math.max(0.001, task.progressLog.elapsed + Math.max(0, new Date().getTime() / 1000 - task.progressLog.lastStarted));
				const finalSize = await this.getTotalFileSizeKb(movedOutputs);
				const finalStatus = {
					frame: 0,
					fps: 0,
					q: 0,
					size: finalSize,
					time: finalElapsed,
					bitrate: finalSize > 0 ? finalSize * 8 / finalElapsed : 0,
					speed: 1,
				};
				task.progressLog.time.push([finalElapsed, finalElapsed]);
				task.progressLog.frame.push([finalElapsed, 0]);
				task.progressLog.size.push([finalElapsed, finalSize]);
				this.emit('progressUpdate', {
					taskId: id,
					time: finalElapsed,
					status: finalStatus,
				});
				task.outputFiles = movedOutputs;
				task.progressLog.elapsed = finalElapsed;
				const missingSourceCount = sourceNcmFiles.length - succeededSourceFiles.size;
				if (missingSourceCount > 0) {
					task.status = TaskStatus.error;
					task.errorInfo.push(`NCM 部分转换失败：${movedOutputs.length} 份成功，${missingSourceCount} 份失败（失败项源文件已保留）。${failedErrors.length ? '\n' + failedErrors.join('\n') : ''}`);
					this.setNotification(id, `任务「${task.taskName}」部分成功（${movedOutputs.length}/${sourceNcmFiles.length}），失败项源 NCM 文件已保留。`, NotificationLevel.warning);
					webhookManager.triggerTaskEvent('task.error', id, { taskId: id, task: task as any, error: `Partial NCM failure (${missingSourceCount} failed)` });
				} else {
					task.status = TaskStatus.finished;
					this.setNotification(id, `任务「${task.taskName}」NCM 转换完成`, NotificationLevel.ok);
					webhookManager.triggerTaskEvent('task.completed', id, { taskId: id, task: task as any });
					if (this.deleteFinishedTasks) {
						setTimeout(() => {
							void this.taskDelete(id);
						}, 0);
					}
				}
			}
			this.emitTaskUpdate(id, task);
			this.queueAssign();
			this.storeUnfinishedTask();
		} catch (err) {
			log.error(`[任务 ${id}] 处理 NCM 任务异常`, err);
			const errTaskStatus = task.status as TaskStatus;
			if (this.tasklist[id] === task && this.activeNcmRunTokens.get(id) === runToken && errTaskStatus !== TaskStatus.deleted) {
				task.ffmpeg = null;
				task.status = TaskStatus.error;
				const errMsg = err instanceof Error ? err.message : String(err);
				task.errorInfo.push(`NCM 后处理或落盘失败：${errMsg}`);
				this.setNotification(id, `任务「${task.taskName}」NCM 落盘失败（源文件已保留）：${errMsg}`, NotificationLevel.error);
				webhookManager.triggerTaskEvent('task.error', id, { taskId: id, task: task as any, error: errMsg });
				this.emitTaskUpdate(id, task);
				this.queueAssign();
				this.storeUnfinishedTask();
			}
		} finally {
			if (this.activeNcmRunTokens.get(id) === runToken) {
				this.activeNcmRunTokens.delete(id);
			}
			await fsPromise.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
		}
	}
	public async taskReady(id: number): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			log.error(`[任务 ${id}] 准备启动：任务不存在！`);
			return;
		}
		if (!([TaskStatus.idle, TaskStatus.paused].includes(task.status))) {
			log.error(`[任务 ${id}] 准备启动：任务当前状态为 ${task.status}，操作不合法但允许执行！`);
		} else {
			log.info(`[任务 ${id}] 准备启动。`);
		}
		if (task.status === TaskStatus.idle) {
			task.status = TaskStatus.idle_queued;
		} else if (task.status === TaskStatus.paused) {
			task.status = TaskStatus.paused_queued;
		}
		this.emitTaskUpdate(id, task);
	}

	/**
	 * 暂停单个任务
	 * 【running / paused_queued】 => 【paused】
	 * @param id 任务 id
	 * @emits taskUpdate
	 */
	public async taskPause(id: number): Promise<void> {
		this.cancelFallbackRetry(id);
		const task = this.tasklist[id];
		if (!task) {
			log.error(`[任务 ${id}] 暂停：任务不存在！`);
			return;
		}
		if (!task.ffmpeg) {
			if (task.kind === 'ncm' && this.activeNcmRunTokens.has(id) && [TaskStatus.running, TaskStatus.paused_queued].includes(task.status)) {
				const prevStatus = task.status;
				const now = new Date().getTime() / 1000;
				task.status = TaskStatus.paused;
				task.progressLog.lastPaused = now;
				if (prevStatus === TaskStatus.running) {
					task.progressLog.elapsed += Math.max(0, task.progressLog.lastPaused - task.progressLog.lastStarted);
				}
				this.emitTaskUpdate(id, task);
				webhookManager.triggerTaskEvent('task.paused', id, { taskId: id, task: task as any });
				this.queueAssign();
				return;
			}
			if (this.startingTaskIds.has(id) || task.status === TaskStatus.running) {
				this.taskRunTokens.delete(id);
				task.status = TaskStatus.idle;
				this.emitTaskUpdate(id, task);
				this.queueAssign();
				return;
			}
			log.error(`[任务 ${id}] 暂停：操作不合法！`);
			return;
		}
		const prevStatus = task.status;
		if (!([TaskStatus.running, TaskStatus.paused_queued].includes(prevStatus))) {
			log.error(`[任务 ${id}] 暂停：任务当前状态为 ${prevStatus}，操作不合法但允许执行！`);
		} else {
			log.info(`[任务 ${id}] 暂停。`);
		}
		try {
			await task.ffmpeg!.pause();
		} catch (error) {
			log.warn(`[任务 ${id}] 暂停进程失败：${error}`);
			this.setNotification(id, `任务「${task.taskName}」暂停失败，进程可能已经结束。`, NotificationLevel.warning);
			this.emitTaskUpdate(id, task);
			return;
		}
		if (
			this.tasklist[id] !== task
			|| ![TaskStatus.running, TaskStatus.paused_queued].includes(task.status)
		) {
			this.queueAssign();
			return;
		}
		const now = new Date().getTime() / 1000;
		task.status = TaskStatus.paused;
		task.progressLog.lastPaused = now;
		if (prevStatus === TaskStatus.running) {
			task.progressLog.elapsed += Math.max(0, task.progressLog.lastPaused - task.progressLog.lastStarted);
		}
		this.emitTaskUpdate(id, task);

		webhookManager.triggerTaskEvent('task.paused', id, { taskId: id, task: task as any });

		this.queueAssign();
	}

	/**
	 * 继续执行单个任务
	 * 【paused / paused_queued】 => 【running】
	 * @param id 任务 id
	 * @emits taskUpdate
	 */
	public async taskResume(id: number): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			this.resumingTaskIds.delete(id);
			log.error(`[任务 ${id}] 继续：任务不存在！`);
			return;
		}
		if (!([TaskStatus.paused, TaskStatus.paused_queued].includes(task.status))) {
			log.error(`[任务 ${id}] 继续：任务当前状态为 ${task.status}，操作不合法但允许执行！`);
		} else {
			log.info(`[任务 ${id}] 继续。`);
		}
		if (!task.ffmpeg) {
			if (task.kind === 'ncm' && this.activeNcmRunTokens.has(id) && [TaskStatus.paused, TaskStatus.paused_queued].includes(task.status)) {
				this.resumingTaskIds.delete(id);
				task.status = TaskStatus.running;
				task.progressLog.lastStarted = new Date().getTime() / 1000;
				this.emitTaskUpdate(id, task);
				webhookManager.triggerTaskEvent('task.resumed', id, { taskId: id, task: task as any });
				if (this.workingStatus === WorkingStatus.idle) {
					this.workingStatus = WorkingStatus.running;
					this.emit('workingStatusUpdate', { value: 'start' });
					webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
				}
				return;
			}
			this.resumingTaskIds.delete(id);
			log.warn(`[任务 ${id}] 继续：任务进程不存在。`);
			this.setNotification(id, `任务「${task.taskName}」继续失败，进程可能已经结束。`, NotificationLevel.warning);
			task.status = TaskStatus.error;
			this.emitTaskUpdate(id, task);
			this.queueAssign();
			return;
		}
		if (this.trailLimit_checkIsMediaWorkingTimeExceeded(id, task)) {
			this.resumingTaskIds.delete(id);
			task.status = TaskStatus.paused;
			this.emitTaskUpdate(id, task);
			this.queueAssign();
			return;
		}

		const nowRealTime = new Date().getTime() / 1000;
		this.resumingTaskIds.add(id);
		try {
			await task.ffmpeg!.resume();
		} catch (error) {
			this.resumingTaskIds.delete(id);
			log.warn(`[任务 ${id}] 继续进程失败：${error}`);
			this.setNotification(id, `任务「${task.taskName}」继续失败，进程可能已经结束。`, NotificationLevel.warning);
			task.status = TaskStatus.paused;
			this.emitTaskUpdate(id, task);
			this.queueAssign();
			return;
		}
		this.resumingTaskIds.delete(id);
		if (this.tasklist[id] !== task || ![TaskStatus.paused, TaskStatus.paused_queued].includes(task.status)) {
			this.queueAssign();
			return;
		}
		task.status = TaskStatus.running;
		task.progressLog.lastStarted = nowRealTime;
		this.emitTaskUpdate(id, task);

		webhookManager.triggerTaskEvent('task.resumed', id, { taskId: id, task: task as any });

		if (this.workingStatus === WorkingStatus.idle) {
			this.workingStatus = WorkingStatus.running;
			this.emit('workingStatusUpdate', { value: 'start' });
			webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
		}
	}

	/**
	 * 重置任务（收尾/强行，根据状态决定）
	 * 【paused / paused_queued / stopping / finished / error】 => 【idle】
	 * @param id 任务 id
	 * @emits taskUpdate
	 */
	public taskReset(id: number): Promise<void> {
		return new Promise((resolve, reject) => {
			const task = this.tasklist[id];
			if (!task) {
				log.error(`[任务 ${id}] 重置：任务不存在！`);
				reject(new Error('任务不存在'));
				return;
			}
			clearKomorebiCpuFallbackState(task.after);
			clearKomorebiRemuxFallbackState(task.after);
			this.cleanupTwoPassState(task);
			this.reservedOutputPaths.delete(id);
			if (task.after.extra) {
				delete task.after.extra.komorebiAmvSilentAudioFallback;
			}
			this.cancelFallbackRetry(id);
			this.startingTaskIds.delete(id);
			this.taskRunTokens.delete(id);
			this.activeNcmRunTokens.delete(id);
			this.progressOutputSizeProbe.delete(id);
			let settled = false;
			const resetToIdle = () => {
				if (settled) return;
				settled = true;
				task.status = TaskStatus.idle;
				task.ffmpeg = null;
				this.emitTaskUpdate(id, task);
				resolve();
				this.queueAssign();
				this.storeUnfinishedTask();
			};
			if ([TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.running].includes(task.status)) {
				// 暂停状态下重置或运行状态下达到限制停止工作
				log.info(`[任务 ${id}] 重置——软停止。`);
				task.status = TaskStatus.stopping;
				if (task.ffmpeg) {
					task.ffmpeg.exit(resetToIdle);
				} else {
					resetToIdle();
				}
			} else if (task.status === TaskStatus.stopping) {
				// 正在停止状态下强制重置
				log.info(`[任务 ${id}] 重置——硬停止。`);
				task.status = TaskStatus.stopping;
				if (task.ffmpeg) {
					task.ffmpeg.forceKill(resetToIdle);
				} else {
					resetToIdle();
				}
			} else if ([TaskStatus.idle_queued, TaskStatus.finished, TaskStatus.error].includes(task.status)) {
				// 完成状态下或队列中仍未开始状态下重置
				log.info(`[任务 ${id}] 重置到初始状态。`);
				task.status = TaskStatus.idle;
				resolve();
				this.queueAssign();
			} else {
				log.error(`[任务 ${id}] 重置：任务当前状态为 ${task.status}，操作不合法！`);
				reject(new Error('操作不合法'));
			}
			this.emitTaskUpdate(id, task);
		});
	}

	private storeUnfinishedTask(): void {
		if (!this.preserveUnfinishedTasks) {
			return;
		}
		const tasks: Array<{ kind?: 'ffmpeg' | 'ncm'; remoteTask?: boolean; taskName: string; after?: OutputParams; ncm?: NcmTaskParams; }> = [];
		for (const [id, task] of Object.entries(this.tasklist)) {
			// 未开始或者已结束的任务不需要存储
			if ([TaskStatus.initializing, TaskStatus.idle, TaskStatus.finished, TaskStatus.error].includes(task.status) || id === '-1') {
				continue;
			}
			if (task.kind === 'ncm') {
				if (task.ncm) {
					tasks.push({
						kind: 'ncm',
						taskName: task.taskName,
						ncm: task.ncm,
					});
				}
				continue;
			}
			tasks.push({
				kind: 'ffmpeg',
				remoteTask: Boolean(task.remoteTask),
				taskName: task.taskName,
				after: task.after,
			});
		}
		clearTimeout((global as any).saveStatusTimer);
		(global as any).saveStatusTimer = setTimeout(() => {
			localConfig.set('lastStatus.tasks', tasks);
			log.info(`任务状态已保存。`, tasks);
		}, 700);
	}

	/**
	 * 分配队列任务，每当任务状态更新时都应调用此函数
	 * 如果当前 workingStatus 为 running，那么挑选处于【空闲_已排队】【已暂停_已排队】的任务进入【正在运行】状态，直到【正在运行】的数量达到最大
	 * 如果安排完成后【正在运行】的任务数量依然为 0，说明所有任务均已处理完毕，workingStatus 进入 idle 状态
	 * @returns 当前正在运行的任务数
	 */
	private isTaskHardwareEncoded(task: ServiceTask): boolean {
		if (!task || task.kind === 'ncm') return false;
		if (task.after?.extra?.komorebiCpuFallbackTried) return false;
		const active = task.after?.extra?.komorebiActiveEncoder;
		if (isKomorebiHardwareEncoderName(active)) return true;
		if (Array.isArray(task.paraArray) && task.paraArray.some((arg) => isKomorebiHardwareEncoderName(arg))) {
			return true;
		}
		if (task.after?.extra?.komorebiWorkflow === 'video-compress' && task.after.extra.komorebiPreset) {
			const preset = task.after.extra.komorebiPreset as KomorebiVideoPreset;
			if (preset.hardwareEncoder !== 'cpu') {
				const excluded = Array.isArray(task.after.extra.komorebiExcludedEncoders) ? task.after.extra.komorebiExcludedEncoders : [];
				const resolved = resolveKomorebiVideoEncoder(
					preset.codec,
					this.getAvailableEncoderNames(),
					false,
					preset.hardwareEncoder || 'auto',
					excluded,
				);
				return isKomorebiHardwareEncoderName(resolved);
			}
		}
		return false;
	}

	private queueAssign(dontStop?: boolean): number {
		if (this.workingStatus === WorkingStatus.running) {
			const MAX_CONCURRENT_GPU_ENCODES = 2;
			let runningCount = 0;
			let activeGpuCount = 0;
			for (const [currId, curr] of Object.entries(this.tasklist)) {
				if (curr?.status === TaskStatus.running || this.startingTaskIds.has(+currId) || this.resumingTaskIds.has(+currId)) {
					runningCount++;
					if (this.isTaskHardwareEncoded(curr)) {
						activeGpuCount++;
					}
				}
			}
			const maxThreads = Math.max(1, this.maxThreads);
			for (const [id, task] of Object.entries(this.tasklist)) {
				if (runningCount >= maxThreads || id === '-1') {
					break;
				}
				if (task.status === TaskStatus.idle_queued && !this.startingTaskIds.has(+id)) {
					const wantsGpu = this.isTaskHardwareEncoded(task);
					if (wantsGpu && activeGpuCount >= MAX_CONCURRENT_GPU_ENCODES && runningCount > 0) {
						continue;
					}
					this.taskStart(+id);
					runningCount++;
					if (wantsGpu) activeGpuCount++;
				}
				if (task.status === TaskStatus.paused_queued && !this.resumingTaskIds.has(+id)) {
					const wantsGpu = this.isTaskHardwareEncoded(task);
					if (wantsGpu && activeGpuCount >= MAX_CONCURRENT_GPU_ENCODES && runningCount > 0) {
						continue;
					}
					// 同步占位，防止异步 taskResume 尚未 resolve 时 queueAssign 误判空闲并超额派发第 2 个任务
					this.resumingTaskIds.add(+id);
					runningCount++;
					if (wantsGpu) activeGpuCount++;
					void this.taskResume(+id);
				}
			}
			if (!dontStop && runningCount === 0) {
				this.workingStatus = WorkingStatus.idle;
				this.emit('workingStatusUpdate', { value: 'stop' });
				webhookManager.triggerGlobalEvent('queue.paused', { timestamp: Date.now() });
			}
			return runningCount;
		}
		return 0;
	}

	/**
	 * 开始处理队列
	 * 首先通过 queueAssign 将【空闲_已排队】【已暂停_已排队】的任务启动，然后将所有【空闲】【已暂停】的任务进入【空闲_已排队】【已暂停_已排队】状态，再次调用 queueAssign 进行任务安排
	 * 也就是优先启动已排队的任务，再将空闲任务加入排队
	 */
	public async queueStart(): Promise<void> {
		this.workingStatus = WorkingStatus.running;
		this.queueAssign(true);
		for (const [id, task] of Object.entries(this.tasklist)) {
			if (id === '-1') {
				continue;
			}
			if (task.status === TaskStatus.idle) {
				task.status = TaskStatus.idle_queued;
			} else if (task.status === TaskStatus.paused) {
				task.status = TaskStatus.paused_queued;
			}
		}
		const runningCount = this.queueAssign();
		if (runningCount) {
			this.emit('workingStatusUpdate', { value: 'start' });
			webhookManager.triggerGlobalEvent('queue.started', { timestamp: Date.now() });
		}
		for (const [id, task] of Object.entries(this.tasklist)) {
			if (id !== '-1' && [TaskStatus.idle_queued, TaskStatus.paused_queued].includes(task.status)) {
				this.emitTaskUpdate(+id, task);
			}
		}
	}

	/**
	 * 暂停处理队列，将所有【正在运行】的任务暂停、【空闲_已排队】的任务重置
	 */
	public async queuePause(): Promise<void> {
		for (const retryId of [...this.fallbackRetryTimers.keys()]) {
			this.cancelFallbackRetry(retryId);
		}
		if (this.workingStatus === WorkingStatus.running) {
			this.emit('workingStatusUpdate', { value: 'pause' });
			webhookManager.triggerGlobalEvent('queue.paused', { timestamp: Date.now() });
		}
		this.workingStatus = WorkingStatus.idle;
		for (const [id, task] of Object.entries(this.tasklist)) {
			if (id === '-1') {
				continue;
			}
			if ([TaskStatus.running, TaskStatus.paused_queued].includes(task.status)) {
				await this.taskPause(+id).catch((error) => {
					log.warn(`[任务 ${id}] 队列暂停失败：${error}`);
				});
			} else if (task.status === TaskStatus.idle_queued) {
				await this.taskReset(+id).catch((error) => {
					log.warn(`[任务 ${id}] 队列重置失败：${error}`);
				});
			}
		}
	}

	/**
	 * 删除相应通知
	 * @emits taskUpdate
	 */
	public async deleteNotification(notificationId: number): Promise<void> {
		delete this.notifications[notificationId];
		this.emit('notificationUpdate', { notificationId });
		// 此事件不需要触发 Webhook
	}

	/**
	 * 批量设置任务的输出参数，将算出的 paraArray 通过 taskUpdate 传回（这样对性能不太好）
	 * @emits taskUpdate
	 *
	 */
	public async setParameters(
		ids: number[],
		params: OutputParams[],
	): Promise<{ appliedIds: number[]; skipped: Array<{ taskId: number; reason: 'missing' | 'ncm' | 'active' }> }> {
		const appliedIds: number[] = [];
		const skipped: Array<{ taskId: number; reason: 'missing' | 'ncm' | 'active' }> = [];
		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			const param = params[i];
			const task = this.tasklist[id];
			if (!task) {
				skipped.push({ taskId: id, reason: 'missing' });
				continue;
			}
			if (task.kind === 'ncm') {
				skipped.push({ taskId: id, reason: 'ncm' });
				continue;
			}
			if ([TaskStatus.running, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.stopping].includes(task.status)) {
				skipped.push({ taskId: id, reason: 'active' });
				continue;
			}
			this.cleanupTwoPassState(task);
			clearKomorebiCpuFallbackState(param);
			clearKomorebiRemuxFallbackState(param);
			task.after = replaceOutputParams(param, task.after, true);
			// 对已完成或出错的任务修改参数后，自动复位为待开始状态，用户可直接点击「开始」重压
			if (task.status === TaskStatus.finished || task.status === TaskStatus.error) {
				task.status = TaskStatus.idle;
				task.errorInfo = [];
				task.progressLog = { time: [], frame: [], size: [], lastStarted: 0, elapsed: 0, lastPaused: 0 };
				this.progressOutputSizeProbe.delete(id);
			}
			if (task.remoteTask) {
				// 如果修改了输出格式，需要重新计算 outputFile
				task.outputFiles = genTaskOutputFiles(task.after, ``);
				task.paraArray = this.buildRemoteTaskFFmpegArgs(task);
			} else {
				task.outputFiles = genTaskOutputFiles(task.after);
				task.paraArray = this.buildTaskFFmpegArgs(task);
			}
			this.emitTaskUpdate(id, task);
			appliedIds.push(id);
		}
		return { appliedIds, skipped };
	}

	private cmdUpdateThrottleTimers: Map<number, { start: number, timer: number }> = new Map();
	/**
	 * 收到 cmd 内容通用回调
	 * @param id 任务 id
	 * @param content 文本
	 * @param append 附加到末尾，默认 true
	 */
	private setCmdText(id: number, content: string, append = true): void {
		const task = this.tasklist[id];
		if (!task) {
			return;
		}
		if (!append) {
			task.cmdData = content.length > MAX_CMD_DATA_CHARS ? content.slice(-MAX_CMD_DATA_CHARS) : content;
		} else {
			if (content.length) {
				if (task.cmdData.slice(-1) !== '\n' && task.cmdData.length) {
					content = '\n' + content;
				}
				task.cmdData += content;
			} else {
				content = '\n';
				task.cmdData += content;
			}
			if (task.cmdData.length > MAX_CMD_DATA_CHARS) {
				const trimCount = task.cmdData.length - MAX_CMD_DATA_CHARS;
				task.cmdData = task.cmdData.slice(trimCount);
				const pending = this.cmdUpdateThrottleTimers.get(id);
				if (pending) {
					pending.start = Math.max(0, pending.start - trimCount);
				}
			}
		}
		if (!append) {
			// 清空事件不走 throttle
			this.emit('cmdUpdate', { taskId: id, content, append });
			clearTimeout(this.cmdUpdateThrottleTimers.get(id)?.timer);
			this.cmdUpdateThrottleTimers.delete(id);
			return;
		}
		const throttleTimer = this.cmdUpdateThrottleTimers.get(id);
		// 第一次直接发送，记录发送后的起点，并添加计时器
		// 后续发送时，计时器未消失，则无需动作，等待计时器结束
		// 计时器结束时，如果有新消息，则发送从起点开始的消息，否则不动作
		if (!throttleTimer) {
			this.emit('cmdUpdate', { taskId: id, content, append });

			const start = task.cmdData.length;
			const timerFunc = () => {
				const entry = this.cmdUpdateThrottleTimers.get(id);
				const readStart = entry ? entry.start : start;
				const newContent = task.cmdData.slice(readStart);
				if (newContent.length) {
					this.emit('cmdUpdate', {
						taskId: id,
						content: newContent,
						append,
					});
				}
				this.cmdUpdateThrottleTimers.delete(id);
			};
			this.cmdUpdateThrottleTimers.set(id, { start, timer: setTimeout(timerFunc, 120) as any })
		}
	}

	/**
	 * 任务通知，emit 事件并存储到任务中
	 * @param taskId
	 * @param content
	 * @param level
	 */
	public setNotification(taskId: number | undefined, content: string, level: NotificationLevel): void {
		const now = new Date().getTime();
		const key = `${taskId ?? 'global'}|${level}|${content}`;
		const lastTime = this.recentNotifications.get(key) || 0;
		if (now - lastTime < 2000) {
			return;
		}
		this.recentNotifications.set(key, now);
		if (this.recentNotifications.size > 200) {
			const expiredBefore = now - 10000;
			for (const [itemKey, itemTime] of this.recentNotifications) {
				if (itemTime < expiredBefore) {
					this.recentNotifications.delete(itemKey);
				}
			}
		}
		const notificationId = this.latestNotificationId++;
		const notification = {
			time: now,
			taskId,
			content,
			level,
		};
		this.emit('notificationUpdate', {
			notificationId,
			notification,
		});
		webhookManager.triggerGlobalEvent('notification', { notificationId, notification });
		this.notifications[notificationId] = notification;
	}

	private activate(activationCode: string): boolean {
		const fixedCode = 'd324c697ebfc42b7';
		const key = this.machineId + fixedCode;
		const decrypted = CryptoJS.AES.decrypt(activationCode, key);
		const decryptedString = CryptoJS.enc.Utf8.stringify(decrypted);
		if (parseInt(decryptedString).toString() === decryptedString) {
			this.functionLevel = 100;
			return true;
		} else {
			return false;
		}
	}

	private trailLimit_checkIsMediaWorkingTimeExceeded(_id: number, _task: ServiceTask): boolean {
		return false;
	}

	public async trailLimit_stopTranscoding(id: number, reason: 'media' | 'working', byFrontend = false): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			return;
		}
		if (task.status === TaskStatus.running) {
			this.setNotification(
				id,
				i11n.service.功能限制_暂停转码(task.taskName, byFrontend, reason),
				NotificationLevel.warning,
			);
			this.taskPause(id);
		} else if ([TaskStatus.paused, TaskStatus.paused_queued].includes(task.status)) {
			this.setNotification(
				id,
				i11n.service.功能限制_不能继续(task.taskName, byFrontend, reason, task.ffmpeg?.process?.pid ?? 0),
				NotificationLevel.warning,
			);
		}
	}

	/**
	 * 扫描指定视频流的帧信息
	 * @param id 任务 ID
	 * @param fileIndex 输入文件索引（对应 Task.before[fileIndex]）
	 * @param videoStreamIndex 视频流索引（第 n 个 type 为 video 的 stream）
	 */
	public async getMediaFrameInfo(id: number, fileIndex: number, videoStreamIndex: number): Promise<void> {
		const task = this.tasklist[id];
		if (!task) {
			log.error(`[任务 ${id}] 获取帧信息：任务不存在！`);
			return;
		}
		const inputInfo = task.before[fileIndex];
		if (!inputInfo) {
			log.error(`[任务 ${id}] 获取帧信息：输入文件索引 ${fileIndex} 不存在！`);
			return;
		}
		const videoStreams = inputInfo.streams.filter(s => s.type === 'Video');
		const targetStream = videoStreams[videoStreamIndex];
		if (!targetStream) {
			log.error(`[任务 ${id}] 获取帧信息：视频流索引 ${videoStreamIndex} 不存在！`);
			return;
		}
		const filePath = task.after.input.files?.[fileIndex]?.filePath;
		if (!filePath) {
			log.error(`[任务 ${id}] 获取帧信息：输入文件路径为空！`);
			return;
		}

		// 检查扫描状态
		const scanKey = `${id}_${fileIndex}_${videoStreamIndex}_${filePath}`;
		const existingScan = this.frameScanStatus.get(scanKey);
		if (existingScan) {
			if (existingScan.status === 'completed') {
				return;	// 已完成，直接返回
			}
			if (existingScan.status === 'scanning' && existingScan.promise) {
				return existingScan.promise;	// 正在扫描，等待完成
			}
		}

		const uploadDir = path.resolve(os.tmpdir(), 'FFBoxUploadCache');
		const realFilePath = task.remoteTask ? resolveSafeUploadPath(filePath, uploadDir) : filePath;
		if (!realFilePath) {
			log.error(`[任务 ${id}] 获取帧信息：非法文件路径！`);
			return;
		}
		const streamIndex = inputInfo.streams.indexOf(targetStream);	// 该 stream 在原始 streams 数组中的索引（用于 -map）
		log.info(`[任务 ${id}] 开始扫描帧信息：${realFilePath}`);

		// 构造 FFmpeg 命令
		const ffmpeg = new FFmpeg(this.ffmpegPath, 6, [
			'-hide_banner',
			'-nostats',
			'-hwaccel', 'auto',
			'-i', realFilePath,
			'-map', `0:${streamIndex}`,
			'-vf', 'scale=h=160:w=-1:flags=neighbor,showinfo',
			'-f', 'null',
			'-'
		]);

		targetStream.frames = [];
		ffmpeg.on('frameInfo', ({ frames }) => {
			if (this.tasklist[id] !== task || task.status === TaskStatus.deleted) {
				return;
			}
			const MAX_STORED_FRAMES = 10000;
			if (frames.length > MAX_STORED_FRAMES) {
				const step = frames.length / MAX_STORED_FRAMES;
				const sampled = [];
				for (let idx = 0; idx < MAX_STORED_FRAMES; idx++) {
					sampled.push(frames[Math.min(frames.length - 1, Math.floor(idx * step))]);
				}
				targetStream.frames = sampled;
			} else {
				targetStream.frames = frames;
			}
			log.info(`[任务 ${id}] 帧扫描完成，共 ${frames.length} 帧（已保留 ${targetStream.frames.length} 帧）。`);
			this.emitTaskUpdate(id, task);
		});

		// 创建扫描 Promise 并记录状态（含超时保护，防止损坏流长期挂起）
		const scanPromise = new Promise<void>((resolve, reject) => {
			const scanTimeout = setTimeout(() => {
				try {
					ffmpeg.forceKill(() => {});
				} catch {}
			}, 120_000);
			ffmpeg.on('closed', (errorCode, runningResult) => {
				clearTimeout(scanTimeout);
				if (this.tasklist[id] !== task || task.status === TaskStatus.deleted) {
					this.frameScanStatus.delete(scanKey);
					resolve();
					return;
				}
				if (errorCode || runningResult === 'failed') {
					this.frameScanStatus.delete(scanKey); // 失败时删除状态，允许重试
					log.error(`[任务 ${id}] 帧扫描失败。`);
					this.setNotification(id, `任务「${task.taskName}」帧扫描失败`, NotificationLevel.error);
					reject(errorCode);
				} else {
					this.frameScanStatus.set(scanKey, { status: 'completed' }); // 标记完成
					resolve();
				}
			});
		});

		this.frameScanStatus.set(scanKey, { status: 'scanning', promise: scanPromise, ffmpeg });
		return scanPromise;
	}
}
