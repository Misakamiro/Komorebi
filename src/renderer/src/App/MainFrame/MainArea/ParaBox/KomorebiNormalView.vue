<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import nodeBridge from '@renderer/bridges/nodeBridge';
import { formatSize } from '@common/utils';
import { TaskStatus, type InputInfo, type StreamInfo } from '@common/types';
import i11n from '@common/i11n/i11n';
import {
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
	getKomorebiMediaHints,
	getKomorebiEffectiveFrameRate,
	getKomorebiEffectiveGifFps,
	getKomorebiOutputDimensions,
	getKomorebiRecommendedFrameRate,
	getKomorebiResolutionOptions,
	defaultKomorebiAmvFrameRate,
	defaultKomorebiAmvResolution,
	defaultKomorebiAviFrameRate,
	defaultKomorebiAviResolution,
	getKomorebiAmvQualityProfile,
	komorebiAudioSceneCatalog,
	komorebiGifMaxFps,
	komorebiVideoSceneCatalog,
	isKomorebiAmvFrameRate,
	isKomorebiAudioFormatAvailable,
	isKomorebiRemuxContainerAvailable,
	isKomorebiVideoCodecAvailable,
	isKomorebiVideoContainerAvailable,
	komorebiAudioFormats,
	komorebiEncodeSpeeds,
	komorebiFrameRateOptions,
	komorebiHardwareEncoders,
	komorebiNcmFormats,
	komorebiRemuxContainers,
	komorebiVideoAspectRatios,
	komorebiVideoContainers,
	getKomorebiResolutionText,
	parseKomorebiResolution,
	type KomorebiAudioScene,
	type KomorebiFrameRate,
	type KomorebiVideoPreset,
	type KomorebiVideoResolution,
	type KomorebiVideoScene,
	normalizeKomorebiRemuxPreset,
	normalizeKomorebiVideoPreset,
} from '@common/komorebiPresets';
import {
	type KomorebiCorrectionItem,
	validateAndFixKomorebiAudioPreset,
	validateAndFixKomorebiRemuxPreset,
	validateAndFixKomorebiVideoPreset,
} from '@common/komorebiValidator';
import { estimateKomorebiVideoOutput } from '@common/komorebiEstimator';
import KomorebiProfileBar from './KomorebiProfileBar.vue';

const appStore = useAppStore();

const selectedTaskCount = computed(() => appStore.selectedTask.size);
const selectedNcmTaskCount = computed(() => [...appStore.selectedTask].filter((id) => appStore.currentServer?.data.tasks[id]?.kind === 'ncm').length);
const hasVideoExternalAudio = computed(() => appStore.komorebi.video.audioSource === 'external');
const hasRemuxExternalAudio = computed(() => appStore.komorebi.remux.audioSource === 'external');
const isGifVideoContainer = computed(() => appStore.komorebi.video.container === 'gif');
const isAmvVideoContainer = computed(() => appStore.komorebi.video.container === 'amv');
const lastAppliedVideoSpecialDefaults = ref<{
	container: 'amv' | 'avi' | null;
	resolution: KomorebiVideoResolution;
	frameRate: KomorebiFrameRate;
}>({
	container: appStore.komorebi.video.container === 'amv' ? 'amv' : appStore.komorebi.video.container === 'avi' ? 'avi' : null,
	resolution: appStore.komorebi.video.container === 'amv'
		? defaultKomorebiAmvResolution
		: appStore.komorebi.video.container === 'avi'
			? defaultKomorebiAviResolution
			: 'source',
	frameRate: appStore.komorebi.video.container === 'amv'
		? defaultKomorebiAmvFrameRate as KomorebiFrameRate
		: appStore.komorebi.video.container === 'avi'
			? defaultKomorebiAviFrameRate as KomorebiFrameRate
			: 'auto',
});
const lastAppliedRemuxAmvDefaults = ref<{
	active: boolean;
	resolution: KomorebiVideoResolution;
	frameRate: KomorebiFrameRate;
}>({
	active: appStore.komorebi.remux.container === 'amv',
	resolution: defaultKomorebiAmvResolution,
	frameRate: defaultKomorebiAmvFrameRate as KomorebiFrameRate,
});
const lastVideoContainer = ref(appStore.komorebi.video.container);
const lastRemuxContainer = ref(appStore.komorebi.remux.container);
const isVideoStream = (stream: StreamInfo) => `${stream.type || ''}`.toLowerCase() === 'video';
const isAudioStream = (stream: StreamInfo) => `${stream.type || ''}`.toLowerCase() === 'audio';
const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.komorebi;
});
const interactionPulseKey = ref(0);
const actualSourceBytes = ref<number>();
const actualOutputBytes = ref<number>();
const metadataRefreshPending = ref(false);

const selectedTaskId = computed(() => [...appStore.selectedTask][0]);
const firstSelectedTask = computed(() => {
	const id = selectedTaskId.value;
	if (id !== undefined) {
		return appStore.currentServer?.data.tasks[id];
	}
	return undefined;
});

const currentInputInfo = computed<InputInfo | undefined>(() => {
	const task = firstSelectedTask.value;
	return task?.before?.find((input) => input.streams?.some((stream) => isVideoStream(stream) || isAudioStream(stream)));
});
const videoInputInfo = computed<InputInfo | undefined>(() => {
	const task = firstSelectedTask.value;
	return task?.before?.find((input) => input.streams?.some(isVideoStream));
});
const firstTaskInputPath = computed(() => firstSelectedTask.value?.after?.input?.files?.find((file) => file.filePath && !file.filePath.startsWith('['))?.filePath);
const mediaHints = computed(() => getKomorebiMediaHints(currentInputInfo.value));
const hasKnownInput = computed(() => !!currentInputInfo.value?.streams?.length);
const selectionHint = computed(() => {
	if (!hasKnownInput.value) {
		return tr.value.hints.noInput;
	}
	if (mediaHints.value.hasVideo && mediaHints.value.hasAudio) {
		return tr.value.hints.hasVideoAudio;
	}
	if (mediaHints.value.hasVideo) {
		return tr.value.hints.hasVideo;
	}
	if (mediaHints.value.hasAudio) {
		return tr.value.hints.hasAudio;
	}
	return tr.value.hints.unknown;
});
const videoCodecOptions = [
	{ value: 'h264', label: 'H.264' },
	{ value: 'hevc', label: 'H.265/HEVC' },
	{ value: 'av1', label: 'AV1' },
	{ value: 'vp9', label: 'VP9' },
	{ value: 'mpeg4', label: 'MPEG-4' },
	{ value: 'gif', label: 'GIF' },
	{ value: 'amv', label: 'AMV' },
] as const;
const videoContainerOptions = computed(() => komorebiVideoContainers.map((item) => ({
	...item,
	disabled: !isKomorebiVideoContainerAvailable(item.value, appStore.komorebi.video.codec, hasKnownInput.value ? mediaHints.value : undefined),
})));
const videoCodecSelectOptions = computed(() => videoCodecOptions.map((item) => ({
	...item,
	disabled: !isKomorebiVideoCodecAvailable(item.value, appStore.komorebi.video.container, hasKnownInput.value ? mediaHints.value : undefined),
})));
const videoAspectRatioOptions = computed(() => komorebiVideoAspectRatios.map((item) => ({
	...item,
	label: item.value === 'source' ? tr.value.options.aspectSource : `${tr.value.options.aspectStandard} ${item.label}`,
})));
const videoSourceDimensions = computed(() => {
	const videoStream = videoInputInfo.value?.streams.find(isVideoStream) as StreamInfo | undefined;
	return parseKomorebiResolution(videoStream?.resolution);
});
const videoSourceResolutionText = computed(() => {
	const videoStream = videoInputInfo.value?.streams.find(isVideoStream) as StreamInfo | undefined;
	return getKomorebiResolutionText(videoStream?.resolution);
});
const videoSourceResolutionKnown = computed(() => !!videoSourceResolutionText.value);
const videoSourceResolutionPending = computed(() => metadataRefreshPending.value && !!firstTaskInputPath.value && !videoSourceResolutionKnown.value);
const currentVideoPreset = computed(() => normalizeKomorebiVideoPreset({ ...appStore.komorebi.video }));
const currentRemuxPreset = computed(() => normalizeKomorebiRemuxPreset({ ...appStore.komorebi.remux }));
const videoSourceFps = computed(() => {
	const videoStream = videoInputInfo.value?.streams.find(isVideoStream) as StreamInfo | undefined;
	return Number.isFinite(videoStream?.fps) && videoStream!.fps! > 0 ? videoStream!.fps : undefined;
});
const getVideoPresetKey = (preset?: Partial<KomorebiVideoPreset>) => {
	if (!preset) {
		return '';
	}
	return [
		preset.scene,
		preset.codec,
		preset.quality,
		preset.container,
		preset.audioSource,
		preset.aspectRatio || 'source',
		preset.resolution || 'source',
		preset.frameRate || preset.gifFps || 'auto',
		preset.encodeSpeed || 'balanced',
		preset.hardwareEncoder || 'auto',
	].join('|');
};
const currentVideoPresetKey = computed(() => getVideoPresetKey(currentVideoPreset.value));
const appliedVideoPresetKey = computed(() => {
	const preset = firstSelectedTask.value?.after?.extra?.komorebiPreset as Partial<KomorebiVideoPreset> | undefined;
	return firstSelectedTask.value?.after?.extra?.komorebiWorkflow === 'video-compress'
		? getVideoPresetKey(normalizeKomorebiVideoPreset(preset as any))
		: '';
});
const currentTaskCpuFallback = computed(() => !!firstSelectedTask.value?.after?.extra?.komorebiCpuFallbackTried);
const isResolutionAboveSource = (resolution: KomorebiVideoResolution, aspectRatio = 'source') => {
	if (resolution === 'source' || resolution === 'custom') {
		return false;
	}
	if (videoSourceResolutionPending.value) {
		return true;
	}
	if (!videoSourceResolutionKnown.value) {
		return false;
	}
	const source = videoSourceDimensions.value;
	const target = getKomorebiOutputDimensions(
		source.width,
		source.height,
		{ aspectRatio: aspectRatio as any, resolution, quality: 2 },
		'video',
	);
	return target.width > source.width + 1 || target.height > source.height + 1;
};
const buildResolutionOptions = (aspectRatio = 'source', includeCustom = true) => {
	const sourceLabel = videoSourceResolutionKnown.value
		? `${tr.value.options.resolutionSource} (${videoSourceResolutionText.value})`
		: tr.value.options.resolutionSource;
	return getKomorebiResolutionOptions(
		aspectRatio as any,
		videoSourceDimensions.value.width,
		videoSourceDimensions.value.height,
		sourceLabel,
		tr.value.advanced.customResolution,
	).filter((item) => includeCustom || item.value !== 'custom').map((item) => {
		const disabled = isResolutionAboveSource(item.value, aspectRatio);
		return {
			...item,
			label: disabled
				? `${item.label} (${videoSourceResolutionPending.value ? tr.value.options.resolutionReadingSource : tr.value.options.resolutionAboveSource(videoSourceResolutionText.value)})`
				: item.label,
			disabled,
		};
	});
};
const videoResolutionOptions = computed(() => buildResolutionOptions(currentVideoPreset.value.aspectRatio || 'source', true));
const remuxResolutionOptions = computed(() => buildResolutionOptions(currentRemuxPreset.value.aspectRatio || 'source', false));
const encodeSpeedOptions = computed(() => komorebiEncodeSpeeds.map((item) => ({
	...item,
	label: item.value === 'fast'
		? tr.value.options.encodeSpeedFast
		: item.value === 'low'
			? tr.value.options.encodeSpeedLow
			: tr.value.options.encodeSpeedBalanced,
})));
const availableHardwareEncoders = computed<string[]>(() => appStore.currentServer?.data.ffmpegInfo?.availableHardwareEncoders || []);
const isHardwareProbeReady = computed(() => (
	Array.isArray(appStore.currentServer?.data.ffmpegInfo?.availableHardwareEncoders)
	&& !appStore.currentServer?.data.ffmpegInfo?.scanning
));
const hardwareEncoderOptions = computed(() => {
	const codec = currentVideoPreset.value.codec;
	const supportsHwCodec = codec === 'h264' || codec === 'hevc' || codec === 'av1';
	const detected = new Set(availableHardwareEncoders.value);
	const probeReady = isHardwareProbeReady.value && supportsHwCodec;
	const vendorSuffix: Record<string, string> = {
		nvidia: 'nvenc',
		intel: 'qsv',
		amd: 'amf',
	};
	return komorebiHardwareEncoders.map((item) => {
		const baseLabel = item.value === 'auto'
			? tr.value.options.hardwareEncoderAuto
			: item.value === 'nvidia'
				? tr.value.options.hardwareEncoderNvidia
				: item.value === 'intel'
					? tr.value.options.hardwareEncoderIntel
					: item.value === 'amd'
						? tr.value.options.hardwareEncoderAmd
						: tr.value.options.hardwareEncoderCpu;
		if (!probeReady || item.value === 'auto' || item.value === 'cpu') {
			return { ...item, label: baseLabel, disabled: false };
		}
		const encName = `${codec}_${vendorSuffix[item.value]}`;
		const isAvailable = detected.has(encName);
		return {
			...item,
			label: `${baseLabel} (${isAvailable ? tr.value.options.hardwareEncoderDetected : tr.value.options.hardwareEncoderUnavailable})`,
			disabled: !isAvailable && appStore.komorebi.video.hardwareEncoder !== item.value,
		};
	});
});
const isHardwareEncoderSupported = computed(() => ['h264', 'hevc', 'av1'].includes(currentVideoPreset.value.codec));
const formatFpsValue = (fps?: number) => {
	if (!Number.isFinite(fps) || !fps) {
		return '';
	}
	const rounded = Math.round(fps * 1000) / 1000;
	return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
};
const sourceFpsLimit = (fps?: number) => Number.isFinite(fps) && fps! > 0 ? fps! : undefined;
const isFrameRateAboveSource = (fps: unknown, sourceFps?: number) => (
	typeof fps === 'number' &&
	sourceFpsLimit(sourceFps) !== undefined &&
	fps > sourceFpsLimit(sourceFps)! + 0.0001
);
const buildFrameRateOptions = (mode: 'video' | 'remux') => {
	const sourceFps = videoSourceFps.value;
	const sourceFpsText = formatFpsValue(sourceFps);
	const isAboveSource = (fps: unknown) => isFrameRateAboveSource(fps, sourceFps);
	const isAmvContainer = mode === 'video'
		? currentVideoPreset.value.container === 'amv'
		: currentRemuxPreset.value.container === 'amv';
	if (isAmvContainer) {
		const amvAutoFrameRate = mode === 'video'
			? getKomorebiAmvQualityProfile(currentVideoPreset.value.quality).frameRate
			: defaultKomorebiAmvFrameRate;
		return komorebiFrameRateOptions.map((item) => ({
			...item,
			label: item.value === 'auto'
				? `${tr.value.options.frameRateAuto} (${amvAutoFrameRate} FPS)`
				: typeof item.value === 'number' && !isKomorebiAmvFrameRate(item.value)
					? `${item.label} (${tr.value.options.frameRateLimited(amvAutoFrameRate)})`
					: item.label,
			disabled: typeof item.value === 'number' && !isKomorebiAmvFrameRate(item.value),
		}));
	}
	if (mode === 'video' && isGifVideoContainer.value) {
		const autoFps = getKomorebiRecommendedFrameRate(currentVideoPreset.value, videoSourceFps.value, 'video');
		return komorebiFrameRateOptions.map((item) => ({
			...item,
			label: item.value === 'auto'
				? autoFps ? `${tr.value.options.frameRateAuto} (${formatFpsValue(autoFps)} FPS)` : tr.value.options.frameRateAuto
				: typeof item.value === 'number' && item.value > komorebiGifMaxFps
					? `${item.label} (${tr.value.options.frameRateLimited(komorebiGifMaxFps)})`
				: isAboveSource(item.value)
					? `${item.label} (${tr.value.options.frameRateAboveSource(sourceFpsText)})`
				: getKomorebiEffectiveGifFps(currentVideoPreset.value.quality, item.value, videoSourceFps.value) + 0.001 < Number(item.value)
					? `${item.label} (${tr.value.options.frameRateLimited(getKomorebiEffectiveGifFps(currentVideoPreset.value.quality, item.value, videoSourceFps.value))})`
					: item.label,
			disabled: typeof item.value === 'number' && (item.value > komorebiGifMaxFps || isAboveSource(item.value)),
		}));
	}
	const sourceFpsLabel = sourceFps ? ` (${sourceFpsText} FPS)` : '';
	const autoFps = getKomorebiRecommendedFrameRate(
		mode === 'video' ? currentVideoPreset.value : currentRemuxPreset.value,
		videoSourceFps.value,
		mode,
	);
	return komorebiFrameRateOptions.map((item) => {
		const effectiveFps = getKomorebiEffectiveFrameRate(item.value, videoSourceFps.value);
		return {
			...item,
			label: item.value === 'auto'
				? mode === 'remux'
					? `${tr.value.options.frameRateSource}${sourceFpsLabel}`
					: autoFps ? `${tr.value.options.frameRateAuto} (${formatFpsValue(autoFps)} FPS)` : tr.value.options.frameRateAuto
				: isAboveSource(item.value)
					? `${item.label} (${tr.value.options.frameRateAboveSource(sourceFpsText)})`
				: effectiveFps && effectiveFps + 0.001 < Number(item.value)
					? `${item.label} (${tr.value.options.frameRateLimited(effectiveFps)})`
					: item.label,
			disabled: isAboveSource(item.value),
		};
	});
};
const videoFrameRateOptions = computed(() => buildFrameRateOptions('video'));
const remuxFrameRateOptions = computed(() => buildFrameRateOptions('remux'));
const audioFormatOptions = computed(() => komorebiAudioFormats.map((item) => ({
	...item,
	disabled: !isKomorebiAudioFormatAvailable(item.value, hasKnownInput.value ? mediaHints.value : undefined),
})));
const remuxContainerOptions = computed(() => komorebiRemuxContainers.map((item) => ({
	...item,
	disabled: !isKomorebiRemuxContainerAvailable(item.value, hasKnownInput.value ? mediaHints.value : undefined),
})));
const ncmFormatOptions = computed(() => komorebiNcmFormats.map((item) => ({
	...item,
	label: item.value === 'auto' ? tr.value.options.ncmAuto : item.label,
	disabled: false,
})));
const isLocalPath = (path?: string) => !!path && (
	/^[A-Za-z]:[\\/]/.test(path) ||
	path.startsWith('\\\\') ||
	path.startsWith('/')
);
const getLocalFileSize = async (path?: string) => {
	if (!isLocalPath(path)) {
		return undefined;
	}
	const stats = await nodeBridge.getLocalFileStats(path).catch(() => undefined);
	const size = stats?.size;
	return Number.isFinite(size) && size > 0 ? size : undefined;
};
const estimateSourceBytes = (input: InputInfo) => {
	const videoStream = input.streams.find(isVideoStream) as StreamInfo | undefined;
	const { width, height } = parseKomorebiResolution(videoStream?.resolution);
	const pixels = Math.max(1, width * height);
	const baseKbps = pixels >= 3840 * 2160 ? 8000 : pixels >= 1920 * 1080 ? 4000 : pixels >= 1280 * 720 ? 2000 : 1000;
	const sourceBitrate = input.bitrate || videoStream?.bitrate || baseKbps * 1.5;
	if (!Number.isFinite(input.duration) || input.duration <= 0 || !Number.isFinite(sourceBitrate) || sourceBitrate <= 0) {
		return undefined;
	}
	return sourceBitrate * input.duration * 1000 / 8;
};
const formatPercent = (value: number) => {
	if (!Number.isFinite(value)) {
		return '0';
	}
	const rounded = Math.round(value * 10) / 10;
	return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
};
const getRatioText = (sourceSize: number, outputSize: number, actual = false) => {
	if (!Number.isFinite(sourceSize) || sourceSize <= 0 || !Number.isFinite(outputSize) || outputSize < 0) {
		return tr.value.estimate.unknown;
	}
	const deltaRate = (1 - outputSize / sourceSize) * 100;
	if (deltaRate > 0.5) {
		return actual
			? tr.value.estimate.actualShrink(formatPercent(deltaRate))
			: tr.value.estimate.shrink(formatPercent(deltaRate));
	}
	if (deltaRate < -0.5) {
		return actual
			? tr.value.estimate.actualGrow(formatPercent(Math.abs(deltaRate)))
			: tr.value.estimate.grow(formatPercent(Math.abs(deltaRate)));
	}
	return actual ? tr.value.estimate.actualFlat : tr.value.estimate.flat;
};
const estimateVideoDisplay = computed(() => {
	const input = videoInputInfo.value;
	const videoPreset = currentVideoPreset.value;
	currentVideoPresetKey.value;
	const sourceBytes = input ? input.size || actualSourceBytes.value || estimateSourceBytes(input) : undefined;
	const canUseActualResult = firstSelectedTask.value?.status === TaskStatus.finished
		&& appliedVideoPresetKey.value
		&& appliedVideoPresetKey.value === currentVideoPresetKey.value
		&& actualOutputBytes.value
		&& sourceBytes;
	if (canUseActualResult) {
		return {
			text: tr.value.estimate.actualSummary(
				formatSize(actualOutputBytes.value, appStore.frontendSettings.useIEC),
				formatSize(sourceBytes, appStore.frontendSettings.useIEC),
				getRatioText(sourceBytes, actualOutputBytes.value, true),
			),
			isLargeGrowth: actualOutputBytes.value! / sourceBytes! >= 1.5,
		};
	}
	if (!input?.duration) {
		return { text: tr.value.estimate.waiting, isLargeGrowth: false };
	}
	if (!Number.isFinite(sourceBytes) || !sourceBytes || sourceBytes <= 0) {
		return { text: tr.value.estimate.unknown, isLargeGrowth: false };
	}
	const videoStream = input.streams.find(isVideoStream) as StreamInfo | undefined;
	const audioStream = input.streams.find(isAudioStream) as StreamInfo | undefined;
	const { width, height } = parseKomorebiResolution(videoStream?.resolution);
	const result = estimateKomorebiVideoOutput({
		durationSec: input.duration,
		sourceBytes,
		sourceWidth: width,
		sourceHeight: height,
		sourceFps: videoStream?.fps,
		sourceVideoCodec: videoStream?.codec,
		sourceVideoBitrateKbps: videoStream?.bitrate,
		sourceAudioBitrateKbps: audioStream?.bitrate,
		hasAudio: Boolean(audioStream),
		preset: videoPreset,
		availableHardwareEncoders: availableHardwareEncoders.value,
		forceCpu: currentTaskCpuFallback.value,
	});
	if (!result || !Number.isFinite(result.estimatedBytes) || result.estimatedBytes < 0) {
		return { text: tr.value.estimate.unknown, isLargeGrowth: false };
	}
	return {
		text: tr.value.estimate.summary(
			formatSize(result.estimatedBytes, appStore.frontendSettings.useIEC),
			formatSize(sourceBytes, appStore.frontendSettings.useIEC),
			getRatioText(sourceBytes, result.estimatedBytes),
		),
		isLargeGrowth: result.isLargeGrowth,
	};
});
const estimateVideoSize = computed(() => estimateVideoDisplay.value.text);

const chooseExternalAudio = async (target: 'video' | 'remux') => {
	const [file] = (await nodeBridge.showOpenDialog({
		properties: ['openFile'],
		filters: [{ name: 'Audio', extensions: ['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'wma', 'ac3', 'mp2'] }],
	})) || [];
	if (file) {
		if (target === 'video') appStore.komorebi.video.externalAudio = file;
		if (target === 'remux') appStore.komorebi.remux.externalAudio = file;
	}
};

const chooseOutputDir = async (target: 'video' | 'audio' | 'remux' | 'ncm') => {
	const [dir] = (await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })) || [];
	if (!dir) {
		return;
	}
	if (target === 'video') appStore.komorebi.video.outputDir = dir;
	if (target === 'audio') appStore.komorebi.audio.outputDir = dir;
	if (target === 'remux') appStore.komorebi.remux.outputDir = dir;
	if (target === 'ncm') appStore.komorebi.ncm.outputDir = dir;
};

const pickFirstEnabled = <T extends { value: string | number; disabled?: boolean }>(items: T[], current: string | number) => {
	if (items.some((item) => item.value === current && !item.disabled)) {
		return current;
	}
	return items.find((item) => !item.disabled)?.value || current;
};
const pickClosestFrameRate = (items: Array<{ value: KomorebiFrameRate; disabled?: boolean }>, current: KomorebiFrameRate | string | number | undefined) => {
	const normalizedCurrent = typeof current === 'string' && current !== 'auto' ? Number(current) as KomorebiFrameRate : current;
	if (items.some((item) => item.value === normalizedCurrent && !item.disabled)) {
		return normalizedCurrent || 'auto';
	}
	return 'auto';
};
const pulseInteraction = () => {
	interactionPulseKey.value++;
};
const replayInteractionPulse = async () => {
	pulseInteraction();
	await nextTick();
};
const chooseOutputDirWithPulse = async (target: 'video' | 'audio' | 'remux' | 'ncm') => {
	pulseInteraction();
	await chooseOutputDir(target);
};
const chooseExternalAudioWithPulse = async (target: 'video' | 'remux') => {
	pulseInteraction();
	await chooseExternalAudio(target);
};

const metadataRefreshKeys = new Set<string>();
let metadataRefreshSerial = 0;
watch(
	() => ({
		id: selectedTaskId.value,
		path: firstTaskInputPath.value,
		serverId: appStore.currentServer?.data.id,
	}),
	async ({ id, path, serverId }) => {
		if (id === undefined || !path || !serverId) {
			metadataRefreshPending.value = false;
			return;
		}
		const server = appStore.currentServer;
		if (!server?.entity?.refreshTaskMetadata) {
			metadataRefreshPending.value = false;
			return;
		}
		const key = `${serverId}:${id}:${path}`;
		if (metadataRefreshKeys.has(key)) {
			metadataRefreshPending.value = false;
			return;
		}
		metadataRefreshKeys.add(key);
		const serial = ++metadataRefreshSerial;
		metadataRefreshPending.value = true;
		const before = await server.entity.refreshTaskMetadata(id).catch(() => undefined);
		if (serial === metadataRefreshSerial && appStore.currentServer?.data.id === serverId && selectedTaskId.value === id) {
			metadataRefreshPending.value = false;
		}
		const hasMediaInfo = before?.some((input) => input.streams?.length);
		if (!hasMediaInfo) {
			metadataRefreshKeys.delete(key);
			return;
		}
		const task = appStore.currentServer?.data.tasks[id];
		if (serial === metadataRefreshSerial && appStore.currentServer?.data.id === serverId && task) {
			task.before = before;
		}
	},
	{ immediate: true },
);
watch(videoContainerOptions, (items) => {
	appStore.komorebi.video.container = pickFirstEnabled(items, appStore.komorebi.video.container) as any;
}, { immediate: true });
watch(() => [appStore.komorebi.video.container, appStore.komorebi.video.quality] as const, () => {
	const previousVideoContainer = lastVideoContainer.value;
	const normalized = normalizeKomorebiVideoPreset(appStore.komorebi.video);
	const currentFrameRate = appStore.komorebi.video.frameRate || appStore.komorebi.video.gifFps || 'auto';
	if (normalized.container === 'amv') {
		const amvProfile = getKomorebiAmvQualityProfile(normalized.quality);
		const switchingToAmv = previousVideoContainer !== 'amv';
		if (
			switchingToAmv ||
			(lastAppliedVideoSpecialDefaults.value.container === 'amv' && appStore.komorebi.video.resolution === lastAppliedVideoSpecialDefaults.value.resolution)
		) {
			normalized.resolution = amvProfile.resolution;
		}
		if (
			switchingToAmv ||
			currentFrameRate === 'auto' ||
			(lastAppliedVideoSpecialDefaults.value.container === 'amv' && currentFrameRate === lastAppliedVideoSpecialDefaults.value.frameRate)
		) {
			normalized.frameRate = amvProfile.frameRate;
			normalized.gifFps = amvProfile.frameRate;
		}
		lastAppliedVideoSpecialDefaults.value = {
			container: 'amv',
			resolution: amvProfile.resolution,
			frameRate: amvProfile.frameRate,
		};
	} else if (normalized.container === 'avi') {
		if (previousVideoContainer !== 'avi') {
			normalized.resolution = defaultKomorebiAviResolution;
			normalized.frameRate = defaultKomorebiAviFrameRate;
			normalized.gifFps = defaultKomorebiAviFrameRate;
			lastAppliedVideoSpecialDefaults.value = {
				container: 'avi',
				resolution: defaultKomorebiAviResolution,
				frameRate: defaultKomorebiAviFrameRate as KomorebiFrameRate,
			};
		}
	} else if (
		(previousVideoContainer === 'amv' || previousVideoContainer === 'avi')
		&& lastAppliedVideoSpecialDefaults.value.container === previousVideoContainer
	) {
		if (appStore.komorebi.video.resolution === lastAppliedVideoSpecialDefaults.value.resolution) {
			normalized.resolution = 'source';
		}
		if (currentFrameRate === lastAppliedVideoSpecialDefaults.value.frameRate) {
			normalized.frameRate = 'auto';
			normalized.gifFps = 'auto';
		}
		lastAppliedVideoSpecialDefaults.value = {
			container: null,
			resolution: 'source',
			frameRate: 'auto',
		};
	}
	appStore.komorebi.video.codec = normalized.codec;
	appStore.komorebi.video.audioSource = normalized.audioSource;
	appStore.komorebi.video.frameRate = normalized.frameRate;
	appStore.komorebi.video.gifFps = normalized.gifFps;
	appStore.komorebi.video.resolution = normalized.resolution;
	lastVideoContainer.value = normalized.container;
}, { immediate: true });
watch(videoCodecSelectOptions, (items) => {
	appStore.komorebi.video.codec = pickFirstEnabled(items, appStore.komorebi.video.codec) as any;
}, { immediate: true });
watch(videoFrameRateOptions, (items) => {
	const nextFrameRate = pickClosestFrameRate(items, appStore.komorebi.video.frameRate || appStore.komorebi.video.gifFps);
	appStore.komorebi.video.frameRate = nextFrameRate;
	appStore.komorebi.video.gifFps = nextFrameRate;
}, { immediate: true });
watch(remuxFrameRateOptions, (items) => {
	appStore.komorebi.remux.frameRate = pickClosestFrameRate(items, appStore.komorebi.remux.frameRate);
}, { immediate: true });
watch(videoResolutionOptions, (items) => {
	if (videoSourceResolutionPending.value) {
		return;
	}
	appStore.komorebi.video.resolution = pickFirstEnabled(items, appStore.komorebi.video.resolution || 'source') as KomorebiVideoResolution;
}, { immediate: true });
watch(remuxResolutionOptions, (items) => {
	if (videoSourceResolutionPending.value) {
		return;
	}
	appStore.komorebi.remux.resolution = pickFirstEnabled(items, appStore.komorebi.remux.resolution || 'source') as KomorebiVideoResolution;
}, { immediate: true });
watch(encodeSpeedOptions, (items) => {
	appStore.komorebi.video.encodeSpeed = pickFirstEnabled(items, appStore.komorebi.video.encodeSpeed || 'balanced') as any;
	appStore.komorebi.remux.encodeSpeed = pickFirstEnabled(items, appStore.komorebi.remux.encodeSpeed || 'balanced') as any;
}, { immediate: true });
watch(audioFormatOptions, (items) => {
	appStore.komorebi.audio.format = pickFirstEnabled(items, appStore.komorebi.audio.format) as any;
}, { immediate: true });
watch(remuxContainerOptions, (items) => {
	appStore.komorebi.remux.container = pickFirstEnabled(items, appStore.komorebi.remux.container) as any;
}, { immediate: true });
watch(() => appStore.komorebi.remux.container, () => {
	const previousRemuxContainer = lastRemuxContainer.value;
	const normalized = normalizeKomorebiRemuxPreset(appStore.komorebi.remux);
	if (normalized.container === 'amv' && previousRemuxContainer !== 'amv') {
		normalized.resolution = defaultKomorebiAmvResolution;
		normalized.frameRate = defaultKomorebiAmvFrameRate as KomorebiFrameRate;
		lastAppliedRemuxAmvDefaults.value = {
			active: true,
			resolution: defaultKomorebiAmvResolution,
			frameRate: defaultKomorebiAmvFrameRate as KomorebiFrameRate,
		};
	} else if (previousRemuxContainer === 'amv' && normalized.container !== 'amv' && lastAppliedRemuxAmvDefaults.value.active) {
		if (appStore.komorebi.remux.resolution === lastAppliedRemuxAmvDefaults.value.resolution) {
			normalized.resolution = 'source';
		}
		if (appStore.komorebi.remux.frameRate === lastAppliedRemuxAmvDefaults.value.frameRate) {
			normalized.frameRate = 'auto';
		}
		lastAppliedRemuxAmvDefaults.value = {
			active: false,
			resolution: 'source',
			frameRate: 'auto',
		};
	}
	appStore.komorebi.remux.frameRate = normalized.frameRate;
	appStore.komorebi.remux.resolution = normalized.resolution;
	lastRemuxContainer.value = normalized.container;
}, { immediate: true });
watch(ncmFormatOptions, (items) => {
	appStore.komorebi.ncm.targetFormat = pickFirstEnabled(items, appStore.komorebi.ncm.targetFormat) as any;
}, { immediate: true });
watch(() => [videoInputInfo.value?.path, videoInputInfo.value?.size, firstTaskInputPath.value] as const, async ([metadataPath, metadataSize, taskInputPath]) => {
	actualSourceBytes.value = undefined;
	if (Number.isFinite(metadataSize) && metadataSize > 0) {
		actualSourceBytes.value = metadataSize;
		return;
	}
	const path = metadataPath || taskInputPath;
	const size = await getLocalFileSize(path);
	if (videoInputInfo.value?.path === metadataPath && firstTaskInputPath.value === taskInputPath) {
		actualSourceBytes.value = size;
	}
}, { immediate: true });
watch(
	() => {
		const task = firstSelectedTask.value;
		return {
			status: task?.status,
			outputFiles: task?.outputFiles?.join('|') || '',
			serverIp: appStore.currentServer?.entity.ip,
		};
	},
	async ({ status, outputFiles, serverIp }) => {
		actualOutputBytes.value = undefined;
		if (status !== TaskStatus.finished || serverIp !== 'localhost' || !outputFiles) {
			return;
		}
		const files = outputFiles.split('|').filter(Boolean);
		const sizes = await Promise.all(files.map((file) => getLocalFileSize(file)));
		const total = sizes.reduce((sum, size) => sum + (size || 0), 0);
		const task = firstSelectedTask.value;
		if (
			task?.status === TaskStatus.finished &&
			task.outputFiles?.join('|') === outputFiles &&
			appStore.currentServer?.entity.ip === serverIp
		) {
			actualOutputBytes.value = total > 0 ? total : undefined;
		}
	},
	{ immediate: true },
);

// 进阶自定义展开状态与自动纠错反馈
const showAdvancedVideo = ref(false);
const showAdvancedAudio = ref(false);
const showAdvancedRemux = ref(false);
const activeCorrections = ref<KomorebiCorrectionItem[]>([]);
let applyingAutoFix = false;

const currentVideoSceneHint = computed(() => {
	const scene = appStore.komorebi.video.scene || 'general';
	return (tr.value.sceneHints as Record<string, string>)[scene] || tr.value.sceneHints.general;
});

const handleVideoSceneChange = (event: Event) => {
	const nextScene = (event.target as HTMLSelectElement).value as KomorebiVideoScene;
	replayInteractionPulse();
	if (!appStore.activeKomorebiProfileId['video-compress']) {
		appStore.applyKomorebiVideoSceneDefaults(nextScene);
	} else {
		appStore.komorebi.video.scene = nextScene;
	}
};

const handleAudioSceneChange = (event: Event) => {
	const nextScene = (event.target as HTMLSelectElement).value as KomorebiAudioScene;
	replayInteractionPulse();
	appStore.applyKomorebiAudioSceneDefaults(nextScene);
};

const videoAdvancedModifiedCount = computed(() => {
	const v = appStore.komorebi.video;
	let count = 0;
	if (v.rateControlMode && v.rateControlMode !== 'auto') count++;
	if (v.pixelFormat && v.pixelFormat !== 'auto') count++;
	if (v.scaleMode && v.scaleMode !== 'pad') count++;
	if (v.resolution === 'custom') count++;
	if (v.hdrToSdr) count++;
	if (v.deinterlace) count++;
	if (v.keyintMode && v.keyintMode !== 'auto') count++;
	if (v.audioCodec && v.audioCodec !== 'auto') count++;
	if (v.audioBitrateKbps) count++;
	if (v.audioChannels && v.audioChannels !== 'source') count++;
	if (v.audioSampleRate && v.audioSampleRate !== 'source') count++;
	if (v.audioLoudnorm) count++;
	if (v.subtitleMode && v.subtitleMode !== 'auto') count++;
	if (v.keepMetadata === false) count++;
	if (v.faststart === false) count++;
	if (v.trimStart?.trim() || v.trimEnd?.trim()) count++;
	if (v.extraFfmpegArgs?.trim()) count++;
	return count;
});

const audioAdvancedModifiedCount = computed(() => {
	const a = appStore.komorebi.audio;
	let count = 0;
	if (a.customBitrateKbps) count++;
	if (a.sampleRate && a.sampleRate !== 'source') count++;
	if (a.channels && a.channels !== 'source') count++;
	if (a.loudnorm) count++;
	if (a.volumeDb && Math.abs(a.volumeDb) >= 0.1) count++;
	if (a.keepMetadata === false) count++;
	if (a.trimStart?.trim() || a.trimEnd?.trim()) count++;
	if (a.extraFfmpegArgs?.trim()) count++;
	return count;
});

const remuxAdvancedModifiedCount = computed(() => {
	const r = appStore.komorebi.remux;
	let count = 0;
	if (r.subtitleMode && r.subtitleMode !== 'auto') count++;
	if (r.keepMetadata === false) count++;
	if (r.faststart === false) count++;
	if (r.trimStart?.trim() || r.trimEnd?.trim()) count++;
	return count;
});

const resetVideoAdvanced = () => {
	Object.assign(appStore.komorebi.video, {
		rateControlMode: defaultKomorebiVideoPreset.rateControlMode,
		customCrf: undefined,
		targetVideoBitrateKbps: undefined,
		pixelFormat: defaultKomorebiVideoPreset.pixelFormat,
		scaleMode: defaultKomorebiVideoPreset.scaleMode,
		customWidth: undefined,
		customHeight: undefined,
		hdrToSdr: false,
		deinterlace: false,
		keyintMode: defaultKomorebiVideoPreset.keyintMode,
		audioCodec: defaultKomorebiVideoPreset.audioCodec,
		audioBitrateKbps: undefined,
		audioChannels: defaultKomorebiVideoPreset.audioChannels,
		audioSampleRate: defaultKomorebiVideoPreset.audioSampleRate,
		audioLoudnorm: false,
		subtitleMode: defaultKomorebiVideoPreset.subtitleMode,
		keepMetadata: true,
		faststart: true,
		trimStart: '',
		trimEnd: '',
		extraFfmpegArgs: '',
	});
	if (appStore.komorebi.video.resolution === 'custom') {
		appStore.komorebi.video.resolution = 'source';
	}
	activeCorrections.value = [];
};

const resetAudioAdvanced = () => {
	Object.assign(appStore.komorebi.audio, {
		customBitrateKbps: undefined,
		sampleRate: 'source',
		channels: 'source',
		loudnorm: false,
		volumeDb: 0,
		keepMetadata: true,
		trimStart: '',
		trimEnd: '',
		extraFfmpegArgs: '',
	});
	activeCorrections.value = [];
};

const resetRemuxAdvanced = () => {
	Object.assign(appStore.komorebi.remux, {
		subtitleMode: 'auto',
		keepMetadata: true,
		faststart: true,
		trimStart: '',
		trimEnd: '',
	});
	activeCorrections.value = [];
};

const formatCorrectionText = (item: KomorebiCorrectionItem): string => {
	const fn = (tr.value.corrections as Record<string, any>)[item.messageKey];
	if (typeof fn === 'function') {
		return fn(item.params || {});
	}
	return `${item.field}: ${item.from || ''} → ${item.to || ''}`;
};

const runAutoCorrectionForCurrentWorkflow = () => {
	if (applyingAutoFix) return;
	const wf = appStore.komorebi.workflow;
	const sourceDurationSec = currentInputInfo.value?.duration;
	const ctx = {
		mediaHints: hasKnownInput.value ? mediaHints.value : undefined,
		availableEncoders: availableHardwareEncoders.value,
		sourceDurationSec: Number.isFinite(sourceDurationSec) && sourceDurationSec! > 0 ? sourceDurationSec : undefined,
	};
	if (wf === 'video-compress') {
		const res = validateAndFixKomorebiVideoPreset(appStore.komorebi.video, ctx);
		if (res.corrections.length > 0) {
			applyingAutoFix = true;
			Object.assign(appStore.komorebi.video, res.preset);
			activeCorrections.value = res.corrections;
			nextTick(() => { applyingAutoFix = false; });
		}
	} else if (wf === 'audio-convert') {
		const res = validateAndFixKomorebiAudioPreset(appStore.komorebi.audio, ctx);
		if (res.corrections.length > 0) {
			applyingAutoFix = true;
			Object.assign(appStore.komorebi.audio, res.preset);
			activeCorrections.value = res.corrections;
			nextTick(() => { applyingAutoFix = false; });
		}
	} else if (wf === 'remux') {
		const res = validateAndFixKomorebiRemuxPreset(appStore.komorebi.remux, ctx);
		if (res.corrections.length > 0) {
			applyingAutoFix = true;
			Object.assign(appStore.komorebi.remux, res.preset);
			activeCorrections.value = res.corrections;
			nextTick(() => { applyingAutoFix = false; });
		}
	}
};

watch(
	() => [
		appStore.komorebi.workflow,
		appStore.komorebi.video.container,
		appStore.komorebi.video.codec,
		appStore.komorebi.video.hardwareEncoder,
		appStore.komorebi.video.rateControlMode,
		appStore.komorebi.video.pixelFormat,
		appStore.komorebi.video.audioSource,
		appStore.komorebi.video.audioCodec,
		appStore.komorebi.video.audioChannels,
		appStore.komorebi.video.audioSampleRate,
		appStore.komorebi.video.audioLoudnorm,
		appStore.komorebi.video.subtitleMode,
		appStore.komorebi.audio.format,
		appStore.komorebi.audio.sampleRate,
		appStore.komorebi.audio.channels,
		appStore.komorebi.remux.container,
		appStore.komorebi.remux.subtitleMode,
	],
	() => {
		runAutoCorrectionForCurrentWorkflow();
	},
);
watch(() => appStore.komorebi.workflow, () => {
	activeCorrections.value = [];
});
</script>

<template>
	<div class="komorebi-normal">
		<KomorebiProfileBar />
		<Transition name="hintPulse" mode="out-in">
			<div class="compat-hint" :key="`${appStore.frontendSettings.language}-${selectionHint}`">{{ selectionHint }}</div>
		</Transition>
		<div v-if="activeCorrections.length" class="correction-banner">
			<div class="correction-head">
				<span>{{ tr.corrections.title(activeCorrections.length) }}</span>
				<button class="correction-close" @click="activeCorrections = []">×</button>
			</div>
			<ul>
				<li v-for="item in activeCorrections" :key="`${item.code}-${item.field}`">{{ formatCorrectionText(item) }}</li>
			</ul>
		</div>
		<section v-if="appStore.komorebi.workflow === 'video-compress'" class="panel">
			<Transition name="estimatePulse" mode="out-in">
				<div class="estimate summary" :class="{ warning: estimateVideoDisplay.isLargeGrowth }" :key="`${estimateVideoSize}-${interactionPulseKey}`">{{ estimateVideoSize }}</div>
			</Transition>
			<div v-if="estimateVideoDisplay.isLargeGrowth" class="estimate-warning">{{ tr.notes.sizeGrowWarning }}</div>
			<div class="scene-hint">{{ currentVideoSceneHint }}</div>
			<div class="grid">
				<label>
					<span>{{ tr.fields.scene }}</span>
					<select :value="appStore.komorebi.video.scene" @change="handleVideoSceneChange">
						<option v-for="item in komorebiVideoSceneCatalog" :key="item.value" :value="item.value">
							{{ (tr.scenes as Record<string, string>)[item.value] || item.value }}
						</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.encoder }}</span>
					<select v-model="appStore.komorebi.video.codec" :disabled="isGifVideoContainer" @change="replayInteractionPulse">
						<option v-for="item in videoCodecSelectOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label :class="{ disabled: !isHardwareEncoderSupported }">
					<span>{{ tr.fields.hardwareEncoder }}</span>
					<select v-model="appStore.komorebi.video.hardwareEncoder" :disabled="!isHardwareEncoderSupported" @change="replayInteractionPulse">
						<option v-for="item in hardwareEncoderOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
					<span v-if="currentTaskCpuFallback" class="cpu-fallback-note">{{ tr.notes.cpuFallback }}</span>
				</label>
				<label>
					<span>{{ tr.fields.quality }}</span>
					<select v-model.number="appStore.komorebi.video.quality" @change="replayInteractionPulse">
						<option :value="1">{{ tr.options.qualityHigh }}</option>
						<option :value="2">{{ tr.options.qualityBalanced }}</option>
						<option :value="3">{{ tr.options.qualitySmall }}</option>
						<option :value="4">{{ tr.options.qualityTiny }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.container }}</span>
					<select v-model="appStore.komorebi.video.container" @change="replayInteractionPulse">
						<option v-for="item in videoContainerOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.encodeSpeed }}</span>
					<select v-model="appStore.komorebi.video.encodeSpeed" @change="replayInteractionPulse">
						<option v-for="item in encodeSpeedOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.frameRate }}</span>
					<select v-model="appStore.komorebi.video.frameRate" @change="() => { appStore.komorebi.video.gifFps = appStore.komorebi.video.frameRate; replayInteractionPulse(); }">
						<option v-for="item in videoFrameRateOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.aspectRatio }}</span>
					<select v-model="appStore.komorebi.video.aspectRatio" @change="replayInteractionPulse">
						<option v-for="item in videoAspectRatioOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.resolution }}</span>
					<select v-model="appStore.komorebi.video.resolution" @change="replayInteractionPulse">
						<option v-for="item in videoResolutionOptions" :key="`${item.value}-${item.label}`" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer }">
					<span>{{ tr.fields.audioTrack }}</span>
					<select v-model="appStore.komorebi.video.audioSource" :disabled="isGifVideoContainer" @change="replayInteractionPulse">
						<option value="source">{{ tr.options.keepSourceAudio }}</option>
						<option value="none" :disabled="isAmvVideoContainer">{{ tr.options.muteVideo }}</option>
						<option value="external">{{ tr.options.useExternalAudio }}</option>
					</select>
				</label>
				<label :class="{ disabled: !hasVideoExternalAudio }">
					<span>{{ tr.fields.externalAudio }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.video.externalAudio" :disabled="!hasVideoExternalAudio" :placeholder="tr.placeholders.externalAudio" @input="pulseInteraction" />
						<button :disabled="!hasVideoExternalAudio" @click="chooseExternalAudioWithPulse('video')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.video.outputDir" :placeholder="tr.placeholders.outputToSourceDir" @input="pulseInteraction" />
						<button @click="chooseOutputDirWithPulse('video')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputName }}</span>
					<input v-model="appStore.komorebi.video.outputNameTemplate" :placeholder="tr.placeholders.videoOutputName" @input="pulseInteraction" />
				</label>
			</div>

			<div class="advanced-bar">
				<button class="advanced-toggle" @click="showAdvancedVideo = !showAdvancedVideo">
					<span>{{ showAdvancedVideo ? tr.advanced.toggleHide : tr.advanced.toggleShow }}</span>
					<span v-if="videoAdvancedModifiedCount > 0" class="advanced-badge">{{ tr.advanced.modifiedCount(videoAdvancedModifiedCount) }}</span>
				</button>
				<button v-if="videoAdvancedModifiedCount > 0" class="advanced-reset" @click="resetVideoAdvanced">{{ tr.advanced.reset }}</button>
			</div>

			<div v-if="showAdvancedVideo" class="advanced-panel grid">
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.rateControl }}</span>
					<select v-model="appStore.komorebi.video.rateControlMode" :disabled="isGifVideoContainer || isAmvVideoContainer" @change="runAutoCorrectionForCurrentWorkflow">
						<option value="auto">{{ tr.advanced.rateControlAuto }}</option>
						<option value="crf" :disabled="appStore.komorebi.video.codec === 'mpeg4'">{{ tr.advanced.rateControlCrf }}</option>
						<option value="vbr">{{ tr.advanced.rateControlVbr }}</option>
					</select>
				</label>
				<label v-if="appStore.komorebi.video.rateControlMode === 'crf'" :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.customCrf }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.customCrf" min="0" max="63" placeholder="23" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label v-if="appStore.komorebi.video.rateControlMode === 'vbr'" :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.targetBitrate }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.targetVideoBitrateKbps" min="100" max="150000" step="100" placeholder="4000" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.pixelFormat }}</span>
					<select v-model="appStore.komorebi.video.pixelFormat" :disabled="isGifVideoContainer || isAmvVideoContainer">
						<option value="auto">{{ tr.advanced.pixelFormatAuto }}</option>
						<option value="8bit">{{ tr.advanced.pixelFormat8bit }}</option>
						<option value="10bit">{{ tr.advanced.pixelFormat10bit }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.scaleMode }}</span>
					<select v-model="appStore.komorebi.video.scaleMode">
						<option value="pad">{{ tr.advanced.scaleModePad }}</option>
						<option value="crop">{{ tr.advanced.scaleModeCrop }}</option>
						<option value="stretch">{{ tr.advanced.scaleModeStretch }}</option>
					</select>
				</label>
				<label v-if="appStore.komorebi.video.resolution === 'custom'">
					<span>{{ tr.advanced.customWidth }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.customWidth" min="16" max="7680" step="2" placeholder="1920" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label v-if="appStore.komorebi.video.resolution === 'custom'">
					<span>{{ tr.advanced.customHeight }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.customHeight" min="16" max="4320" step="2" placeholder="1080" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.keyintMode }}</span>
					<select v-model="appStore.komorebi.video.keyintMode" :disabled="isGifVideoContainer || isAmvVideoContainer">
						<option value="auto">{{ tr.advanced.keyintAuto }}</option>
						<option value="short">{{ tr.advanced.keyintShort }}</option>
						<option value="standard">{{ tr.advanced.keyintStandard }}</option>
						<option value="long">{{ tr.advanced.keyintLong }}</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' }">
					<span>{{ tr.advanced.audioCodec }}</span>
					<select v-model="appStore.komorebi.video.audioCodec" :disabled="isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none'">
						<option value="auto">{{ tr.advanced.audioCodecAuto }}</option>
						<option value="copy">{{ tr.advanced.audioCodecCopy }}</option>
						<option value="aac">AAC</option>
						<option value="opus">Opus</option>
						<option value="mp3">MP3</option>
						<option value="flac">FLAC</option>
						<option value="ac3">AC3</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' || appStore.komorebi.video.audioCodec === 'copy' || appStore.komorebi.video.audioCodec === 'flac' }">
					<span>{{ tr.advanced.audioBitrate }}</span>
					<select v-model="appStore.komorebi.video.audioBitrateKbps" :disabled="isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' || appStore.komorebi.video.audioCodec === 'copy' || appStore.komorebi.video.audioCodec === 'flac'" @change="runAutoCorrectionForCurrentWorkflow">
						<option :value="undefined">{{ tr.advanced.audioBitrateAuto }}</option>
						<option :value="64">64 kbps</option>
						<option :value="96">96 kbps</option>
						<option :value="128">128 kbps</option>
						<option :value="192">192 kbps</option>
						<option :value="256">256 kbps</option>
						<option :value="320">320 kbps</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' }">
					<span>{{ tr.advanced.audioChannels }}</span>
					<select v-model="appStore.komorebi.video.audioChannels" :disabled="isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none'">
						<option value="source">{{ tr.advanced.audioChannelsSource }}</option>
						<option :value="1">{{ tr.advanced.audioChannelsMono }}</option>
						<option :value="2">{{ tr.advanced.audioChannelsStereo }}</option>
						<option :value="6">{{ tr.advanced.audioChannels51 }}</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' }">
					<span>{{ tr.advanced.audioSampleRate }}</span>
					<select v-model="appStore.komorebi.video.audioSampleRate" :disabled="isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none'">
						<option value="source">{{ tr.advanced.audioSampleRateSource }}</option>
						<option :value="22050">22050 Hz</option>
						<option :value="44100">44100 Hz</option>
						<option :value="48000">48000 Hz</option>
					</select>
				</label>
				<label :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<span>{{ tr.advanced.subtitleMode }}</span>
					<select v-model="appStore.komorebi.video.subtitleMode" :disabled="isGifVideoContainer || isAmvVideoContainer">
						<option value="auto">{{ tr.advanced.subtitleAuto }}</option>
						<option value="copy">{{ tr.advanced.subtitleCopy }}</option>
						<option value="none">{{ tr.advanced.subtitleNone }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.trimStart }}</span>
					<input v-model="appStore.komorebi.video.trimStart" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.trimEnd }}</span>
					<input v-model="appStore.komorebi.video.trimEnd" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.extraFfmpegArgs }}</span>
					<input v-model="appStore.komorebi.video.extraFfmpegArgs" :placeholder="tr.advanced.extraArgsPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label class="check" :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<input type="checkbox" v-model="appStore.komorebi.video.hdrToSdr" :disabled="isGifVideoContainer || isAmvVideoContainer" />
					<span>{{ tr.advanced.hdrToSdr }}</span>
				</label>
				<label class="check" :class="{ disabled: isGifVideoContainer || isAmvVideoContainer }">
					<input type="checkbox" v-model="appStore.komorebi.video.deinterlace" :disabled="isGifVideoContainer || isAmvVideoContainer" />
					<span>{{ tr.advanced.deinterlace }}</span>
				</label>
				<label class="check" :class="{ disabled: isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none' }">
					<input type="checkbox" v-model="appStore.komorebi.video.audioLoudnorm" :disabled="isGifVideoContainer || isAmvVideoContainer || appStore.komorebi.video.audioSource === 'none'" />
					<span>{{ tr.advanced.audioLoudnorm }}</span>
				</label>
				<label class="check">
					<input type="checkbox" v-model="appStore.komorebi.video.keepMetadata" />
					<span>{{ tr.advanced.keepMetadata }}</span>
				</label>
				<label class="check" :class="{ disabled: !['mp4', 'm4v', 'mov'].includes(appStore.komorebi.video.container) }">
					<input type="checkbox" v-model="appStore.komorebi.video.faststart" :disabled="!['mp4', 'm4v', 'mov'].includes(appStore.komorebi.video.container)" />
					<span>{{ tr.advanced.faststart }}</span>
				</label>
			</div>
		</section>

		<section v-else-if="appStore.komorebi.workflow === 'audio-convert'" class="panel">
			<div class="grid">
				<label>
					<span>{{ tr.advanced.audioScene }}</span>
					<select :value="appStore.komorebi.audio.scene || 'music'" @change="handleAudioSceneChange">
						<option v-for="item in komorebiAudioSceneCatalog" :key="item.value" :value="item.value">
							{{ (tr.audioScenes as Record<string, string>)[item.value] || item.value }}
						</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.targetFormat }}</span>
					<select v-model="appStore.komorebi.audio.format" @change="replayInteractionPulse">
						<option v-for="item in audioFormatOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.qualityPreset }}</span>
					<select v-model.number="appStore.komorebi.audio.quality" @change="replayInteractionPulse">
						<option :value="1">{{ tr.options.audioLossless320 }}</option>
						<option :value="2">{{ tr.options.audio192 }}</option>
						<option :value="3">{{ tr.options.audio128 }}</option>
						<option :value="4">{{ tr.options.audio64 }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.audio.outputDir" :placeholder="tr.placeholders.outputToSourceDir" @input="pulseInteraction" />
						<button @click="chooseOutputDirWithPulse('audio')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputName }}</span>
					<input v-model="appStore.komorebi.audio.outputNameTemplate" :placeholder="tr.placeholders.audioOutputName" @input="pulseInteraction" />
				</label>
			</div>

			<div class="advanced-bar">
				<button class="advanced-toggle" @click="showAdvancedAudio = !showAdvancedAudio">
					<span>{{ showAdvancedAudio ? tr.advanced.toggleHide : tr.advanced.toggleShow }}</span>
					<span v-if="audioAdvancedModifiedCount > 0" class="advanced-badge">{{ tr.advanced.modifiedCount(audioAdvancedModifiedCount) }}</span>
				</button>
				<button v-if="audioAdvancedModifiedCount > 0" class="advanced-reset" @click="resetAudioAdvanced">{{ tr.advanced.reset }}</button>
			</div>

			<div v-if="showAdvancedAudio" class="advanced-panel grid">
				<label :class="{ disabled: appStore.komorebi.audio.format === 'flac' || appStore.komorebi.audio.format === 'wav' }">
					<span>{{ tr.advanced.audioBitrate }}</span>
					<input type="number" v-model.number="appStore.komorebi.audio.customBitrateKbps" :disabled="appStore.komorebi.audio.format === 'flac' || appStore.komorebi.audio.format === 'wav'" min="32" max="640" step="16" placeholder="192" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.audioSampleRate }}</span>
					<select v-model="appStore.komorebi.audio.sampleRate">
						<option value="source">{{ tr.advanced.audioSampleRateSource }}</option>
						<option :value="22050">22050 Hz</option>
						<option :value="44100">44100 Hz</option>
						<option :value="48000">48000 Hz</option>
						<option :value="96000">96000 Hz</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.audioChannels }}</span>
					<select v-model="appStore.komorebi.audio.channels">
						<option value="source">{{ tr.advanced.audioChannelsSource }}</option>
						<option :value="1">{{ tr.advanced.audioChannelsMono }}</option>
						<option :value="2">{{ tr.advanced.audioChannelsStereo }}</option>
						<option :value="6">{{ tr.advanced.audioChannels51 }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.volumeDb }}</span>
					<input type="number" v-model.number="appStore.komorebi.audio.volumeDb" min="-30" max="30" step="0.5" placeholder="0" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.trimStart }}</span>
					<input v-model="appStore.komorebi.audio.trimStart" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.trimEnd }}</span>
					<input v-model="appStore.komorebi.audio.trimEnd" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.extraFfmpegArgs }}</span>
					<input v-model="appStore.komorebi.audio.extraFfmpegArgs" :placeholder="tr.advanced.extraArgsPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label class="check">
					<input type="checkbox" v-model="appStore.komorebi.audio.loudnorm" />
					<span>{{ tr.advanced.audioLoudnorm }}</span>
				</label>
				<label class="check">
					<input type="checkbox" v-model="appStore.komorebi.audio.keepMetadata" />
					<span>{{ tr.advanced.keepMetadata }}</span>
				</label>
			</div>
		</section>

		<section v-else-if="appStore.komorebi.workflow === 'remux'" class="panel">
			<div class="grid">
				<label>
					<span>{{ tr.fields.targetContainer }}</span>
					<select v-model="appStore.komorebi.remux.container" @change="replayInteractionPulse">
						<option v-for="item in remuxContainerOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.aspectRatio }}</span>
					<select v-model="appStore.komorebi.remux.aspectRatio" @change="replayInteractionPulse">
						<option v-for="item in videoAspectRatioOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.resolution }}</span>
					<select v-model="appStore.komorebi.remux.resolution" @change="replayInteractionPulse">
						<option v-for="item in remuxResolutionOptions" :key="`${item.value}-${item.label}`" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.frameRate }}</span>
					<select v-model="appStore.komorebi.remux.frameRate" @change="replayInteractionPulse">
						<option v-for="item in remuxFrameRateOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.encodeSpeed }}</span>
					<select v-model="appStore.komorebi.remux.encodeSpeed" @change="replayInteractionPulse">
						<option v-for="item in encodeSpeedOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.externalAudio }}</span>
					<select v-model="appStore.komorebi.remux.audioSource" @change="replayInteractionPulse">
						<option value="source">{{ tr.options.noExternalAudio }}</option>
						<option value="external">{{ tr.options.addExternalAudio }}</option>
					</select>
				</label>
				<label :class="{ disabled: !hasRemuxExternalAudio }">
					<span>{{ tr.fields.externalAudioFile }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.remux.externalAudio" :disabled="!hasRemuxExternalAudio" :placeholder="tr.placeholders.externalAudio" @input="pulseInteraction" />
						<button :disabled="!hasRemuxExternalAudio" @click="chooseExternalAudioWithPulse('remux')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.remux.outputDir" :placeholder="tr.placeholders.outputToSourceDir" @input="pulseInteraction" />
						<button @click="chooseOutputDirWithPulse('remux')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputName }}</span>
					<input v-model="appStore.komorebi.remux.outputNameTemplate" :placeholder="tr.placeholders.remuxOutputName" @input="pulseInteraction" />
				</label>
			</div>
			<div class="advanced-bar">
				<button class="advanced-toggle" @click="showAdvancedRemux = !showAdvancedRemux">
					<span>{{ showAdvancedRemux ? tr.advanced.toggleHide : tr.advanced.toggleShow }}</span>
					<span v-if="remuxAdvancedModifiedCount > 0" class="advanced-badge">{{ tr.advanced.modifiedCount(remuxAdvancedModifiedCount) }}</span>
				</button>
				<button v-if="remuxAdvancedModifiedCount > 0" class="advanced-reset" @click="resetRemuxAdvanced">{{ tr.advanced.reset }}</button>
			</div>
			<div v-if="showAdvancedRemux" class="advanced-panel grid">
				<label>
					<span>{{ tr.advanced.subtitleMode }}</span>
					<select v-model="appStore.komorebi.remux.subtitleMode">
						<option value="auto">{{ tr.advanced.subtitleAuto }}</option>
						<option value="copy">{{ tr.advanced.subtitleCopy }}</option>
						<option value="none">{{ tr.advanced.subtitleNone }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.trimStart }}</span>
					<input v-model="appStore.komorebi.remux.trimStart" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label>
					<span>{{ tr.advanced.trimEnd }}</span>
					<input v-model="appStore.komorebi.remux.trimEnd" :placeholder="tr.advanced.trimPlaceholder" @blur="runAutoCorrectionForCurrentWorkflow" />
				</label>
				<label class="check">
					<input type="checkbox" v-model="appStore.komorebi.remux.keepMetadata" />
					<span>{{ tr.advanced.keepMetadata }}</span>
				</label>
				<label class="check" :class="{ disabled: !['mp4', 'm4v', 'mov'].includes(appStore.komorebi.remux.container) }">
					<input type="checkbox" v-model="appStore.komorebi.remux.faststart" :disabled="!['mp4', 'm4v', 'mov'].includes(appStore.komorebi.remux.container)" />
					<span>{{ tr.advanced.faststart }}</span>
				</label>
			</div>
			<Transition name="hintPulse" mode="out-in">
				<div class="note" :key="`${appStore.frontendSettings.language}-remux`">{{ tr.notes.remux }}</div>
			</Transition>
		</section>

		<section v-else class="panel ncm-panel">
			<Transition name="hintPulse" mode="out-in">
				<div class="ncm-hint" :key="`${appStore.frontendSettings.language}-ncm`">{{ tr.notes.ncm }}</div>
			</Transition>
			<div class="grid">
				<label>
					<span>{{ tr.fields.convertFormat }}</span>
					<select v-model="appStore.komorebi.ncm.targetFormat" @change="replayInteractionPulse">
						<option v-for="item in ncmFormatOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.qualityPreset }}</span>
					<select v-model="appStore.komorebi.ncm.qualityMode" @change="replayInteractionPulse">
						<option value="copy">{{ tr.options.ncmCopy }}</option>
						<option value="standard">{{ tr.options.ncmStandard }}</option>
						<option value="small">{{ tr.options.ncmSmall }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="path-row">
						<input v-model="appStore.komorebi.ncm.outputDir" :placeholder="tr.placeholders.outputToSourceRoot" @input="pulseInteraction" />
						<button @click="chooseOutputDirWithPulse('ncm')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label>
					<span>{{ tr.fields.outputName }}</span>
					<input v-model="appStore.komorebi.ncm.outputNameTemplate" :placeholder="tr.placeholders.ncmOutputName" @input="pulseInteraction" />
				</label>
				<label class="check">
					<input type="checkbox" v-model="appStore.komorebi.ncm.recursive" @change="pulseInteraction" />
					<span>{{ tr.options.recursive }}</span>
				</label>
				<label class="check danger">
					<input type="checkbox" v-model="appStore.komorebi.ncm.deleteSource" @change="pulseInteraction" />
					<span>{{ tr.options.deleteSource }}</span>
				</label>
			</div>
		</section>

		<div class="actions" v-if="appStore.komorebi.workflow !== 'ncm'">
			<button class="secondary" @click="() => { pulseInteraction(); appStore.applyKomorebiNormalPreset('global'); }">{{ tr.actions.setGlobal }}</button>
			<button class="primary" :disabled="!selectedTaskCount" @click="() => { pulseInteraction(); appStore.applyKomorebiNormalPreset('selected'); }">{{ tr.actions.applySelected }}</button>
		</div>
		<div class="actions" v-else>
			<button class="secondary" @click="() => { pulseInteraction(); appStore.applyKomorebiNcmPreset('global'); }">{{ tr.actions.setGlobal }}</button>
			<button class="primary" :disabled="!selectedNcmTaskCount" @click="() => { pulseInteraction(); appStore.applyKomorebiNcmPreset('selected'); }">{{ tr.actions.applySelected }}</button>
		</div>
	</div>
</template>

<style scoped lang="less">
.komorebi-normal {
	height: 100%;
	box-sizing: border-box;
	padding: 12px 18px 14px;
	overflow: auto;
	color: var(--33);
	scrollbar-gutter: stable;
	.compat-hint {
		max-width: 1120px;
		margin: 0 auto 8px;
		text-align: left;
		font-size: 12px;
		line-height: 20px;
		color: var(--66);
		transition: color var(--motion-standard) ease, transform var(--motion-standard) var(--ease-elegant), opacity var(--motion-standard) ease;
	}
	.panel {
		max-width: 1120px;
		margin: 0 auto;
		padding: 16px;
		border-radius: 8px;
		background: hwb(var(--bg99) / 0.78);
		border: 1px solid hwb(var(--bg90) / 0.46);
		box-shadow: 0 1px 4px hwb(var(--hoverShadow) / 0.08);
		animation: panelSettle var(--motion-panel) var(--ease-elegant);
		transform-origin: top center;
		will-change: transform, opacity;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
		gap: 12px 16px;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 6px;
		font-size: 13px;
		animation: fieldSettle var(--motion-soft) var(--ease-elegant) both;
		transition: opacity var(--motion-panel) ease, transform var(--motion-panel) var(--ease-elegant);
		will-change: transform, opacity;
		&:nth-child(2) { animation-delay: 0.05s; }
		&:nth-child(3) { animation-delay: 0.1s; }
		&:nth-child(4) { animation-delay: 0.15s; }
		&:nth-child(5) { animation-delay: 0.2s; }
		&:nth-child(6) { animation-delay: 0.25s; }
		&:nth-child(7) { animation-delay: 0.3s; }
		&:nth-child(8) { animation-delay: 0.35s; }
		&:nth-child(9) { animation-delay: 0.4s; }
		&:nth-child(10) { animation-delay: 0.45s; }
		span {
			color: var(--66);
			transition: color var(--motion-standard) ease, opacity var(--motion-standard) ease;
		}
		&.disabled {
			opacity: 0.55;
			transform: translateY(1px);
		}
		.cpu-fallback-note {
			color: #b85c00;
			font-size: 12px;
			line-height: 18px;
		}
	}
	input, select {
		height: 30px;
		min-width: 0;
		box-sizing: border-box;
		border: 1px solid hwb(var(--bg90) / 0.55);
		border-radius: 6px;
		padding: 0 9px;
		background: hwb(var(--bg100) / 0.86);
		color: var(--33);
		outline: none;
		box-shadow: 0 1px 2px hwb(var(--hoverShadow) / 0.05);
		transition: border-color var(--motion-panel) ease, box-shadow var(--motion-panel) ease, background var(--motion-panel) ease, transform var(--motion-panel) var(--ease-elegant), opacity var(--motion-standard) ease;
		will-change: transform;
		&:hover {
			border-color: hwb(var(--primaryColor) / 0.28);
			transform: translateY(-1px);
		}
		&:focus {
			border-color: hwb(var(--primaryColor) / 0.48);
			box-shadow: 0 0 0 3px hwb(var(--primaryColor) / 0.10);
			transform: translateY(-1px);
		}
		&:active {
			transform: scale(0.995);
			transition-duration: var(--motion-press);
		}
		&:disabled {
			opacity: 0.62;
			transform: none;
		}
		option:disabled {
			color: #888;
		}
	}
	.path-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 56px;
		gap: 8px;
		button {
			height: 30px;
			border: 1px solid hwb(var(--primaryColor) / 0.26);
			border-radius: 6px;
			background: hwb(var(--primaryColor) / 0.08);
			color: hwb(var(--primaryColor));
			transition: background var(--motion-standard) ease, transform var(--motion-standard) var(--ease-elegant), box-shadow var(--motion-standard) ease, opacity var(--motion-standard) ease;
			will-change: transform;
			&:hover:not(:disabled) {
				background: hwb(var(--primaryColor) / 0.13);
				box-shadow: 0 5px 12px hwb(var(--primaryColor) / 0.12);
				transform: translateY(-1px);
			}
			&:active:not(:disabled) {
				transform: scale(0.98);
				transition-duration: var(--motion-press);
			}
			&:disabled {
				opacity: 0.55;
			}
		}
	}
	.check {
		height: 30px;
		flex-direction: row;
		align-items: center;
		margin-top: 21px;
		input {
			width: 16px;
			height: 16px;
			accent-color: hwb(var(--primaryColor));
			transition: transform var(--motion-standard) var(--ease-elegant), filter var(--motion-standard) ease;
			&:checked {
				transform: scale(1.05);
				filter: drop-shadow(0 2px 4px hwb(var(--primaryColor) / 0.18));
			}
		}
	}
	.danger span {
		color: hwb(0 10% 10%);
	}
	.note, .ncm-hint, .estimate {
		font-size: 13px;
		color: var(--66);
	}
	.note, .ncm-hint {
		margin-top: 12px;
	}
	.estimate {
		align-self: end;
		min-height: 30px;
		line-height: 20px;
		padding: 0 10px;
		border-radius: 6px;
		background: hwb(var(--bg97) / 0.6);
		display: flex;
		align-items: center;
		box-sizing: border-box;
		transition: background var(--motion-standard) ease, color var(--motion-standard) ease, transform var(--motion-standard) var(--ease-elegant), box-shadow var(--motion-standard) ease;
		&.summary {
			margin: 0 0 14px;
			min-height: 34px;
			background: hwb(var(--primaryColor) / 0.08);
			border: 1px solid hwb(var(--primaryColor) / 0.16);
			color: var(--44);
			box-shadow: 0 6px 16px hwb(var(--primaryColor) / 0.06);
			&.warning {
				background: rgba(217, 119, 6, 0.11);
				border-color: rgba(217, 119, 6, 0.38);
				color: #9a3412;
				box-shadow: 0 6px 16px rgba(217, 119, 6, 0.10);
			}
		}
	}
	.estimate-warning {
		margin: -8px 0 12px;
		padding: 6px 10px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 18px;
		background: rgba(217, 119, 6, 0.09);
		border: 1px solid rgba(217, 119, 6, 0.28);
		color: #b45309;
	}
	.scene-hint {
		margin: -6px 0 12px;
		padding: 6px 10px;
		border-radius: 6px;
		font-size: 12px;
		line-height: 18px;
		text-align: left;
		color: var(--55);
		background: hwb(var(--bg96) / 0.65);
		border: 1px solid hwb(var(--bg90) / 0.45);
	}
	.correction-banner {
		max-width: 1120px;
		margin: 0 auto 10px;
		padding: 8px 12px;
		border-radius: 8px;
		background: rgba(14, 165, 233, 0.09);
		border: 1px solid rgba(14, 165, 233, 0.3);
		color: var(--33);
		text-align: left;
		font-size: 12px;
		line-height: 18px;
		.correction-head {
			display: flex;
			align-items: center;
			justify-content: space-between;
			font-weight: 600;
			color: #0369a1;
			margin-bottom: 4px;
		}
		.correction-close {
			border: none;
			background: transparent;
			color: inherit;
			font-size: 15px;
			cursor: pointer;
			padding: 0 4px;
		}
		ul {
			margin: 0;
			padding-left: 18px;
		}
	}
	.advanced-bar {
		margin-top: 14px;
		padding-top: 12px;
		border-top: 1px dashed hwb(var(--bg85) / 0.6);
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.advanced-toggle {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		height: 28px;
		padding: 0 12px;
		border-radius: 6px;
		border: 1px solid hwb(var(--primaryColor) / 0.28);
		background: hwb(var(--primaryColor) / 0.07);
		color: hwb(var(--primaryColor));
		font-size: 12.5px;
		font-weight: 600;
		cursor: pointer;
	}
	.advanced-badge {
		padding: 1px 6px;
		border-radius: 999px;
		background: hwb(var(--primaryColor) / 0.16);
		font-size: 11px;
	}
	.advanced-reset {
		height: 26px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid hwb(var(--bg85) / 0.7);
		background: transparent;
		color: var(--66);
		font-size: 12px;
		cursor: pointer;
		&:hover {
			color: hwb(var(--primaryColor));
			border-color: hwb(var(--primaryColor) / 0.35);
		}
	}
	.advanced-panel {
		margin-top: 12px;
		padding: 12px;
		border-radius: 8px;
		background: hwb(var(--bg96) / 0.55);
		border: 1px solid hwb(var(--bg90) / 0.5);
	}
	.actions {
		max-width: 1120px;
		margin: 16px auto 0;
		display: flex;
		gap: 10px;
		justify-content: flex-end;
	}
	.primary, .secondary {
		height: 34px;
		min-width: 148px;
		padding: 0 18px;
		border-radius: 8px;
		font-size: 14px;
		transition: background var(--motion-standard) ease, transform var(--motion-standard) var(--ease-elegant), box-shadow var(--motion-standard) ease, opacity var(--motion-standard) ease;
		will-change: transform;
		&:hover:not(:disabled) {
			transform: translateY(-1px);
		}
		&:active:not(:disabled) {
			transform: scale(0.98);
			transition-duration: var(--motion-press);
		}
	}
	.primary {
		border: none;
		background: hwb(var(--primaryColor));
		color: #fff;
		box-shadow: 0 8px 18px hwb(var(--primaryColor) / 0.22);
		&:disabled {
			opacity: 0.45;
			box-shadow: none;
		}
	}
	.secondary {
		border: 1px solid hwb(var(--primaryColor) / 0.25);
		background: hwb(var(--primaryColor) / 0.08);
		color: hwb(var(--primaryColor));
	}
	.hintPulse-enter-active,
	.hintPulse-leave-active,
	.estimatePulse-enter-active,
	.estimatePulse-leave-active {
		transition: opacity var(--motion-panel) ease, transform var(--motion-soft) var(--ease-elegant);
	}
	.hintPulse-enter-from,
	.hintPulse-leave-to,
	.estimatePulse-enter-from,
	.estimatePulse-leave-to {
		opacity: 0;
		transform: translateY(3px);
	}
	@keyframes panelSettle {
		from {
			opacity: 0;
			transform: translateY(4px) scale(0.998);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}
	@keyframes fieldSettle {
		from {
			opacity: 0;
			transform: translateY(5px);
		}
		to {
			opacity: 1;
			transform: translateY(0);
		}
	}
}
</style>
