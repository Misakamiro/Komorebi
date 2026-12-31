import { defaultParams } from './defaultParams';
import { getPathBaseName, joinPathPreserveUnc, normalizeDirectoryPathForKomorebi, normalizeFilesystemPathForKomorebi, stripOuterQuotes } from './filePath';
import { InputInfo, NcmTaskParams, OutputParams } from './types';
import {
	buildAtempoFilterChain,
	computeTargetSizeVideoBitrateKbps,
	escapeFfmpegSubtitlePath,
	KOMOREBI_AUDIO_SCENES,
	KOMOREBI_VIDEO_SCENES,
	parseAndValidateTrimRange,
	sanitizeExtraFfmpegArgs,
	validateAndFixKomorebiAudioPreset,
	validateAndFixKomorebiRemuxPreset,
	validateAndFixKomorebiVideoPreset,
} from './komorebiValidator';

export type KomorebiWorkflow = 'video-compress' | 'audio-convert' | 'remux' | 'ncm';
export type KomorebiMode = 'normal';
export type KomorebiVideoScene =
	| 'general'
	| 'anime'
	| 'screen'
	| 'live'
	| 'cinema'
	| 'social'
	| 'lecture'
	| 'archive'
	| 'mastering';
export type KomorebiAudioScene = 'music' | 'lossless' | 'voice' | 'compact';
export type KomorebiVideoCodec = 'h264' | 'hevc' | 'av1' | 'vp9' | 'mpeg4' | 'gif' | 'amv';
export type KomorebiQuality = 1 | 2 | 3 | 4;
export type KomorebiAudioSource = 'source' | 'none' | 'external';
export type KomorebiVideoContainer = 'mp4' | 'mkv' | 'webm' | 'mov' | 'm4v' | 'flv' | 'ts' | 'avi' | 'gif' | 'amv';
export type KomorebiVideoAspectRatio = 'source' | '16:9' | '4:3' | '1:1' | '9:16' | '21:9';
export type KomorebiVideoResolution = 'source' | '72p' | '96p' | '120p' | '240p' | '480p' | '720p' | '1080p' | '1440p' | '2160p' | 'custom';
export type KomorebiFrameRate = 'auto' | 5 | 10 | 12 | 15 | 24 | 25 | 30 | 48 | 50 | 60 | 75 | 90 | 100 | 120 | 144 | 165 | 240;
export type KomorebiGifFps = KomorebiFrameRate;
export type KomorebiEncodeSpeed = 'fast' | 'balanced' | 'low';
export type KomorebiHardwareEncoder = 'auto' | 'nvidia' | 'intel' | 'amd' | 'cpu';
export type KomorebiRateControlMode = 'auto' | 'crf' | 'cqp' | 'vbr' | 'cbr' | 'target-size';
export type KomorebiPixelFormatMode = 'auto' | '8bit' | '10bit';
export type KomorebiProPixelFormat = 'auto' | 'yuv420p' | 'yuv420p10le' | 'yuv422p10le' | 'yuv444p' | 'yuv444p10le' | 'nv12' | 'p010le';
export type KomorebiScaleAlgorithm = 'auto' | 'lanczos' | 'spline' | 'bicubic' | 'bilinear' | 'area' | 'neighbor';
export type KomorebiTonemapAlgorithm = 'hable' | 'reinhard' | 'mobius' | 'bt2390';
export type KomorebiPrivacyStyle = 'blur' | 'mosaic' | 'solid';
export type KomorebiScaleMode = 'pad' | 'crop' | 'stretch';
export type KomorebiRotateMode = 'none' | '90' | '180' | '270';
export type KomorebiFlipMode = 'none' | 'hflip' | 'vflip';
export type KomorebiBurnSubtitleMode = 'none' | 'embedded' | 'external';
export type KomorebiKeyintMode = 'auto' | 'short' | 'standard' | 'long';
export type KomorebiSubtitleMode = 'auto' | 'copy' | 'none';
export type KomorebiVideoAudioCodec = 'auto' | 'copy' | 'aac' | 'opus' | 'mp3' | 'flac' | 'ac3';
export type KomorebiAudioFormat = 'mp3' | 'flac' | 'wav' | 'aac' | 'm4a' | 'ogg' | 'wma' | 'opus' | 'ac3' | 'mp2';
export type KomorebiRemuxContainer = 'mp4' | 'mkv' | 'mov' | 'm4v' | 'webm' | 'flv' | 'avi' | 'ts' | 'wmv' | '3gp' | 'amv';

export interface KomorebiCropRect {
	width: number;
	height: number;
	x: number;
	y: number;
}

export type KomorebiFilterStrength = 'none' | 'light' | 'strong';
export type KomorebiWatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

export interface KomorebiWatermarkConfig {
	mode: 'none' | 'text' | 'image' | 'blur';
	text?: string;
	imagePath?: string;
	position?: KomorebiWatermarkPosition;
	xPercent?: number;
	yPercent?: number;
	color?: string;
	opacity?: number;
	fontSize?: number;
	blurRect?: KomorebiCropRect;
}

export interface KomorebiPrivacyBox {
	id?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	style: KomorebiPrivacyStyle;
	strength?: number;
}

export interface KomorebiColorConfig {
	primaries?: 'auto' | 'bt709' | 'bt2020' | 'smpte170m';
	transfer?: 'auto' | 'bt709' | 'smpte2084' | 'arib-std-b67' | 'iec61966-2-1';
	matrix?: 'auto' | 'bt709' | 'bt2020nc' | 'smpte170m';
	range?: 'auto' | 'tv' | 'pc';
	tonemapAlgorithm?: KomorebiTonemapAlgorithm;
	tonemapPeakNits?: number;
	tonemapDesat?: number;
	brightness?: number;
	contrast?: number;
	saturation?: number;
	gamma?: number;
}

export interface KomorebiProCodecTuning {
	nativePreset?: string;
	profile?: string;
	level?: string;
	tune?: string;
	cqpValue?: number;
	maxrateKbps?: number;
	bufsizeKbps?: number;
	gopFrames?: number;
	keyintMin?: number;
	bframes?: number;
	refs?: number;
	x265AqMode?: number;
	x265AqStrength?: number;
	x265NoSao?: boolean;
	svtFilmGrain?: number;
	nvencLookahead?: number;
	nvencMultipass?: 'auto' | 'disabled' | 'qres' | 'fullres';
	privateEncoderParams?: string;
}

export interface KomorebiVideoPreset {
	scene: KomorebiVideoScene;
	codec: KomorebiVideoCodec;
	quality: KomorebiQuality;
	container: KomorebiVideoContainer;
	audioSource: KomorebiAudioSource;
	aspectRatio?: KomorebiVideoAspectRatio;
	resolution?: KomorebiVideoResolution;
	customWidth?: number;
	customHeight?: number;
	scaleMode?: KomorebiScaleMode;
	cropRect?: KomorebiCropRect;
	frameRate?: KomorebiFrameRate;
	/** @deprecated Kept for old persisted settings. Use frameRate instead. */
	gifFps?: KomorebiGifFps;
	encodeSpeed?: KomorebiEncodeSpeed;
	hardwareEncoder?: KomorebiHardwareEncoder;
	rateControlMode?: KomorebiRateControlMode;
	twoPass?: boolean;
	customCrf?: number;
	targetVideoBitrateKbps?: number;
	targetSizeMB?: number;
	pixelFormat?: KomorebiPixelFormatMode;
	proPixelFormat?: KomorebiProPixelFormat;
	scaleAlgorithm?: KomorebiScaleAlgorithm;
	rotate?: KomorebiRotateMode;
	flip?: KomorebiFlipMode;
	playbackSpeed?: number;
	hdrToSdr?: boolean;
	deinterlace?: boolean;
	debandMode?: KomorebiFilterStrength;
	denoiseMode?: KomorebiFilterStrength;
	denoiseEngine?: 'hqdn3d' | 'nlmeans';
	sharpenMode?: KomorebiFilterStrength;
	sharpenStrength?: number;
	customVideoFilter?: string;
	watermark?: KomorebiWatermarkConfig;
	privacyBoxes?: KomorebiPrivacyBox[];
	color?: KomorebiColorConfig;
	proCodec?: KomorebiProCodecTuning;
	keyintMode?: KomorebiKeyintMode;
	audioStreamIndex?: 'auto' | 'all' | number;
	audioCodec?: KomorebiVideoAudioCodec;
	audioBitrateKbps?: number;
	audioChannels?: 'source' | 1 | 2 | 3 | 6 | 8;
	audioSampleRate?: 'source' | 22050 | 44100 | 48000 | 96000;
	audioLoudnorm?: boolean;
	loudnormTargetI?: number;
	loudnormTruePeak?: number;
	audioOffsetMs?: number;
	audioDenoise?: boolean;
	audioTrimSilence?: boolean;
	audioFadeSec?: number;
	audioFadeOutSec?: number;
	keepChapters?: boolean;
	maxMuxingQueueSize?: number;
	subtitleMode?: KomorebiSubtitleMode;
	burnSubtitleMode?: KomorebiBurnSubtitleMode;
	embeddedSubtitleIndex?: number;
	externalSubtitlePath?: string;
	keepMetadata?: boolean;
	faststart?: boolean;
	trimStart?: string;
	trimEnd?: string;
	extraFfmpegArgs?: string;
	externalAudio?: string;
	outputDir?: string;
	outputNameTemplate?: string;
}

export interface KomorebiAudioPreset {
	scene?: KomorebiAudioScene;
	format: KomorebiAudioFormat;
	quality: KomorebiQuality;
	customBitrateKbps?: number;
	sampleRate?: 'source' | 22050 | 44100 | 48000 | 96000;
	channels?: 'source' | 1 | 2 | 6;
	loudnorm?: boolean;
	audioDenoise?: boolean;
	trimSilence?: boolean;
	fadeSec?: number;
	volumeDb?: number;
	keepMetadata?: boolean;
	trimStart?: string;
	trimEnd?: string;
	extraFfmpegArgs?: string;
	outputDir?: string;
	outputNameTemplate?: string;
}

export interface KomorebiRemuxPreset {
	container: KomorebiRemuxContainer;
	audioSource?: 'source' | 'external';
	aspectRatio?: KomorebiVideoAspectRatio;
	resolution?: KomorebiVideoResolution;
	frameRate?: KomorebiFrameRate;
	encodeSpeed?: KomorebiEncodeSpeed;
	subtitleMode?: KomorebiSubtitleMode;
	keepMetadata?: boolean;
	faststart?: boolean;
	trimStart?: string;
	trimEnd?: string;
	externalAudio?: string;
	outputDir?: string;
	outputNameTemplate?: string;
}

export interface KomorebiVideoSceneDefinition {
	value: KomorebiVideoScene;
	crfOffset: number;
	bitrateFactor: number;
	recommended: Partial<KomorebiVideoPreset>;
}

export interface KomorebiAudioSceneDefinition {
	value: KomorebiAudioScene;
	recommended: Partial<KomorebiAudioPreset>;
}

export const komorebiVideoSceneCatalog: KomorebiVideoSceneDefinition[] = [
	{
		value: 'general',
		crfOffset: 0,
		bitrateFactor: 0.94,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			pixelFormat: 'auto',
			frameRate: 'auto',
			resolution: 'source',
			keyintMode: 'auto',
			faststart: true,
		},
	},
	{
		value: 'anime',
		crfOffset: 0,
		bitrateFactor: 0.86,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			pixelFormat: 'auto',
			frameRate: 'auto',
			resolution: 'source',
			keyintMode: 'auto',
			faststart: true,
		},
	},
	{
		value: 'screen',
		crfOffset: 0,
		bitrateFactor: 0.78,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			pixelFormat: 'auto',
			frameRate: 'auto',
			resolution: 'source',
			keyintMode: 'standard',
			faststart: true,
		},
	},
	{
		value: 'live',
		crfOffset: 0,
		bitrateFactor: 1.0,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			pixelFormat: 'auto',
			frameRate: 'auto',
			resolution: 'source',
			keyintMode: 'auto',
			faststart: true,
		},
	},
	{
		value: 'cinema',
		crfOffset: -2,
		bitrateFactor: 1.15,
		recommended: {
			codec: 'hevc',
			container: 'mkv',
			quality: 1,
			pixelFormat: '10bit',
			frameRate: 'auto',
			resolution: 'source',
			subtitleMode: 'auto',
			keyintMode: 'auto',
		},
	},
	{
		value: 'social',
		crfOffset: 0,
		bitrateFactor: 0.92,
		recommended: {
			codec: 'h264',
			container: 'mp4',
			quality: 2,
			pixelFormat: '8bit',
			frameRate: 'auto',
			resolution: 'source',
			audioCodec: 'aac',
			audioBitrateKbps: 128,
			faststart: true,
		},
	},
	{
		value: 'lecture',
		crfOffset: 2,
		bitrateFactor: 0.56,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 3,
			pixelFormat: '8bit',
			frameRate: 24,
			resolution: 'source',
			audioChannels: 1,
			audioBitrateKbps: 64,
			keyintMode: 'long',
			faststart: true,
		},
	},
	{
		value: 'archive',
		crfOffset: 3,
		bitrateFactor: 0.65,
		recommended: {
			codec: 'hevc',
			container: 'mp4',
			quality: 3,
			pixelFormat: '8bit',
			frameRate: 'auto',
			resolution: 'source',
			audioBitrateKbps: 64,
			keyintMode: 'long',
			faststart: true,
		},
	},
	{
		value: 'mastering',
		crfOffset: -3,
		bitrateFactor: 1.45,
		recommended: {
			codec: 'h264',
			container: 'mov',
			quality: 1,
			pixelFormat: '8bit',
			frameRate: 'auto',
			resolution: 'source',
			audioCodec: 'aac',
			audioBitrateKbps: 256,
			keyintMode: 'short',
			faststart: true,
		},
	},
];

export const komorebiAudioSceneCatalog: KomorebiAudioSceneDefinition[] = [
	{
		value: 'music',
		recommended: { format: 'mp3', quality: 2, sampleRate: 'source', channels: 'source', loudnorm: false, customBitrateKbps: undefined },
	},
	{
		value: 'lossless',
		recommended: { format: 'flac', quality: 1, sampleRate: 'source', channels: 'source', loudnorm: false, customBitrateKbps: undefined },
	},
	{
		value: 'voice',
		recommended: { format: 'opus', quality: 3, sampleRate: 48000, channels: 1, loudnorm: true, customBitrateKbps: 64 },
	},
	{
		value: 'compact',
		recommended: { format: 'aac', quality: 3, sampleRate: 44100, channels: 2, loudnorm: false, customBitrateKbps: 96 },
	},
];

export const getKomorebiVideoSceneDefinition = (scene?: KomorebiVideoScene): KomorebiVideoSceneDefinition => (
	komorebiVideoSceneCatalog.find((item) => item.value === scene) || komorebiVideoSceneCatalog[0]
);

export const getKomorebiAudioSceneDefinition = (scene?: KomorebiAudioScene): KomorebiAudioSceneDefinition => (
	komorebiAudioSceneCatalog.find((item) => item.value === scene) || komorebiAudioSceneCatalog[0]
);

export interface KomorebiMediaHints {
	durationSec?: number;
	hasVideo?: boolean;
	hasAudio?: boolean;
	videoCodec?: string;
	audioCodec?: string;
	videoFps?: number;
	videoBitrate?: number;
	videoPixelFormat?: string;
	videoWidth?: number;
	videoHeight?: number;
	codedVideoWidth?: number;
	codedVideoHeight?: number;
	rotationDegrees?: number;
	videoIsHdr?: boolean;
	videoHdrTransfer?: 'smpte2084' | 'arib-std-b67';
	videoIsInterlaced?: boolean;
	videoInfoText?: string;
	hasRotation?: boolean;
	audioBitrate?: number;
	audioChannels?: number;
	audioSampleRate?: number;
	audioStreamCount?: number;
	subtitleStreamCount?: number;
	subtitleCodecs?: string[];
	demuxer?: string;
}

export type KomorebiAmfRateControlFallback = 'cqp' | 'vbr';

export interface KomorebiFFmpegBuildOptions {
	excludeEncoders?: string[];
	disableHwDecode?: boolean;
	disableNvencBFrames?: boolean;
	amfRateControlFallback?: KomorebiAmfRateControlFallback;
	twoPassStage?: {
		pass: 1 | 2;
		logFilePrefix: string;
	};
}

export const defaultKomorebiVideoPreset: KomorebiVideoPreset = {
	scene: 'general',
	codec: 'hevc',
	quality: 2,
	container: 'mp4',
	audioSource: 'source',
	aspectRatio: 'source',
	resolution: 'source',
	scaleMode: 'pad',
	frameRate: 'auto',
	gifFps: 'auto',
	encodeSpeed: 'balanced',
	hardwareEncoder: 'auto',
	rateControlMode: 'auto',
	pixelFormat: 'auto',
	rotate: 'none',
	flip: 'none',
	playbackSpeed: 1,
	hdrToSdr: false,
	deinterlace: false,
	keyintMode: 'auto',
	audioStreamIndex: 'auto',
	audioCodec: 'auto',
	audioChannels: 'source',
	audioSampleRate: 'source',
	audioLoudnorm: false,
	subtitleMode: 'auto',
	burnSubtitleMode: 'none',
	embeddedSubtitleIndex: 0,
	externalSubtitlePath: '',
	keepMetadata: true,
	faststart: true,
	trimStart: '',
	trimEnd: '',
	extraFfmpegArgs: '',
	externalAudio: '',
	outputDir: '',
	outputNameTemplate: '',
};

export const defaultKomorebiAudioPreset: KomorebiAudioPreset = {
	scene: 'music',
	format: 'mp3',
	quality: 2,
	sampleRate: 'source',
	channels: 'source',
	loudnorm: false,
	volumeDb: 0,
	keepMetadata: true,
	trimStart: '',
	trimEnd: '',
	extraFfmpegArgs: '',
	outputDir: '',
	outputNameTemplate: '',
};

export const defaultKomorebiRemuxPreset: KomorebiRemuxPreset = {
	container: 'mp4',
	audioSource: 'source',
	aspectRatio: 'source',
	resolution: 'source',
	frameRate: 'auto',
	encodeSpeed: 'balanced',
	subtitleMode: 'auto',
	keepMetadata: true,
	faststart: true,
	trimStart: '',
	trimEnd: '',
	externalAudio: '',
	outputDir: '',
	outputNameTemplate: '',
};

const qualityCrf: Record<KomorebiQuality, number> = {
	1: 19,
	2: 23,
	3: 27,
	4: 31,
};

const audioBitrates: Record<KomorebiQuality, string> = {
	1: '320k',
	2: '192k',
	3: '128k',
	4: '64k',
};

export const komorebiAmvFrameRates = [10, 15, 25, 30] as const;
type KomorebiAmvFrameRate = typeof komorebiAmvFrameRates[number];
export const komorebiAmvQualityProfiles: Record<KomorebiQuality, {
	resolution: KomorebiVideoResolution;
	frameRate: KomorebiAmvFrameRate;
	qscale: string;
}> = {
	1: { resolution: '240p', frameRate: 15, qscale: '3' },
	2: { resolution: '120p', frameRate: 10, qscale: '6' },
	3: { resolution: '96p', frameRate: 10, qscale: '12' },
	4: { resolution: '72p', frameRate: 10, qscale: '20' },
};

export const komorebiMpeg4QualityQscale: Record<KomorebiQuality, string> = {
	1: '4',
	2: '7',
	3: '12',
	4: '18',
};

export const komorebiVideoAudioBitratesKbps: Record<KomorebiQuality, number> = {
	1: 192,
	2: 128,
	3: 96,
	4: 64,
};

export const getKomorebiVideoAudioBitrateKbps = (
	preset: Pick<KomorebiVideoPreset, 'container' | 'codec' | 'quality' | 'audioSource' | 'audioCodec' | 'audioBitrateKbps'>,
	hints?: Pick<KomorebiMediaHints, 'hasAudio' | 'audioBitrate'>,
): number => {
	if (preset.container === 'gif') {
		return 0;
	}
	if (preset.container === 'amv' || preset.codec === 'amv') {
		return 88.2;
	}
	if (preset.audioSource === 'none') {
		return 0;
	}
	if (preset.audioSource === 'source' && hints?.hasAudio === false) {
		return 0;
	}
	if (preset.audioCodec === 'flac') {
		return 900;
	}
	if (preset.audioCodec === 'copy') {
		return Number.isFinite(hints?.audioBitrate) && hints!.audioBitrate! > 0 ? Math.round(hints!.audioBitrate!) : 192;
	}
	if (typeof preset.audioBitrateKbps === 'number' && Number.isFinite(preset.audioBitrateKbps) && preset.audioBitrateKbps > 0) {
		return Math.round(preset.audioBitrateKbps);
	}
	const target = komorebiVideoAudioBitratesKbps[preset.quality || 2] || 128;
	if (
		preset.audioSource === 'source'
		&& Number.isFinite(hints?.audioBitrate)
		&& hints!.audioBitrate! > 0
	) {
		return Math.min(target, Math.max(48, Math.round(hints!.audioBitrate!)));
	}
	return target;
};
export const defaultKomorebiAmvFrameRate = komorebiAmvQualityProfiles[2].frameRate;
export const defaultKomorebiAmvResolution: KomorebiVideoResolution = komorebiAmvQualityProfiles[2].resolution;
export const defaultKomorebiAviFrameRate: KomorebiFrameRate = 10;
export const defaultKomorebiAviResolution: KomorebiVideoResolution = '240p';

export const getKomorebiAmvQualityProfile = (quality: KomorebiQuality | undefined = 2) => (
	komorebiAmvQualityProfiles[quality || 2] || komorebiAmvQualityProfiles[2]
);

export const isKomorebiAmvQualityResolution = (resolution: unknown): resolution is KomorebiVideoResolution => (
	Object.values(komorebiAmvQualityProfiles).some((profile) => profile.resolution === resolution)
);

export const isKomorebiAmvQualityFrameRate = (frameRate: unknown): frameRate is KomorebiFrameRate => (
	Object.values(komorebiAmvQualityProfiles).some((profile) => profile.frameRate === frameRate)
);

export const isKomorebiAmvFrameRate = (frameRate: unknown): frameRate is KomorebiAmvFrameRate => (
	typeof frameRate === 'number' && (komorebiAmvFrameRates as readonly number[]).includes(frameRate)
);

export const getKomorebiAmvFrameRate = (frameRate: KomorebiFrameRate | undefined = 'auto'): KomorebiAmvFrameRate => (
	isKomorebiAmvFrameRate(frameRate) ? frameRate : defaultKomorebiAmvFrameRate
);

const getKomorebiAmvAudioBlockSize = (frameRate: KomorebiFrameRate | undefined = 'auto') => `${Math.round(22050 / getKomorebiAmvFrameRate(frameRate))}`;

const gifProfileDefaults = (quality: KomorebiQuality) => {
	switch (quality) {
		case 1:
			return { fps: 15, width: 480, colors: 96, bayerScale: 4 };
		case 2:
			return { fps: 12, width: 360, colors: 64, bayerScale: 5 };
		case 3:
			return { fps: 8, width: 280, colors: 48, bayerScale: 5 };
		case 4:
		default:
			return { fps: 6, width: 200, colors: 32, bayerScale: 5 };
	}
};

export const komorebiGifMaxFps = 60;
export const komorebiFrameRateMaxFps = 240;

const roundFps = (fps: number) => Math.round(fps * 1000) / 1000;
const validFps = (fps?: number) => Number.isFinite(fps) && fps! > 0 ? fps! : undefined;
const capFps = (fps: number, sourceFps?: number, maxFps = komorebiFrameRateMaxFps) => {
	const sourceLimit = validFps(sourceFps) ?? maxFps;
	const capped = Math.min(Math.max(1, fps), sourceLimit, maxFps);
	return Math.max(0.1, roundFps(capped));
};

const normalizeKomorebiFrameRateValue = (
	frameRate: KomorebiFrameRate | string | number | null | undefined,
	fallback: KomorebiFrameRate = 'auto',
): KomorebiFrameRate => {
	if (frameRate === 'auto' || frameRate === undefined || frameRate === null) {
		return frameRate === 'auto' ? 'auto' : fallback;
	}
	const numeric = typeof frameRate === 'number' ? frameRate : Number(frameRate);
	return komorebiFrameRateOptions.some((item) => item.value === numeric)
		? numeric as KomorebiFrameRate
		: fallback;
};

export const getKomorebiPresetFrameRate = (
	preset: Pick<KomorebiVideoPreset, 'frameRate' | 'gifFps'> | Pick<KomorebiRemuxPreset, 'frameRate'>,
): KomorebiFrameRate => normalizeKomorebiFrameRateValue(
	'frameRate' in preset ? preset.frameRate : undefined,
	'gifFps' in preset ? normalizeKomorebiFrameRateValue(preset.gifFps, 'auto') : 'auto',
);

export const getKomorebiEffectiveFrameRate = (
	frameRate: KomorebiFrameRate | undefined = 'auto',
	sourceFps?: number,
	maxFps = komorebiFrameRateMaxFps,
) => {
	if (frameRate === 'auto' || frameRate === undefined) {
		return undefined;
	}
	return capFps(Number(frameRate) || maxFps, sourceFps, maxFps);
};

export const getKomorebiRecommendedFrameRate = (
	preset: Pick<KomorebiVideoPreset, 'container' | 'quality' | 'frameRate' | 'gifFps'> | Pick<KomorebiRemuxPreset, 'container' | 'frameRate'>,
	sourceFps?: number,
	mode: 'video' | 'remux' = 'video',
) => {
	const source = validFps(sourceFps);
	const container = 'container' in preset ? preset.container : undefined;
	if (container === 'amv') {
		const quality = 'quality' in preset ? preset.quality : 2;
		const profile = getKomorebiAmvQualityProfile(quality || 2);
		const frameRate = 'frameRate' in preset ? preset.frameRate : undefined;
		return frameRate === 'auto' || frameRate === undefined ? profile.frameRate : getKomorebiAmvFrameRate(frameRate);
	}
	if (container === 'gif') {
		const quality = 'quality' in preset ? preset.quality : 2;
		return capFps(gifProfileDefaults(quality || 2).fps, source, komorebiGifMaxFps);
	}
	if (!source) {
		return undefined;
	}
	if (mode === 'remux') {
		return capFps(source, source);
	}
	const quality = 'quality' in preset ? preset.quality : 2;
	const qualityCaps: Record<KomorebiQuality, number> = {
		1: 120,
		2: 60,
		3: 30,
		4: 24,
	};
	const target = Math.min(source, qualityCaps[quality || 2]);
	return capFps(target, source);
};

export const getKomorebiEffectiveGifFps = (
	quality: KomorebiQuality,
	gifFps: KomorebiGifFps | undefined = 'auto',
	sourceFps?: number,
) => {
	const defaultFps = gifProfileDefaults(quality).fps;
	const normalizedFps = normalizeKomorebiFrameRateValue(gifFps, 'auto');
	const requestedFps = normalizedFps === 'auto' || normalizedFps === undefined ? defaultFps : Number(normalizedFps);
	return capFps(requestedFps || defaultFps, sourceFps, komorebiGifMaxFps);
};

export const getKomorebiGifEncodeProfile = (
	quality: KomorebiQuality,
	gifFps?: KomorebiGifFps,
	sourceFps?: number,
) => {
	const profile = gifProfileDefaults(quality);
	return {
		...profile,
		fps: getKomorebiEffectiveGifFps(quality, gifFps, sourceFps),
	};
};

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

const aspectRatioValues: Record<Exclude<KomorebiVideoAspectRatio, 'source'>, number> = {
	'16:9': 16 / 9,
	'4:3': 4 / 3,
	'1:1': 1,
	'9:16': 9 / 16,
	'21:9': 21 / 9,
};

const resolutionHeights: Record<Exclude<KomorebiVideoResolution, 'source' | 'custom'>, number> = {
	'72p': 72,
	'96p': 96,
	'120p': 120,
	'240p': 240,
	'480p': 480,
	'720p': 720,
	'1080p': 1080,
	'1440p': 1440,
	'2160p': 2160,
};

export const parseKomorebiResolution = (resolution?: string, fallbackWidth = 1920, fallbackHeight = 1080) => {
	const fallback = { width: fallbackWidth, height: fallbackHeight };
	const match = getKomorebiResolutionText(resolution).match(/^(\d{2,5})x(\d{2,5})$/);
	if (!match) {
		return fallback;
	}
	const width = Number.parseInt(match[1], 10);
	const height = Number.parseInt(match[2], 10);
	const ratio = width / height;
	if (
		!Number.isFinite(width) ||
		!Number.isFinite(height) ||
		width < 16 ||
		height < 16 ||
		ratio < 0.2 ||
		ratio > 5
	) {
		return fallback;
	}
	return { width, height };
};

export const getKomorebiResolutionText = (resolution?: string) => {
	const source = `${resolution || ''}`;
	const matches = source.matchAll(/(?:^|[^\da-zA-Z])(\d{2,5})\s*x\s*(\d{2,5})(?=$|[^\da-zA-Z])/g);
	for (const match of matches) {
		const width = Number.parseInt(match[1], 10);
		const height = Number.parseInt(match[2], 10);
		const ratio = width / height;
		if (
			Number.isFinite(width) &&
			Number.isFinite(height) &&
			width >= 16 &&
			height >= 16 &&
			ratio >= 0.2 &&
			ratio <= 5
		) {
			return `${width}x${height}`;
		}
	}
	return '';
};

export const komorebiVideoAspectRatios: { value: KomorebiVideoAspectRatio; label: string }[] = [
	{ value: 'source', label: 'Source' },
	{ value: '16:9', label: '16:9' },
	{ value: '4:3', label: '4:3' },
	{ value: '1:1', label: '1:1' },
	{ value: '9:16', label: '9:16' },
	{ value: '21:9', label: '21:9' },
];

export const komorebiVideoResolutions: { value: KomorebiVideoResolution; label: string }[] = [
	{ value: 'source', label: 'Source' },
	{ value: '72p', label: '72p' },
	{ value: '96p', label: '96p' },
	{ value: '120p', label: '120p' },
	{ value: '240p', label: '240p' },
	{ value: '480p', label: '480p' },
	{ value: '720p', label: '720p' },
	{ value: '1080p', label: '1080p' },
	{ value: '1440p', label: '1440p' },
	{ value: '2160p', label: '2160p' },
	{ value: 'custom', label: 'Custom' },
];

export const komorebiFrameRateOptions: { value: KomorebiFrameRate; label: string }[] = [
	{ value: 'auto', label: 'Auto' },
	{ value: 5, label: '5 FPS' },
	{ value: 10, label: '10 FPS' },
	{ value: 12, label: '12 FPS' },
	{ value: 15, label: '15 FPS' },
	{ value: 24, label: '24 FPS' },
	{ value: 25, label: '25 FPS' },
	{ value: 30, label: '30 FPS' },
	{ value: 48, label: '48 FPS' },
	{ value: 50, label: '50 FPS' },
	{ value: 60, label: '60 FPS' },
	{ value: 75, label: '75 FPS' },
	{ value: 90, label: '90 FPS' },
	{ value: 100, label: '100 FPS' },
	{ value: 120, label: '120 FPS' },
	{ value: 144, label: '144 FPS' },
	{ value: 165, label: '165 FPS' },
	{ value: 240, label: '240 FPS' },
];

export const komorebiGifFpsOptions = komorebiFrameRateOptions;

export const komorebiEncodeSpeeds: { value: KomorebiEncodeSpeed; label: string }[] = [
	{ value: 'fast', label: 'Fast' },
	{ value: 'balanced', label: 'Balanced' },
	{ value: 'low', label: 'Low usage' },
];

export const komorebiHardwareEncoders: { value: KomorebiHardwareEncoder; label: string }[] = [
	{ value: 'auto', label: 'Auto' },
	{ value: 'nvidia', label: 'NVIDIA NVENC' },
	{ value: 'intel', label: 'Intel QSV' },
	{ value: 'amd', label: 'AMD AMF' },
	{ value: 'cpu', label: 'CPU' },
];

export const getKomorebiResolutionOptions = (
	aspectRatio: KomorebiVideoAspectRatio = 'source',
	sourceWidth = 1920,
	sourceHeight = 1080,
	sourceLabel = 'Source',
	customLabel = 'Custom',
) => komorebiVideoResolutions.map((item) => {
	if (item.value === 'source') {
		return { ...item, label: sourceLabel };
	}
	if (item.value === 'custom') {
		return { ...item, label: customLabel };
	}
	const { width, height } = getKomorebiOutputDimensions(
		sourceWidth,
		sourceHeight,
		{ aspectRatio, resolution: item.value, quality: 2 },
		'video',
	);
	return {
		...item,
		label: `${width}x${height}`,
	};
});

export const getKomorebiOutputDimensions = (
	sourceWidth: number,
	sourceHeight: number,
	preset: Pick<KomorebiVideoPreset, 'aspectRatio' | 'resolution' | 'quality' | 'customWidth' | 'customHeight'>,
	mode: 'video' | 'gif' = 'video',
) => {
	const safeWidth = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 1920;
	const safeHeight = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 1080;
	const aspectRatio = preset.aspectRatio || 'source';
	const resolution = preset.resolution || 'source';
	const rawSourceRatio = safeWidth / safeHeight;
	const sourceRatio = Number.isFinite(rawSourceRatio) && rawSourceRatio >= 0.2 && rawSourceRatio <= 5
		? rawSourceRatio
		: 16 / 9;
	const targetRatio = aspectRatio === 'source' ? sourceRatio : aspectRatioValues[aspectRatio];

	if (resolution === 'custom') {
		const cw = Number(preset.customWidth);
		const ch = Number(preset.customHeight);
		return {
			width: even(Number.isFinite(cw) && cw >= 16 ? Math.min(7680, cw) : safeWidth),
			height: even(Number.isFinite(ch) && ch >= 16 ? Math.min(4320, ch) : safeHeight),
		};
	}

	if (mode === 'gif' && resolution === 'source') {
		const profile = getKomorebiGifEncodeProfile(preset.quality || 2);
		const targetWidth = Math.min(safeWidth, profile.width);
		const targetHeight = aspectRatio === 'source' ? targetWidth / sourceRatio : targetWidth / targetRatio;
		return { width: even(targetWidth), height: even(targetHeight) };
	}

	if (resolution === 'source') {
		if (aspectRatio === 'source') {
			return { width: even(safeWidth), height: even(safeHeight) };
		}
		const targetWidth = Math.max(safeWidth, safeHeight * targetRatio);
		const targetHeight = Math.max(safeHeight, safeWidth / targetRatio);
		return { width: even(targetWidth), height: even(targetHeight) };
	}

	const targetHeight = resolutionHeights[resolution];
	return { width: even(targetHeight * targetRatio), height: even(targetHeight) };
};

const getKomorebiScaleFlags = (speed?: KomorebiEncodeSpeed, scaleAlgorithm?: KomorebiScaleAlgorithm) => {
	if (scaleAlgorithm && scaleAlgorithm !== 'auto') {
		return scaleAlgorithm;
	}
	if (speed === 'fast') {
		return 'fast_bilinear';
	}
	if (speed === 'low') {
		return 'bilinear';
	}
	return 'bicubic';
};

export const getKomorebiVideoTransformFilter = (
	preset: Pick<KomorebiVideoPreset, 'aspectRatio' | 'resolution' | 'encodeSpeed' | 'scaleMode' | 'scaleAlgorithm' | 'customWidth' | 'customHeight'>,
) => {
	const aspectRatio = preset.aspectRatio || 'source';
	const resolution = preset.resolution || 'source';
	const scaleMode = preset.scaleMode || 'pad';
	const scaleFlags = getKomorebiScaleFlags(preset.encodeSpeed, preset.scaleAlgorithm);

	if (resolution === 'custom') {
		const { width, height } = getKomorebiOutputDimensions(1920, 1080, { ...preset, quality: 2 } as KomorebiVideoPreset, 'video');
		if (scaleMode === 'stretch') {
			return `scale=${width}:${height}:flags=${scaleFlags},setsar=1`;
		}
		if (scaleMode === 'crop') {
			return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=${scaleFlags},crop=${width}:${height},setsar=1`;
		}
		return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${scaleFlags},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
	}

	if (aspectRatio === 'source' && resolution === 'source') {
		return '';
	}
	if (aspectRatio === 'source') {
		const height = resolutionHeights[resolution as Exclude<KomorebiVideoResolution, 'source' | 'custom'>];
		if (!height) {
			return '';
		}
		return `scale=-2:${height}:flags=${scaleFlags}`;
	}
	const ratio = aspectRatioValues[aspectRatio];
	if (!ratio) {
		return '';
	}
	if (resolution === 'source') {
		if (scaleMode === 'stretch') {
			return `scale='ceil(max(iw,ih*${ratio})/2)*2':'ceil(max(ih,iw/${ratio})/2)*2':flags=${scaleFlags},setsar=1`;
		}
		if (scaleMode === 'crop') {
			return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},crop=w='trunc(min(iw,ih*${ratio})/2)*2':h='trunc(min(ih,iw/${ratio})/2)*2',setsar=1`;
		}
		return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},pad=w='ceil(max(iw,ih*${ratio})/2)*2':h='ceil(max(ih,iw/${ratio})/2)*2':x='(ow-iw)/2':y='(oh-ih)/2':color=black,setsar=1`;
	}
	const { width, height } = getKomorebiOutputDimensions(1920, 1080, { ...preset, quality: 2 } as KomorebiVideoPreset, 'video');
	if (scaleMode === 'stretch') {
		return `scale=${width}:${height}:flags=${scaleFlags},setsar=1`;
	}
	if (scaleMode === 'crop') {
		return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},scale=${width}:${height}:force_original_aspect_ratio=increase:flags=${scaleFlags},crop=${width}:${height},setsar=1`;
	}
	return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${scaleFlags},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
};

const joinKomorebiVideoFilters = (...filters: Array<string | undefined>) => filters.filter(Boolean).join(',');

const isKomorebiEquivalentFrameRate = (left?: number, right?: number) => {
	if (!validFps(left) || !validFps(right)) {
		return false;
	}
	const tolerance = Math.max(0.001, Math.max(left!, right!) * 0.0001);
	return Math.abs(left! - right!) <= tolerance;
};

export const detectKomorebiHdrTransfer = (
	text?: string,
): { isHdr: boolean; transfer?: 'smpte2084' | 'arib-std-b67' } => {
	const raw = String(text || '');
	if (!raw) return { isHdr: false };
	// Strictly detect HDR transfer characteristics or HDR metadata; never misclassify BT.2020 SDR as PQ
	if (/arib-std-b67|\bhlg\b/i.test(raw)) {
		return { isHdr: true, transfer: 'arib-std-b67' };
	}
	if (/smpte2084|\bpq\b|dolby\s*vision|mastering\s*display|content\s*light\s*level/i.test(raw)) {
		return { isHdr: true, transfer: 'smpte2084' };
	}
	return { isHdr: false };
};

export const getKomorebiHdrToSdrFilter = (
	color?: KomorebiColorConfig,
	inputTransfer: 'smpte2084' | 'arib-std-b67' = 'smpte2084',
): string => {
	const algo = color?.tonemapAlgorithm || 'hable';
	const npl = Math.max(80, Math.min(250, Math.round(Number(color?.tonemapPeakNits) || 100)));
	const desat = Math.max(0, Math.min(1, Number.isFinite(color?.tonemapDesat) ? Number(color!.tonemapDesat) : 0));
	const tin = inputTransfer === 'arib-std-b67' ? 'arib-std-b67' : 'smpte2084';
	// Ensure even dimensions before zscale so odd-dimension videos never fail with zscale code 1027
	return `scale=trunc(iw/2)*2:trunc(ih/2)*2,zscale=tin=${tin}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=${npl}:p=bt2020:m=bt2020nc:r=tv,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=${algo}:desat=${desat},zscale=t=bt709:m=bt709:r=tv,format=yuv420p`;
};

const getKomorebiColorEqFilter = (color?: KomorebiColorConfig): string => {
	if (!color) return '';
	const b = Number.isFinite(color.brightness) ? Math.max(-0.5, Math.min(0.5, Number(color.brightness))) : 0;
	const c = Number.isFinite(color.contrast) ? Math.max(0.5, Math.min(2, Number(color.contrast))) : 1;
	const s = Number.isFinite(color.saturation) ? Math.max(0, Math.min(2.5, Number(color.saturation))) : 1;
	const g = Number.isFinite(color.gamma) ? Math.max(0.5, Math.min(2.5, Number(color.gamma))) : 1;
	if (Math.abs(b) < 0.005 && Math.abs(c - 1) < 0.005 && Math.abs(s - 1) < 0.005 && Math.abs(g - 1) < 0.005) {
		return '';
	}
	return `eq=brightness=${b.toFixed(2)}:contrast=${c.toFixed(2)}:saturation=${s.toFixed(2)}:gamma=${g.toFixed(2)}`;
};

const getKomorebiRotateFlipFilter = (rotate?: KomorebiRotateMode, flip?: KomorebiFlipMode): string => {
	const parts: string[] = [];
	if (rotate === '90') parts.push('transpose=1');
	else if (rotate === '180') parts.push('transpose=2,transpose=2');
	else if (rotate === '270') parts.push('transpose=2');
	if (flip === 'hflip') parts.push('hflip');
	else if (flip === 'vflip') parts.push('vflip');
	return parts.join(',');
};

const getKomorebiBurnSubtitleFilter = (
	preset: Pick<KomorebiVideoPreset, 'burnSubtitleMode' | 'embeddedSubtitleIndex' | 'externalSubtitlePath'>,
	primaryInputPath?: string,
	trimStartSec?: number,
	playbackSpeed = 1,
): string => {
	let subFilter = '';
	if (preset.burnSubtitleMode === 'external' && preset.externalSubtitlePath?.trim()) {
		const escaped = escapeFfmpegSubtitlePath(preset.externalSubtitlePath);
		subFilter = escaped ? `subtitles=filename=${escaped}` : '';
	} else if (preset.burnSubtitleMode === 'embedded' && primaryInputPath?.trim()) {
		const escaped = escapeFfmpegSubtitlePath(primaryInputPath);
		const idx = Math.max(0, Math.floor(Number(preset.embeddedSubtitleIndex) || 0));
		subFilter = escaped ? `subtitles=filename=${escaped}:si=${idx}` : '';
	}
	if (!subFilter) return '';
	const shift = typeof trimStartSec === 'number' && Number.isFinite(trimStartSec) && trimStartSec > 0.05
		? Math.round(trimStartSec * 1000) / 1000
		: 0;
	const speed = Number.isFinite(playbackSpeed) && Math.abs(playbackSpeed - 1) >= 0.01
		? Math.round(Math.max(0.25, Math.min(4, playbackSpeed)) * 1000) / 1000
		: 1;
	if (speed !== 1) {
		const forwardPts = shift > 0 ? `PTS*${speed}+${shift}/TB` : `PTS*${speed}`;
		const backPts = shift > 0 ? `(PTS-${shift}/TB)/${speed}` : `PTS/${speed}`;
		return `setpts=${forwardPts},${subFilter},setpts=${backPts}`;
	}
	if (shift > 0) {
		return `setpts=PTS+${shift}/TB,${subFilter},setpts=PTS-STARTPTS`;
	}
	return subFilter;
};

const getKomorebiCropRectFilter = (cropRect?: KomorebiCropRect): string => {
	if (!cropRect) {
		return '';
	}
	const w = Math.floor(Number(cropRect.width) / 2) * 2;
	const h = Math.floor(Number(cropRect.height) / 2) * 2;
	const x = Math.max(0, Math.floor(Number(cropRect.x) || 0));
	const y = Math.max(0, Math.floor(Number(cropRect.y) || 0));
	if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16) {
		return '';
	}
	// Clamp dynamically against iw/ih so applying a crop to a smaller-resolution file never exits with -22
	return `crop=w='max(16\\,min(${w}\\,trunc((iw-min(${x}\\,max(0\\,iw-16)))/2)*2))':h='max(16\\,min(${h}\\,trunc((ih-min(${y}\\,max(0\\,ih-16)))/2)*2))':x='min(${x}\\,max(0\\,iw-16))':y='min(${y}\\,max(0\\,ih-16))'`;
};

const getKomorebiEnhanceFilters = (
	preset: Pick<KomorebiVideoPreset, 'debandMode' | 'denoiseMode' | 'denoiseEngine' | 'sharpenMode' | 'sharpenStrength' | 'customVideoFilter'>,
): string => {
	const parts: string[] = [];
	if (preset.debandMode === 'light') {
		parts.push('deband=1thr=0.02:2thr=0.02:3thr=0.02:blur=1');
	} else if (preset.debandMode === 'strong') {
		parts.push('deband=1thr=0.05:2thr=0.05:3thr=0.05:blur=1');
	}
	if (preset.denoiseMode === 'light') {
		parts.push(preset.denoiseEngine === 'nlmeans' ? 'nlmeans=s=2.0:p=5:r=9' : 'hqdn3d=1.5:1.5:6:6');
	} else if (preset.denoiseMode === 'strong') {
		parts.push(preset.denoiseEngine === 'nlmeans' ? 'nlmeans=s=4.5:p=7:r=11' : 'hqdn3d=4:3:6:4.5');
	}
	if (typeof preset.sharpenStrength === 'number' && Number.isFinite(preset.sharpenStrength) && preset.sharpenStrength > 0.01) {
		parts.push(`cas=strength=${Math.max(0.05, Math.min(1, preset.sharpenStrength)).toFixed(2)}`);
	} else if (preset.sharpenMode === 'light') {
		parts.push('cas=strength=0.25');
	} else if (preset.sharpenMode === 'strong') {
		parts.push('cas=strength=0.55');
	}
	if (preset.customVideoFilter?.trim()) {
		const cleaned = preset.customVideoFilter.trim().replace(/[\r\n\0;|`]/g, '');
		if (cleaned) parts.push(cleaned);
	}
	return parts.join(',');
};

const getDrawtextPositionExpr = (wm?: KomorebiWatermarkConfig): string => {
	if (typeof wm?.xPercent === 'number' && Number.isFinite(wm.xPercent) && typeof wm?.yPercent === 'number' && Number.isFinite(wm.yPercent)) {
		const xp = Math.max(0, Math.min(100, wm.xPercent)) / 100;
		const yp = Math.max(0, Math.min(100, wm.yPercent)) / 100;
		return `x=max(0\\,min(w-tw\\,w*${xp.toFixed(4)}-tw/2)):y=max(0\\,min(h-th\\,h*${yp.toFixed(4)}-th/2))`;
	}
	switch (wm?.position) {
		case 'top-left': return 'x=24:y=24';
		case 'top-right': return 'x=w-tw-24:y=24';
		case 'bottom-left': return 'x=24:y=h-th-24';
		case 'center': return 'x=(w-tw)/2:y=(h-th)/2';
		case 'bottom-right':
		default:
			return 'x=w-tw-24:y=h-th-24';
	}
};

const getOverlayPositionExpr = (wm?: KomorebiWatermarkConfig): string => {
	if (typeof wm?.xPercent === 'number' && Number.isFinite(wm.xPercent) && typeof wm?.yPercent === 'number' && Number.isFinite(wm.yPercent)) {
		const xp = Math.max(0, Math.min(100, wm.xPercent)) / 100;
		const yp = Math.max(0, Math.min(100, wm.yPercent)) / 100;
		return `max(0\\,min(main_w-overlay_w\\,main_w*${xp.toFixed(4)}-overlay_w/2)):max(0\\,min(main_h-overlay_h\\,main_h*${yp.toFixed(4)}-overlay_h/2))`;
	}
	switch (wm?.position) {
		case 'top-left': return '24:24';
		case 'top-right': return 'main_w-overlay_w-24:24';
		case 'bottom-left': return '24:main_h-overlay_h-24';
		case 'center': return '(main_w-overlay_w)/2:(main_h-overlay_h)/2';
		case 'bottom-right':
		default:
			return 'main_w-overlay_w-24:main_h-overlay_h-24';
	}
};

const escapeDrawtextValue = (raw: string): string => String(raw || '')
	.replace(/[\r\n\0]/g, ' ')
	.replace(/\\/g, '\\\\\\\\')
	.replace(/:/g, '\\\\:')
	.replace(/'/g, "\\\\'")
	.replace(/([[\],;])/g, '\\$1');

const getKomorebiTextWatermarkFilter = (wm?: KomorebiWatermarkConfig): string => {
	if (!wm || wm.mode !== 'text' || !wm.text?.trim()) {
		return '';
	}
	const text = escapeDrawtextValue(wm.text.trim().slice(0, 120));
	const size = Math.max(12, Math.min(96, Math.round(Number(wm.fontSize) || 28)));
	const alpha = Math.max(0.1, Math.min(1, Number(wm.opacity) || 0.72)).toFixed(2);
	const rawColor = (wm.color || 'white').trim();
	const safeColor = /^(?:#?[0-9a-fA-F]{6}|white|black|yellow|red|cyan|lime)$/i.test(rawColor) ? rawColor : 'white';
	const pos = getDrawtextPositionExpr(wm);
	const fontFile = escapeFfmpegSubtitlePath('C:/Windows/Fonts/msyh.ttc');
	return `drawtext=fontfile=${fontFile}:expansion=none:text=${text}:fontsize=${size}:fontcolor=${safeColor}@${alpha}:shadowcolor=black@0.5:shadowx=2:shadowy=2:${pos}`;
};

const getKomorebiSolidPrivacyFilters = (boxes?: KomorebiPrivacyBox[]): string => {
	if (!Array.isArray(boxes) || !boxes.length) return '';
	return boxes
		.filter((b) => b.style === 'solid' && b.width >= 16 && b.height >= 16)
		.slice(0, 8)
		.map((b) => `drawbox=x=${Math.max(0, Math.floor(b.x))}:y=${Math.max(0, Math.floor(b.y))}:w=${Math.floor(b.width / 2) * 2}:h=${Math.floor(b.height / 2) * 2}:color=black@1.0:t=fill`)
		.join(',');
};

const getKomorebiPreMaskVideoFilter = (
	preset: Pick<KomorebiVideoPreset, 'container' | 'deinterlace' | 'privacyBoxes'>,
) => joinKomorebiVideoFilters(
	preset.deinterlace && preset.container !== 'amv' ? 'bwdif=0:-1:1' : '',
	getKomorebiSolidPrivacyFilters(preset.privacyBoxes),
);

const collectActiveRegionPrivacyBoxes = (
	preset?: Pick<KomorebiVideoPreset, 'privacyBoxes' | 'watermark'>,
): KomorebiPrivacyBox[] => {
	if (!preset) return [];
	const out: KomorebiPrivacyBox[] = [];
	if (Array.isArray(preset.privacyBoxes) && preset.privacyBoxes.length) {
		for (const box of preset.privacyBoxes) {
			if ((box.style === 'blur' || box.style === 'mosaic') && box.width >= 16 && box.height >= 16) {
				out.push(box);
			}
		}
	} else if (preset.watermark?.mode === 'blur' && preset.watermark.blurRect && preset.watermark.blurRect.width >= 16 && preset.watermark.blurRect.height >= 16) {
		out.push({ ...preset.watermark.blurRect, style: 'blur', strength: 5 });
	}
	return out.slice(0, 8);
};

const appendRegionPrivacyMaskStages = (
	stages: string[],
	startLabel: string,
	boxes: KomorebiPrivacyBox[],
	prefix = 'v',
	sourceWidth?: number,
	sourceHeight?: number,
): string => {
	let currentLabel = startLabel;
	for (let idx = 0; idx < boxes.length; idx++) {
		const box = boxes[idx];
		const maxW = sourceWidth && sourceWidth >= 16 ? sourceWidth : undefined;
		const maxH = sourceHeight && sourceHeight >= 16 ? sourceHeight : undefined;
		let bx = Math.max(0, Math.floor(box.x));
		let by = Math.max(0, Math.floor(box.y));
		if (maxW !== undefined && bx >= maxW - 16) bx = Math.max(0, maxW - 16);
		if (maxH !== undefined && by >= maxH - 16) by = Math.max(0, maxH - 16);
		let bw = Math.max(16, Math.floor(box.width / 2) * 2);
		let bh = Math.max(16, Math.floor(box.height / 2) * 2);
		if (maxW !== undefined) bw = Math.max(16, Math.floor(Math.min(bw, maxW - bx) / 2) * 2);
		if (maxH !== undefined) bh = Math.max(16, Math.floor(Math.min(bh, maxH - by) / 2) * 2);
		const strength = Math.max(1, Math.min(10, Math.round(Number(box.strength) || 5)));
		const nextLabel = `${prefix}stage${idx + 1}`;
		const cropExpr = `crop=w='max(16\\,min(${bw}\\,trunc((iw-min(${bx}\\,max(0\\,iw-16)))/2)*2))':h='max(16\\,min(${bh}\\,trunc((ih-min(${by}\\,max(0\\,ih-16)))/2)*2))':x='min(${bx}\\,max(0\\,iw-16))':y='min(${by}\\,max(0\\,ih-16))'`;
		const overlayX = `min(${bx}\\,max(0\\,main_w-overlay_w))`;
		const overlayY = `min(${by}\\,max(0\\,main_h-overlay_h))`;
		if (box.style === 'mosaic') {
			const divisor = Math.max(4, Math.min(32, strength * 3));
			stages.push(`[${currentLabel}]split[${prefix}b${idx}][${prefix}s${idx}]`);
			stages.push(`[${prefix}s${idx}]${cropExpr},split[${prefix}c0_${idx}][${prefix}c1_${idx}]`);
			stages.push(`[${prefix}c0_${idx}]scale=max(2\\,trunc(iw/${divisor})):max(2\\,trunc(ih/${divisor})):flags=neighbor[${prefix}m0_${idx}]`);
			stages.push(`[${prefix}m0_${idx}][${prefix}c1_${idx}]scale2ref=flags=neighbor[${prefix}m${idx}][${prefix}null_${idx}]`);
			stages.push(`[${prefix}null_${idx}]nullsink`);
			stages.push(`[${prefix}b${idx}][${prefix}m${idx}]overlay=${overlayX}:${overlayY}:format=auto[${nextLabel}]`);
		} else {
			const maxSafeRadius = Math.max(1, Math.floor(Math.min(bw, bh) / 4));
			const radius = Math.max(1, Math.min(strength * 3, maxSafeRadius));
			stages.push(`[${currentLabel}]split[${prefix}b${idx}][${prefix}s${idx}]`);
			stages.push(`[${prefix}s${idx}]${cropExpr},boxblur=luma_radius='min(${radius}\\,min(w\\,h)/2)':chroma_radius='min(${radius}\\,min(cw\\,ch)/2)':luma_power=2:chroma_power=2[${prefix}m${idx}]`);
			stages.push(`[${prefix}b${idx}][${prefix}m${idx}]overlay=${overlayX}:${overlayY}:format=auto[${nextLabel}]`);
		}
		currentLabel = nextLabel;
	}
	return currentLabel;
};

const getKomorebiPostMaskVideoFilter = (
	preset: Pick<KomorebiVideoPreset, 'container' | 'quality' | 'aspectRatio' | 'resolution' | 'customWidth' | 'customHeight' | 'scaleMode' | 'scaleAlgorithm' | 'cropRect' | 'frameRate' | 'gifFps' | 'encodeSpeed' | 'hdrToSdr' | 'color' | 'debandMode' | 'denoiseMode' | 'denoiseEngine' | 'sharpenMode' | 'sharpenStrength' | 'customVideoFilter' | 'watermark' | 'rotate' | 'flip' | 'playbackSpeed' | 'burnSubtitleMode' | 'embeddedSubtitleIndex' | 'externalSubtitlePath'>,
	sourceFps?: number,
	mode: 'video' | 'remux' = 'video',
	primaryInputPath?: string,
	hdrTransfer?: 'smpte2084' | 'arib-std-b67',
	trimStartSec?: number,
) => {
	const frameRate = getKomorebiPresetFrameRate(preset);
	const recommendedFps = mode === 'remux' ? undefined : getKomorebiRecommendedFrameRate(preset, sourceFps, mode);
	const targetFps = preset.container === 'amv'
		? getKomorebiAmvFrameRate(frameRate)
		: frameRate === 'auto' ? recommendedFps : getKomorebiEffectiveFrameRate(frameRate, sourceFps);
	const fps = frameRate === 'auto' && preset.container !== 'gif' && preset.container !== 'amv' && isKomorebiEquivalentFrameRate(targetFps, sourceFps)
		? undefined
		: targetFps;
	const speed = preset.container !== 'amv' && typeof preset.playbackSpeed === 'number' && Number.isFinite(preset.playbackSpeed) && Math.abs(preset.playbackSpeed - 1) >= 0.01
		? Math.max(0.25, Math.min(4, preset.playbackSpeed))
		: 1;
	const speedFilter = speed !== 1 ? `setpts=PTS/${Math.round(speed * 1000) / 1000}` : '';
	const cropFilter = preset.container === 'amv' ? '' : getKomorebiCropRectFilter(preset.cropRect);
	const rotateFlip = preset.container === 'amv' ? '' : getKomorebiRotateFlipFilter(preset.rotate, preset.flip);
	const eqFilter = preset.container === 'amv' ? '' : getKomorebiColorEqFilter(preset.color);
	const enhance = preset.container === 'amv' ? '' : getKomorebiEnhanceFilters(preset);
	const burnSub = preset.container === 'amv' ? '' : getKomorebiBurnSubtitleFilter(preset, primaryInputPath, trimStartSec, speed);
	const textWm = preset.container === 'amv' ? '' : getKomorebiTextWatermarkFilter(preset.watermark);
	return joinKomorebiVideoFilters(
		cropFilter,
		rotateFlip,
		speedFilter,
		fps ? `fps=${fps}` : '',
		getKomorebiVideoTransformFilter(preset),
		preset.hdrToSdr && preset.container !== 'amv' ? getKomorebiHdrToSdrFilter(preset.color, hdrTransfer) : '',
		eqFilter,
		enhance,
		burnSub,
		textWm,
	);
};

export const getKomorebiVideoFilter = (
	preset: Pick<KomorebiVideoPreset, 'container' | 'quality' | 'aspectRatio' | 'resolution' | 'customWidth' | 'customHeight' | 'scaleMode' | 'scaleAlgorithm' | 'cropRect' | 'frameRate' | 'gifFps' | 'encodeSpeed' | 'deinterlace' | 'hdrToSdr' | 'color' | 'debandMode' | 'denoiseMode' | 'denoiseEngine' | 'sharpenMode' | 'sharpenStrength' | 'customVideoFilter' | 'watermark' | 'privacyBoxes' | 'rotate' | 'flip' | 'playbackSpeed' | 'burnSubtitleMode' | 'embeddedSubtitleIndex' | 'externalSubtitlePath'>,
	sourceFps?: number,
	mode: 'video' | 'remux' = 'video',
	primaryInputPath?: string,
	hdrTransfer?: 'smpte2084' | 'arib-std-b67',
	trimStartSec?: number,
) => joinKomorebiVideoFilters(
	getKomorebiPreMaskVideoFilter(preset),
	getKomorebiPostMaskVideoFilter(preset, sourceFps, mode, primaryInputPath, hdrTransfer, trimStartSec),
);

const getKomorebiGifTransformFilter = (preset: KomorebiVideoPreset, sourceFps?: number, sourceWidth = 1920, sourceHeight = 1080) => {
	const profile = getKomorebiGifEncodeProfile(preset.quality, getKomorebiPresetFrameRate(preset), sourceFps);
	const aspectRatio = preset.aspectRatio || 'source';
	const resolution = preset.resolution || 'source';
	const scaleFlags = getKomorebiScaleFlags(preset.encodeSpeed);
	if (resolution === 'custom') {
		const { width, height } = getKomorebiOutputDimensions(sourceWidth, sourceHeight, preset, 'gif');
		return `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${scaleFlags}`;
	}
	if (aspectRatio === 'source' && resolution === 'source') {
		return `scale='min(${profile.width},iw)':-2:flags=${scaleFlags}`;
	}
	if (aspectRatio === 'source') {
		const height = resolutionHeights[resolution as Exclude<KomorebiVideoResolution, 'source' | 'custom'>];
		if (!height) {
			return `scale='min(${profile.width},iw)':-2:flags=${scaleFlags}`;
		}
		return `scale=-2:${height}:flags=${scaleFlags}`;
	}
	const { width, height } = getKomorebiOutputDimensions(sourceWidth, sourceHeight, preset, 'gif');
	return `scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2':flags=${scaleFlags},scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=${scaleFlags},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
};

export const getKomorebiGifFilter = (quality: KomorebiQuality, progressProbe = false, preset?: KomorebiVideoPreset, sourceFps?: number, sourceWidth?: number, sourceHeight?: number, hdrTransfer?: 'smpte2084' | 'arib-std-b67') => {
	const profile = getKomorebiGifEncodeProfile(quality, preset ? getKomorebiPresetFrameRate(preset) : undefined, sourceFps);
	const probe = progressProbe ? ',showinfo' : '';
	const transform = preset ? getKomorebiGifTransformFilter(preset, sourceFps, sourceWidth, sourceHeight) : `scale='min(${profile.width},iw)':-2:flags=lanczos`;
	const preMaskFilter = preset ? getKomorebiPreMaskVideoFilter(preset) : '';
	const regionBoxes = collectActiveRegionPrivacyBoxes(preset);
	const gifSpeed = preset && typeof preset.playbackSpeed === 'number' && Number.isFinite(preset.playbackSpeed) && Math.abs(preset.playbackSpeed - 1) >= 0.01
		? Math.max(0.25, Math.min(4, preset.playbackSpeed))
		: 1;
	const postMaskParts = preset
		? joinKomorebiVideoFilters(
			getKomorebiCropRectFilter(preset.cropRect),
			getKomorebiRotateFlipFilter(preset.rotate, preset.flip),
			gifSpeed !== 1 ? `setpts=PTS/${Math.round(gifSpeed * 1000) / 1000}` : '',
			preset.hdrToSdr ? getKomorebiHdrToSdrFilter(preset.color, hdrTransfer) : '',
			getKomorebiColorEqFilter(preset.color),
		)
		: '';
	if (!preMaskFilter && !regionBoxes.length && !postMaskParts) {
		return `[0:V]fps=${profile.fps},${transform}${probe},split[s0][s1];[s0]palettegen=max_colors=${profile.colors}:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=${profile.bayerScale}:diff_mode=rectangle[gifout]`;
	}
	const stages: string[] = [];
	let currentLabel = 'gstage0';
	stages.push(preMaskFilter ? `[0:V]${preMaskFilter}[${currentLabel}]` : `[0:V]null[${currentLabel}]`);
	if (regionBoxes.length) {
		currentLabel = appendRegionPrivacyMaskStages(stages, currentLabel, regionBoxes, 'g', sourceWidth, sourceHeight);
	}
	const gifTail = joinKomorebiVideoFilters(postMaskParts, `fps=${profile.fps}`, transform);
	stages.push(`[${currentLabel}]${gifTail}${probe},split[s0][s1]`);
	stages.push(`[s0]palettegen=max_colors=${profile.colors}:stats_mode=diff[p]`);
	stages.push(`[s1][p]paletteuse=dither=bayer:bayer_scale=${profile.bayerScale}:diff_mode=rectangle[gifout]`);
	return stages.join(';');
};

const sceneParams = {
	general: {
		x265High: 'limit-sao=1:bframes=6:aq-mode=2:aq-strength=0.9',
		x265Low: 'limit-sao=1:bframes=6:aq-mode=2',
		svtHigh: 'tune=0:enable-overlays=1:scd=1',
		svtLow: 'tune=0:enable-overlays=1:scd=1',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p3',
		x264Tune: '',
		defaultKeyint: 250,
	},
	anime: {
		x265High: 'limit-sao=1:bframes=8:psy-rd=1.0:aq-mode=3:aq-strength=0.8:deblock=0,0',
		x265Low: 'limit-sao=1:bframes=8:psy-rd=0.6:aq-mode=3:deblock=1,1:qcomp=0.6',
		svtHigh: 'tune=0:enable-overlays=1:scd=1',
		svtLow: 'tune=0:enable-overlays=1:scd=1',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p3',
		x264Tune: 'animation',
		defaultKeyint: 250,
	},
	screen: {
		x265High: 'strong-intra-smoothing=0:rect=0:aq-mode=1:deblock=-1,-1:bframes=8:keyint=300',
		x265Low: 'strong-intra-smoothing=0:rect=0:aq-mode=1:deblock=-1,-1:bframes=8:keyint=300',
		svtHigh: 'tune=0:enable-overlays=1:scd=1:scm=2',
		svtLow: 'tune=0:enable-overlays=1:scd=1:scm=2',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p4',
		x264Tune: '',
		defaultKeyint: 300,
	},
	live: {
		x265High: 'no-sao=1:bframes=4:psy-rd=1.5:psy-rdoq=2.0:aq-mode=2',
		x265Low: 'limit-sao=1:bframes=4:psy-rd=1.0:aq-mode=2',
		svtHigh: 'tune=2:film-grain=6',
		svtLow: 'tune=2:film-grain=4',
		hwPresetHigh: 'p5',
		hwPresetLow: 'p4',
		x264Tune: 'film',
		defaultKeyint: 250,
	},
	cinema: {
		x265High: 'no-sao=1:bframes=6:psy-rd=1.8:psy-rdoq=2.2:aq-mode=3:aq-strength=0.9:deblock=-1,-1',
		x265Low: 'no-sao=1:bframes=6:psy-rd=1.4:aq-mode=3:deblock=-1,-1',
		svtHigh: 'tune=2:film-grain=8:enable-overlays=1',
		svtLow: 'tune=2:film-grain=6:enable-overlays=1',
		hwPresetHigh: 'p6',
		hwPresetLow: 'p5',
		x264Tune: 'film',
		defaultKeyint: 240,
	},
	social: {
		x265High: 'limit-sao=1:bframes=4:aq-mode=2:keyint=120',
		x265Low: 'limit-sao=1:bframes=4:aq-mode=2:keyint=120',
		svtHigh: 'tune=0:enable-overlays=1:scd=1',
		svtLow: 'tune=0:enable-overlays=1:scd=1',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p3',
		x264Tune: '',
		defaultKeyint: 120,
	},
	lecture: {
		x265High: 'strong-intra-smoothing=0:rect=0:aq-mode=1:deblock=-1,-1:bframes=8:keyint=600',
		x265Low: 'strong-intra-smoothing=0:rect=0:aq-mode=1:deblock=-1,-1:bframes=8:keyint=600',
		svtHigh: 'tune=0:enable-overlays=1:scd=1:scm=2',
		svtLow: 'tune=0:enable-overlays=1:scd=1:scm=2',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p3',
		x264Tune: 'stillimage',
		defaultKeyint: 600,
	},
	archive: {
		x265High: 'limit-sao=1:bframes=8:aq-mode=2:keyint=300',
		x265Low: 'limit-sao=1:bframes=8:aq-mode=2:keyint=300',
		svtHigh: 'tune=0:enable-overlays=1:scd=1',
		svtLow: 'tune=0:enable-overlays=1:scd=1',
		hwPresetHigh: 'p4',
		hwPresetLow: 'p3',
		x264Tune: '',
		defaultKeyint: 300,
	},
	mastering: {
		x265High: 'no-sao=1:bframes=2:psy-rd=1.6:aq-mode=2:keyint=30',
		x265Low: 'no-sao=1:bframes=2:psy-rd=1.2:aq-mode=2:keyint=30',
		svtHigh: 'tune=0:enable-overlays=1',
		svtLow: 'tune=0:enable-overlays=1',
		hwPresetHigh: 'p5',
		hwPresetLow: 'p4',
		x264Tune: 'film',
		defaultKeyint: 30,
	},
} satisfies Record<KomorebiVideoScene, {
	x265High: string;
	x265Low: string;
	svtHigh: string;
	svtLow: string;
	hwPresetHigh: string;
	hwPresetLow: string;
	x264Tune: string;
	defaultKeyint: number;
}>;

const cloneDefaultParams = (): OutputParams => JSON.parse(JSON.stringify(defaultParams));

export const clearKomorebiCpuFallbackState = (params: Pick<OutputParams, 'extra'>): void => {
	if (!params?.extra) {
		return;
	}
	delete params.extra.komorebiCpuFallbackTried;
	delete params.extra.komorebiHwDecodeFallbackTried;
	delete params.extra.komorebiDisableNvencBFrames;
	delete params.extra.komorebiAmfRateControlFallback;
	delete params.extra.komorebiExcludedEncoders;
	delete params.extra.komorebiActiveEncoder;
};

export const clearKomorebiRemuxFallbackState = (params: Pick<OutputParams, 'extra'>): void => {
	if (!params?.extra) {
		return;
	}
	delete params.extra.komorebiFallbackTried;
};

const WINDOWS_RESERVED_OUTPUT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const sanitizeOutputTemplateName = (rawTemplate?: string) => {
	let safe = stripOuterQuotes(rawTemplate)
		.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
		.replace(/[. ]+$/g, '')
		.trim();
	if (!safe || safe === '.' || safe === '..' || WINDOWS_RESERVED_OUTPUT_RE.test(safe)) {
		return '';
	}
	return safe;
};

const outputPattern = (outputDir: string | undefined, suffix: string, fileNameTemplate?: string) => {
	const normalized = normalizeDirectoryPathForKomorebi(outputDir);
	const safeTemplate = sanitizeOutputTemplateName(fileNameTemplate);
	const filename = safeTemplate || `[filename]_${suffix}`;
	const filenameWithExt = filename.includes('[fileext]') ? filename : `${filename}.[fileext]`;
	return normalized ? joinPathPreserveUnc(normalized, filenameWithExt) : `[filedir]/${filenameWithExt}`;
};

const inputFiles = (inputs: string[]) => inputs.filter(Boolean).map((filePath) => ({
	filePath: normalizeFilesystemPathForKomorebi(filePath),
	demuxer: '自动',
	begin: '',
	end: '',
	hwaccel: '自动',
	realtime: false,
	detail: {},
	custom: '',
}));

const ensureInputFiles = (params: OutputParams, inputs: string[]) => {
	params.input.files = inputFiles(inputs.length ? inputs : params.input.files.map((file) => file.filePath).filter(Boolean) as string[]);
};

const mapContainer = (container: string) => {
	switch (container) {
		case 'mkv': return 'mkv (matroska)';
		case 'mov': return 'mov (mp4)';
		case 'm4v': return 'm4v (mp4)';
		case 'ts': return 'ts (mpegts)';
		case 'wmv': return 'wmv (asf)';
		case 'gif': return 'gif';
		default: return container;
	}
};

export const komorebiVideoContainers: { value: KomorebiVideoContainer; label: string }[] = [
	{ value: 'mp4', label: 'MP4' },
	{ value: 'mkv', label: 'MKV' },
	{ value: 'webm', label: 'WebM' },
	{ value: 'mov', label: 'MOV' },
	{ value: 'm4v', label: 'M4V' },
	{ value: 'flv', label: 'FLV' },
	{ value: 'ts', label: 'TS' },
	{ value: 'avi', label: 'AVI' },
	{ value: 'amv', label: 'AMV' },
	{ value: 'gif', label: 'GIF' },
];

export const komorebiAudioFormats: { value: KomorebiAudioFormat; label: string }[] = [
	{ value: 'mp3', label: 'MP3' },
	{ value: 'flac', label: 'FLAC' },
	{ value: 'wav', label: 'WAV' },
	{ value: 'aac', label: 'AAC' },
	{ value: 'm4a', label: 'M4A' },
	{ value: 'ogg', label: 'OGG/Vorbis' },
	{ value: 'opus', label: 'OPUS' },
	{ value: 'wma', label: 'WMA' },
	{ value: 'ac3', label: 'AC3' },
	{ value: 'mp2', label: 'MP2' },
];

export const komorebiRemuxContainers: { value: KomorebiRemuxContainer; label: string }[] = [
	{ value: 'mp4', label: 'MP4' },
	{ value: 'mkv', label: 'MKV' },
	{ value: 'mov', label: 'MOV' },
	{ value: 'm4v', label: 'M4V' },
	{ value: 'webm', label: 'WebM' },
	{ value: 'flv', label: 'FLV' },
	{ value: 'avi', label: 'AVI' },
	{ value: 'ts', label: 'TS' },
	{ value: 'wmv', label: 'WMV' },
	{ value: '3gp', label: '3GP' },
	{ value: 'amv', label: 'AMV' },
];

export const komorebiNcmFormats: { value: NonNullable<NcmTaskParams['targetFormat']>; label: string }[] = [
	{ value: 'auto', label: '按源音乐自动输出' },
	{ value: 'mp3', label: 'MP3' },
	{ value: 'flac', label: 'FLAC' },
	{ value: 'wav', label: 'WAV' },
	{ value: 'aac', label: 'AAC' },
	{ value: 'm4a', label: 'M4A' },
	{ value: 'ogg', label: 'OGG/Vorbis' },
	{ value: 'opus', label: 'OPUS' },
	{ value: 'wma', label: 'WMA' },
	{ value: 'ac3', label: 'AC3' },
	{ value: 'mp2', label: 'MP2' },
];

export function normalizeKomorebiVideoPreset(preset: KomorebiVideoPreset): KomorebiVideoPreset {
	const merged: KomorebiVideoPreset = { ...defaultKomorebiVideoPreset, ...preset };
	merged.frameRate = normalizeKomorebiFrameRateValue(
		merged.frameRate,
		normalizeKomorebiFrameRateValue(merged.gifFps, defaultKomorebiVideoPreset.frameRate || 'auto'),
	);
	merged.gifFps = merged.frameRate;
	const { preset: normalized } = validateAndFixKomorebiVideoPreset(merged);
	if (normalized.container === 'amv') {
		const amvProfile = getKomorebiAmvQualityProfile(normalized.quality);
		normalized.frameRate = normalized.frameRate === 'auto'
			? amvProfile.frameRate
			: getKomorebiAmvFrameRate(normalized.frameRate);
		normalized.gifFps = normalized.frameRate;
	} else if (normalized.container === 'avi' && normalized.frameRate === 'auto') {
		normalized.frameRate = defaultKomorebiAviFrameRate;
		normalized.gifFps = normalized.frameRate;
	}
	return normalized;
}

export function normalizeKomorebiAudioPreset(preset: KomorebiAudioPreset): KomorebiAudioPreset {
	const merged: KomorebiAudioPreset = { ...defaultKomorebiAudioPreset, ...preset };
	return validateAndFixKomorebiAudioPreset(merged).preset;
}

export function normalizeKomorebiRemuxPreset(preset: KomorebiRemuxPreset): KomorebiRemuxPreset {
	const merged: KomorebiRemuxPreset = { ...defaultKomorebiRemuxPreset, ...preset };
	merged.frameRate = normalizeKomorebiFrameRateValue(merged.frameRate, defaultKomorebiRemuxPreset.frameRate || 'auto');
	const { preset: normalized } = validateAndFixKomorebiRemuxPreset(merged);
	if (normalized.container === 'amv') {
		normalized.frameRate = getKomorebiAmvFrameRate(normalized.frameRate);
	}
	return normalized;
}

export function normalizeKomorebiRemuxContainer(container: KomorebiRemuxContainer): KomorebiRemuxContainer {
	return normalizeKomorebiRemuxPreset({ container }).container;
}

export function buildKomorebiVideoParams(inputs: string[], preset: KomorebiVideoPreset): OutputParams {
	const actualPreset = normalizeKomorebiVideoPreset(preset);
	const isAmv = actualPreset.container === 'amv';
	const amvFrameRate = isAmv ? getKomorebiAmvFrameRate(actualPreset.frameRate) : undefined;
	const params = cloneDefaultParams();
	ensureInputFiles(params, inputs.slice(0, 1));
	if (actualPreset.audioSource === 'external' && actualPreset.externalAudio?.trim()) {
		params.input.files.push(...inputFiles([actualPreset.externalAudio]));
	}

	const output = params.outputs[0];
	const crf = qualityCrf[actualPreset.quality];
	const gifFilter = getKomorebiGifFilter(actualPreset.quality, false, actualPreset);
	const codec = actualPreset.codec === 'h264' ? 'libx264'
		: actualPreset.codec === 'hevc' ? 'libx265'
			: actualPreset.codec === 'vp9' ? 'libvpx-vp9'
				: actualPreset.codec === 'mpeg4' ? 'mpeg4'
					: actualPreset.codec === 'gif' ? 'gif'
						: actualPreset.codec === 'amv' ? 'amv'
							: 'libsvtav1';
	const scene = sceneParams[actualPreset.scene];
	const highQuality = actualPreset.quality === 1 || actualPreset.quality === 2;
	const videoFilter = getKomorebiVideoFilter(actualPreset);
	const maps = (() => {
		if (isAmv) {
			if (actualPreset.audioSource === 'external' && actualPreset.externalAudio?.trim()) {
				return ['-map', '0:v:0', '-map', '1:a:0', '-dn'];
			}
			return ['-map', '0:v:0', '-map', '0:a:0?', '-dn'];
		}
		if (actualPreset.audioSource === 'none') {
			return ['-map', '0:v'];
		}
		if (actualPreset.audioSource === 'external' && actualPreset.externalAudio?.trim()) {
			return ['-map', '0:v', '-map', '1:a', '-map', '0:s?', '-c:s', 'copy'];
		}
		return ['-map', '0:v?', '-map', '0:a?', '-map', '0:s?', '-dn', '-c:s', 'copy'];
	})();
	const codecTuning = (() => {
		if (actualPreset.codec === 'h264') {
			return ['-preset', 'medium', '-pix_fmt', 'yuv420p'];
		}
		if (actualPreset.codec === 'hevc') {
			return ['-preset', 'medium', '-x265-params', highQuality ? scene.x265High : scene.x265Low];
		}
		if (actualPreset.codec === 'vp9') {
			return ['-deadline', 'good', '-cpu-used', '2'];
		}
		if (actualPreset.codec === 'mpeg4') {
			return ['-q:v', komorebiMpeg4QualityQscale[actualPreset.quality] || '7'];
		}
		if (actualPreset.codec === 'amv') {
			return ['-pix_fmt', 'yuvj420p', '-strict', '-1', '-q:v', getKomorebiAmvQualityProfile(actualPreset.quality).qscale];
		}
		return ['-preset', '6', '-svtav1-params', highQuality ? scene.svtHigh : scene.svtLow];
	})();

	output.video = {
		vcodec: codec,
		resolution: '不改变',
		framerate: isAmv ? `${amvFrameRate}` : actualPreset.frameRate === 'auto' ? '不改变' : `${actualPreset.frameRate}`,
		ratecontrol: 'CRF',
		ratevalue: crf,
		detail: {},
		custom: actualPreset.container === 'gif' ? `-filter_complex "${gifFilter}" -map [gifout] -an -gifflags +offsetting+transdiff -loop 0` : [...maps, ...(videoFilter ? ['-vf', videoFilter] : []), ...codecTuning].join(' '),
	};
	const audioBitrateKbps = getKomorebiVideoAudioBitrateKbps(actualPreset);
	output.audio = {
		acodec: isAmv ? 'adpcm_ima_amv' : actualPreset.audioSource === 'none' || actualPreset.container === 'gif' ? '禁用' : ['av1', 'vp9'].includes(actualPreset.codec) || actualPreset.container === 'webm' ? 'libopus' : 'aac',
		ratecontrol: undefined,
		ratevalue: undefined,
		vol: 0,
		detail: {},
		custom: isAmv ? `-ar 22050 -ac 1 -block_size ${getKomorebiAmvAudioBlockSize(actualPreset.frameRate)}` : actualPreset.audioSource === 'none' ? '' : `-b:a ${Math.round(audioBitrateKbps)}k`,
	};
	output.mux = {
		format: mapContainer(actualPreset.container),
		moveflags: ['mp4', 'm4v', 'mov'].includes(actualPreset.container),
		filePath: outputPattern(actualPreset.outputDir, 'komorebi', actualPreset.outputNameTemplate),
		begin: '',
		end: '',
		detail: {},
		keepMetadata: isAmv ? false : 'both',
	};
	params.extra = {
		presetName: 'Komorebi 视频压缩',
		komorebiWorkflow: 'video-compress',
		komorebiPreset: { ...actualPreset, outputDir: normalizeDirectoryPathForKomorebi(actualPreset.outputDir), outputNameTemplate: stripOuterQuotes(actualPreset.outputNameTemplate) },
		komorebiCpuFallback: true,
	};
	return params;
}

export function buildKomorebiAudioParams(inputs: string[], preset: KomorebiAudioPreset): OutputParams {
	const params = cloneDefaultParams();
	ensureInputFiles(params, inputs);
	const output = params.outputs[0];
	const bitrate = audioBitrates[preset.quality];
	const format = preset.format;
	const codec = (() => {
		switch (format) {
			case 'mp3': return 'libmp3lame';
			case 'flac': return 'flac';
			case 'wav': return 'pcm_s16le';
			case 'ogg': return 'libvorbis';
			case 'opus': return 'libopus';
			case 'wma': return 'wmav2';
			case 'ac3': return 'ac3';
			case 'mp2': return 'mp2';
			case 'aac':
			case 'm4a':
			default:
				return 'aac';
		}
	})();
	const lossy = !['flac', 'wav'].includes(format);

	output.video = {
		vcodec: '禁用',
		resolution: '不改变',
		framerate: '不改变',
		detail: {},
	};
	output.audio = {
		acodec: codec,
		ratecontrol: undefined,
		ratevalue: undefined,
		vol: 0,
		detail: {},
		custom: lossy ? `-b:a ${bitrate}` : '',
	};
	output.mux = {
		format,
		moveflags: false,
		filePath: outputPattern(preset.outputDir, 'audio', preset.outputNameTemplate),
		begin: '',
		end: '',
		detail: {},
		keepMetadata: 'both',
	};
	params.extra = {
		presetName: 'Komorebi 音频转换',
		komorebiWorkflow: 'audio-convert',
		komorebiPreset: { ...preset, outputDir: normalizeDirectoryPathForKomorebi(preset.outputDir), outputNameTemplate: stripOuterQuotes(preset.outputNameTemplate) },
	};
	return params;
}

export function buildKomorebiRemuxParams(inputs: string[], preset: KomorebiRemuxPreset): OutputParams {
	const actualPreset = normalizeKomorebiRemuxPreset(preset);
	const isAmv = actualPreset.container === 'amv';
	const amvFrameRate = isAmv ? getKomorebiAmvFrameRate(actualPreset.frameRate) : undefined;
	const params = cloneDefaultParams();
	ensureInputFiles(params, inputs.slice(0, 1));
	if (actualPreset.audioSource === 'external' && actualPreset.externalAudio?.trim()) {
		params.input.files.push(...inputFiles([actualPreset.externalAudio]));
	}
	const output = params.outputs[0];
	const hasVideoTransform = actualPreset.aspectRatio !== 'source' || actualPreset.resolution !== 'source' || actualPreset.frameRate !== 'auto';
	output.video = {
		vcodec: isAmv ? 'amv' : hasVideoTransform ? 'libx264' : 'copy',
		resolution: '不改变',
		framerate: isAmv ? `${amvFrameRate}` : actualPreset.frameRate === 'auto' ? '不改变' : `${actualPreset.frameRate}`,
		detail: {},
		custom: isAmv
			? `-map 0:v:0 -map 0:a:0? -dn -vf ${getKomorebiAmvRemuxFilter(actualPreset)} -pix_fmt yuvj420p -strict -1`
			: hasVideoTransform ? '-map 0 -c:s copy -preset medium -pix_fmt yuv420p' : '-map 0 -c:s copy',
	};
	output.audio = {
		acodec: isAmv ? 'adpcm_ima_amv' : 'copy',
		vol: 0,
		detail: {},
		custom: isAmv ? `-ar 22050 -ac 1 -block_size ${getKomorebiAmvAudioBlockSize(actualPreset.frameRate)}` : '',
	};
	output.mux = {
		format: mapContainer(actualPreset.container),
		moveflags: ['mp4', 'm4v', 'mov'].includes(actualPreset.container),
		filePath: outputPattern(actualPreset.outputDir, 'remux', actualPreset.outputNameTemplate),
		begin: '',
		end: '',
		detail: {},
		keepMetadata: isAmv ? false : 'both',
	};
	params.extra = {
		presetName: 'Komorebi 转封装',
		komorebiWorkflow: 'remux',
		komorebiPreset: { ...actualPreset, outputDir: normalizeDirectoryPathForKomorebi(actualPreset.outputDir), outputNameTemplate: stripOuterQuotes(actualPreset.outputNameTemplate) },
		komorebiRemuxFallback: true,
		komorebiCpuFallback: true,
	};
	return params;
}

export function buildKomorebiRemuxFallbackParams(params: OutputParams): OutputParams {
	const fallback = JSON.parse(JSON.stringify(params)) as OutputParams;
	const output = fallback.outputs[0];
	const preset = fallback.extra?.komorebiPreset as KomorebiRemuxPreset | undefined;
	const isAmv = preset?.container === 'amv';
	output.video = {
		vcodec: isAmv ? 'amv' : 'libx264',
		resolution: '不改变',
		framerate: isAmv ? `${getKomorebiAmvFrameRate(preset?.frameRate)}` : '不改变',
		ratecontrol: 'CRF',
		ratevalue: 18,
		detail: {},
		custom: isAmv
			? `-map 0:v:0 -map 0:a:0? -dn -vf ${getKomorebiAmvRemuxFilter(normalizeKomorebiRemuxPreset(preset || defaultKomorebiRemuxPreset))} -pix_fmt yuvj420p -strict -1`
			: '-map 0 -c:s copy -preset medium -pix_fmt yuv420p',
	};
	output.audio = {
		acodec: isAmv ? 'adpcm_ima_amv' : 'aac',
		ratecontrol: undefined,
		ratevalue: undefined,
		vol: 0,
		detail: {},
		custom: isAmv ? `-ar 22050 -ac 1 -block_size ${getKomorebiAmvAudioBlockSize(preset?.frameRate)}` : '-b:a 256k',
	};
	if (isAmv) {
		output.mux.keepMetadata = false;
	}
	fallback.extra = {
		...fallback.extra,
		presetName: 'Komorebi 转封装 fallback',
		komorebiFallbackTried: true,
		komorebiCpuFallback: true,
	};
	return fallback;
}

export const komorebiHardwareEncoderCandidates = [
	'h264_nvenc', 'hevc_nvenc', 'av1_nvenc',
	'h264_qsv', 'hevc_qsv', 'av1_qsv',
	'h264_amf', 'hevc_amf', 'av1_amf',
] as const;

export const isKomorebiHardwareEncoderName = (name?: string): boolean => (
	!!name && /_(?:nvenc|qsv|amf|videotoolbox)$/i.test(name)
);

const cpuEncoder = (codec: KomorebiVideoCodec) => (
	codec === 'av1' ? 'libsvtav1' : codec === 'hevc' ? 'libx265' : 'libx264'
);

const hardwareEncoderNames: Record<Exclude<KomorebiHardwareEncoder, 'auto' | 'cpu'>, Record<'h264' | 'hevc' | 'av1', string>> = {
	nvidia: {
		h264: 'h264_nvenc',
		hevc: 'hevc_nvenc',
		av1: 'av1_nvenc',
	},
	intel: {
		h264: 'h264_qsv',
		hevc: 'hevc_qsv',
		av1: 'av1_qsv',
	},
	amd: {
		h264: 'h264_amf',
		hevc: 'hevc_amf',
		av1: 'av1_amf',
	},
};

const isHardwareCodec = (codec: KomorebiVideoCodec): codec is 'h264' | 'hevc' | 'av1' => (
	codec === 'h264' || codec === 'hevc' || codec === 'av1'
);

export const getKomorebiHardwareEncoderName = (
	vendor: Exclude<KomorebiHardwareEncoder, 'auto' | 'cpu'>,
	codec: KomorebiVideoCodec,
): string | undefined => (
	isHardwareCodec(codec) ? hardwareEncoderNames[vendor]?.[codec] : undefined
);

export const resolveKomorebiVideoEncoder = (
	codec: KomorebiVideoCodec,
	encoderNames: string[],
	forceCpu = false,
	hardwareEncoder: KomorebiHardwareEncoder = 'auto',
	excludeEncoders: string[] = [],
): string => {
	if (codec === 'amv') {
		return 'amv';
	}
	if (codec === 'gif') {
		return 'gif';
	}
	if (codec === 'vp9' || codec === 'mpeg4') {
		return codec === 'vp9' ? 'libvpx-vp9' : 'mpeg4';
	}
	if (!isHardwareCodec(codec) || forceCpu || hardwareEncoder === 'cpu') {
		return cpuEncoder(codec);
	}
	const excluded = new Set(excludeEncoders);
	if (hardwareEncoder !== 'auto') {
		const requested = hardwareEncoderNames[hardwareEncoder]?.[codec];
		return requested && !excluded.has(requested) && encoderNames.includes(requested)
			? requested
			: cpuEncoder(codec);
	}
	const candidates = codec === 'av1'
		? ['av1_nvenc', 'av1_qsv', 'av1_amf']
		: codec === 'hevc'
			? ['hevc_nvenc', 'hevc_qsv', 'hevc_amf']
			: ['h264_nvenc', 'h264_qsv', 'h264_amf'];
	const found = candidates.find((name) => !excluded.has(name) && encoderNames.includes(name));
	if (found) {
		return found;
	}
	return cpuEncoder(codec);
};

const nvencAv1CqMap: Record<KomorebiQuality, string> = {
	1: '24',
	2: '29',
	3: '35',
	4: '41',
};

const isHighBitDepthOrHighChroma = (pixelFormat?: string) => (
	!!pixelFormat && /(?:10|12|16|444|422|gbr|rgb|xyz)/i.test(pixelFormat)
);

const isUnsupportedHevcAv1HwPixelFormat = (pixelFormat?: string) => (
	!!pixelFormat && /(?:12|16|444|422|gbr|rgb|xyz)/i.test(pixelFormat)
);

const hasOddDimensions = (mediaHints?: KomorebiMediaHints) => (
	(typeof mediaHints?.videoWidth === 'number' && mediaHints.videoWidth > 0 && mediaHints.videoWidth % 2 === 1)
	|| (typeof mediaHints?.videoHeight === 'number' && mediaHints.videoHeight > 0 && mediaHints.videoHeight % 2 === 1)
);

const canUseZeroCopyHwDecode = (
	encoder: string,
	videoFilter: string,
	forceCpu: boolean,
	disableHwDecode: boolean,
	mediaHints?: KomorebiMediaHints,
): 'cuda' | 'qsv' | 'd3d11' | undefined => {
	if (forceCpu || disableHwDecode || videoFilter || !isKomorebiHardwareEncoderName(encoder)) {
		return undefined;
	}
	if (mediaHints?.hasRotation || hasOddDimensions(mediaHints)) {
		return undefined;
	}
	if ((encoder === 'h264_nvenc' || encoder === 'h264_qsv' || encoder === 'h264_amf') && isHighBitDepthOrHighChroma(mediaHints?.videoPixelFormat)) {
		return undefined;
	}
	if (isUnsupportedHevcAv1HwPixelFormat(mediaHints?.videoPixelFormat)) {
		return undefined;
	}
	if (encoder.endsWith('_nvenc')) {
		return 'cuda';
	}
	if (encoder.endsWith('_qsv')) {
		return 'qsv';
	}
	if (encoder.endsWith('_amf')) {
		return 'd3d11';
	}
	return undefined;
};

const svtVp9QualityCrf: Record<KomorebiQuality, number> = {
	1: 24,
	2: 30,
	3: 36,
	4: 42,
};

const resolveEffectiveCrf = (
	preset: KomorebiVideoPreset,
	encoder: string,
): number => {
	const isHw = isKomorebiHardwareEncoderName(encoder);
	const is63Scale = !isHw && (preset.codec === 'av1' || preset.codec === 'vp9');
	const minCrf = isHw ? 1 : 0;
	const maxCrf = is63Scale ? 63 : 51;
	if (preset.rateControlMode === 'crf' && typeof preset.customCrf === 'number' && Number.isFinite(preset.customCrf)) {
		return Math.round(Math.max(minCrf, Math.min(maxCrf, preset.customCrf)));
	}
	const sceneDef = getKomorebiVideoSceneDefinition(preset.scene);
	let baseCrf: number;
	if (encoder === 'av1_nvenc') {
		baseCrf = Number(nvencAv1CqMap[preset.quality] || '29');
	} else if (is63Scale) {
		baseCrf = svtVp9QualityCrf[preset.quality] || 30;
	} else {
		baseCrf = qualityCrf[preset.quality] || 23;
	}
	return Math.round(Math.max(minCrf, Math.min(maxCrf, baseCrf + sceneDef.crfOffset)));
};

const resolveEffectiveKeyint = (preset: KomorebiVideoPreset): number | undefined => {
	if (preset.keyintMode === 'short') return 30;
	if (preset.keyintMode === 'standard') return 150;
	if (preset.keyintMode === 'long') return 300;
	const scene = sceneParams[preset.scene] || sceneParams.general;
	if (scene.defaultKeyint && scene.defaultKeyint !== 250) {
		return scene.defaultKeyint;
	}
	return undefined;
};

export const computeAdaptiveAmfVbrKbps = (
	preset: KomorebiVideoPreset,
	encoder: string,
	crfValue: number,
	mediaHints?: KomorebiMediaHints,
): number => {
	const srcW = mediaHints?.videoWidth && mediaHints.videoWidth > 0 ? mediaHints.videoWidth : 1920;
	const srcH = mediaHints?.videoHeight && mediaHints.videoHeight > 0 ? mediaHints.videoHeight : 1080;
	const outDim = getKomorebiOutputDimensions(srcW, srcH, preset, 'video');
	const outPixels = Math.max(16 * 16, outDim.width * outDim.height);
	const pixelRatio = outPixels / (1920 * 1080);
	const rawFps = getKomorebiEffectiveFrameRate(preset.frameRate, mediaHints?.videoFps) || mediaHints?.videoFps || 30;
	const fps = Math.max(10, Math.min(240, Number(rawFps) || 30));
	const fpsRatio = Math.pow(fps / 30, 0.7);
	const codecFactor = encoder === 'av1_amf' ? 0.65 : encoder === 'hevc_amf' ? 0.75 : 1.0;
	const sceneFactor = getKomorebiVideoSceneDefinition(preset.scene).bitrateFactor || 1.0;
	const crfDelta = 23 - (Number.isFinite(crfValue) ? crfValue : 23);
	const crfFactor = Math.max(0.32, Math.min(2.5, Math.pow(2, crfDelta / 7)));
	let kbps = 4200 * Math.pow(pixelRatio, 0.85) * fpsRatio * codecFactor * sceneFactor * crfFactor;
	if (Number.isFinite(mediaHints?.videoBitrate) && mediaHints!.videoBitrate! > 0) {
		const sourceCap = Math.max(350, mediaHints!.videoBitrate! * 1.15);
		kbps = Math.min(kbps, sourceCap);
	}
	return Math.max(350, Math.min(60000, Math.round(kbps)));
};

const appendVideoEncoderArgs = (
	args: string[],
	preset: KomorebiVideoPreset,
	encoderNames: string[],
	forceCpu = false,
	options?: {
		encoderOverride?: string;
		zeroCopyFormat?: 'cuda' | 'qsv' | 'd3d11';
		disableNvencBFrames?: boolean;
		amfRateControlFallback?: KomorebiAmfRateControlFallback;
		mediaHints?: KomorebiMediaHints;
		vbrKbpsOverride?: number;
		twoPassStage?: { pass: 1 | 2; logFilePrefix: string };
	},
) => {
	const codec = preset.codec;
	const scene = sceneParams[preset.scene] || sceneParams.general;
	const highQuality = preset.quality === 1 || preset.quality === 2;
	const encoder = options?.encoderOverride || resolveKomorebiVideoEncoder(codec, encoderNames, forceCpu, preset.hardwareEncoder || 'auto');
	const crf = `${resolveEffectiveCrf(preset, encoder)}`;
	const pc = preset.proCodec;
	const useCqp = preset.rateControlMode === 'cqp';
	const cqpVal = `${Math.max(0, Math.min(51, Math.round(Number(pc?.cqpValue) || Number(crf) || 22)))}`;
	const useCbr = preset.rateControlMode === 'cbr';
	const hasOverrideVbr = typeof options?.vbrKbpsOverride === 'number' && Number.isFinite(options.vbrKbpsOverride) && options.vbrKbpsOverride > 0;
	const useVbr = useCbr || hasOverrideVbr || (
		preset.rateControlMode === 'vbr'
		&& typeof preset.targetVideoBitrateKbps === 'number'
		&& Number.isFinite(preset.targetVideoBitrateKbps)
		&& preset.targetVideoBitrateKbps > 0
	);
	const vbrKbps = hasOverrideVbr
		? Math.round(options!.vbrKbpsOverride!)
		: (useVbr ? Math.round(Number(preset.targetVideoBitrateKbps) || 4000) : 0);
	const maxrateKbps = useVbr
		? (useCbr ? vbrKbps : (pc?.maxrateKbps && pc.maxrateKbps >= vbrKbps ? Math.round(pc.maxrateKbps) : Math.round(vbrKbps * 1.5)))
		: (pc?.maxrateKbps && pc.maxrateKbps > 0 ? Math.round(pc.maxrateKbps) : 0);
	const bufsizeKbps = pc?.bufsizeKbps && pc.bufsizeKbps > 0
		? Math.round(pc.bufsizeKbps)
		: (useVbr ? Math.round(vbrKbps * 2) : (maxrateKbps > 0 ? Math.round(maxrateKbps * 2) : 0));
	const keyint = pc?.gopFrames && pc.gopFrames > 0 ? Math.round(pc.gopFrames) : resolveEffectiveKeyint(preset);
	const speed = preset.encodeSpeed || 'balanced';
	const rawNative = pc?.nativePreset?.trim();
	const isNvencPreset = (v?: string) => !!v && /^p[1-7]$/i.test(v);
	const isCpuPreset = (v?: string) => !!v && ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'].includes(v);
	const isQsvPreset = (v?: string) => !!v && ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'].includes(v);
	const isSvtPreset = (v?: string) => !!v && /^\d{1,2}$/.test(v) && Number(v) >= 0 && Number(v) <= 13;
	const isVp9Preset = (v?: string) => !!v && /^\d$/.test(v) && Number(v) >= 0 && Number(v) <= 8;
	const nvencPreset = isNvencPreset(rawNative) ? rawNative!.toLowerCase() : (speed === 'fast' ? 'p1' : speed === 'low' ? (highQuality ? 'p4' : 'p3') : (highQuality ? scene.hwPresetHigh : scene.hwPresetLow));
	const qsvPreset = isQsvPreset(rawNative) ? rawNative! : (speed === 'fast' ? 'veryfast' : speed === 'low' ? 'fast' : 'medium');
	const svtPreset = isSvtPreset(rawNative) ? rawNative! : (speed === 'fast' ? '5' : speed === 'low' ? '8' : '6');
	const vp9CpuUsed = isVp9Preset(rawNative) ? rawNative! : (speed === 'fast' ? '5' : speed === 'low' ? '4' : '2');
	const cpuPreset = isCpuPreset(rawNative) ? rawNative! : (speed === 'fast' ? 'veryfast' : speed === 'low' ? 'fast' : 'medium');
	const amfQuality = speed === 'fast' || speed === 'low' ? 'speed' : 'balanced';
	const rawExplicitPixFmt = preset.proPixelFormat && preset.proPixelFormat !== 'auto' ? preset.proPixelFormat : undefined;
	// Never pass 10-bit pixel formats to 8-bit-only H.264 hardware encoders, explicit 8-bit mode, or social 8-bit H.264 presets
	const explicitPixFmt = rawExplicitPixFmt && /10le$/i.test(rawExplicitPixFmt) && (
		preset.pixelFormat === '8bit'
		|| (codec === 'h264' && (isKomorebiHardwareEncoderName(encoder) || preset.scene === 'social'))
	)
		? 'yuv420p'
		: rawExplicitPixFmt;

	if (encoder.endsWith('_nvenc')) {
		if (useCqp) {
			args.push('-c:v', encoder, '-preset', nvencPreset, '-rc', 'constqp', '-qp', cqpVal);
		} else if (useCbr) {
			args.push('-c:v', encoder, '-preset', nvencPreset, '-rc', 'cbr', '-b:v', `${vbrKbps}k`, '-maxrate', `${vbrKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		} else if (useVbr) {
			args.push('-c:v', encoder, '-preset', nvencPreset, '-rc', 'vbr', '-b:v', `${vbrKbps}k`, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		} else {
			args.push('-c:v', encoder, '-preset', nvencPreset, '-rc', 'vbr', '-cq', crf, '-b:v', '0');
			if (maxrateKbps > 0) args.push('-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		}
		if (!options?.zeroCopyFormat) {
			if (explicitPixFmt) {
				// NVENC 10-bit expects p010le rather than planar yuv420p10le
				const nvencFmt = explicitPixFmt === 'yuv420p10le' && (encoder === 'hevc_nvenc' || encoder === 'av1_nvenc')
					? 'p010le'
					: explicitPixFmt;
				args.push('-pix_fmt', nvencFmt);
				if (encoder === 'hevc_nvenc' && nvencFmt === 'p010le' && (!pc?.profile || pc.profile === 'auto' || pc.profile === 'main')) {
					args.push('-profile:v', 'main10');
				}
			} else if (encoder === 'h264_nvenc' || preset.pixelFormat === '8bit') {
				args.push('-pix_fmt', 'yuv420p');
			} else if (preset.pixelFormat === '10bit' && (encoder === 'hevc_nvenc' || encoder === 'av1_nvenc')) {
				args.push('-pix_fmt', 'p010le');
				if (encoder === 'hevc_nvenc' && (!pc?.profile || pc.profile === 'auto' || pc.profile === 'main')) {
					args.push('-profile:v', 'main10');
				}
			}
		}
		if (pc?.profile && pc.profile !== 'auto') {
			const allowedNvencH264 = new Set(['baseline', 'main', 'high', 'high444p']);
			const allowedNvencHevc = new Set(['main', 'main10', 'rext']);
			let nvencProfile: string | undefined = pc.profile;
			if (encoder === 'h264_nvenc') {
				if (nvencProfile === 'high444') nvencProfile = 'high444p';
				if (!allowedNvencH264.has(nvencProfile)) nvencProfile = undefined;
			} else if (encoder === 'hevc_nvenc') {
				const isNvenc10Bit = explicitPixFmt === 'yuv420p10le' || preset.pixelFormat === '10bit';
				if (isNvenc10Bit && nvencProfile === 'main') nvencProfile = 'main10';
				if (!allowedNvencHevc.has(nvencProfile)) nvencProfile = undefined;
			} else {
				nvencProfile = undefined;
			}
			if (nvencProfile && !args.includes('-profile:v')) {
				args.push('-profile:v', nvencProfile);
			}
		}
		if (pc?.level && pc.level !== 'auto') args.push('-level:v', pc.level);
		if (pc?.nvencMultipass && pc.nvencMultipass !== 'auto') {
			args.push('-multipass', pc.nvencMultipass);
		} else if (useVbr && preset.twoPass) {
			args.push('-multipass', 'fullres');
		} else if (speed === 'fast') {
			args.push('-multipass', 'disabled');
		}
		if (pc?.nvencLookahead && pc.nvencLookahead > 0) {
			args.push('-rc-lookahead', String(Math.min(32, Math.round(pc.nvencLookahead))));
		}
		if (keyint) {
			args.push('-g', String(keyint));
		}
		const bfOverride = typeof pc?.bframes === 'number' && Number.isFinite(pc.bframes) ? Math.max(0, Math.min(16, Math.round(pc.bframes))) : undefined;
		if (preset.scene === 'anime') {
			args.push('-spatial-aq', '1', '-tune', 'hq');
			if (!options?.disableNvencBFrames) {
				args.push('-bf', String(bfOverride ?? 3));
			}
		} else if (preset.scene === 'screen' || preset.scene === 'lecture') {
			args.push('-spatial-aq', '1', '-tune', 'hq');
			if (!options?.disableNvencBFrames) {
				args.push('-bf', String(bfOverride ?? 4));
			}
		} else if (preset.scene === 'mastering') {
			args.push('-spatial-aq', '1', '-tune', 'hq');
			if (!options?.disableNvencBFrames) {
				args.push('-bf', String(bfOverride ?? 2));
			}
		} else {
			args.push('-spatial-aq', '1', '-temporal-aq', '1', '-tune', 'hq');
			if (!options?.disableNvencBFrames) {
				args.push('-bf', String(bfOverride ?? 3));
			}
		}
	} else if (encoder.endsWith('_qsv')) {
		if (useCqp) {
			args.push('-c:v', encoder, '-preset', qsvPreset, '-q', cqpVal, '-async_depth', speed === 'low' ? '4' : '8');
		} else if (useVbr) {
			args.push('-c:v', encoder, '-preset', qsvPreset, '-b:v', `${vbrKbps}k`, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`, '-async_depth', speed === 'low' ? '4' : '8');
		} else {
			args.push('-c:v', encoder, '-preset', qsvPreset, '-global_quality', crf, '-async_depth', speed === 'low' ? '4' : '8');
		}
		if (!options?.zeroCopyFormat) {
			if (explicitPixFmt) {
				const qsvFmt = explicitPixFmt === 'yuv420p'
					? 'nv12'
					: (explicitPixFmt === 'yuv420p10le' ? 'p010le' : explicitPixFmt);
				args.push('-pix_fmt', qsvFmt);
			} else if (encoder === 'h264_qsv' || preset.pixelFormat === '8bit') {
				args.push('-pix_fmt', 'nv12');
			} else if (preset.pixelFormat === '10bit' && (encoder === 'hevc_qsv' || encoder === 'av1_qsv')) {
				args.push('-pix_fmt', 'p010le');
			}
		}
		if (pc?.profile && pc.profile !== 'auto') {
			const allowedQsv = encoder === 'h264_qsv'
				? new Set(['baseline', 'main', 'high'])
				: encoder === 'hevc_qsv'
					? new Set(['main', 'main10', 'rext'])
					: new Set<string>();
			if (allowedQsv.has(pc.profile)) {
				args.push('-profile:v', pc.profile);
			}
		}
		if (pc?.level && pc.level !== 'auto') args.push('-level:v', pc.level);
		if (keyint) {
			args.push('-g', String(keyint));
		}
		if (encoder === 'h264_qsv' && speed !== 'fast' && !useCqp && !useCbr) {
			args.push('-look_ahead', '1');
		}
	} else if (encoder.endsWith('_amf')) {
		const amfFallback = options?.amfRateControlFallback;
		if (useCqp) {
			const amfQp = encoder === 'av1_amf'
				? String(Math.max(0, Math.min(255, Math.round(Number(cqpVal) * 4))))
				: cqpVal;
			args.push('-c:v', encoder, '-usage', 'transcoding', '-rc', 'cqp', '-qp_i', amfQp, '-qp_p', amfQp, '-quality', amfQuality);
		} else if (useVbr) {
			args.push(
				'-c:v', encoder,
				'-usage', 'transcoding',
				'-rc', useCbr ? 'cbr' : 'vbr_peak',
				'-b:v', `${vbrKbps}k`,
				'-maxrate', `${maxrateKbps}k`,
				'-quality', amfQuality,
				'-async_depth', speed === 'low' ? '8' : '16',
			);
		} else if (amfFallback === 'cqp') {
			const baseQp = Math.max(1, Math.min(51, Math.round(Number(crf) || 23)));
			const amfQpP = encoder === 'av1_amf'
				? String(Math.max(0, Math.min(255, Math.round(baseQp * 4))))
				: String(baseQp);
			const amfQpI = encoder === 'av1_amf'
				? String(Math.max(0, Math.min(255, Math.round(baseQp * 4) - 8)))
				: String(Math.max(1, baseQp - 2));
			args.push('-c:v', encoder, '-usage', 'transcoding', '-rc', 'cqp', '-qp_i', amfQpI, '-qp_p', amfQpP, '-quality', amfQuality);
		} else if (amfFallback === 'vbr') {
			const adaptiveKbps = computeAdaptiveAmfVbrKbps(preset, encoder, Number(crf), options?.mediaHints);
			const adaptiveMaxrate = pc?.maxrateKbps && pc.maxrateKbps >= adaptiveKbps
				? Math.round(pc.maxrateKbps)
				: Math.round(adaptiveKbps * 1.5);
			args.push(
				'-c:v', encoder,
				'-usage', 'transcoding',
				'-rc', 'vbr_peak',
				'-b:v', `${adaptiveKbps}k`,
				'-maxrate', `${adaptiveMaxrate}k`,
				'-quality', amfQuality,
				'-async_depth', speed === 'low' ? '8' : '16',
			);
		} else {
			args.push(
				'-c:v', encoder,
				'-usage', 'transcoding',
				'-rc', 'qvbr',
				'-qvbr_quality_level', crf,
				'-quality', amfQuality,
				'-async_depth', speed === 'low' ? '8' : '16',
			);
		}
		if (!options?.zeroCopyFormat) {
			if (explicitPixFmt) {
				const amfFmt = explicitPixFmt === 'yuv420p10le' && (encoder === 'hevc_amf' || encoder === 'av1_amf')
					? 'p010le'
					: (explicitPixFmt === 'yuv420p' ? 'nv12' : explicitPixFmt);
				args.push('-pix_fmt', amfFmt);
			} else if (encoder === 'h264_amf' || preset.pixelFormat === '8bit') {
				args.push('-pix_fmt', 'nv12');
			} else if (preset.pixelFormat === '10bit' && (encoder === 'hevc_amf' || encoder === 'av1_amf')) {
				args.push('-pix_fmt', 'p010le');
			}
		}
		if (keyint) {
			args.push('-g', String(keyint));
		}
	} else if (codec === 'av1') {
		args.push('-c:v', 'libsvtav1', '-preset', svtPreset);
		if (useVbr) {
			// SVT-AV1 v4+ rejects -maxrate when rc != 0 (CRF); use -b:v with explicit rc=1 (VBR) / rc=2 (CBR)
			args.push('-b:v', `${vbrKbps}k`);
			if (options?.twoPassStage) {
				args.push('-pass', String(options.twoPassStage.pass), '-passlogfile', options.twoPassStage.logFilePrefix);
			}
		} else {
			args.push('-crf', useCqp ? cqpVal : crf);
			if (maxrateKbps > 0) {
				args.push('-maxrate', `${maxrateKbps}k`);
			}
		}
		if (explicitPixFmt) {
			args.push('-pix_fmt', explicitPixFmt);
		} else if (preset.pixelFormat === '8bit') {
			args.push('-pix_fmt', 'yuv420p');
		} else if (preset.pixelFormat === '10bit') {
			args.push('-pix_fmt', 'yuv420p10le');
		}
		if (keyint) {
			args.push('-g', String(keyint));
		}
		let svtParams = highQuality ? scene.svtHigh : scene.svtLow;
		if (useVbr && !/\brc=\d/i.test(pc?.privateEncoderParams || '')) {
			svtParams = `${svtParams}:rc=${useCbr ? 2 : 1}`;
		}
		if (typeof pc?.svtFilmGrain === 'number' && Number.isFinite(pc.svtFilmGrain) && pc.svtFilmGrain >= 0) {
			svtParams = `${svtParams}:film-grain=${Math.min(50, Math.round(pc.svtFilmGrain))}`;
		}
		if (pc?.privateEncoderParams) {
			svtParams = `${svtParams}:${pc.privateEncoderParams}`;
		}
		args.push('-svtav1-params', svtParams);
	} else if (codec === 'vp9') {
		args.push('-c:v', 'libvpx-vp9');
		if (useVbr) {
			args.push('-b:v', `${vbrKbps}k`, '-maxrate', `${maxrateKbps}k`);
			if (options?.twoPassStage) {
				args.push('-pass', String(options.twoPassStage.pass), '-passlogfile', options.twoPassStage.logFilePrefix);
			}
		} else {
			args.push('-b:v', '0', '-crf', useCqp ? cqpVal : crf);
		}
		if (explicitPixFmt) {
			args.push('-pix_fmt', explicitPixFmt);
		} else if (preset.pixelFormat === '8bit') {
			args.push('-pix_fmt', 'yuv420p');
		} else if (preset.pixelFormat === '10bit') {
			args.push('-pix_fmt', 'yuv420p10le');
		}
		if (keyint) {
			args.push('-g', String(keyint));
		}
		args.push('-deadline', 'good', '-cpu-used', vp9CpuUsed);
	} else if (codec === 'mpeg4') {
		if (useVbr) {
			args.push('-c:v', 'mpeg4', '-b:v', `${vbrKbps}k`);
		} else {
			args.push('-c:v', 'mpeg4', '-q:v', komorebiMpeg4QualityQscale[preset.quality] || '7');
		}
		if (speed !== 'fast') {
			args.push('-mbd', 'rd', '-trellis', '1');
		}
		if (keyint) {
			args.push('-g', String(keyint));
		}
	} else if (codec === 'amv') {
		args.push('-c:v', 'amv', '-pix_fmt', 'yuvj420p', '-strict', '-1', '-q:v', getKomorebiAmvQualityProfile(preset.quality).qscale);
	} else if (codec === 'hevc') {
		const hevcPixFmt = explicitPixFmt || (preset.pixelFormat === '8bit' ? 'yuv420p' : 'yuv420p10le');
		args.push('-c:v', 'libx265', '-pix_fmt', hevcPixFmt, '-preset', cpuPreset);
		if (useCqp) {
			// Handled inside -x265-params below so all x265 options stay merged in one flag
		} else if (useCbr) {
			args.push('-b:v', `${vbrKbps}k`, '-minrate', `${vbrKbps}k`, '-maxrate', `${vbrKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		} else if (useVbr) {
			args.push('-b:v', `${vbrKbps}k`, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		} else {
			args.push('-crf', crf);
			if (maxrateKbps > 0) args.push('-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		}
		if (pc?.profile && pc.profile !== 'auto') {
			const allowedX265Profiles = new Set(['main', 'main10', 'main422-10', 'main444-10']);
			if (allowedX265Profiles.has(pc.profile)) {
				args.push('-profile:v', pc.profile);
			}
		}
		if (pc?.level && pc.level !== 'auto') args.push('-level:v', pc.level);
		const allowedX265Tunes = new Set(['psnr', 'ssim', 'grain', 'zerolatency', 'fastdecode', 'animation']);
		if (pc?.tune && pc.tune !== 'auto' && allowedX265Tunes.has(pc.tune)) {
			args.push('-tune', pc.tune);
		} else if (preset.scene === 'anime') {
			args.push('-tune', 'animation');
		}
		const hasExplicitKeyint = Boolean((pc?.gopFrames && pc.gopFrames > 0) || (preset.keyintMode && preset.keyintMode !== 'auto'));
		const baseX265Raw = highQuality ? scene.x265High : scene.x265Low;
		const baseX265 = hasExplicitKeyint
			? baseX265Raw.replace(/(?:^|:)keyint=\d+/g, '').replace(/^:/, '')
			: baseX265Raw;
		const x265Parts = baseX265 ? [baseX265] : [];
		if (useCqp) x265Parts.push(`qp=${cqpVal}`);
		if (keyint && (hasExplicitKeyint || !/\bkeyint=/.test(baseX265))) x265Parts.push(`keyint=${keyint}`);
		if (pc?.keyintMin && pc.keyintMin > 0) x265Parts.push(`min-keyint=${Math.round(pc.keyintMin)}`);
		if (typeof pc?.bframes === 'number' && Number.isFinite(pc.bframes)) x265Parts.push(`bframes=${Math.max(0, Math.min(16, Math.round(pc.bframes)))}`);
		if (typeof pc?.refs === 'number' && Number.isFinite(pc.refs) && pc.refs > 0) x265Parts.push(`ref=${Math.min(16, Math.round(pc.refs))}`);
		if (typeof pc?.x265AqMode === 'number' && Number.isFinite(pc.x265AqMode)) x265Parts.push(`aq-mode=${Math.max(0, Math.min(4, Math.round(pc.x265AqMode)))}`);
		if (typeof pc?.x265AqStrength === 'number' && Number.isFinite(pc.x265AqStrength)) x265Parts.push(`aq-strength=${Math.max(0.2, Math.min(3, pc.x265AqStrength)).toFixed(2)}`);
		if (pc?.x265NoSao) x265Parts.push('no-sao=1');
		if (useVbr && options?.twoPassStage) {
			const statsPath = options.twoPassStage.logFilePrefix.replace(/\\/g, '/').replace(/:/g, '\\:');
			x265Parts.push(`pass=${options.twoPassStage.pass}`, `stats=${statsPath}.x265.log`);
		}
		if (pc?.privateEncoderParams) x265Parts.push(pc.privateEncoderParams);
		let x265Joined = x265Parts.join(':');
		// Guard: x265 requires rc-lookahead > bframes (ultrafast defaults rc-lookahead=5, superfast=10, veryfast=15)
		const bframeMatches = [...x265Joined.matchAll(/\bbframes=(\d+)/g)];
		const effectiveX265Bframes = bframeMatches.length ? Number(bframeMatches[bframeMatches.length - 1][1]) : 0;
		const presetLookaheadFloor = cpuPreset === 'ultrafast' ? 5 : cpuPreset === 'superfast' ? 10 : cpuPreset === 'veryfast' ? 15 : 20;
		if (effectiveX265Bframes >= presetLookaheadFloor && !/\brc-lookahead=/.test(x265Joined)) {
			x265Joined = `${x265Joined}:rc-lookahead=${Math.min(250, effectiveX265Bframes + 5)}`;
		}
		args.push('-x265-params', x265Joined);
	} else {
		args.push('-c:v', 'libx264', '-preset', cpuPreset);
		if (useCqp) {
			args.push('-qp', cqpVal);
		} else if (useCbr) {
			args.push('-b:v', `${vbrKbps}k`, '-minrate', `${vbrKbps}k`, '-maxrate', `${vbrKbps}k`, '-bufsize', `${bufsizeKbps}k`);
			if (options?.twoPassStage) {
				args.push('-pass', String(options.twoPassStage.pass), '-passlogfile', options.twoPassStage.logFilePrefix);
			}
		} else if (useVbr) {
			args.push('-b:v', `${vbrKbps}k`, '-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
			if (options?.twoPassStage) {
				args.push('-pass', String(options.twoPassStage.pass), '-passlogfile', options.twoPassStage.logFilePrefix);
			}
		} else {
			args.push('-crf', crf);
			if (maxrateKbps > 0) args.push('-maxrate', `${maxrateKbps}k`, '-bufsize', `${bufsizeKbps}k`);
		}
		const allowedX264Tunes = new Set(['film', 'animation', 'grain', 'stillimage', 'fastdecode', 'zerolatency', 'psnr', 'ssim']);
		if (pc?.tune && pc.tune !== 'auto' && allowedX264Tunes.has(pc.tune)) {
			args.push('-tune', pc.tune);
		} else if (scene.x264Tune) {
			args.push('-tune', scene.x264Tune);
		}
		const x264PixFmt = explicitPixFmt || (preset.pixelFormat === '10bit' && !preset.hdrToSdr && preset.scene !== 'social' ? 'yuv420p10le' : 'yuv420p');
		const allowedX264Profiles = new Set(['baseline', 'main', 'high', 'high10', 'high422', 'high444']);
		let x264Profile = pc?.profile && pc.profile !== 'auto' && allowedX264Profiles.has(pc.profile)
			? pc.profile
			: (preset.scene === 'social' ? 'high' : undefined);
		if (x264Profile) {
			if (/444/i.test(x264PixFmt)) {
				x264Profile = 'high444';
			} else if (/422/i.test(x264PixFmt) && !['high422', 'high444'].includes(x264Profile)) {
				x264Profile = 'high422';
			} else if (/10le$/i.test(x264PixFmt) && ['baseline', 'main', 'high'].includes(x264Profile)) {
				x264Profile = 'high10';
			}
			args.push('-profile:v', x264Profile);
		}
		if (pc?.level && pc.level !== 'auto') {
			args.push('-level:v', pc.level);
		} else if (preset.scene === 'social') {
			args.push('-level:v', '4.1');
		}
		if (keyint) args.push('-g', String(keyint));
		if (pc?.keyintMin && pc.keyintMin > 0) args.push('-keyint_min', String(Math.round(pc.keyintMin)));
		if (typeof pc?.bframes === 'number' && Number.isFinite(pc.bframes)) args.push('-bf', String(Math.max(0, Math.min(16, Math.round(pc.bframes)))));
		if (typeof pc?.refs === 'number' && Number.isFinite(pc.refs) && pc.refs > 0) args.push('-refs', String(Math.min(16, Math.round(pc.refs))));
		if (pc?.privateEncoderParams) args.push('-x264-params', pc.privateEncoderParams);
		args.push('-pix_fmt', x264PixFmt);
	}

	// Optional explicit color signalling tags
	if (preset.color && preset.codec !== 'amv' && preset.codec !== 'gif') {
		if (preset.color.primaries && preset.color.primaries !== 'auto') args.push('-color_primaries', preset.color.primaries);
		if (preset.color.transfer && preset.color.transfer !== 'auto') args.push('-color_trc', preset.color.transfer);
		if (preset.color.matrix && preset.color.matrix !== 'auto') args.push('-colorspace', preset.color.matrix);
		if (preset.color.range && preset.color.range !== 'auto') args.push('-color_range', preset.color.range);
	}
};

const appendAudioEncoderArgs = (
	args: string[],
	format: KomorebiAudioPreset['format'],
	quality: KomorebiQuality,
	mediaHints?: KomorebiMediaHints,
	preset?: KomorebiAudioPreset,
) => {
	const bitrate = preset?.customBitrateKbps && Number.isFinite(preset.customBitrateKbps) && preset.customBitrateKbps > 0
		? `${Math.round(preset.customBitrateKbps)}k`
		: (audioBitrates[quality] || audioBitrates[2]);
	const audioFilters: string[] = [];
	if (preset?.audioDenoise) {
		audioFilters.push('afftdn=nf=-25');
	}
	if (preset?.trimSilence) {
		audioFilters.push('silenceremove=start_periods=1:start_silence=0.3:start_threshold=-45dB');
	}
	if (preset?.loudnorm) {
		audioFilters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
	}
	if (typeof preset?.fadeSec === 'number' && Number.isFinite(preset.fadeSec) && preset.fadeSec > 0) {
		audioFilters.push(`afade=t=in:st=0:d=${Math.min(15, preset.fadeSec)}`);
	}
	if (typeof preset?.volumeDb === 'number' && Number.isFinite(preset.volumeDb) && Math.abs(preset.volumeDb) >= 0.1) {
		audioFilters.push(`volume=${preset.volumeDb}dB`);
	}
	if (audioFilters.length) {
		args.push('-af', audioFilters.join(','));
	}

	if (format === 'mp3') {
		args.push('-c:a', 'libmp3lame', '-b:a', bitrate);
	} else if (format === 'flac') {
		args.push('-c:a', 'flac');
	} else if (format === 'wav') {
		args.push('-c:a', 'pcm_s16le');
	} else if (format === 'ogg') {
		args.push('-c:a', 'libvorbis', '-b:a', bitrate);
	} else if (format === 'opus') {
		args.push('-c:a', 'libopus', '-b:a', bitrate, '-vbr', 'on');
	} else if (format === 'wma') {
		args.push('-c:a', 'wmav2', '-b:a', bitrate);
	} else if (format === 'ac3') {
		args.push('-c:a', 'ac3', '-b:a', bitrate);
	} else if (format === 'mp2') {
		args.push('-c:a', 'mp2', '-b:a', bitrate);
	} else {
		args.push('-c:a', 'aac', '-b:a', bitrate);
	}

	const requestedChannels = typeof preset?.channels === 'number' ? preset.channels : undefined;
	if (requestedChannels) {
		args.push('-ac', String(requestedChannels));
	} else if (format === 'wma' && (!mediaHints?.audioChannels || mediaHints.audioChannels > 2)) {
		args.push('-ac', '2');
	}

	const snapLoudnormSampleRate = (codecName: string, hintRate?: number): number => {
		const raw = (hintRate && hintRate >= 8000 && hintRate <= 48000) ? hintRate : 48000;
		if (codecName === 'opus') {
			// libopus strictly accepts 8000/12000/16000/24000/48000 (44100 causes Exit -22!)
			return [8000, 12000, 16000, 24000, 48000].includes(raw) ? raw : 48000;
		}
		if (codecName === 'ac3') {
			return [32000, 44100, 48000].includes(raw) ? raw : 48000;
		}
		return raw;
	};
	const requestedSampleRate = typeof preset?.sampleRate === 'number' ? preset.sampleRate : undefined;
	if (requestedSampleRate) {
		args.push('-ar', String(requestedSampleRate));
	} else if (preset?.loudnorm) {
		// loudnorm internally upsamples to 192 kHz; lock output sample rate to codec-legal <= 48 kHz
		args.push('-ar', String(snapLoudnormSampleRate(format, mediaHints?.audioSampleRate)));
	} else if (format === 'wma' && (!mediaHints?.audioSampleRate || mediaHints.audioSampleRate > 48000)) {
		args.push('-ar', '48000');
	} else if (format === 'ac3' && mediaHints?.audioSampleRate && ![32000, 44100, 48000].includes(mediaHints.audioSampleRate)) {
		args.push('-ar', '48000');
	}
};

const appendKomorebiAmvAudioArgs = (args: string[], frameRate: KomorebiFrameRate | undefined) => {
	args.push(
		'-c:a', 'adpcm_ima_amv',
		'-ar', '22050',
		'-ac', '1',
		'-block_size', getKomorebiAmvAudioBlockSize(frameRate),
	);
};

const getKomorebiAmvRemuxFilter = (preset: KomorebiRemuxPreset, sourceFps?: number) => getKomorebiVideoFilter({
	container: 'amv',
	quality: 1,
	aspectRatio: preset.aspectRatio,
	resolution: preset.resolution,
	frameRate: preset.frameRate,
	encodeSpeed: preset.encodeSpeed,
}, sourceFps, 'remux');

const getKomorebiGifThreadCount = (speed: KomorebiEncodeSpeed | undefined) => {
	if (speed === 'fast') {
		return undefined;
	}
	if (speed === 'low') {
		return '1';
	}
	return '2';
};

const resolveKomorebiInputPath = (filePath: string, inputDir?: string) => {
	const normalized = normalizeFilesystemPathForKomorebi(filePath);
	if (!inputDir) {
		return normalized;
	}
	const normalizedDir = inputDir.replace(/[\\/]$/, '');
	return `${normalizedDir}/${getPathBaseName(normalized) || normalized}`;
};

const isAttachedPicStream = (stream: { infoText?: string; codec?: string }) => (
	/\(attached pic\)/i.test(stream.infoText || '')
);

const parseAudioChannels = (infoText?: string): number | undefined => {
	const text = (infoText || '').toLowerCase();
	if (!text) return undefined;
	if (/\bmono\b/.test(text)) return 1;
	if (/\bstereo\b/.test(text)) return 2;
	if (/\b2\.1\b/.test(text)) return 3;
	if (/\bquad\b|\b4\.0\b/.test(text)) return 4;
	if (/\b5\.0\b/.test(text)) return 5;
	if (/\b5\.1\b/.test(text)) return 6;
	if (/\b6\.1\b/.test(text)) return 7;
	if (/\b7\.1\b/.test(text)) return 8;
	const chMatch = text.match(/\b(\d+)\s*channels?\b/);
	return chMatch ? Number(chMatch[1]) : undefined;
};

const parseAudioSampleRate = (infoText?: string): number | undefined => {
	const match = (infoText || '').match(/\b(\d{4,6})\s*Hz\b/i);
	return match ? Number(match[1]) : undefined;
};

const parseRotationDegrees = (sidedata?: string[], infoText?: string): number | undefined => {
	const lines = Array.isArray(sidedata) ? sidedata : [];
	for (const raw of lines) {
		const text = String(raw || '');
		const match = text.match(/rotation\s+of\s+(-?\d+(?:\.\d+)?)\s*degrees?/i)
			|| text.match(/\brotate\s*[:=]\s*(-?\d+(?:\.\d+)?)/i);
		if (match) {
			const deg = Math.round(Number(match[1]));
			if (Number.isFinite(deg)) {
				const norm = ((deg % 360) + 360) % 360;
				if (norm === 90 || norm === 180 || norm === 270) {
					return norm;
				}
			}
		}
	}
	const infoMatch = String(infoText || '').match(/rotation\s+of\s+(-?\d+(?:\.\d+)?)\s*degrees?/i);
	if (infoMatch) {
		const deg = Math.round(Number(infoMatch[1]));
		if (Number.isFinite(deg)) {
			const norm = ((deg % 360) + 360) % 360;
			if (norm === 90 || norm === 180 || norm === 270) {
				return norm;
			}
		}
	}
	return undefined;
};

const hasRotationSideData = (sidedata?: string[]): boolean => (
	Array.isArray(sidedata) && sidedata.some((line) => /displaymatrix|rotation\s+of\s+-?(?:90|180|270)/i.test(String(line || '')))
);

export function getKomorebiMediaHints(inputInfo?: InputInfo): KomorebiMediaHints {
	const streams = inputInfo?.streams || [];
	if (!streams.length) {
		return {};
	}
	const videoStream = streams.find((stream) => `${stream.type || ''}`.toLowerCase() === 'video' && !isAttachedPicStream(stream));
	const audioStream = streams.find((stream) => `${stream.type || ''}`.toLowerCase() === 'audio');
	const subtitleCodecs = streams
		.filter((stream) => `${stream.type || ''}`.toLowerCase() === 'subtitle')
		.map((stream) => (stream.codec || '').toLowerCase())
		.filter(Boolean);
	const parsedDims = videoStream?.resolution ? parseKomorebiResolution(videoStream.resolution, 0, 0) : undefined;
	const rotationDegrees = parseRotationDegrees(videoStream?.sidedata, videoStream?.infoText);
	const swapForRotation = rotationDegrees === 90 || rotationDegrees === 270;
	const codedWidth = parsedDims && parsedDims.width > 0 ? parsedDims.width : undefined;
	const codedHeight = parsedDims && parsedDims.height > 0 ? parsedDims.height : undefined;
	const displayWidth = swapForRotation ? codedHeight : codedWidth;
	const displayHeight = swapForRotation ? codedWidth : codedHeight;
	const normalizeCodec = (codec?: string) => {
		const normalized = (codec || '').toLowerCase().replace(/[^a-z0-9]/g, '');
		if (['h265', 'x265', 'hev1'].includes(normalized)) {
			return 'hevc';
		}
		if (['h264', 'x264', 'avc1', 'avc'].includes(normalized)) {
			return 'h264';
		}
		if (['mpeg4part2', 'mp4v'].includes(normalized)) {
			return 'mpeg4';
		}
		if (['wmv9'].includes(normalized)) {
			return 'wmv3';
		}
		if (['vc1'].includes(normalized)) {
			return 'vc1';
		}
		return normalized;
	};
	const videoInfoText = videoStream?.infoText || '';
	const videoSideDataText = Array.isArray(videoStream?.sidedata) ? videoStream!.sidedata.join(' ') : '';
	const hdrInfo = detectKomorebiHdrTransfer(`${videoInfoText} ${videoSideDataText} ${videoStream?.pixelFormat || ''}`);
	const interlacePattern = /\b(tff|bff|interlaced|top first|bottom first|top coded first|bottom coded first)\b/i;
	const audioStreams = streams.filter((stream) => `${stream.type || ''}`.toLowerCase() === 'audio');
	const videoIsHdr = hdrInfo.isHdr;
	const videoHdrTransfer = hdrInfo.transfer;
	return {
		durationSec: Number.isFinite(inputInfo?.duration) && inputInfo!.duration! > 0 ? inputInfo!.duration : undefined,
		hasVideo: !!videoStream,
		hasAudio: !!audioStream,
		videoCodec: normalizeCodec(videoStream?.codec),
		audioCodec: normalizeCodec(audioStream?.codec),
		videoFps: Number.isFinite(videoStream?.fps) && videoStream!.fps! > 0 ? videoStream!.fps : undefined,
		videoBitrate: Number.isFinite(videoStream?.bitrate) && videoStream!.bitrate! > 0 ? videoStream!.bitrate : (Number.isFinite(inputInfo?.bitrate) && inputInfo!.bitrate! > 0 ? inputInfo!.bitrate : undefined),
		videoPixelFormat: videoStream?.pixelFormat || undefined,
		videoWidth: displayWidth,
		videoHeight: displayHeight,
		codedVideoWidth: codedWidth,
		codedVideoHeight: codedHeight,
		rotationDegrees,
		videoIsHdr,
		videoHdrTransfer,
		videoIsInterlaced: interlacePattern.test(videoInfoText),
		videoInfoText: videoInfoText || undefined,
		hasRotation: Boolean(rotationDegrees) || hasRotationSideData(videoStream?.sidedata),
		audioBitrate: Number.isFinite(audioStream?.bitrate) && audioStream!.bitrate! > 0 ? audioStream!.bitrate : undefined,
		audioChannels: parseAudioChannels(audioStream?.infoText),
		audioSampleRate: parseAudioSampleRate(audioStream?.infoText),
		audioStreamCount: audioStreams.length,
		subtitleStreamCount: subtitleCodecs.length,
		subtitleCodecs: subtitleCodecs.length ? subtitleCodecs : undefined,
		demuxer: inputInfo?.demuxer || undefined,
	};
}

export function shouldKomorebiRemuxTranscode(container: KomorebiRemuxPreset['container'], hints?: KomorebiMediaHints): false | 'video' | 'audio' {
	const hasVideo = hints?.hasVideo === true;
	const hasAudio = hints?.hasAudio === true;
	const vcodec = (hints?.videoCodec || '').toLowerCase();
	const acodec = (hints?.audioCodec || '').toLowerCase();
	if (container === 'amv') {
		if (!hasVideo || vcodec !== 'amv') {
			return 'video';
		}
		if (hasAudio && acodec !== 'adpcmimaamv') {
			return 'audio';
		}
		return false;
	}
	if (container === 'webm') {
		if (hasVideo && !['vp8', 'vp9', 'av1'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && !['vorbis', 'opus'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'mp4') {
		if (hasVideo && !['h264', 'hevc', 'mpeg4', 'av1', 'vp9'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'mp3', 'ac3', 'eac3', 'alac', 'opus', 'flac', 'mp2'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'mov') {
		if (hasVideo && !['h264', 'hevc', 'mpeg4', 'prores', 'mjpeg'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'mp3', 'ac3', 'eac3', 'alac', 'pcms16le', 'pcms16be', 'pcms24le', 'pcms24be'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'm4v') {
		if (hasVideo && !['h264', 'mpeg4'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'ac3', 'eac3', 'alac'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'flv') {
		if (hasVideo && !['h264', 'flv1'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'mp3'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === '3gp') {
		if (hasVideo && !['h263', 'h264', 'mpeg4'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'amrnb', 'amrwb'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'avi') {
		if (hasVideo && !['mpeg4', 'h264', 'mjpeg', 'msmpeg4v3', 'xvid'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['mp3', 'ac3', 'mp2', 'pcms16le', 'aac'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'wmv') {
		if (hasVideo && !['wmv1', 'wmv2', 'wmv3', 'vc1', 'msmpeg4v3'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['wmav1', 'wmav2', 'wmapro', 'mp3', 'aac'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	if (container === 'ts') {
		if (hasVideo && !['h264', 'hevc', 'mpeg2video', 'mpeg1video', 'mpeg4'].includes(vcodec)) {
			return 'video';
		}
		if (hasAudio && acodec && !['aac', 'mp3', 'mp2', 'ac3', 'eac3', 'dts', 'opus'].includes(acodec)) {
			return 'audio';
		}
		return false;
	}
	return false;
}

export function isKomorebiVideoContainerAvailable(container: KomorebiVideoContainer, codec: KomorebiVideoCodec, hints?: KomorebiMediaHints): boolean {
	if (hints && hints.hasVideo === false) {
		return false;
	}
	return true;
}

export function isKomorebiVideoCodecAvailable(codec: KomorebiVideoCodec, container: KomorebiVideoContainer, hints?: KomorebiMediaHints): boolean {
	if (hints && hints.hasVideo === false) {
		return false;
	}
	if (container === 'webm') {
		return codec === 'av1' || codec === 'vp9';
	}
	if (container === 'gif') {
		return codec === 'gif';
	}
	if (container === 'amv') {
		return codec === 'amv';
	}
	if (codec === 'gif' || codec === 'amv') {
		return false;
	}
	if (container === 'flv') {
		return codec === 'h264';
	}
	if (container === 'mov') {
		return codec !== 'av1' && codec !== 'vp9';
	}
	if (container === 'm4v') {
		return codec === 'h264' || codec === 'mpeg4';
	}
	if (container === 'avi') {
		return codec === 'h264' || codec === 'mpeg4';
	}
	if (container === 'ts') {
		return codec !== 'av1' && codec !== 'vp9';
	}
	return true;
}

export function isKomorebiAudioFormatAvailable(format: KomorebiAudioFormat, hints?: KomorebiMediaHints): boolean {
	if (hints && hints.hasAudio === false) {
		return false;
	}
	return !!format;
}

export function isKomorebiRemuxContainerAvailable(container: KomorebiRemuxContainer, hints?: KomorebiMediaHints): boolean {
	if (hints && hints.hasVideo === false && hints.hasAudio === false) {
		return false;
	}
	if (container === 'amv') {
		return hints?.hasVideo !== false;
	}
	if (!hints || (!hints.hasVideo && !hints.hasAudio)) {
		return true;
	}
	return shouldKomorebiRemuxTranscode(container, hints) === false;
}

const textSubtitleCodecs = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'tx3g']);
const mpegTsSubtitleCodecs = new Set(['dvb_subtitle', 'dvb_teletext', 'hdmv_pgs_subtitle', 'pgssub']);

const getKomorebiSubtitleStrategy = (
	container: string,
	mediaHints?: KomorebiMediaHints,
): 'copy' | 'mov_text' | 'none' => {
	if (container === 'mkv') {
		return 'copy';
	}
	if (container === 'ts') {
		const codecs = mediaHints?.subtitleCodecs;
		if (codecs?.length && codecs.every((codec) => mpegTsSubtitleCodecs.has(codec))) {
			return 'copy';
		}
		return 'none';
	}
	if (container === 'mp4' || container === 'mov' || container === 'm4v') {
		const codecs = mediaHints?.subtitleCodecs;
		if (!codecs?.length) {
			return 'none';
		}
		if (codecs.every((codec) => codec === 'mov_text' || codec === 'tx3g')) {
			return 'copy';
		}
		if (codecs.every((codec) => textSubtitleCodecs.has(codec))) {
			return 'mov_text';
		}
		return 'none';
	}
	return 'none';
};

export function buildKomorebiFFmpegArgs(
	outputParams: OutputParams,
	outputFile: string,
	encoderNames: string[] = [],
	forceCpu = false,
	mediaHints?: KomorebiMediaHints,
	inputDir?: string,
	buildOptions?: KomorebiFFmpegBuildOptions,
): string[] | undefined {
	const workflow = outputParams.extra?.komorebiWorkflow as KomorebiWorkflow | undefined;
	if (!workflow || workflow === 'ncm') {
		return undefined;
	}

	const inputs = outputParams.input.files.map((file) => resolveKomorebiInputPath(file.filePath, inputDir)).filter(Boolean);
	const args = ['-hide_banner'];
	const inputArgs = (paths: string[]) => paths.forEach((filePath) => args.push('-i', filePath));
	const excludeEncoders = buildOptions?.excludeEncoders ?? (Array.isArray(outputParams.extra?.komorebiExcludedEncoders) ? outputParams.extra.komorebiExcludedEncoders : []);
	const disableHwDecode = buildOptions?.disableHwDecode ?? !!outputParams.extra?.komorebiHwDecodeFallbackTried;
	const disableNvencBFrames = buildOptions?.disableNvencBFrames ?? !!outputParams.extra?.komorebiDisableNvencBFrames;
	const amfRateControlFallback = buildOptions?.amfRateControlFallback ?? (outputParams.extra?.komorebiAmfRateControlFallback as KomorebiAmfRateControlFallback | undefined);

	if (workflow === 'video-compress') {
		const preset = outputParams.extra.komorebiPreset as KomorebiVideoPreset | undefined;
		if (!preset || !inputs[0]) {
			return undefined;
		}
		const basePreset = normalizeKomorebiVideoPreset(preset);
		const initialEncoder = resolveKomorebiVideoEncoder(
			basePreset.codec,
			encoderNames,
			forceCpu,
			basePreset.hardwareEncoder || 'auto',
			excludeEncoders,
		);
		const { preset: actualPreset } = validateAndFixKomorebiVideoPreset(basePreset, {
			mediaHints,
			availableEncoders: encoderNames,
			resolvedEncoder: initialEncoder,
		});
		const resolvedEncoder = resolveKomorebiVideoEncoder(
			actualPreset.codec,
			encoderNames,
			forceCpu,
			actualPreset.hardwareEncoder || 'auto',
			excludeEncoders,
		);
		const isAmv = actualPreset.container === 'amv';
		const useExternalAudio = actualPreset.audioSource === 'external' && !!inputs[1];
		const useSilentAmvAudio = isAmv && !useExternalAudio && (
			actualPreset.audioSource === 'none'
			|| mediaHints?.hasAudio === false
			|| !!outputParams.extra?.komorebiAmvSilentAudioFallback
		);
		const trimRange = parseAndValidateTrimRange(actualPreset.trimStart, actualPreset.trimEnd, mediaHints?.durationSec);
		const baseVideoFilter = actualPreset.container === 'gif'
			? ''
			: getKomorebiVideoFilter(actualPreset, mediaHints?.videoFps, 'video', inputs[0], mediaHints?.videoHdrTransfer, trimRange.startSec);
		const needsEvenScale = actualPreset.container !== 'gif'
			&& ['h264', 'hevc', 'mpeg4', 'amv'].includes(actualPreset.codec)
			&& hasOddDimensions(mediaHints)
			&& (!actualPreset.resolution || actualPreset.resolution === 'source')
			&& (!actualPreset.aspectRatio || actualPreset.aspectRatio === 'source');
		const videoFilter = needsEvenScale
			? joinKomorebiVideoFilters(baseVideoFilter, 'scale=trunc(iw/2)*2:trunc(ih/2)*2')
			: baseVideoFilter;
		const wm = actualPreset.watermark;
		const hasImageWatermark = !isAmv && actualPreset.container !== 'gif' && wm?.mode === 'image' && !!wm.imagePath?.trim();
		const activeRegionPrivacyBoxes: KomorebiPrivacyBox[] = actualPreset.container === 'gif'
			? []
			: collectActiveRegionPrivacyBoxes(actualPreset);
		const hasRegionPrivacy = activeRegionPrivacyBoxes.length > 0;
		const pixelFmtBlocksZeroCopy = (actualPreset.proPixelFormat && actualPreset.proPixelFormat !== 'auto')
			|| (actualPreset.pixelFormat === '8bit' && isHighBitDepthOrHighChroma(mediaHints?.videoPixelFormat))
			|| (actualPreset.pixelFormat === '10bit' && !/10/i.test(mediaHints?.videoPixelFormat || ''));
		const zeroCopyFormat = actualPreset.container === 'gif' || isAmv || hasImageWatermark || hasRegionPrivacy || pixelFmtBlocksZeroCopy
			? undefined
			: canUseZeroCopyHwDecode(resolvedEncoder, videoFilter, forceCpu, disableHwDecode, mediaHints);

		let targetSizeVbrKbps: number | undefined;
		if (
			actualPreset.rateControlMode === 'target-size'
			&& typeof actualPreset.targetSizeMB === 'number'
			&& actualPreset.targetSizeMB > 0
			&& Number.isFinite(mediaHints?.durationSec)
			&& mediaHints!.durationSec! > 0
		) {
			const trimmedBaseDur = trimRange.durationSec
				|| (trimRange.startSec ? Math.max(0.5, mediaHints!.durationSec! - trimRange.startSec) : mediaHints!.durationSec!);
			const speed = actualPreset.playbackSpeed && actualPreset.playbackSpeed > 0 ? actualPreset.playbackSpeed : 1;
			const effDur = Math.max(0.5, trimmedBaseDur / speed);
			const audioKbps = actualPreset.audioSource === 'none' ? 0 : (getKomorebiVideoAudioBitrateKbps(actualPreset, mediaHints) || 128);
			targetSizeVbrKbps = computeTargetSizeVideoBitrateKbps(actualPreset.targetSizeMB, effDur, audioKbps).videoKbps;
		}

		if (zeroCopyFormat === 'cuda') {
			args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda');
		} else if (zeroCopyFormat === 'qsv') {
			args.push('-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv');
		} else if (zeroCopyFormat === 'd3d11') {
			args.push('-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11');
		} else if (!forceCpu && !disableHwDecode && (actualPreset.container !== 'gif' || actualPreset.encodeSpeed !== 'low')) {
			args.push('-hwaccel', 'auto');
		}
		if (trimRange.startSec !== undefined && trimRange.startSec > 0) {
			args.push('-ss', String(trimRange.startSec));
		}
		const inputList = useExternalAudio ? [inputs[0], inputs[1]] : [inputs[0]];
		const watermarkInputIndex = hasImageWatermark ? inputList.length : -1;
		if (hasImageWatermark && wm?.imagePath?.trim()) {
			inputList.push(normalizeFilesystemPathForKomorebi(wm.imagePath.trim()));
		}
		inputArgs(inputList);
		if (useSilentAmvAudio) {
			args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=22050');
		}
		if (trimRange.durationSec !== undefined) {
			const effectiveSpeed = !isAmv && typeof actualPreset.playbackSpeed === 'number' && Number.isFinite(actualPreset.playbackSpeed) && Math.abs(actualPreset.playbackSpeed - 1) >= 0.01
				? Math.max(0.25, Math.min(4, actualPreset.playbackSpeed))
				: 1;
			const outTrimDur = Math.max(0.1, Math.round((trimRange.durationSec / effectiveSpeed) * 1000) / 1000);
			args.push('-t', String(outTrimDur));
		}
		if (actualPreset.container === 'gif') {
			const gifThreads = getKomorebiGifThreadCount(actualPreset.encodeSpeed);
			if (gifThreads) {
				args.push('-threads', gifThreads, '-filter_threads', gifThreads);
			}
			args.push(
				'-filter_complex', getKomorebiGifFilter(actualPreset.quality, true, actualPreset, mediaHints?.videoFps, mediaHints?.videoWidth, mediaHints?.videoHeight, mediaHints?.videoHdrTransfer),
				'-map', '[gifout]',
				'-an',
				'-gifflags', '+offsetting+transdiff',
				'-loop', '0',
				outputFile,
				'-y',
			);
			return args;
		}
		const subtitleStrategy = isAmv || actualPreset.subtitleMode === 'none'
			? 'none'
			: getKomorebiSubtitleStrategy(actualPreset.container, mediaHints);
		const singleAudioContainers = new Set(['flv', 'amv', '3gp']);
		const audioMapSpec = typeof actualPreset.audioStreamIndex === 'number'
			? `0:a:${actualPreset.audioStreamIndex}?`
			: actualPreset.audioStreamIndex === 'all'
				? '0:a?'
				: (singleAudioContainers.has(actualPreset.container) ? '0:a:0?' : '0:a?');

		const isPass1 = buildOptions?.twoPassStage?.pass === 1;
		let usedFilterComplexVideo = false;
		if (hasImageWatermark || hasRegionPrivacy) {
			const stages: string[] = [];
			let currentLabel = 'vstage0';
			if (hasRegionPrivacy) {
				// Apply privacy masks (solid / blur / mosaic) in SOURCE coordinates BEFORE crop/rotate/scale so masked areas stay locked to the exact preview position
				const preMaskFilter = getKomorebiPreMaskVideoFilter(actualPreset);
				stages.push(preMaskFilter ? `[0:V]${preMaskFilter}[${currentLabel}]` : `[0:V]null[${currentLabel}]`);
				currentLabel = appendRegionPrivacyMaskStages(stages, currentLabel, activeRegionPrivacyBoxes, 'v', mediaHints?.videoWidth, mediaHints?.videoHeight);

				const basePostMask = getKomorebiPostMaskVideoFilter(actualPreset, mediaHints?.videoFps, 'video', inputs[0], mediaHints?.videoHdrTransfer, trimRange.startSec);
				const postMaskFilter = needsEvenScale
					? joinKomorebiVideoFilters(basePostMask, 'scale=trunc(iw/2)*2:trunc(ih/2)*2')
					: basePostMask;
				if (postMaskFilter) {
					stages.push(`[${currentLabel}]${postMaskFilter}[vpost]`);
					currentLabel = 'vpost';
				}
			} else {
				stages.push(videoFilter ? `[0:V]${videoFilter}[${currentLabel}]` : `[0:V]null[${currentLabel}]`);
			}

			if (hasImageWatermark && watermarkInputIndex >= 0) {
				const wmAlpha = Math.max(0.1, Math.min(1, Number(wm?.opacity) || 0.85)).toFixed(2);
				const pos = getOverlayPositionExpr(wm);
				stages.push(`[${watermarkInputIndex}:v]format=rgba,colorchannelmixer=aa=${wmAlpha}[wmlogo]`);
				stages.push(`[${currentLabel}][wmlogo]overlay=${pos}:format=auto[vout]`);
			} else {
				const last = stages[stages.length - 1];
				stages[stages.length - 1] = last.replace(`[${currentLabel}]`, '[vout]');
			}

			args.push('-filter_complex', stages.join(';'));
			usedFilterComplexVideo = true;
		}

		const videoMapSpec = usedFilterComplexVideo ? '[vout]' : '0:V?';
		if (isPass1) {
			args.push('-map', usedFilterComplexVideo ? '[vout]' : '0:V:0', '-an', '-sn', '-dn');
		} else if (isAmv) {
			args.push('-map', usedFilterComplexVideo ? '[vout]' : '0:V:0');
			if (useExternalAudio) {
				args.push('-map', '1:a:0');
			} else if (useSilentAmvAudio) {
				args.push('-map', '1:a:0');
			} else {
				args.push('-map', '0:a:0?');
			}
			args.push('-dn');
		} else if (actualPreset.audioSource === 'external' && inputs[1]) {
			args.push('-map', usedFilterComplexVideo ? '[vout]' : '0:V', '-map', '1:a');
			if (subtitleStrategy !== 'none') {
				args.push('-map', '0:s?');
			}
			args.push('-dn');
		} else if (actualPreset.audioSource === 'none') {
			args.push('-map', usedFilterComplexVideo ? '[vout]' : '0:V', '-dn');
		} else {
			args.push('-map', videoMapSpec, '-map', audioMapSpec);
			if (subtitleStrategy !== 'none') {
				args.push('-map', '0:s?');
			}
			args.push('-dn');
		}
		if (videoFilter && !usedFilterComplexVideo) {
			args.push('-vf', videoFilter);
		}
		appendVideoEncoderArgs(args, actualPreset, encoderNames, forceCpu, {
			encoderOverride: resolvedEncoder,
			zeroCopyFormat,
			disableNvencBFrames,
			amfRateControlFallback,
			mediaHints,
			vbrKbpsOverride: targetSizeVbrKbps,
			twoPassStage: buildOptions?.twoPassStage,
		});
		if (isPass1) {
			args.push('-f', 'null', '-', '-y');
			return args;
		}
		if (isAmv) {
			appendKomorebiAmvAudioArgs(args, actualPreset.frameRate);
			args.push('-shortest', '-f', 'amv');
		} else {
			if (actualPreset.audioSource !== 'none') {
				const requestedAudioCodec = actualPreset.audioCodec || 'auto';
				if (requestedAudioCodec === 'copy') {
					args.push('-c:a', 'copy');
				} else {
					const resolvedAudioCodec = requestedAudioCodec === 'auto'
						? (['av1', 'vp9'].includes(actualPreset.codec) || actualPreset.container === 'webm' ? 'opus' : 'aac')
						: requestedAudioCodec;
					const audioFilters: string[] = [];
					if (typeof actualPreset.audioOffsetMs === 'number' && Number.isFinite(actualPreset.audioOffsetMs) && Math.abs(actualPreset.audioOffsetMs) >= 1) {
						const ms = Math.round(actualPreset.audioOffsetMs);
						if (ms > 0) {
							audioFilters.push(`adelay=${ms}:all=1`);
						} else {
							audioFilters.push(`atrim=start=${(Math.abs(ms) / 1000).toFixed(3)},asetpts=PTS-STARTPTS`);
						}
					}
					if (actualPreset.audioDenoise) {
						audioFilters.push('afftdn=nf=-25');
					}
					if (actualPreset.audioTrimSilence) {
						audioFilters.push('silenceremove=start_periods=1:start_silence=0.3:start_threshold=-45dB');
					}
					const atempoChain = buildAtempoFilterChain(actualPreset.playbackSpeed);
					if (atempoChain) {
						audioFilters.push(atempoChain);
					}
					if (actualPreset.audioLoudnorm) {
						const targetI = typeof actualPreset.loudnormTargetI === 'number' && Number.isFinite(actualPreset.loudnormTargetI)
							? Math.max(-36, Math.min(-5, actualPreset.loudnormTargetI))
							: -16;
						const truePeak = typeof actualPreset.loudnormTruePeak === 'number' && Number.isFinite(actualPreset.loudnormTruePeak)
							? Math.max(-9, Math.min(0, actualPreset.loudnormTruePeak))
							: -1.5;
						audioFilters.push(`loudnorm=I=${targetI}:TP=${truePeak}:LRA=11`);
					}
					if (typeof actualPreset.audioFadeSec === 'number' && Number.isFinite(actualPreset.audioFadeSec) && actualPreset.audioFadeSec > 0) {
						audioFilters.push(`afade=t=in:st=0:d=${Math.min(15, actualPreset.audioFadeSec)}`);
					}
					if (typeof actualPreset.audioFadeOutSec === 'number' && Number.isFinite(actualPreset.audioFadeOutSec) && actualPreset.audioFadeOutSec > 0 && Number.isFinite(mediaHints?.durationSec) && mediaHints!.durationSec! > 0.5) {
						const fadeOutDur = Math.min(15, actualPreset.audioFadeOutSec);
						const trimmedBase = trimRange.durationSec || (trimRange.startSec ? Math.max(0.5, mediaHints!.durationSec! - trimRange.startSec) : mediaHints!.durationSec!);
						const speedFactor = actualPreset.playbackSpeed && actualPreset.playbackSpeed > 0 ? actualPreset.playbackSpeed : 1;
						const offsetDelta = (typeof actualPreset.audioOffsetMs === 'number' && Number.isFinite(actualPreset.audioOffsetMs)) ? (actualPreset.audioOffsetMs / 1000) : 0;
						const outDur = Math.max(0.5, trimmedBase / speedFactor + offsetDelta);
						const fadeOutStart = Math.max(0, outDur - fadeOutDur);
						audioFilters.push(`afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOutDur.toFixed(2)}`);
					}
					if (audioFilters.length) {
						args.push('-af', audioFilters.join(','));
					}
					const audioBitrateKbps = Math.round(getKomorebiVideoAudioBitrateKbps(actualPreset, mediaHints) || 128);
					if (resolvedAudioCodec === 'flac') {
						args.push('-c:a', 'flac');
					} else if (resolvedAudioCodec === 'opus') {
						args.push('-c:a', 'libopus', '-b:a', `${audioBitrateKbps}k`, '-vbr', 'on');
					} else if (resolvedAudioCodec === 'mp3') {
						args.push('-c:a', 'libmp3lame', '-b:a', `${audioBitrateKbps}k`);
					} else if (resolvedAudioCodec === 'ac3') {
						args.push('-c:a', 'ac3', '-b:a', `${audioBitrateKbps}k`);
					} else {
						args.push('-c:a', 'aac', '-b:a', `${audioBitrateKbps}k`);
					}
					if (typeof actualPreset.audioChannels === 'number') {
						args.push('-ac', String(actualPreset.audioChannels));
					}
					if (typeof actualPreset.audioSampleRate === 'number') {
						args.push('-ar', String(actualPreset.audioSampleRate));
					} else if (actualPreset.audioLoudnorm) {
						// loudnorm internally upsamples to 192 kHz; lock output sample rate to codec-legal <= 48 kHz (libopus rejects 44100 Hz!)
						const rawRate = (mediaHints?.audioSampleRate && mediaHints.audioSampleRate >= 8000 && mediaHints.audioSampleRate <= 48000)
							? mediaHints.audioSampleRate
							: 48000;
						const safeRate = resolvedAudioCodec === 'opus'
							? ([8000, 12000, 16000, 24000, 48000].includes(rawRate) ? rawRate : 48000)
							: resolvedAudioCodec === 'ac3'
								? ([32000, 44100, 48000].includes(rawRate) ? rawRate : 48000)
								: rawRate;
						args.push('-ar', String(safeRate));
					} else if (resolvedAudioCodec === 'ac3' && mediaHints?.audioSampleRate && ![32000, 44100, 48000].includes(mediaHints.audioSampleRate)) {
						args.push('-ar', '48000');
					}
				}
			}
			if (subtitleStrategy === 'copy') {
				args.push('-c:s', 'copy');
			} else if (subtitleStrategy === 'mov_text') {
				args.push('-c:s', 'mov_text');
			}
			args.push('-map_metadata', actualPreset.keepMetadata === false ? '-1' : '0');
			if (actualPreset.keepChapters === false) {
				args.push('-map_chapters', '-1');
			}
			if (typeof actualPreset.maxMuxingQueueSize === 'number' && Number.isFinite(actualPreset.maxMuxingQueueSize) && actualPreset.maxMuxingQueueSize >= 128) {
				args.push('-max_muxing_queue_size', String(Math.min(16384, Math.round(actualPreset.maxMuxingQueueSize))));
			}
			if (['mp4', 'm4v', 'mov'].includes(actualPreset.container) && actualPreset.faststart !== false) {
				args.push('-movflags', '+faststart');
			}
			const extraTokens = sanitizeExtraFfmpegArgs(actualPreset.extraFfmpegArgs).tokens;
			if (extraTokens.length) {
				args.push(...extraTokens);
			}
		}
		args.push(outputFile, '-y');
		return args;
	}

	if (workflow === 'audio-convert') {
		const preset = outputParams.extra.komorebiPreset as KomorebiAudioPreset | undefined;
		if (!preset || !inputs[0]) {
			return undefined;
		}
		const actualPreset = normalizeKomorebiAudioPreset(preset);
		const trimRange = parseAndValidateTrimRange(actualPreset.trimStart, actualPreset.trimEnd, mediaHints?.durationSec);
		if (trimRange.startSec !== undefined && trimRange.startSec > 0) {
			args.push('-ss', String(trimRange.startSec));
		}
		inputArgs([inputs[0]]);
		if (trimRange.durationSec !== undefined) {
			args.push('-t', String(trimRange.durationSec));
		}
		args.push('-vn');
		appendAudioEncoderArgs(args, actualPreset.format, actualPreset.quality, mediaHints, actualPreset);
		args.push('-map_metadata', actualPreset.keepMetadata === false ? '-1' : '0');
		const extraTokens = sanitizeExtraFfmpegArgs(actualPreset.extraFfmpegArgs).tokens;
		if (extraTokens.length) {
			args.push(...extraTokens);
		}
		args.push(outputFile, '-y');
		return args;
	}

	if (workflow === 'remux') {
		const preset = outputParams.extra.komorebiPreset as KomorebiRemuxPreset | undefined;
		if (!preset || !inputs[0]) {
			return undefined;
		}
		const actualPreset = normalizeKomorebiRemuxPreset(preset);
		const isAmv = actualPreset.container === 'amv' && mediaHints?.hasVideo !== false;
		const trimRange = parseAndValidateTrimRange(actualPreset.trimStart, actualPreset.trimEnd, mediaHints?.durationSec);
		const useExternalAudio = actualPreset.audioSource === 'external' && !!inputs[1];
		const useSilentAmvAudio = isAmv && !useExternalAudio && (
			mediaHints?.hasAudio === false
			|| !!outputParams.extra?.komorebiAmvSilentAudioFallback
		);
		const needsFrameRateTransform = actualPreset.frameRate !== 'auto' && mediaHints?.hasVideo !== false;
		const needsVideoTransform = actualPreset.aspectRatio !== 'source' || actualPreset.resolution !== 'source' || needsFrameRateTransform;
		const remuxCompatResult = shouldKomorebiRemuxTranscode(actualPreset.container, mediaHints);
		const audioOnlyTranscode = !isAmv
			&& !needsVideoTransform
			&& !outputParams.extra.komorebiFallbackTried
			&& remuxCompatResult === 'audio';
		const needsTranscode = !audioOnlyTranscode && (needsVideoTransform || !!outputParams.extra.komorebiFallbackTried || !!remuxCompatResult);
		const fallbackPreset: KomorebiVideoPreset | undefined = needsTranscode ? {
			scene: 'live',
			codec: actualPreset.container === 'amv' ? 'amv' : actualPreset.container === 'webm' ? 'av1' : 'h264',
			quality: actualPreset.container === 'amv' || actualPreset.container === 'avi' ? 2 : 1,
			container: (actualPreset.container === 'wmv' || actualPreset.container === '3gp') ? 'mp4' : actualPreset.container as KomorebiVideoPreset['container'],
			audioSource: 'source',
			aspectRatio: actualPreset.aspectRatio,
			resolution: actualPreset.resolution,
			frameRate: actualPreset.frameRate,
			encodeSpeed: actualPreset.encodeSpeed,
		} : undefined;
		const baseRemuxFilter = fallbackPreset && !(mediaHints?.hasVideo === false && !isAmv)
			? getKomorebiVideoFilter(fallbackPreset, mediaHints?.videoFps, 'remux')
			: '';
		const remuxNeedsEvenScale = !!fallbackPreset
			&& ['h264', 'hevc', 'mpeg4', 'amv'].includes(fallbackPreset.codec)
			&& hasOddDimensions(mediaHints)
			&& (!actualPreset.resolution || actualPreset.resolution === 'source')
			&& (!actualPreset.aspectRatio || actualPreset.aspectRatio === 'source');
		const remuxVideoFilter = remuxNeedsEvenScale
			? joinKomorebiVideoFilters(baseRemuxFilter, 'scale=trunc(iw/2)*2:trunc(ih/2)*2')
			: baseRemuxFilter;
		const remuxResolvedEncoder = fallbackPreset
			? resolveKomorebiVideoEncoder(fallbackPreset.codec, encoderNames, forceCpu, 'auto', excludeEncoders)
			: '';
		const remuxZeroCopy = fallbackPreset && !isAmv && mediaHints?.hasVideo !== false
			? canUseZeroCopyHwDecode(remuxResolvedEncoder, remuxVideoFilter, forceCpu, disableHwDecode, mediaHints)
			: undefined;

		if (remuxZeroCopy === 'cuda') {
			args.push('-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda');
		} else if (remuxZeroCopy === 'qsv') {
			args.push('-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv');
		} else if (remuxZeroCopy === 'd3d11') {
			args.push('-hwaccel', 'd3d11va', '-hwaccel_output_format', 'd3d11');
		} else if (needsTranscode && !forceCpu && !disableHwDecode && !isAmv && mediaHints?.hasVideo !== false) {
			args.push('-hwaccel', 'auto');
		}
		if (trimRange.startSec !== undefined && trimRange.startSec > 0) {
			args.push('-ss', String(trimRange.startSec));
		}
		inputArgs(useExternalAudio ? [inputs[0], inputs[1]] : [inputs[0]]);
		if (useSilentAmvAudio) {
			args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=22050');
		}
		if (trimRange.durationSec !== undefined) {
			args.push('-t', String(trimRange.durationSec));
		}
		const subtitleStrategy = isAmv || actualPreset.subtitleMode === 'none'
			? 'none'
			: getKomorebiSubtitleStrategy(actualPreset.container, mediaHints);
		const metadataFlag = actualPreset.keepMetadata === false ? '-1' : '0';
		const allowFaststart = ['mp4', 'm4v', 'mov'].includes(actualPreset.container) && actualPreset.faststart !== false;
		if (needsTranscode && fallbackPreset) {
			if (mediaHints?.hasVideo === false && !isAmv) {
				if (actualPreset.audioSource === 'external' && inputs[1]) {
					args.push('-map', '1:a?', '-dn');
				} else {
					args.push('-map', '0:a?', '-dn');
				}
				args.push('-c:a', actualPreset.container === 'webm' ? 'libopus' : 'aac', '-b:a', '256k', '-map_metadata', metadataFlag);
				if (allowFaststart) {
					args.push('-movflags', '+faststart');
				}
				args.push(outputFile, '-y');
				return args;
			}
			if (isAmv) {
				args.push('-map', '0:V:0');
				if (useExternalAudio) {
					args.push('-map', '1:a:0');
				} else if (useSilentAmvAudio) {
					args.push('-map', '1:a:0');
				} else {
					args.push('-map', '0:a:0?');
				}
				args.push('-dn');
			} else if (actualPreset.audioSource === 'external' && inputs[1]) {
				args.push('-map', '0:V?', '-map', '1:a?');
				if (subtitleStrategy !== 'none') {
					args.push('-map', '0:s?');
				}
				args.push('-dn');
			} else {
				args.push('-map', '0:V?', '-map', '0:a?');
				if (subtitleStrategy !== 'none') {
					args.push('-map', '0:s?');
				}
				args.push('-dn');
			}
			if (remuxVideoFilter) {
				args.push('-vf', remuxVideoFilter);
			}
			appendVideoEncoderArgs(args, fallbackPreset, encoderNames, forceCpu, {
				encoderOverride: remuxResolvedEncoder,
				zeroCopyFormat: remuxZeroCopy,
				disableNvencBFrames,
				amfRateControlFallback,
				mediaHints,
			});
			if (isAmv) {
				appendKomorebiAmvAudioArgs(args, actualPreset.frameRate);
				args.push('-shortest', '-f', 'amv');
			} else {
				args.push('-c:a', actualPreset.container === 'webm' ? 'libopus' : 'aac', '-b:a', '256k');
				if (subtitleStrategy === 'copy') {
					args.push('-c:s', 'copy');
				} else if (subtitleStrategy === 'mov_text') {
					args.push('-c:s', 'mov_text');
				}
				args.push('-map_metadata', metadataFlag);
				if (allowFaststart) {
					args.push('-movflags', '+faststart');
				}
			}
		} else if (audioOnlyTranscode) {
			if (actualPreset.audioSource === 'external' && inputs[1]) {
				args.push('-map', '0:V?', '-map', '1:a?');
			} else {
				args.push('-map', '0:V?', '-map', '0:a?');
			}
			if (subtitleStrategy !== 'none') {
				args.push('-map', '0:s?');
			}
			args.push('-dn', '-c:v', 'copy', '-c:a', actualPreset.container === 'webm' ? 'libopus' : 'aac', '-b:a', '256k');
			if (subtitleStrategy === 'mov_text') {
				args.push('-c:s', 'mov_text');
			} else if (subtitleStrategy === 'copy') {
				args.push('-c:s', 'copy');
			}
			args.push('-map_metadata', metadataFlag);
			if (allowFaststart) {
				args.push('-movflags', '+faststart');
			}
		} else {
			if (actualPreset.audioSource === 'external' && inputs[1]) {
				args.push('-map', '0:V?', '-map', '1:a?');
			} else {
				args.push('-map', '0:V?', '-map', '0:a?');
			}
			if (subtitleStrategy !== 'none') {
				args.push('-map', '0:s?');
			}
			args.push('-dn', '-c', 'copy');
			if (subtitleStrategy === 'mov_text') {
				args.push('-c:s', 'mov_text');
			} else if (subtitleStrategy === 'copy') {
				args.push('-c:s', 'copy');
			}
			args.push('-map_metadata', metadataFlag);
			if (allowFaststart) {
				args.push('-movflags', '+faststart');
			}
		}
		args.push(outputFile, '-y');
		return args;
	}
}

export function buildNcmDumpArgs(params: NcmTaskParams, overrideOutputDir?: string): string[] {
	const args: string[] = [];
	const inputs = params.inputs
		.map((input) => normalizeFilesystemPathForKomorebi(input))
		.filter((input) => !!input && !input.startsWith('-'));
	if (!inputs.length) {
		return args;
	}
	const firstDir = inputs.length === 1 && !inputs[0].toLowerCase().endsWith('.ncm');
	if (firstDir) {
		args.push('-d', inputs[0]);
		if (params.recursive) {
			args.push('-r');
		}
	} else {
		args.push(...inputs);
	}
	const outputDir = normalizeDirectoryPathForKomorebi(overrideOutputDir ?? params.outputDir);
	if (outputDir && !outputDir.startsWith('-')) {
		args.push('-o', outputDir);
	}
	// Do NOT pass '-m' to ncmdump: source deletion is performed by FFBoxService only after decrypt + post-process succeed.
	return args;
}
