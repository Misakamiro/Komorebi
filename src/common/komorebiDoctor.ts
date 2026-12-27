import {
	getKomorebiMediaHints,
	type KomorebiAudioPreset,
	type KomorebiCropRect,
	type KomorebiMediaHints,
	type KomorebiRemuxPreset,
	type KomorebiVideoPreset,
	type KomorebiVideoResolution,
	type KomorebiWorkflow,
	shouldKomorebiRemuxTranscode,
} from './komorebiPresets';
import type { InputInfo } from './types';

export type KomorebiDiagnosticSeverity = 'opportunity' | 'warning' | 'tip';

export interface KomorebiDiagnosticPatch {
	switchWorkflow?: KomorebiWorkflow;
	videoPatch?: Partial<KomorebiVideoPreset>;
	audioPatch?: Partial<KomorebiAudioPreset>;
	remuxPatch?: Partial<KomorebiRemuxPreset>;
	triggerCropDetect?: boolean;
}

export interface KomorebiDiagnosticItem {
	id: string;
	severity: KomorebiDiagnosticSeverity;
	titleKey: string;
	detailKey: string;
	learnMoreKey: string;
	params?: Record<string, string | number>;
	actionLabelKey?: string;
	applyPatch?: KomorebiDiagnosticPatch;
	secondaryActionLabelKey?: string;
	secondaryApplyPatch?: KomorebiDiagnosticPatch;
}

export interface KomorebiCropDetectResult {
	detected: boolean;
	cropRect?: KomorebiCropRect;
	sourceWidth?: number;
	sourceHeight?: number;
	savedPercent?: number;
	samplesChecked: number;
}

const RESOLUTION_HEIGHT_MAP: Partial<Record<KomorebiVideoResolution, number>> = {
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

const getSourceExtension = (inputInfo?: InputInfo): string => {
	const raw = inputInfo?.path || '';
	const match = raw.toLowerCase().match(/\.([a-z0-9]+)$/);
	return match ? match[1] : '';
};

const isLossyLegacyVideoCodec = (codec?: string): boolean => (
	['mpeg2video', 'mpeg1video', 'mjpeg', 'prores', 'rawvideo', 'dvvideo', 'wmv1', 'wmv2', 'wmv3', 'msmpeg4v3', 'flv1'].includes((codec || '').toLowerCase())
);

/**
 * Source-aware Pre-Flight Media Doctor.
 * Analyzes actual ffprobe metadata against the active Komorebi preset and emits
 * plain-language warnings, optimization opportunities, and 1-click fixes.
 */
export function diagnoseKomorebiMedia(params: {
	workflow: KomorebiWorkflow;
	inputInfo?: InputInfo;
	hints?: KomorebiMediaHints;
	videoPreset: KomorebiVideoPreset;
	audioPreset: KomorebiAudioPreset;
	remuxPreset: KomorebiRemuxPreset;
}): KomorebiDiagnosticItem[] {
	const { workflow, inputInfo, videoPreset, remuxPreset } = params;
	const hints = params.hints || getKomorebiMediaHints(inputInfo);
	if (!hints || (hints.hasVideo === undefined && hints.hasAudio === undefined)) {
		return [];
	}

	const items: KomorebiDiagnosticItem[] = [];
	const srcExt = getSourceExtension(inputInfo);

	if (workflow === 'video-compress' && hints.hasVideo) {
		const isSpecialContainer = videoPreset.container === 'gif' || videoPreset.container === 'amv';

		// 1. HDR -> SDR washout guard (also emit confirmation card when HDR->SDR is already active so newly dropped HDR videos always show clear status)
		const targetOutputsSdr8Bit = !isSpecialContainer && (
			videoPreset.codec === 'h264'
			|| videoPreset.codec === 'mpeg4'
			|| videoPreset.pixelFormat === '8bit'
		);
		const keepHdrContainer = (['mp4', 'mkv', 'mov', 'ts'].includes(videoPreset.container)
			? videoPreset.container
			: 'mp4') as KomorebiVideoPreset['container'];
		if (hints.videoIsHdr && !isSpecialContainer) {
			if (videoPreset.hdrToSdr) {
				items.push({
					id: 'hdr-tonemap-active',
					severity: 'opportunity',
					titleKey: 'hdrActiveTitle',
					detailKey: 'hdrActiveDetail',
					learnMoreKey: 'hdrWashoutLearn',
					actionLabelKey: 'keepHdrHevc10',
					applyPatch: { videoPatch: { container: keepHdrContainer, codec: 'hevc', pixelFormat: '10bit', hdrToSdr: false } },
					secondaryActionLabelKey: 'disableHdrToSdr',
					secondaryApplyPatch: { videoPatch: { hdrToSdr: false } },
				});
			} else if (targetOutputsSdr8Bit) {
				items.push({
					id: 'hdr-washout',
					severity: 'warning',
					titleKey: 'hdrWashoutTitle',
					detailKey: 'hdrWashoutDetail',
					learnMoreKey: 'hdrWashoutLearn',
					actionLabelKey: 'enableHdrToSdr',
					applyPatch: { videoPatch: { hdrToSdr: true } },
					secondaryActionLabelKey: 'keepHdrHevc10',
					secondaryApplyPatch: { videoPatch: { container: keepHdrContainer, codec: 'hevc', pixelFormat: '10bit', hdrToSdr: false } },
				});
			}
		}

		// 2. Interlaced footage combing guard
		if (hints.videoIsInterlaced && !videoPreset.deinterlace && !isSpecialContainer) {
			items.push({
				id: 'interlaced-source',
				severity: 'warning',
				titleKey: 'interlacedTitle',
				detailKey: 'interlacedDetail',
				learnMoreKey: 'interlacedLearn',
				actionLabelKey: 'enableDeinterlace',
				applyPatch: { videoPatch: { deinterlace: true } },
			});
		}

		// 3. Upscaling trap guard
		const srcHeight = hints.videoHeight || 0;
		const srcWidth = hints.videoWidth || 0;
		const targetHeight = videoPreset.resolution === 'custom'
			? (Number(videoPreset.customHeight) || 0)
			: (RESOLUTION_HEIGHT_MAP[videoPreset.resolution || 'source'] || 0);
		if (!isSpecialContainer && srcHeight > 0 && targetHeight > Math.round(srcHeight * 1.15)) {
			items.push({
				id: 'upscale-warning',
				severity: 'warning',
				titleKey: 'upscaleTitle',
				detailKey: 'upscaleDetail',
				learnMoreKey: 'upscaleLearn',
				params: { srcHeight, targetHeight },
				actionLabelKey: 'lockSourceResolution',
				applyPatch: { videoPatch: { resolution: 'source', customWidth: undefined, customHeight: undefined } },
			});
		}

		// 4. Smart 2-second lossless remux opportunity (must NOT discard any active video/audio edits!)
		const hasColorTuning = Boolean(
			videoPreset.color && (
				Math.abs((videoPreset.color.brightness ?? 0)) >= 0.005
				|| Math.abs((videoPreset.color.contrast ?? 1) - 1) >= 0.005
				|| Math.abs((videoPreset.color.saturation ?? 1) - 1) >= 0.005
				|| Math.abs((videoPreset.color.gamma ?? 1) - 1) >= 0.005
			),
		);
		const hasVisualEdits = (
			(videoPreset.resolution && videoPreset.resolution !== 'source')
			|| (videoPreset.aspectRatio && videoPreset.aspectRatio !== 'source')
			|| (videoPreset.frameRate && videoPreset.frameRate !== 'auto')
			|| (videoPreset.rotate && videoPreset.rotate !== 'none')
			|| (videoPreset.flip && videoPreset.flip !== 'none')
			|| (videoPreset.playbackSpeed && Math.abs(videoPreset.playbackSpeed - 1) >= 0.01)
			|| (videoPreset.burnSubtitleMode && videoPreset.burnSubtitleMode !== 'none')
			|| !!videoPreset.cropRect
			|| Boolean(videoPreset.privacyBoxes && videoPreset.privacyBoxes.length > 0)
			|| Boolean(videoPreset.watermark && videoPreset.watermark.mode !== 'none')
			|| hasColorTuning
			|| (videoPreset.debandMode && videoPreset.debandMode !== 'none')
			|| (videoPreset.denoiseMode && videoPreset.denoiseMode !== 'none')
			|| (videoPreset.sharpenMode && videoPreset.sharpenMode !== 'none')
			|| Boolean(videoPreset.sharpenStrength && videoPreset.sharpenStrength > 0.01)
			|| Boolean(videoPreset.customVideoFilter && videoPreset.customVideoFilter.trim())
			|| !!videoPreset.hdrToSdr
			|| !!videoPreset.deinterlace
			|| !!videoPreset.audioLoudnorm
			|| !!videoPreset.audioDenoise
			|| !!videoPreset.audioTrimSilence
			|| Boolean(videoPreset.audioOffsetMs && Math.abs(videoPreset.audioOffsetMs) >= 1)
			|| Boolean(videoPreset.audioFadeSec && videoPreset.audioFadeSec > 0)
			|| Boolean(videoPreset.audioFadeOutSec && videoPreset.audioFadeOutSec > 0)
			|| videoPreset.audioSource === 'none'
			|| videoPreset.rateControlMode === 'target-size'
		);
		const targetRemuxContainer = (['mp4', 'mkv', 'mov', 'm4v', 'webm', 'flv', 'avi', 'ts'].includes(videoPreset.container)
			? videoPreset.container
			: 'mp4') as KomorebiRemuxPreset['container'];
		const remuxCheck = shouldKomorebiRemuxTranscode(targetRemuxContainer, hints);
		if (
			!isSpecialContainer
			&& !hasVisualEdits
			&& srcExt
			&& srcExt !== targetRemuxContainer
			&& remuxCheck === false
			&& videoPreset.quality <= 2
			&& (hints.videoBitrate || 0) > 0
			&& (hints.videoBitrate || 0) <= 6500
		) {
			items.push({
				id: 'remux-opportunity',
				severity: 'opportunity',
				titleKey: 'remuxOpportunityTitle',
				detailKey: 'remuxOpportunityDetail',
				learnMoreKey: 'remuxOpportunityLearn',
				params: {
					srcExt: srcExt.toUpperCase(),
					targetContainer: targetRemuxContainer.toUpperCase(),
					vcodec: (hints.videoCodec || 'H.264').toUpperCase(),
				},
				actionLabelKey: 'switchToRemux',
				applyPatch: {
					switchWorkflow: 'remux',
					remuxPatch: { container: targetRemuxContainer },
				},
			});
		}

		// 5. Legacy / bloated codec opportunity
		if (!isSpecialContainer && isLossyLegacyVideoCodec(hints.videoCodec) && videoPreset.scene === 'general' && videoPreset.codec !== 'hevc') {
			items.push({
				id: 'legacy-codec',
				severity: 'opportunity',
				titleKey: 'legacyCodecTitle',
				detailKey: 'legacyCodecDetail',
				learnMoreKey: 'legacyCodecLearn',
				params: { codec: (hints.videoCodec || '').toUpperCase() },
				actionLabelKey: 'useHevcBalanced',
				applyPatch: { videoPatch: { codec: 'hevc', quality: 2, container: 'mp4' } },
			});
		}

		// 6. 10-bit 24fps anime source hint
		const is10BitSrc = /10(?:le|be)?|p010/i.test(hints.videoPixelFormat || '');
		const is24Fps = hints.videoFps !== undefined && Math.abs(hints.videoFps - 23.976) < 0.8;
		if (!isSpecialContainer && is10BitSrc && is24Fps && !hints.videoIsHdr && videoPreset.scene === 'general') {
			items.push({
				id: 'anime-scene-hint',
				severity: 'tip',
				titleKey: 'animeSceneTitle',
				detailKey: 'animeSceneDetail',
				learnMoreKey: 'animeSceneLearn',
				actionLabelKey: 'switchToAnimeScene',
				applyPatch: { videoPatch: { scene: 'anime', codec: 'hevc', pixelFormat: '10bit' } },
			});
		}

		// 7. Multi-audio / embedded subtitle discovery
		if ((hints.audioStreamCount || 0) > 1 && (videoPreset.audioStreamIndex === undefined || videoPreset.audioStreamIndex === 'auto')) {
			items.push({
				id: 'multi-audio-found',
				severity: 'tip',
				titleKey: 'multiAudioTitle',
				detailKey: 'multiAudioDetail',
				learnMoreKey: 'multiAudioLearn',
				params: { count: hints.audioStreamCount || 2 },
			});
		}

		// 8. Black-bar auto-crop offer for standard HD+ letterbox candidates
		if (
			!isSpecialContainer
			&& !videoPreset.cropRect
			&& srcWidth >= 640
			&& srcHeight >= 360
			&& Math.abs(srcWidth / srcHeight - 16 / 9) < 0.12
		) {
			items.push({
				id: 'blackbar-scan',
				severity: 'tip',
				titleKey: 'blackBarTitle',
				detailKey: 'blackBarDetail',
				learnMoreKey: 'blackBarLearn',
				actionLabelKey: 'scanBlackBars',
				applyPatch: { triggerCropDetect: true },
			});
		}
	}

	if (workflow === 'remux' && hints.hasVideo) {
		const reason = shouldKomorebiRemuxTranscode(remuxPreset.container, hints);
		if (reason) {
			items.push({
				id: 'remux-will-fallback',
				severity: 'warning',
				titleKey: 'remuxIncompatibleTitle',
				detailKey: 'remuxIncompatibleDetail',
				learnMoreKey: 'remuxIncompatibleLearn',
				params: {
					container: remuxPreset.container.toUpperCase(),
					streamType: reason === 'video' ? (hints.videoCodec || 'video').toUpperCase() : (hints.audioCodec || 'audio').toUpperCase(),
				},
				actionLabelKey: 'switchToMkvRemux',
				applyPatch: remuxPreset.container !== 'mkv' ? { remuxPatch: { container: 'mkv' } } : undefined,
			});
		}
	}

	return items;
}

/**
 * Parse FFmpeg cropdetect stderr output into a median consensus crop rectangle.
 */
export function parseCropDetectOutput(
	stderrText: string,
	sourceWidth?: number,
	sourceHeight?: number,
): KomorebiCropDetectResult {
	const matches = [...String(stderrText || '').matchAll(/\bcrop=(\d+):(\d+):(\d+):(\d+)\b/g)];
	if (!matches.length) {
		return { detected: false, sourceWidth, sourceHeight, samplesChecked: 0 };
	}

	const rects: KomorebiCropRect[] = matches
		.map((m) => ({
			width: Number(m[1]),
			height: Number(m[2]),
			x: Number(m[3]),
			y: Number(m[4]),
		}))
		.filter((r) => r.width >= 64 && r.height >= 64 && r.x >= 0 && r.y >= 0);

	if (!rects.length) {
		return { detected: false, sourceWidth, sourceHeight, samplesChecked: matches.length };
	}

	// Drop dark/fade-in outlier frames (< 25% area of brightest observed frame) to avoid over-cropping active picture
	const maxArea = Math.max(...rects.map((r) => r.width * r.height));
	const activeRects = rects.filter((r) => r.width * r.height >= maxArea * 0.25);
	const pool = activeRects.length ? activeRects : rects;

	// Use conservative bounding envelope (10th percentile top-left, 90th percentile bottom-right)
	// so bright scenes are never accidentally clipped while true letterbox/pillarbox bars are cleanly removed.
	const x1s = pool.map((r) => r.x).sort((a, b) => a - b);
	const y1s = pool.map((r) => r.y).sort((a, b) => a - b);
	const x2s = pool.map((r) => r.x + r.width).sort((a, b) => a - b);
	const y2s = pool.map((r) => r.y + r.height).sort((a, b) => a - b);
	const lowIdx = Math.floor((pool.length - 1) * 0.1);
	const highIdx = Math.min(pool.length - 1, Math.ceil((pool.length - 1) * 0.9));

	const rawX1 = x1s[lowIdx];
	const rawY1 = y1s[lowIdx];
	const rawX2 = x2s[highIdx];
	const rawY2 = y2s[highIdx];

	const safeSrcW = sourceWidth && sourceWidth > 0 ? sourceWidth : Math.max(rawX2, ...x2s);
	const safeSrcH = sourceHeight && sourceHeight > 0 ? sourceHeight : Math.max(rawY2, ...y2s);

	const x = Math.max(0, Math.min(safeSrcW - 16, Math.floor(rawX1 / 2) * 2));
	const y = Math.max(0, Math.min(safeSrcH - 16, Math.floor(rawY1 / 2) * 2));
	const clampedRight = Math.max(x + 16, Math.min(safeSrcW, Math.ceil(rawX2 / 2) * 2));
	const clampedBottom = Math.max(y + 16, Math.min(safeSrcH, Math.ceil(rawY2 / 2) * 2));
	const width = Math.max(16, Math.min(safeSrcW - x, Math.floor((clampedRight - x) / 2) * 2));
	const height = Math.max(16, Math.min(safeSrcH - y, Math.floor((clampedBottom - y) / 2) * 2));

	const origArea = Math.max(1, safeSrcW * safeSrcH);
	const cropArea = Math.max(1, width * height);
	const savedPercent = Math.max(0, Math.round((1 - cropArea / origArea) * 100));

	// Only claim black bars detected if at least 2% of frame area (or >= 16px in either axis) is cropped
	const significant = savedPercent >= 2 || (safeSrcW - width) >= 16 || (safeSrcH - height) >= 16;
	if (!significant || (width >= safeSrcW && height >= safeSrcH)) {
		return {
			detected: false,
			sourceWidth: safeSrcW,
			sourceHeight: safeSrcH,
			savedPercent: 0,
			samplesChecked: rects.length,
		};
	}

	return {
		detected: true,
		cropRect: { width, height, x, y },
		sourceWidth: safeSrcW,
		sourceHeight: safeSrcH,
		savedPercent,
		samplesChecked: rects.length,
	};
}
