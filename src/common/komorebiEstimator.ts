import {
	getKomorebiAmvFrameRate,
	getKomorebiAmvQualityProfile,
	getKomorebiEffectiveFrameRate,
	getKomorebiGifEncodeProfile,
	getKomorebiOutputDimensions,
	getKomorebiRecommendedFrameRate,
	getKomorebiVideoAudioBitrateKbps,
	getKomorebiVideoSceneDefinition,
	isKomorebiHardwareEncoderName,
	normalizeKomorebiVideoPreset,
	parseKomorebiResolution,
	resolveKomorebiVideoEncoder,
	type KomorebiMediaHints,
	type KomorebiQuality,
	type KomorebiVideoCodec,
	type KomorebiVideoContainer,
	type KomorebiVideoPreset,
	type KomorebiVideoScene,
} from './komorebiPresets';
import { computeTargetSizeVideoBitrateKbps, parseAndValidateTrimRange } from './komorebiValidator';

export interface KomorebiEstimateInput {
	durationSec: number;
	sourceBytes: number;
	sourceWidth: number;
	sourceHeight: number;
	sourceFps?: number;
	sourceVideoCodec?: string;
	sourceVideoBitrateKbps?: number;
	sourceAudioBitrateKbps?: number;
	hasAudio?: boolean;
	preset: KomorebiVideoPreset;
	availableHardwareEncoders?: string[];
	forceCpu?: boolean;
}

export interface KomorebiEstimateResult {
	estimatedBytes: number;
	videoKbps: number;
	audioKbps: number;
	containerOverheadFactor: number;
	resolvedEncoder: string;
	growthRatio: number;
	isLargeGrowth: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const sourceCodecEfficiency = (codec: string): number => {
	const normalized = (codec || '').toLowerCase();
	if (/av1/.test(normalized)) return 1.85;
	if (/hevc|h265|x265|hev1/.test(normalized)) return 1.5;
	if (/vp9/.test(normalized)) return 1.35;
	if (/h264|avc|x264/.test(normalized)) return 1.0;
	if (/mpeg4|mp4v|xvid|divx/.test(normalized)) return 0.52;
	if (/amv|mjpeg|mjpg/.test(normalized)) return 0.14;
	if (/mpeg|h263|wmv|vc1|flv|vp8/.test(normalized)) return 0.5;
	return 0.9;
};

const targetEncoderEfficiency = (codec: KomorebiVideoCodec, resolvedEncoder: string): number => {
	const isHw = isKomorebiHardwareEncoderName(resolvedEncoder);
	if (codec === 'av1') {
		return isHw ? 1.5 : 1.85;
	}
	if (codec === 'hevc') {
		return isHw ? 1.18 : 1.5;
	}
	if (codec === 'vp9') {
		return 1.35;
	}
	if (codec === 'h264') {
		return isHw ? 0.85 : 1.0;
	}
	if (codec === 'mpeg4') {
		return 0.48;
	}
	if (codec === 'amv') {
		return 0.14;
	}
	return 0.9;
};

const normalizeQualityTier = (quality: unknown): KomorebiQuality => {
	const parsed = Math.round(Number(quality));
	if (!Number.isFinite(parsed)) {
		return 2;
	}
	return clamp(parsed, 1, 4) as KomorebiQuality;
};

const scaledFloorBytes = (sourceBytes: number) =>
	Math.min(32 * 1024, Math.max(4 * 1024, sourceBytes * 0.5));

// Reference 1080p @ 30fps video bitrate (kbps) for normal live content,
// calibrated against bundled FFmpeg 8.x encoders across quality tiers 1..4.
const targetReferenceKbps1080p30 = (
	codec: KomorebiVideoCodec,
	resolvedEncoder: string,
	quality: KomorebiQuality,
): number => {
	const q = normalizeQualityTier(quality);
	const isHw = isKomorebiHardwareEncoderName(resolvedEncoder);
	if (codec === 'av1') {
		const table: Record<KomorebiQuality, number> = isHw
			? { 1: 4200, 2: 2600, 3: 1550, 4: 950 }
			: { 1: 3000, 2: 1850, 3: 1100, 4: 650 };
		return table[q];
	}
	if (codec === 'hevc') {
		const table: Record<KomorebiQuality, number> = isHw
			? { 1: 6800, 2: 4600, 3: 3000, 4: 1750 }
			: { 1: 4800, 2: 3000, 3: 1750, 4: 950 };
		return table[q];
	}
	if (codec === 'vp9') {
		const table: Record<KomorebiQuality, number> = { 1: 4200, 2: 2600, 3: 1600, 4: 950 };
		return table[q];
	}
	if (codec === 'h264') {
		const table: Record<KomorebiQuality, number> = isHw
			? { 1: 7600, 2: 5100, 3: 3200, 4: 1950 }
			: { 1: 6000, 2: 3800, 3: 2200, 4: 1200 };
		return table[q];
	}
	if (codec === 'mpeg4') {
		// Calibrated for qscale 4 / 7 / 12 / 18 (-mbd rd -trellis 1)
		const table: Record<KomorebiQuality, number> = { 1: 14500, 2: 8600, 3: 5200, 4: 3200 };
		return table[q];
	}
	return 4000;
};

const qualitySourceScale = (
	codec: KomorebiVideoCodec,
	resolvedEncoder: string,
	quality: KomorebiQuality,
): number => {
	const q = normalizeQualityTier(quality);
	const isHw = isKomorebiHardwareEncoderName(resolvedEncoder);
	if (codec === 'mpeg4') {
		// Calibrated for mpeg4 -q:v 4 / 7 / 12 / 18
		return ({ 1: 1.08, 2: 0.68, 3: 0.42, 4: 0.27 } as Record<KomorebiQuality, number>)[q];
	}
	if (isHw) {
		return ({ 1: 1.02, 2: 0.74, 3: 0.52, 4: 0.34 } as Record<KomorebiQuality, number>)[q];
	}
	return ({ 1: 0.92, 2: 0.62, 3: 0.40, 4: 0.24 } as Record<KomorebiQuality, number>)[q];
};

const sceneBitrateFactor = (scene: KomorebiVideoScene): number => (
	getKomorebiVideoSceneDefinition(scene).bitrateFactor
);

const containerOverhead = (container: KomorebiVideoContainer): number => {
	switch (container) {
		case 'ts': return 1.05;
		case 'amv': return 1.04;
		case 'avi': return 1.03;
		case 'gif': return 1.0;
		default: return 1.01;
	}
};

// Intra-only MJPEG-based AMV model: scales nearly linearly with pixels * fps,
// and strongly with JPEG quantizer qscale (3 / 6 / 12 / 20).
const estimateAmvVideoKbps = (
	targetPixels: number,
	targetFps: number,
	qscale: number,
	scene: KomorebiVideoScene,
	sourceComplexity: number,
): number => {
	// Empirical bits-per-pixel-per-frame for AMV MJPEG:
	// 426x240@15fps q=2 -> ~1000 kbps (~0.65 bpp); q=3 -> ~0.50 bpp; q=6 -> ~0.32 bpp; q=12 -> ~0.20 bpp; q=20 -> ~0.14 bpp
	const safeQ = clamp(qscale, 2, 31);
	const bppAtQ = 1.05 / Math.pow(safeQ, 0.68);
	// Higher resolutions have slightly better spatial redundancy per pixel than 72p
	const resEfficiency = Math.pow(clamp(targetPixels / (426 * 240), 0.08, 30), -0.10);
	const sceneScale = scene === 'screen' ? 0.85 : scene === 'anime' ? 0.92 : 1.0;
	const complexityScale = clamp(sourceComplexity, 0.65, 1.45);
	const rawKbps = (targetPixels * targetFps * bppAtQ * resEfficiency * sceneScale * complexityScale) / 1000;
	return Math.max(24, rawKbps);
};

export const estimateKomorebiGifBytes = (
	durationSec: number,
	sourceBytes: number,
	sourceVideoKbps: number,
	targetPixels: number,
	quality: KomorebiQuality,
	scene: KomorebiVideoScene,
	fps: number,
): number => {
	const q = normalizeQualityTier(quality);
	const frames = Math.max(1, durationSec * fps);
	const bytesPerPixelFrame: Record<KomorebiQuality, number> = { 1: 0.020, 2: 0.013, 3: 0.0085, 4: 0.0055 };
	const sceneFactor = scene === 'screen' ? 0.72 : scene === 'anime' ? 0.84 : 1.0;
	const sourceComplexity = clamp(sourceVideoKbps / 3500, 0.55, 1.35);
	const estimated = frames * targetPixels * (bytesPerPixelFrame[q] || 0.013) * sceneFactor * sourceComplexity;
	const floorBytes = Math.max(scaledFloorBytes(sourceBytes), frames * 80);
	return Math.max(floorBytes, estimated);
};

export const estimateKomorebiVideoOutput = (input: KomorebiEstimateInput): KomorebiEstimateResult | undefined => {
	const { durationSec, sourceBytes } = input;
	if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isFinite(sourceBytes) || sourceBytes <= 0) {
		return undefined;
	}

	const preset = normalizeKomorebiVideoPreset(input.preset);
	const trimRange = parseAndValidateTrimRange(preset.trimStart, preset.trimEnd, durationSec);
	const trimmedDurationSec = trimRange.durationSec
		? Math.min(durationSec, trimRange.durationSec)
		: trimRange.startSec !== undefined && trimRange.startSec > 0
			? Math.max(0.1, durationSec - trimRange.startSec)
			: durationSec;
	const playbackSpeed = typeof preset.playbackSpeed === 'number' && Number.isFinite(preset.playbackSpeed) && preset.playbackSpeed > 0
		? clamp(preset.playbackSpeed, 0.25, 4)
		: 1;
	const effectiveDurationSec = Math.max(0.1, trimmedDurationSec / playbackSpeed);
	const safeSourceDims = parseKomorebiResolution(`${Math.round(input.sourceWidth)}x${Math.round(input.sourceHeight)}`);
	const sourcePixels = Math.max(1, safeSourceDims.width * safeSourceDims.height);
	const sourceTotalKbps = (sourceBytes * 8) / 1000 / durationSec;
	const estimatedSourceAudioKbps = input.hasAudio === false
		? 0
		: Number.isFinite(input.sourceAudioBitrateKbps) && input.sourceAudioBitrateKbps! > 0
			? input.sourceAudioBitrateKbps!
			: Math.min(192, sourceTotalKbps * 0.15);
	const sourceVideoKbps = Number.isFinite(input.sourceVideoBitrateKbps) && input.sourceVideoBitrateKbps! > 0
		? input.sourceVideoBitrateKbps!
		: Math.max(40, sourceTotalKbps - estimatedSourceAudioKbps);

	const mediaHints: KomorebiMediaHints = {
		hasVideo: true,
		hasAudio: input.hasAudio,
		videoCodec: input.sourceVideoCodec,
		videoFps: input.sourceFps,
		audioBitrate: input.sourceAudioBitrateKbps,
	};

	const resolvedEncoder = resolveKomorebiVideoEncoder(
		preset.codec,
		input.availableHardwareEncoders || [],
		!!input.forceCpu,
		preset.hardwareEncoder || 'auto',
	);
	const overhead = containerOverhead(preset.container);

	const croppedSourceW = preset.cropRect && preset.cropRect.width >= 16
		? Math.min(safeSourceDims.width, preset.cropRect.width)
		: safeSourceDims.width;
	const croppedSourceH = preset.cropRect && preset.cropRect.height >= 16
		? Math.min(safeSourceDims.height, preset.cropRect.height)
		: safeSourceDims.height;

	if (preset.container === 'gif') {
		const profile = getKomorebiGifEncodeProfile(preset.quality, preset.frameRate || preset.gifFps, input.sourceFps);
		const dims = getKomorebiOutputDimensions(croppedSourceW, croppedSourceH, preset, 'gif');
		const targetPixels = Math.max(1, dims.width * dims.height);
		const estimatedBytes = estimateKomorebiGifBytes(
			effectiveDurationSec,
			sourceBytes,
			sourceVideoKbps,
			targetPixels,
			preset.quality,
			preset.scene,
			profile.fps,
		);
		const videoKbps = (estimatedBytes * 8) / 1000 / Math.max(0.5, effectiveDurationSec);
		const growthRatio = estimatedBytes / sourceBytes;
		return {
			estimatedBytes,
			videoKbps,
			audioKbps: 0,
			containerOverheadFactor: 1,
			resolvedEncoder: 'gif',
			growthRatio,
			isLargeGrowth: growthRatio >= 1.5,
		};
	}

	const dims = getKomorebiOutputDimensions(croppedSourceW, croppedSourceH, preset, 'video');
	const targetPixels = Math.max(1, dims.width * dims.height);
	const effectiveSourceFps = Number.isFinite(input.sourceFps) && input.sourceFps! > 0 ? input.sourceFps! : 30;
	const targetFps = preset.container === 'amv'
		? getKomorebiAmvFrameRate(preset.frameRate)
		: preset.frameRate === 'auto'
			? getKomorebiRecommendedFrameRate(preset, input.sourceFps, 'video') || effectiveSourceFps
			: getKomorebiEffectiveFrameRate(preset.frameRate, input.sourceFps) || effectiveSourceFps;

	const audioKbps = getKomorebiVideoAudioBitrateKbps(preset, mediaHints);

	if (preset.container === 'amv' || preset.codec === 'amv') {
		const amvProfile = getKomorebiAmvQualityProfile(preset.quality);
		const qscale = Number.parseFloat(amvProfile.qscale) || 6;
		const expectedSourceH264Kbps = 4000 * Math.pow(sourcePixels / (1920 * 1080), 0.8) * Math.pow(effectiveSourceFps / 30, 0.55);
		const sourceComplexity = (sourceVideoKbps * sourceCodecEfficiency(input.sourceVideoCodec || '')) / Math.max(200, expectedSourceH264Kbps);
		const videoKbps = estimateAmvVideoKbps(targetPixels, targetFps, qscale, preset.scene, sourceComplexity);
		const estimatedBytes = Math.max(scaledFloorBytes(sourceBytes), ((videoKbps + audioKbps) * overhead * effectiveDurationSec * 1000) / 8);
		const growthRatio = estimatedBytes / sourceBytes;
		return {
			estimatedBytes,
			videoKbps,
			audioKbps,
			containerOverheadFactor: overhead,
			resolvedEncoder: 'amv',
			growthRatio,
			isLargeGrowth: growthRatio >= 1.5,
		};
	}

	const pixelRatio = clamp(targetPixels / sourcePixels, 0.001, 4);
	const fpsRatio = clamp(targetFps / effectiveSourceFps, 0.05, 1.5);
	const srcEff = sourceCodecEfficiency(input.sourceVideoCodec || '');
	const dstEff = targetEncoderEfficiency(preset.codec, resolvedEncoder);
	const effRatio = srcEff / Math.max(0.1, dstEff);

	const isCustomCrfOrCqp = (preset.rateControlMode === 'crf' && typeof preset.customCrf === 'number' && Number.isFinite(preset.customCrf))
		|| (preset.rateControlMode === 'cqp' && typeof preset.proCodec?.cqpValue === 'number' && Number.isFinite(preset.proCodec.cqpValue));
	const baselineQuality = isCustomCrfOrCqp ? 2 : preset.quality;
	const sourceGuidedKbps = sourceVideoKbps
		* effRatio
		* Math.pow(pixelRatio, 0.78)
		* Math.pow(fpsRatio, 0.55)
		* qualitySourceScale(preset.codec, resolvedEncoder, baselineQuality)
		* sceneBitrateFactor(preset.scene);

	const referenceKbps = targetReferenceKbps1080p30(preset.codec, resolvedEncoder, baselineQuality)
		* Math.pow(targetPixels / (1920 * 1080), 0.80)
		* Math.pow(targetFps / 30, 0.52)
		* sceneBitrateFactor(preset.scene);

	const sourceDensity = sourceVideoKbps / Math.max(150, referenceKbps * (dstEff / Math.max(0.2, srcEff)));
	const sourceWeight = sourceDensity < 0.65 ? 0.75 : sourceDensity > 1.65 ? 0.45 : 0.60;
	let rawVideoKbps = sourceGuidedKbps * sourceWeight + referenceKbps * (1 - sourceWeight);

	if (preset.rateControlMode === 'target-size' && typeof preset.targetSizeMB === 'number' && preset.targetSizeMB > 0) {
		rawVideoKbps = computeTargetSizeVideoBitrateKbps(preset.targetSizeMB, effectiveDurationSec, audioKbps).videoKbps;
	} else if ((preset.rateControlMode === 'vbr' || preset.rateControlMode === 'cbr') && typeof preset.targetVideoBitrateKbps === 'number' && preset.targetVideoBitrateKbps > 0) {
		rawVideoKbps = preset.targetVideoBitrateKbps;
	} else if (preset.rateControlMode === 'crf' && typeof preset.customCrf === 'number' && Number.isFinite(preset.customCrf)) {
		const is63Scale = !isKomorebiHardwareEncoderName(resolvedEncoder) && (preset.codec === 'av1' || preset.codec === 'vp9');
		const baselineCrf = is63Scale ? 30 : 23;
		const crfDelta = baselineCrf - preset.customCrf;
		// Empirically ~6 CRF steps ≈ 2x bitrate
		rawVideoKbps = rawVideoKbps * Math.pow(2, clamp(crfDelta / 6, -3.5, 3.5));
	} else if (preset.rateControlMode === 'cqp' && typeof preset.proCodec?.cqpValue === 'number' && Number.isFinite(preset.proCodec.cqpValue)) {
		const crfDelta = 23 - preset.proCodec.cqpValue;
		rawVideoKbps = rawVideoKbps * Math.pow(2, clamp(crfDelta / 6, -3.5, 3.5));
	}

	const isFixedBitrateMode = preset.rateControlMode === 'vbr' || preset.rateControlMode === 'cbr' || preset.rateControlMode === 'target-size';
	const lowerBound = isFixedBitrateMode ? 100 : Math.max(12, referenceKbps * 0.20);
	const maxEfficiencyMultiplier = Math.max(1.25, effRatio * 1.35);
	const upperBound = isFixedBitrateMode
		? 150000
		: Math.max(
			referenceKbps * 2.2,
			sourceVideoKbps * maxEfficiencyMultiplier * Math.pow(pixelRatio, 0.78) * Math.pow(fpsRatio, 0.55),
		);
	const videoKbps = clamp(rawVideoKbps, Math.min(lowerBound, upperBound), Math.max(lowerBound, upperBound));
	const estimatedBytes = Math.max(scaledFloorBytes(sourceBytes), ((videoKbps + audioKbps) * overhead * effectiveDurationSec * 1000) / 8);
	const growthRatio = estimatedBytes / sourceBytes;

	return {
		estimatedBytes,
		videoKbps,
		audioKbps,
		containerOverheadFactor: overhead,
		resolvedEncoder,
		growthRatio,
		isLargeGrowth: growthRatio >= 1.5,
	};
};
