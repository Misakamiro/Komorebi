import type {
	KomorebiAudioFormat,
	KomorebiAudioPreset,
	KomorebiAudioScene,
	KomorebiEncodeSpeed,
	KomorebiFrameRate,
	KomorebiHardwareEncoder,
	KomorebiKeyintMode,
	KomorebiMediaHints,
	KomorebiPixelFormatMode,
	KomorebiQuality,
	KomorebiRateControlMode,
	KomorebiRemuxContainer,
	KomorebiRemuxPreset,
	KomorebiScaleMode,
	KomorebiSubtitleMode,
	KomorebiVideoAspectRatio,
	KomorebiVideoAudioCodec,
	KomorebiVideoCodec,
	KomorebiVideoContainer,
	KomorebiVideoPreset,
	KomorebiVideoResolution,
	KomorebiVideoScene,
} from './komorebiPresets';
import { parseTimeString } from './utils';

export type KomorebiCorrectionSeverity = 'auto-fixed' | 'warning';

export interface KomorebiCorrectionItem {
	code: string;
	field: string;
	severity: KomorebiCorrectionSeverity;
	from?: string;
	to?: string;
	messageKey: string;
	params?: Record<string, string | number>;
}

export interface KomorebiValidationResult<T> {
	preset: T;
	corrections: KomorebiCorrectionItem[];
}

export interface KomorebiValidationContext {
	mediaHints?: KomorebiMediaHints;
	availableEncoders?: string[];
	resolvedEncoder?: string;
	sourceDurationSec?: number;
}

export interface KomorebiExtraArgsSanitizeResult {
	tokens: string[];
	sanitizedText: string;
	blockedTokens: string[];
	hadUnclosedQuote: boolean;
}

export interface KomorebiTrimRangeResult {
	startSec?: number;
	endSec?: number;
	durationSec?: number;
	startText?: string;
	endText?: string;
	corrections: KomorebiCorrectionItem[];
}

export const KOMOREBI_VIDEO_SCENES: readonly KomorebiVideoScene[] = [
	'general',
	'anime',
	'screen',
	'live',
	'cinema',
	'social',
	'lecture',
	'archive',
	'mastering',
] as const;

export const KOMOREBI_AUDIO_SCENES: readonly KomorebiAudioScene[] = [
	'music',
	'lossless',
	'voice',
	'compact',
] as const;

const VIDEO_CONTAINERS: readonly KomorebiVideoContainer[] = ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'flv', 'ts', 'avi', 'gif', 'amv'];
const REMUX_CONTAINERS: readonly KomorebiRemuxContainer[] = ['mp4', 'mkv', 'mov', 'm4v', 'webm', 'flv', 'avi', 'ts', 'wmv', '3gp', 'amv'];
const AUDIO_FORMATS: readonly KomorebiAudioFormat[] = ['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'wma', 'opus', 'ac3', 'mp2'];
const VIDEO_ASPECT_RATIOS: readonly KomorebiVideoAspectRatio[] = ['source', '16:9', '4:3', '1:1', '9:16', '21:9'];
const VIDEO_RESOLUTIONS: readonly KomorebiVideoResolution[] = ['source', '72p', '96p', '120p', '240p', '480p', '720p', '1080p', '1440p', '2160p', 'custom'];
const ENCODE_SPEEDS: readonly KomorebiEncodeSpeed[] = ['fast', 'balanced', 'low'];
const HARDWARE_ENCODERS: readonly KomorebiHardwareEncoder[] = ['auto', 'nvidia', 'intel', 'amd', 'cpu'];
const RATE_CONTROL_MODES: readonly KomorebiRateControlMode[] = ['auto', 'crf', 'vbr'];
const PIXEL_FORMAT_MODES: readonly KomorebiPixelFormatMode[] = ['auto', '8bit', '10bit'];
const SCALE_MODES: readonly KomorebiScaleMode[] = ['pad', 'crop', 'stretch'];
const KEYINT_MODES: readonly KomorebiKeyintMode[] = ['auto', 'short', 'standard', 'long'];
const SUBTITLE_MODES: readonly KomorebiSubtitleMode[] = ['auto', 'copy', 'none'];
const VIDEO_AUDIO_CODECS: readonly KomorebiVideoAudioCodec[] = ['auto', 'copy', 'aac', 'opus', 'mp3', 'flac', 'ac3'];

const OPUS_VALID_SAMPLE_RATES = [8000, 12000, 16000, 24000, 48000] as const;

const CONTAINER_ALLOWED_AUDIO_CODECS: Record<KomorebiVideoContainer, readonly KomorebiVideoAudioCodec[]> = {
	mp4: ['auto', 'copy', 'aac', 'mp3', 'ac3', 'opus'],
	m4v: ['auto', 'copy', 'aac', 'ac3'],
	mov: ['auto', 'copy', 'aac', 'mp3', 'ac3', 'flac'],
	mkv: ['auto', 'copy', 'aac', 'opus', 'mp3', 'flac', 'ac3'],
	webm: ['auto', 'copy', 'opus'],
	flv: ['auto', 'copy', 'aac', 'mp3'],
	ts: ['auto', 'copy', 'aac', 'mp3', 'ac3'],
	avi: ['auto', 'copy', 'mp3', 'aac', 'ac3'],
	gif: ['auto'],
	amv: ['auto'],
};

const CONTAINER_SUPPORTS_SUBTITLES: Record<string, boolean> = {
	mkv: true,
	mp4: true,
	mov: true,
	m4v: true,
	ts: true,
	webm: false,
	flv: false,
	avi: false,
	wmv: false,
	'3gp': false,
	gif: false,
	amv: false,
};

const BLOCKED_EXTRA_FLAGS_WITH_VALUE = new Set([
	'-i',
	'-f',
	'-progress',
	'-stats_period',
	'-filter_complex',
	'-filter_complex_script',
	'-lavfi',
	'-o',
	'-y',
	'-n',
	'-map',
	'-c',
	'-codec',
]);

const BLOCKED_EXTRA_STANDALONE_FLAGS = new Set([
	'-y',
	'-n',
	'-nostdin',
	'-stdin',
]);

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const roundEven = (value: number) => Math.max(16, Math.round(value / 2) * 2);

const pushCorrection = (
	list: KomorebiCorrectionItem[],
	item: KomorebiCorrectionItem,
) => {
	if (!list.some((existing) => existing.code === item.code && existing.field === item.field)) {
		list.push(item);
	}
};

export function formatTrimSeconds(seconds: number): string {
	const safe = Math.max(0, Math.round(seconds * 1000) / 1000);
	const hours = Math.floor(safe / 3600);
	const minutes = Math.floor((safe % 3600) / 60);
	const secs = safe % 60;
	const secStr = Number.isInteger(secs)
		? String(secs).padStart(2, '0')
		: secs.toFixed(2).padStart(5, '0').replace(/0+$/, '').replace(/\.$/, '');
	return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${secStr}`;
}

export function parseAndValidateTrimRange(
	rawStart?: string,
	rawEnd?: string,
	sourceDurationSec?: number,
): KomorebiTrimRangeResult {
	const corrections: KomorebiCorrectionItem[] = [];
	const startStr = typeof rawStart === 'string' ? rawStart.trim() : '';
	const endStr = typeof rawEnd === 'string' ? rawEnd.trim() : '';
	let startSec: number | undefined;
	let endSec: number | undefined;

	if (startStr) {
		const parsed = parseTimeString(startStr);
		if (!Number.isFinite(parsed) || parsed < 0) {
			pushCorrection(corrections, {
				code: 'INVALID_TRIM_START',
				field: 'trimStart',
				severity: 'auto-fixed',
				from: startStr,
				to: '',
				messageKey: 'trimStartInvalid',
				params: { value: startStr },
			});
		} else {
			startSec = parsed;
		}
	}

	if (endStr) {
		const parsed = parseTimeString(endStr);
		if (!Number.isFinite(parsed) || parsed <= 0) {
			pushCorrection(corrections, {
				code: 'INVALID_TRIM_END',
				field: 'trimEnd',
				severity: 'auto-fixed',
				from: endStr,
				to: '',
				messageKey: 'trimEndInvalid',
				params: { value: endStr },
			});
		} else {
			endSec = parsed;
		}
	}

	if (Number.isFinite(sourceDurationSec) && sourceDurationSec! > 0) {
		if (startSec !== undefined && startSec >= sourceDurationSec!) {
			pushCorrection(corrections, {
				code: 'TRIM_START_EXCEEDS_DURATION',
				field: 'trimStart',
				severity: 'auto-fixed',
				from: startStr,
				to: '00:00:00',
				messageKey: 'trimStartExceedsDuration',
				params: { duration: formatTrimSeconds(sourceDurationSec!) },
			});
			startSec = undefined;
		}
		if (endSec !== undefined && endSec > sourceDurationSec!) {
			pushCorrection(corrections, {
				code: 'TRIM_END_EXCEEDS_DURATION',
				field: 'trimEnd',
				severity: 'auto-fixed',
				from: endStr,
				to: formatTrimSeconds(sourceDurationSec!),
				messageKey: 'trimEndClamped',
				params: { duration: formatTrimSeconds(sourceDurationSec!) },
			});
			endSec = sourceDurationSec!;
		}
	}

	if (startSec !== undefined && endSec !== undefined && endSec <= startSec) {
		pushCorrection(corrections, {
			code: 'TRIM_END_BEFORE_START',
			field: 'trimEnd',
			severity: 'auto-fixed',
			from: endStr,
			to: '',
			messageKey: 'trimEndBeforeStart',
		});
		endSec = undefined;
	}

	const durationSec = endSec !== undefined
		? Math.max(0.05, endSec - (startSec || 0))
		: undefined;

	return {
		startSec,
		endSec,
		durationSec,
		startText: startSec !== undefined ? formatTrimSeconds(startSec) : undefined,
		endText: endSec !== undefined ? formatTrimSeconds(endSec) : undefined,
		corrections,
	};
}

export function sanitizeExtraFfmpegArgs(raw?: string): KomorebiExtraArgsSanitizeResult {
	const input = typeof raw === 'string' ? raw.trim() : '';
	if (!input) {
		return { tokens: [], sanitizedText: '', blockedTokens: [], hadUnclosedQuote: false };
	}
	const rawTokens: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (quote) {
			if (ch === quote) {
				quote = null;
			} else if (ch === '\\' && quote === '"' && i + 1 < input.length && (input[i + 1] === '"' || input[i + 1] === '\\')) {
				current += input[++i];
			} else {
				current += ch;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) {
				rawTokens.push(current);
				current = '';
			}
		} else {
			current += ch;
		}
	}
	const hadUnclosedQuote = quote !== null;
	if (current) {
		rawTokens.push(current);
	}

	const tokens: string[] = [];
	const blockedTokens: string[] = [];
	for (let i = 0; i < rawTokens.length; i++) {
		const tok = rawTokens[i];
		if (!tok || /[\r\n\0]/.test(tok)) {
			blockedTokens.push(tok);
			continue;
		}
		const lower = tok.toLowerCase();
		if (BLOCKED_EXTRA_STANDALONE_FLAGS.has(lower)) {
			blockedTokens.push(tok);
			continue;
		}
		if (BLOCKED_EXTRA_FLAGS_WITH_VALUE.has(lower)) {
			blockedTokens.push(tok);
			if (i + 1 < rawTokens.length && !rawTokens[i + 1].startsWith('-')) {
				blockedTokens.push(rawTokens[++i]);
			}
			continue;
		}
		// Reject bare positional output path tokens (must start with '-' or follow an accepted option flag)
		if (!tok.startsWith('-') && tokens.length === 0) {
			blockedTokens.push(tok);
			continue;
		}
		// Reject chained shell control characters inside unquoted flag names
		if (tok.startsWith('-') && /[;&|<>`]/.test(tok)) {
			blockedTokens.push(tok);
			continue;
		}
		tokens.push(tok);
	}

	const sanitizedText = tokens.map((tok) => (/\s/.test(tok) ? `"${tok.replace(/"/g, '\\"')}"` : tok)).join(' ');
	return { tokens, sanitizedText, blockedTokens, hadUnclosedQuote };
}

export function getNearestOpusSampleRate(rate: number): number {
	let best: number = OPUS_VALID_SAMPLE_RATES[OPUS_VALID_SAMPLE_RATES.length - 1];
	let bestDiff = Infinity;
	for (const candidate of OPUS_VALID_SAMPLE_RATES) {
		const diff = Math.abs(candidate - rate);
		if (diff < bestDiff) {
			bestDiff = diff;
			best = candidate;
		}
	}
	return best;
}

export function getCrfBoundsForCodec(codec: KomorebiVideoCodec, isHardware: boolean): { min: number; max: number } {
	if (isHardware) {
		return { min: 1, max: 51 };
	}
	if (codec === 'av1' || codec === 'vp9') {
		return { min: 0, max: 63 };
	}
	return { min: 0, max: 51 };
}

export function validateAndFixKomorebiVideoPreset(
	preset: KomorebiVideoPreset,
	context?: KomorebiValidationContext,
): KomorebiValidationResult<KomorebiVideoPreset> {
	const corrections: KomorebiCorrectionItem[] = [];
	const out: KomorebiVideoPreset = { ...preset };

	// 1. Basic enum normalization
	const parsedQuality = Math.round(Number(out.quality));
	if (!Number.isFinite(parsedQuality) || parsedQuality < 1 || parsedQuality > 4) {
		out.quality = 2;
	} else {
		out.quality = parsedQuality as KomorebiQuality;
	}
	if (!KOMOREBI_VIDEO_SCENES.includes(out.scene)) {
		out.scene = 'general';
	}
	if (!VIDEO_CONTAINERS.includes(out.container)) {
		out.container = 'mp4';
	}
	if (!VIDEO_ASPECT_RATIOS.includes(out.aspectRatio || 'source')) {
		out.aspectRatio = 'source';
	}
	if (!VIDEO_RESOLUTIONS.includes(out.resolution || 'source')) {
		out.resolution = 'source';
	}
	if (!ENCODE_SPEEDS.includes(out.encodeSpeed || 'balanced')) {
		out.encodeSpeed = 'balanced';
	}
	if (!HARDWARE_ENCODERS.includes(out.hardwareEncoder || 'auto')) {
		out.hardwareEncoder = 'auto';
	}
	if (!RATE_CONTROL_MODES.includes(out.rateControlMode || 'auto')) {
		out.rateControlMode = 'auto';
	}
	if (!PIXEL_FORMAT_MODES.includes(out.pixelFormat || 'auto')) {
		out.pixelFormat = 'auto';
	}
	if (!SCALE_MODES.includes(out.scaleMode || 'pad')) {
		out.scaleMode = 'pad';
	}
	if (!KEYINT_MODES.includes(out.keyintMode || 'auto')) {
		out.keyintMode = 'auto';
	}
	if (!SUBTITLE_MODES.includes(out.subtitleMode || 'auto')) {
		out.subtitleMode = 'auto';
	}
	if (!VIDEO_AUDIO_CODECS.includes(out.audioCodec || 'auto')) {
		out.audioCodec = 'auto';
	}

	// 2. Container <-> video codec matrix
	const prevCodec = out.codec;
	if (out.container === 'amv') {
		if (out.codec !== 'amv') {
			out.codec = 'amv';
			pushCorrection(corrections, {
				code: 'CONTAINER_VIDEO_CODEC',
				field: 'codec',
				severity: 'auto-fixed',
				from: prevCodec,
				to: 'amv',
				messageKey: 'containerVideoCodec',
				params: { container: 'AMV', from: prevCodec, to: 'AMV' },
			});
		}
		if (out.audioSource === 'none') {
			out.audioSource = 'source';
			pushCorrection(corrections, {
				code: 'AMV_REQUIRES_AUDIO',
				field: 'audioSource',
				severity: 'auto-fixed',
				from: 'none',
				to: 'source',
				messageKey: 'amvRequiresAudio',
			});
		}
	} else if (out.container === 'gif') {
		if (out.codec !== 'gif') {
			out.codec = 'gif';
		}
		if (out.audioSource !== 'none') {
			out.audioSource = 'none';
			pushCorrection(corrections, {
				code: 'GIF_NO_AUDIO',
				field: 'audioSource',
				severity: 'auto-fixed',
				from: preset.audioSource,
				to: 'none',
				messageKey: 'gifNoAudio',
			});
		}
	} else if (out.container === 'webm' && !['av1', 'vp9'].includes(out.codec)) {
		out.codec = 'av1';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'av1',
			messageKey: 'containerVideoCodec',
			params: { container: 'WebM', from: prevCodec.toUpperCase(), to: 'AV1' },
		});
	} else if (out.codec === 'gif' || out.codec === 'amv') {
		out.codec = 'h264';
	} else if (out.container === 'flv' && out.codec !== 'h264') {
		out.codec = 'h264';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'h264',
			messageKey: 'containerVideoCodec',
			params: { container: 'FLV', from: prevCodec.toUpperCase(), to: 'H.264' },
		});
	} else if (out.container === 'mov' && (out.codec === 'av1' || out.codec === 'vp9')) {
		out.codec = 'h264';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'h264',
			messageKey: 'containerVideoCodec',
			params: { container: 'MOV', from: prevCodec.toUpperCase(), to: 'H.264' },
		});
	} else if (out.container === 'm4v' && out.codec !== 'h264' && out.codec !== 'mpeg4') {
		out.codec = 'h264';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'h264',
			messageKey: 'containerVideoCodec',
			params: { container: 'M4V', from: prevCodec.toUpperCase(), to: 'H.264' },
		});
	} else if (out.container === 'avi' && out.codec !== 'h264' && out.codec !== 'mpeg4') {
		out.codec = 'h264';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'h264',
			messageKey: 'containerVideoCodec',
			params: { container: 'AVI', from: prevCodec.toUpperCase(), to: 'H.264' },
		});
	} else if (out.container === 'ts' && (out.codec === 'av1' || out.codec === 'vp9')) {
		out.codec = 'hevc';
		pushCorrection(corrections, {
			code: 'CONTAINER_VIDEO_CODEC',
			field: 'codec',
			severity: 'auto-fixed',
			from: prevCodec,
			to: 'hevc',
			messageKey: 'containerVideoCodec',
			params: { container: 'TS', from: prevCodec.toUpperCase(), to: 'HEVC' },
		});
	}

	// 3. 10-bit pixel format compatibility
	const resolvedEnc = (context?.resolvedEncoder || '').toLowerCase();
	const isHwEncoder = /_(?:nvenc|qsv|amf|videotoolbox)$/i.test(resolvedEnc)
		|| (out.hardwareEncoder !== 'cpu' && ['h264', 'hevc', 'av1'].includes(out.codec) && !resolvedEnc && (context?.availableEncoders?.some((e) => e.startsWith(`${out.codec}_`)) ?? false));
	if (out.pixelFormat === '10bit') {
		const tenBitBlocked = out.codec === 'mpeg4'
			|| out.codec === 'amv'
			|| out.codec === 'gif'
			|| out.container === 'flv'
			|| out.container === 'avi'
			|| (out.codec === 'h264' && (isHwEncoder || out.scene === 'social' || out.container === 'mp4'));
		if (tenBitBlocked) {
			out.pixelFormat = '8bit';
			pushCorrection(corrections, {
				code: 'PIXEL_FORMAT_10BIT_FALLBACK',
				field: 'pixelFormat',
				severity: 'auto-fixed',
				from: '10bit',
				to: '8bit',
				messageKey: 'pixelFormat10BitFallback',
				params: { codec: out.codec.toUpperCase(), container: out.container.toUpperCase() },
			});
		}
	}

	// 4. Rate control bounds (CRF / VBR)
	if (out.rateControlMode === 'crf' && out.container !== 'gif' && out.container !== 'amv' && out.codec !== 'mpeg4') {
		const bounds = getCrfBoundsForCodec(out.codec, isHwEncoder);
		const rawCrf = Number(out.customCrf);
		if (!Number.isFinite(rawCrf)) {
			out.customCrf = out.codec === 'av1' || out.codec === 'vp9' ? 30 : 23;
		} else {
			const clamped = Math.round(clamp(rawCrf, bounds.min, bounds.max));
			if (clamped !== rawCrf) {
				pushCorrection(corrections, {
					code: 'CRF_OUT_OF_RANGE',
					field: 'customCrf',
					severity: 'auto-fixed',
					from: String(rawCrf),
					to: String(clamped),
					messageKey: 'crfClamped',
					params: { min: bounds.min, max: bounds.max, value: clamped },
				});
				out.customCrf = clamped;
			}
		}
	} else if (out.rateControlMode === 'vbr' && out.container !== 'gif' && out.container !== 'amv') {
		const rawBitrate = Number(out.targetVideoBitrateKbps);
		if (!Number.isFinite(rawBitrate) || rawBitrate <= 0) {
			out.targetVideoBitrateKbps = 4000;
		} else {
			const clamped = Math.round(clamp(rawBitrate, 100, 150000));
			if (clamped !== rawBitrate) {
				pushCorrection(corrections, {
					code: 'VIDEO_BITRATE_OUT_OF_RANGE',
					field: 'targetVideoBitrateKbps',
					severity: 'auto-fixed',
					from: `${rawBitrate}k`,
					to: `${clamped}k`,
					messageKey: 'videoBitrateClamped',
					params: { value: clamped },
				});
				out.targetVideoBitrateKbps = clamped;
			}
		}
	}

	// 5. Custom width/height validation (must be even & within safe bounds)
	if (out.resolution === 'custom') {
		const rawW = Number(out.customWidth);
		const rawH = Number(out.customHeight);
		const safeW = Number.isFinite(rawW) && rawW > 0 ? roundEven(clamp(rawW, 16, 7680)) : 1920;
		const safeH = Number.isFinite(rawH) && rawH > 0 ? roundEven(clamp(rawH, 16, 4320)) : 1080;
		if (safeW !== rawW || safeH !== rawH) {
			if (Number.isFinite(rawW) && Number.isFinite(rawH) && rawW > 0 && rawH > 0) {
				pushCorrection(corrections, {
					code: 'CUSTOM_DIMENSION_EVEN',
					field: 'resolution',
					severity: 'auto-fixed',
					from: `${rawW}x${rawH}`,
					to: `${safeW}x${safeH}`,
					messageKey: 'customDimensionAdjusted',
					params: { width: safeW, height: safeH },
				});
			}
			out.customWidth = safeW;
			out.customHeight = safeH;
		}
		if (out.codec === 'h264' && isHwEncoder && (safeW > 4096 || safeH > 4096)) {
			out.hardwareEncoder = 'cpu';
			pushCorrection(corrections, {
				code: 'H264_HW_MAX_4096',
				field: 'hardwareEncoder',
				severity: 'auto-fixed',
				from: preset.hardwareEncoder || 'auto',
				to: 'cpu',
				messageKey: 'h264HwResolutionExceeded',
			});
		}
	}

	// 6. Audio codec & filter compatibility
	if (out.container !== 'gif' && out.container !== 'amv' && out.audioSource !== 'none') {
		const allowedAudio = CONTAINER_ALLOWED_AUDIO_CODECS[out.container] || ['auto', 'copy', 'aac'];
		const requestedAudioCodec = out.audioCodec || 'auto';
		if (!allowedAudio.includes(requestedAudioCodec)) {
			const fallbackAudio: KomorebiVideoAudioCodec = out.container === 'webm' ? 'opus' : 'aac';
			out.audioCodec = fallbackAudio;
			pushCorrection(corrections, {
				code: 'CONTAINER_AUDIO_CODEC',
				field: 'audioCodec',
				severity: 'auto-fixed',
				from: requestedAudioCodec.toUpperCase(),
				to: fallbackAudio.toUpperCase(),
				messageKey: 'containerAudioCodec',
				params: { container: out.container.toUpperCase(), from: requestedAudioCodec.toUpperCase(), to: fallbackAudio.toUpperCase() },
			});
		}

		// Audio copy cannot be combined with loudnorm / custom channels / custom sample rate
		const hasAudioFiltersOrParams = !!out.audioLoudnorm
			|| (out.audioChannels && out.audioChannels !== 'source')
			|| (out.audioSampleRate && out.audioSampleRate !== 'source');
		if (out.audioCodec === 'copy' && hasAudioFiltersOrParams) {
			const fallbackAudio: KomorebiVideoAudioCodec = out.container === 'webm' ? 'opus' : 'aac';
			out.audioCodec = fallbackAudio;
			pushCorrection(corrections, {
				code: 'AUDIO_COPY_WITH_FILTERS',
				field: 'audioCodec',
				severity: 'auto-fixed',
				from: 'copy',
				to: fallbackAudio,
				messageKey: 'audioCopyWithFilters',
				params: { to: fallbackAudio.toUpperCase() },
			});
		}

		const effectiveAudioCodec: string = out.audioCodec && out.audioCodec !== 'auto'
			? out.audioCodec
			: (['av1', 'vp9'].includes(out.codec) || out.container === 'webm' ? 'opus' : 'aac');

		// Opus valid sample rates
		if (effectiveAudioCodec === 'opus' && typeof out.audioSampleRate === 'number') {
			const nearest = getNearestOpusSampleRate(out.audioSampleRate);
			if (nearest !== out.audioSampleRate) {
				pushCorrection(corrections, {
					code: 'OPUS_SAMPLE_RATE',
					field: 'audioSampleRate',
					severity: 'auto-fixed',
					from: `${out.audioSampleRate} Hz`,
					to: `${nearest} Hz`,
					messageKey: 'opusSampleRateAligned',
					params: { from: out.audioSampleRate, to: nearest },
				});
				out.audioSampleRate = nearest as 22050 | 44100 | 48000;
			}
		}

		// MP3 / AC3 bitrate & channel caps
		if (typeof out.audioBitrateKbps === 'number' && Number.isFinite(out.audioBitrateKbps) && out.audioBitrateKbps > 0) {
			if (effectiveAudioCodec === 'mp3') {
				const clamped = clamp(Math.round(out.audioBitrateKbps), 32, 320);
				if (clamped !== out.audioBitrateKbps) {
					out.audioBitrateKbps = clamped;
					pushCorrection(corrections, {
						code: 'AUDIO_BITRATE_CLAMPED',
						field: 'audioBitrateKbps',
						severity: 'auto-fixed',
						from: `${preset.audioBitrateKbps}k`,
						to: `${clamped}k`,
						messageKey: 'audioBitrateClamped',
						params: { codec: 'MP3', value: clamped },
					});
				}
			} else if (effectiveAudioCodec === 'ac3') {
				const clamped = clamp(Math.round(out.audioBitrateKbps), 96, 640);
				if (clamped !== out.audioBitrateKbps) {
					out.audioBitrateKbps = clamped;
					pushCorrection(corrections, {
						code: 'AUDIO_BITRATE_CLAMPED',
						field: 'audioBitrateKbps',
						severity: 'auto-fixed',
						from: `${preset.audioBitrateKbps}k`,
						to: `${clamped}k`,
						messageKey: 'audioBitrateClamped',
						params: { codec: 'AC3', value: clamped },
					});
				}
			} else if (effectiveAudioCodec !== 'flac' && effectiveAudioCodec !== 'copy') {
				const clamped = clamp(Math.round(out.audioBitrateKbps), 32, 512);
				if (clamped !== out.audioBitrateKbps) {
					out.audioBitrateKbps = clamped;
				}
			}
		}

		if (effectiveAudioCodec === 'mp3' && out.audioChannels === 6) {
			out.audioChannels = 2;
			pushCorrection(corrections, {
				code: 'MP3_MAX_STEREO',
				field: 'audioChannels',
				severity: 'auto-fixed',
				from: '5.1',
				to: '2.0',
				messageKey: 'audioChannelsClamped',
				params: { codec: 'MP3', channels: 2 },
			});
		}
	}

	// 7. Subtitle compatibility
	if (out.subtitleMode === 'copy' && !CONTAINER_SUPPORTS_SUBTITLES[out.container]) {
		out.subtitleMode = 'none';
		pushCorrection(corrections, {
			code: 'SUBTITLE_CONTAINER_UNSUPPORTED',
			field: 'subtitleMode',
			severity: 'auto-fixed',
			from: 'copy',
			to: 'none',
			messageKey: 'subtitleContainerUnsupported',
			params: { container: out.container.toUpperCase() },
		});
	}

	// 8. Trim range validation
	const trimResult = parseAndValidateTrimRange(out.trimStart, out.trimEnd, context?.sourceDurationSec);
	corrections.push(...trimResult.corrections);
	if (trimResult.corrections.some((c) => c.field === 'trimStart')) {
		out.trimStart = trimResult.startText || '';
	}
	if (trimResult.corrections.some((c) => c.field === 'trimEnd')) {
		out.trimEnd = trimResult.endText || '';
	}

	// 9. Extra FFmpeg args safety check
	const extraCheck = sanitizeExtraFfmpegArgs(out.extraFfmpegArgs);
	if (extraCheck.hadUnclosedQuote || extraCheck.blockedTokens.length > 0) {
		out.extraFfmpegArgs = extraCheck.sanitizedText;
		pushCorrection(corrections, {
			code: 'EXTRA_ARGS_SANITIZED',
			field: 'extraFfmpegArgs',
			severity: 'auto-fixed',
			from: preset.extraFfmpegArgs,
			to: extraCheck.sanitizedText,
			messageKey: 'extraArgsSanitized',
			params: { blocked: extraCheck.blockedTokens.join(' ') || 'quote' },
		});
	}

	return { preset: out, corrections };
}

export function validateAndFixKomorebiAudioPreset(
	preset: KomorebiAudioPreset,
	context?: KomorebiValidationContext,
): KomorebiValidationResult<KomorebiAudioPreset> {
	const corrections: KomorebiCorrectionItem[] = [];
	const out: KomorebiAudioPreset = { ...preset };

	if (!AUDIO_FORMATS.includes(out.format)) {
		out.format = 'mp3';
	}
	const parsedQuality = Math.round(Number(out.quality));
	out.quality = (Number.isFinite(parsedQuality) ? clamp(parsedQuality, 1, 4) : 2) as KomorebiQuality;

	if (out.scene && !KOMOREBI_AUDIO_SCENES.includes(out.scene)) {
		out.scene = 'music';
	}

	// Bitrate bounds
	if (typeof out.customBitrateKbps === 'number' && Number.isFinite(out.customBitrateKbps) && out.customBitrateKbps > 0) {
		if (out.format === 'flac' || out.format === 'wav') {
			out.customBitrateKbps = undefined;
		} else if (out.format === 'mp3') {
			const clamped = clamp(Math.round(out.customBitrateKbps), 32, 320);
			if (clamped !== out.customBitrateKbps) {
				out.customBitrateKbps = clamped;
				pushCorrection(corrections, {
					code: 'AUDIO_BITRATE_CLAMPED',
					field: 'customBitrateKbps',
					severity: 'auto-fixed',
					from: `${preset.customBitrateKbps}k`,
					to: `${clamped}k`,
					messageKey: 'audioBitrateClamped',
					params: { codec: 'MP3', value: clamped },
				});
			}
		} else if (out.format === 'mp2') {
			const clamped = clamp(Math.round(out.customBitrateKbps), 64, 384);
			if (clamped !== out.customBitrateKbps) {
				out.customBitrateKbps = clamped;
				pushCorrection(corrections, {
					code: 'AUDIO_BITRATE_CLAMPED',
					field: 'customBitrateKbps',
					severity: 'auto-fixed',
					from: `${preset.customBitrateKbps}k`,
					to: `${clamped}k`,
					messageKey: 'audioBitrateClamped',
					params: { codec: 'MP2', value: clamped },
				});
			}
		} else if (out.format === 'ac3') {
			const clamped = clamp(Math.round(out.customBitrateKbps), 96, 640);
			if (clamped !== out.customBitrateKbps) {
				out.customBitrateKbps = clamped;
				pushCorrection(corrections, {
					code: 'AUDIO_BITRATE_CLAMPED',
					field: 'customBitrateKbps',
					severity: 'auto-fixed',
					from: `${preset.customBitrateKbps}k`,
					to: `${clamped}k`,
					messageKey: 'audioBitrateClamped',
					params: { codec: 'AC3', value: clamped },
				});
			}
		} else {
			out.customBitrateKbps = clamp(Math.round(out.customBitrateKbps), 32, 512);
		}
	}

	// Sample rate & channel caps
	if (typeof out.sampleRate === 'number') {
		if (out.format === 'opus') {
			const nearest = getNearestOpusSampleRate(out.sampleRate);
			if (nearest !== out.sampleRate) {
				pushCorrection(corrections, {
					code: 'OPUS_SAMPLE_RATE',
					field: 'sampleRate',
					severity: 'auto-fixed',
					from: `${out.sampleRate} Hz`,
					to: `${nearest} Hz`,
					messageKey: 'opusSampleRateAligned',
					params: { from: out.sampleRate, to: nearest },
				});
				out.sampleRate = nearest as 22050 | 44100 | 48000 | 96000;
			}
		} else if (['mp3', 'wma', 'ac3', 'mp2'].includes(out.format) && out.sampleRate > 48000) {
			pushCorrection(corrections, {
				code: 'AUDIO_SAMPLE_RATE_CAP',
				field: 'sampleRate',
				severity: 'auto-fixed',
				from: `${out.sampleRate} Hz`,
				to: '48000 Hz',
				messageKey: 'audioSampleRateClamped',
				params: { codec: out.format.toUpperCase(), rate: 48000 },
			});
			out.sampleRate = 48000;
		}
	}

	if (['mp3', 'wma', 'mp2'].includes(out.format) && out.channels === 6) {
		out.channels = 2;
		pushCorrection(corrections, {
			code: 'AUDIO_CHANNELS_CAP',
			field: 'channels',
			severity: 'auto-fixed',
			from: '5.1',
			to: '2.0',
			messageKey: 'audioChannelsClamped',
			params: { codec: out.format.toUpperCase(), channels: 2 },
		});
	}

	// Volume dB cap
	if (typeof out.volumeDb === 'number' && Number.isFinite(out.volumeDb)) {
		const clamped = clamp(Math.round(out.volumeDb * 10) / 10, -30, 30);
		if (clamped !== out.volumeDb) {
			out.volumeDb = clamped;
			pushCorrection(corrections, {
				code: 'VOLUME_DB_CLAMPED',
				field: 'volumeDb',
				severity: 'auto-fixed',
				from: `${preset.volumeDb} dB`,
				to: `${clamped} dB`,
				messageKey: 'volumeDbClamped',
				params: { value: clamped },
			});
		}
	}

	const trimResult = parseAndValidateTrimRange(out.trimStart, out.trimEnd, context?.sourceDurationSec);
	corrections.push(...trimResult.corrections);
	if (trimResult.corrections.some((c) => c.field === 'trimStart')) {
		out.trimStart = trimResult.startText || '';
	}
	if (trimResult.corrections.some((c) => c.field === 'trimEnd')) {
		out.trimEnd = trimResult.endText || '';
	}

	const extraCheck = sanitizeExtraFfmpegArgs(out.extraFfmpegArgs);
	if (extraCheck.hadUnclosedQuote || extraCheck.blockedTokens.length > 0) {
		out.extraFfmpegArgs = extraCheck.sanitizedText;
		pushCorrection(corrections, {
			code: 'EXTRA_ARGS_SANITIZED',
			field: 'extraFfmpegArgs',
			severity: 'auto-fixed',
			from: preset.extraFfmpegArgs,
			to: extraCheck.sanitizedText,
			messageKey: 'extraArgsSanitized',
			params: { blocked: extraCheck.blockedTokens.join(' ') || 'quote' },
		});
	}

	return { preset: out, corrections };
}

export function validateAndFixKomorebiRemuxPreset(
	preset: KomorebiRemuxPreset,
	context?: KomorebiValidationContext,
): KomorebiValidationResult<KomorebiRemuxPreset> {
	const corrections: KomorebiCorrectionItem[] = [];
	const out: KomorebiRemuxPreset = { ...preset };

	if (!REMUX_CONTAINERS.includes(out.container)) {
		out.container = 'mp4';
	}
	if (!VIDEO_ASPECT_RATIOS.includes(out.aspectRatio || 'source')) {
		out.aspectRatio = 'source';
	}
	if (!VIDEO_RESOLUTIONS.includes(out.resolution || 'source')) {
		out.resolution = 'source';
	}
	if (!ENCODE_SPEEDS.includes(out.encodeSpeed || 'balanced')) {
		out.encodeSpeed = 'balanced';
	}
	if (!SUBTITLE_MODES.includes(out.subtitleMode || 'auto')) {
		out.subtitleMode = 'auto';
	}

	if (out.subtitleMode === 'copy' && !CONTAINER_SUPPORTS_SUBTITLES[out.container]) {
		out.subtitleMode = 'none';
		pushCorrection(corrections, {
			code: 'SUBTITLE_CONTAINER_UNSUPPORTED',
			field: 'subtitleMode',
			severity: 'auto-fixed',
			from: 'copy',
			to: 'none',
			messageKey: 'subtitleContainerUnsupported',
			params: { container: out.container.toUpperCase() },
		});
	}

	const trimResult = parseAndValidateTrimRange(out.trimStart, out.trimEnd, context?.sourceDurationSec);
	corrections.push(...trimResult.corrections);
	if (trimResult.corrections.some((c) => c.field === 'trimStart')) {
		out.trimStart = trimResult.startText || '';
	}
	if (trimResult.corrections.some((c) => c.field === 'trimEnd')) {
		out.trimEnd = trimResult.endText || '';
	}

	return { preset: out, corrections };
}
