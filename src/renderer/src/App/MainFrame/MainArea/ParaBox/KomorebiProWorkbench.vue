<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import {
	defaultKomorebiVideoPreset,
	komorebiFrameRateOptions,
	komorebiVideoAspectRatios,
	normalizeKomorebiVideoPreset,
	resolveKomorebiVideoEncoder,
	type KomorebiColorConfig,
	type KomorebiProCodecTuning,
	type KomorebiVideoCodec,
	type KomorebiVideoContainer,
} from '@common/komorebiPresets';
import { parseFfmpegCliToPreset } from '@common/komorebiCliParser';
import type { InputInfo } from '@common/types';
import i11n from '@common/i11n/i11n';
import KomorebiParamCoach from './KomorebiParamCoach.vue';
import KomorebiCommandXRay from './KomorebiCommandXRay.vue';
import type { VisualEditorTab } from './KomorebiVisualEditor.vue';
import Popup from '@renderer/components/Popup/Popup';

export type ProTabKey = 'codec' | 'color' | 'pipeline' | 'audioMux' | 'xray';

const props = defineProps<{
	taskId?: number;
	filePath?: string;
	inputInfo?: InputInfo;
	availableEncoders: string[];
	previewArgs: string[];
	previewCommandText: string;
	selectedLocalVideoPaths: string[];
	videoCodecOptions: Array<{ value: KomorebiVideoCodec; label: string; disabled?: boolean }>;
	videoContainerOptions: Array<{ value: KomorebiVideoContainer; label: string; disabled?: boolean }>;
	hardwareOptions: Array<{ value: string; label: string; disabled?: boolean }>;
	resolutionOptions: Array<{ value: string; label: string; disabled?: boolean }>;
	aspectRatioOptions?: Array<{ value: string; label: string }>;
	frameRateOptions?: Array<{ value: string | number; label: string; disabled?: boolean }>;
	powerToolBusy?: boolean;
}>();

const emit = defineEmits<{
	(e: 'openVisualEditor', tab: VisualEditorTab): void;
	(e: 'openPreviewLab'): void;
	(e: 'validate'): void;
	(e: 'copyCmd'): void;
	(e: 'concat'): void;
	(e: 'extractSubs'): void;
	(e: 'contactSheet'): void;
	(e: 'chooseExternalSub'): void;
	(e: 'chooseOutputDir'): void;
}>();

const appStore = useAppStore();
const activeTab = ref<ProTabKey>('codec');
const cliInput = ref('');
const colorPreviewUrl = ref('');
const loadedColorPreviewKey = ref('');
const focusedProField = ref('');
let focusTimer: ReturnType<typeof setTimeout> | null = null;

const resolvedAspectOptions = computed(() => props.aspectRatioOptions?.length ? props.aspectRatioOptions : komorebiVideoAspectRatios);
const resolvedFrameRateOptions = computed(() => props.frameRateOptions?.length ? props.frameRateOptions : komorebiFrameRateOptions);
const profileChoices = computed<Array<{ value: string; label: string }>>(() => {
	if (v.value.codec === 'h264') {
		return [
			{ value: 'baseline', label: 'Baseline' },
			{ value: 'main', label: 'Main' },
			{ value: 'high', label: 'High' },
			{ value: 'high10', label: 'High 10 (10-bit)' },
		];
	}
	if (v.value.codec === 'hevc') {
		return [
			{ value: 'main', label: 'Main (8-bit)' },
			{ value: 'main10', label: 'Main 10 (10-bit)' },
			{ value: 'main422-10', label: 'Main 4:2:2 10-bit' },
			{ value: 'main444-10', label: 'Main 4:4:4 10-bit' },
		];
	}
	return [];
});

const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.komorebi;
});
const st = computed(() => getKomorebiStudioText(appStore.frontendSettings.language));
const pw = computed(() => st.value.proWorkbench);
const ve = computed(() => st.value.visualEditor);

const v = computed(() => appStore.komorebi.video);
const isSpecial = computed(() => v.value.container === 'gif' || v.value.container === 'amv');

const ensureProCodec = (): KomorebiProCodecTuning => {
	if (!appStore.komorebi.video.proCodec) {
		appStore.komorebi.video.proCodec = {};
	}
	return appStore.komorebi.video.proCodec;
};

const ensureColor = (): KomorebiColorConfig => {
	if (!appStore.komorebi.video.color) {
		appStore.komorebi.video.color = {};
	}
	return appStore.komorebi.video.color;
};

const resolvedEncoder = computed(() => resolveKomorebiVideoEncoder(
	v.value.codec,
	props.availableEncoders,
	false,
	v.value.hardwareEncoder || 'auto',
));

const nativePresetChoices = computed<string[]>(() => {
	const enc = resolvedEncoder.value;
	if (enc.endsWith('_nvenc')) return ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'];
	if (enc.endsWith('_qsv')) return ['veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];
	if (enc === 'libsvtav1') return ['2', '3', '4', '5', '6', '7', '8', '9', '10'];
	if (enc === 'libvpx-vp9') return ['0', '1', '2', '3', '4', '5', '6'];
	return ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'];
});

const detectedAudioStreams = computed(() => (
	(props.inputInfo?.streams || [])
		.filter((s) => `${s.type || ''}`.toLowerCase() === 'audio')
		.map((s, idx) => ({
			index: idx,
			label: `#${idx} · ${(s.codec || 'audio').toUpperCase()}${s.infoText ? ` (${s.infoText.slice(0, 44)})` : ''}`,
		}))
));

const detectedSubtitleStreams = computed(() => (
	(props.inputInfo?.streams || [])
		.filter((s) => `${s.type || ''}`.toLowerCase() === 'subtitle')
		.map((s, idx) => ({
			index: idx,
			label: `#${idx} · ${(s.codec || 'subtitle').toUpperCase()}`,
		}))
));

// Active pipeline visualization chips (all nodes clickable + removable!)
interface PipelineNodeItem {
	id: string;
	label: string;
	kind: 'visual' | 'filter';
	tab?: VisualEditorTab;
	targetTab?: ProTabKey;
	focusField?: string;
	clear: () => void;
}

const activePipelineNodes = computed<PipelineNodeItem[]>(() => {
	const nodes: PipelineNodeItem[] = [];
	if (v.value.deinterlace) {
		nodes.push({ id: 'deinterlace', label: 'bwdif 去隔行', kind: 'filter', targetTab: 'pipeline', focusField: 'deinterlace', clear: () => { appStore.komorebi.video.deinterlace = false; } });
	}
	if (v.value.cropRect) {
		nodes.push({
			id: 'crop',
			label: `crop ${v.value.cropRect.width}×${v.value.cropRect.height}`,
			kind: 'visual',
			tab: 'crop',
			clear: () => {
				appStore.komorebi.video.cropRect = undefined;
				if (props.taskId !== undefined) {
					void appStore.applyKomorebiPerFileEditsToTask(props.taskId, { cropRect: undefined }, { silent: true });
				}
			},
		});
	}
	if (v.value.rotate && v.value.rotate !== 'none') {
		nodes.push({ id: 'rotate', label: `rotate ${v.value.rotate}°`, kind: 'visual', tab: 'color', clear: () => { appStore.komorebi.video.rotate = 'none'; } });
	}
	if (v.value.flip && v.value.flip !== 'none') {
		nodes.push({ id: 'flip', label: v.value.flip, kind: 'visual', tab: 'color', clear: () => { appStore.komorebi.video.flip = 'none'; } });
	}
	if (v.value.playbackSpeed && Math.abs(v.value.playbackSpeed - 1) >= 0.01) {
		nodes.push({ id: 'speed', label: `speed ${v.value.playbackSpeed}×`, kind: 'filter', targetTab: 'pipeline', focusField: 'frameRate', clear: () => { appStore.komorebi.video.playbackSpeed = 1; } });
	}
	if ((v.value.resolution && v.value.resolution !== 'source') || (v.value.aspectRatio && v.value.aspectRatio !== 'source')) {
		nodes.push({
			id: 'scale',
			label: `scale:${v.value.scaleAlgorithm && v.value.scaleAlgorithm !== 'auto' ? v.value.scaleAlgorithm : 'bicubic'}`,
			kind: 'filter',
			targetTab: 'pipeline',
			focusField: 'resolution',
			clear: () => { appStore.komorebi.video.resolution = 'source'; appStore.komorebi.video.aspectRatio = 'source'; },
		});
	}
	if (v.value.hdrToSdr) {
		nodes.push({ id: 'hdrToSdr', label: `HDR→SDR (${v.value.color?.tonemapAlgorithm || 'hable'})`, kind: 'filter', targetTab: 'color', focusField: 'hdrToSdr', clear: () => { appStore.komorebi.video.hdrToSdr = false; } });
	}
	if (v.value.color && ((v.value.color.brightness || 0) !== 0 || (v.value.color.contrast ?? 1) !== 1 || (v.value.color.saturation ?? 1) !== 1 || (v.value.color.gamma ?? 1) !== 1)) {
		nodes.push({
			id: 'eq',
			label: 'eq 调色',
			kind: 'visual',
			tab: 'color',
			clear: () => {
				if (appStore.komorebi.video.color) {
					appStore.komorebi.video.color.brightness = 0;
					appStore.komorebi.video.color.contrast = 1;
					appStore.komorebi.video.color.saturation = 1;
					appStore.komorebi.video.color.gamma = 1;
				}
			},
		});
	}
	if (v.value.debandMode && v.value.debandMode !== 'none') {
		nodes.push({ id: 'deband', label: `deband:${v.value.debandMode}`, kind: 'filter', targetTab: 'pipeline', focusField: 'deband', clear: () => { appStore.komorebi.video.debandMode = undefined; } });
	}
	if (v.value.denoiseMode && v.value.denoiseMode !== 'none') {
		nodes.push({ id: 'denoise', label: `${v.value.denoiseEngine || 'hqdn3d'}:${v.value.denoiseMode}`, kind: 'filter', targetTab: 'pipeline', focusField: 'denoise', clear: () => { appStore.komorebi.video.denoiseMode = undefined; } });
	}
	if ((v.value.sharpenStrength && v.value.sharpenStrength > 0.01) || (v.value.sharpenMode && v.value.sharpenMode !== 'none')) {
		nodes.push({
			id: 'cas',
			label: `cas:${v.value.sharpenStrength ? v.value.sharpenStrength.toFixed(2) : v.value.sharpenMode}`,
			kind: 'filter',
			targetTab: 'pipeline',
			focusField: 'sharpen',
			clear: () => { appStore.komorebi.video.sharpenStrength = undefined; appStore.komorebi.video.sharpenMode = undefined; },
		});
	}
	if (v.value.customVideoFilter?.trim()) {
		nodes.push({ id: 'customVf', label: `vf:${v.value.customVideoFilter.trim().slice(0, 18)}`, kind: 'filter', targetTab: 'pipeline', focusField: 'customVf', clear: () => { appStore.komorebi.video.customVideoFilter = ''; } });
	}
	if (v.value.privacyBoxes?.length) {
		nodes.push({
			id: 'mask',
			label: `打码 ×${v.value.privacyBoxes.length}`,
			kind: 'visual',
			tab: 'mask',
			clear: () => {
				appStore.komorebi.video.privacyBoxes = undefined;
				if (props.taskId !== undefined) {
					void appStore.applyKomorebiPerFileEditsToTask(props.taskId, { privacyBoxes: undefined }, { silent: true });
				}
			},
		});
	}
	if (v.value.burnSubtitleMode && v.value.burnSubtitleMode !== 'none') {
		nodes.push({ id: 'hardsub', label: `hardsub:${v.value.burnSubtitleMode}`, kind: 'filter', targetTab: 'pipeline', focusField: 'hardsub', clear: () => { appStore.komorebi.video.burnSubtitleMode = 'none'; } });
	}
	if (v.value.watermark && v.value.watermark.mode !== 'none') {
		nodes.push({ id: 'watermark', label: `watermark:${v.value.watermark.mode}`, kind: 'visual', tab: 'watermark', clear: () => { appStore.komorebi.video.watermark = { mode: 'none' }; } });
	}
	return nodes;
});

const handlePipelineNodeClick = (node: PipelineNodeItem) => {
	if (node.tab) {
		emit('openVisualEditor', node.tab);
		return;
	}
	if (node.targetTab && activeTab.value !== node.targetTab) {
		activeTab.value = node.targetTab;
	}
	if (node.focusField) {
		focusedProField.value = node.focusField;
		if (focusTimer) clearTimeout(focusTimer);
		nextTick(() => {
			const el = document.querySelector(`.pro-workbench [data-pro-field="${node.focusField}"]`);
			el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
			const input = el?.querySelector('select, input') as HTMLElement | null;
			input?.focus?.();
		});
		focusTimer = setTimeout(() => {
			focusedProField.value = '';
		}, 1800);
	}
};

const removePipelineNode = (node: PipelineNodeItem) => {
	node.clear();
	emit('validate');
};

// 1-Click Pro Recipes (full clean preset replacement preserving only output path/name — no stale crop/fade/mask leaks!)
const applyProRecipe = (recipeId: 'anime' | 'master' | 'stream' | 'av1', label: string) => {
	const keepPaths = {
		outputDir: appStore.komorebi.video.outputDir,
		outputNameTemplate: appStore.komorebi.video.outputNameTemplate,
	};
	if (recipeId === 'anime') {
		appStore.komorebi.video = normalizeKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			...keepPaths,
			scene: 'anime',
			codec: 'hevc',
			container: 'mkv',
			hardwareEncoder: 'cpu',
			rateControlMode: 'crf',
			customCrf: 19,
			pixelFormat: '10bit',
			proPixelFormat: 'yuv420p10le',
			debandMode: 'light',
			scaleAlgorithm: 'lanczos',
			proCodec: { nativePreset: 'slow', x265AqMode: 3, x265AqStrength: 1.0, bframes: 8, gopFrames: 240 },
		});
	} else if (recipeId === 'master') {
		appStore.komorebi.video = normalizeKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			...keepPaths,
			scene: 'mastering',
			codec: 'h264',
			container: 'mov',
			hardwareEncoder: 'cpu',
			rateControlMode: 'crf',
			customCrf: 16,
			pixelFormat: '8bit',
			proPixelFormat: 'yuv420p',
			audioCodec: 'aac',
			audioBitrateKbps: 256,
			faststart: true,
			proCodec: { nativePreset: 'medium', profile: 'high', level: '5.1', tune: 'film', gopFrames: 30, bframes: 2 },
		});
	} else if (recipeId === 'stream') {
		appStore.komorebi.video = normalizeKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			...keepPaths,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'auto',
			rateControlMode: 'cbr',
			targetVideoBitrateKbps: 6000,
			pixelFormat: '8bit',
			proPixelFormat: 'yuv420p',
			audioCodec: 'aac',
			audioBitrateKbps: 192,
			audioLoudnorm: true,
			loudnormTargetI: -14,
			loudnormTruePeak: -1.0,
			faststart: true,
			color: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', range: 'tv' },
			proCodec: { profile: 'high', level: '4.1', maxrateKbps: 6000, bufsizeKbps: 12000, gopFrames: 60 },
		});
	} else if (recipeId === 'av1') {
		appStore.komorebi.video = normalizeKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			...keepPaths,
			scene: 'cinema',
			codec: 'av1',
			container: 'mkv',
			hardwareEncoder: 'cpu',
			rateControlMode: 'vbr',
			targetVideoBitrateKbps: 2500,
			twoPass: true,
			pixelFormat: '10bit',
			proPixelFormat: 'yuv420p10le',
			audioCodec: 'opus',
			audioBitrateKbps: 128,
			proCodec: { nativePreset: '5', svtFilmGrain: 8, gopFrames: 240 },
		});
	}
	emit('validate');
	Popup({ message: pw.value.recipeApplied(label), level: 1 });
};

const applyColorStandard = (std: 'sdr' | 'hdr10' | 'hlg') => {
	const c = ensureColor();
	if (std === 'sdr') {
		appStore.komorebi.video.pixelFormat = '8bit';
		c.primaries = 'bt709';
		c.transfer = 'bt709';
		c.matrix = 'bt709';
		c.range = 'tv';
	} else if (std === 'hdr10') {
		appStore.komorebi.video.hdrToSdr = false;
		appStore.komorebi.video.pixelFormat = '10bit';
		appStore.komorebi.video.proPixelFormat = 'yuv420p10le';
		c.primaries = 'bt2020';
		c.transfer = 'smpte2084';
		c.matrix = 'bt2020nc';
		c.range = 'tv';
	} else {
		appStore.komorebi.video.hdrToSdr = false;
		appStore.komorebi.video.pixelFormat = '10bit';
		appStore.komorebi.video.proPixelFormat = 'yuv420p10le';
		c.primaries = 'bt2020';
		c.transfer = 'arib-std-b67';
		c.matrix = 'bt2020nc';
		c.range = 'tv';
	}
	emit('validate');
};

const onProPixelFormatChange = () => {
	const pf = appStore.komorebi.video.proPixelFormat;
	if (pf === 'yuv420p10le' || pf === 'yuv422p10le' || pf === 'yuv444p10le' || pf === 'p010le') {
		appStore.komorebi.video.pixelFormat = '10bit';
	} else if (pf === 'yuv420p' || pf === 'yuv444p' || pf === 'nv12') {
		appStore.komorebi.video.pixelFormat = '8bit';
	} else {
		appStore.komorebi.video.pixelFormat = 'auto';
	}
	emit('validate');
};

onBeforeUnmount(() => {
	if (focusTimer) {
		clearTimeout(focusTimer);
		focusTimer = null;
	}
});

const applyLufsPreset = (targetI: number, truePeak: number) => {
	appStore.komorebi.video.audioLoudnorm = true;
	appStore.komorebi.video.loudnormTargetI = targetI;
	appStore.komorebi.video.loudnormTruePeak = truePeak;
	emit('validate');
};

const importCliCommand = () => {
	const res = parseFfmpegCliToPreset(cliInput.value);
	if (!res.recognizedFields.length && !res.extraArgs) {
		Popup({ message: st.value.powerTools.importCliEmpty, level: 2 });
		return;
	}
	Object.assign(appStore.komorebi.video, res.patch);
	emit('validate');
	Popup({ message: st.value.powerTools.importCliSuccess(res.recognizedFields.length), level: 1 });
	cliInput.value = '';
};

const handleXRayJump = (fieldKey: string) => {
	if (['codec', 'hardwareEncoder', 'customCrf', 'rateControlMode', 'encodeSpeed', 'keyintMode', 'twoPass'].includes(fieldKey)) {
		activeTab.value = 'codec';
	} else if (['pixelFormat', 'hdrToSdr'].includes(fieldKey)) {
		activeTab.value = 'color';
	} else if (['resolution', 'rotate', 'playbackSpeed', 'deinterlace', 'deband', 'denoise', 'sharpen', 'burnSubtitleMode'].includes(fieldKey)) {
		activeTab.value = 'pipeline';
	} else if (['audioCodec', 'audioBitrateKbps', 'audioChannels', 'audioSampleRate', 'audioLoudnorm', 'audioStreamIndex', 'subtitleMode', 'faststart', 'keepMetadata', 'trimStart', 'trimEnd'].includes(fieldKey)) {
		activeTab.value = 'audioMux';
	}
};

const proGammaFilterId = `pro-gamma-${Math.random().toString(36).slice(2, 8)}`;
const proGammaExponent = computed(() => {
	const g = Math.max(0.5, Math.min(2.5, Number(v.value.color?.gamma) || 1));
	return Number((1 / g).toFixed(4));
});

const colorCssPreviewFilter = computed(() => {
	const c = v.value.color;
	const b = 1 + (c?.brightness ?? 0);
	const co = c?.contrast ?? 1;
	const sa = c?.saturation ?? 1;
	const gPart = Math.abs((c?.gamma ?? 1) - 1) >= 0.01 ? ` url(#${proGammaFilterId})` : '';
	return `brightness(${b.toFixed(2)}) contrast(${co.toFixed(2)}) saturate(${sa.toFixed(2)})${gPart}`;
});

let colorFrameSeq = 0;
watch(() => [activeTab.value, props.filePath, props.taskId] as const, async ([tab, fp, tid]) => {
	const key = `${tid ?? ''}|${fp || ''}`;
	if (key !== loadedColorPreviewKey.value) {
		colorPreviewUrl.value = '';
		loadedColorPreviewKey.value = '';
	}
	if (tab === 'color' && (fp || tid !== undefined) && appStore.currentServer?.entity && loadedColorPreviewKey.value !== key) {
		const seq = ++colorFrameSeq;
		try {
			const res = await appStore.currentServer.entity.extractPreviewFrame({ taskId: tid, filePath: fp });
			if (seq !== colorFrameSeq) return;
			if (res?.dataUrl) {
				colorPreviewUrl.value = res.dataUrl;
				loadedColorPreviewKey.value = key;
			}
		} catch {}
	}
}, { immediate: true });
</script>

<template>
	<div class="pro-workbench">
		<svg width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">
			<defs>
				<filter :id="proGammaFilterId" color-interpolation-filters="sRGB">
					<feComponentTransfer>
						<feFuncR type="gamma" :exponent="proGammaExponent" />
						<feFuncG type="gamma" :exponent="proGammaExponent" />
						<feFuncB type="gamma" :exponent="proGammaExponent" />
					</feComponentTransfer>
				</filter>
			</defs>
		</svg>
		<!-- 1-Click Pro Recipes Strip -->
		<div class="pro-recipes">
			<span class="rec-label">{{ pw.recipesLabel }}</span>
			<button type="button" class="rec-chip" @click="applyProRecipe('anime', pw.recipeAnime)">{{ pw.recipeAnime }}</button>
			<button type="button" class="rec-chip" @click="applyProRecipe('master', pw.recipeMaster)">{{ pw.recipeMaster }}</button>
			<button type="button" class="rec-chip" @click="applyProRecipe('stream', pw.recipeStream)">{{ pw.recipeStream }}</button>
			<button type="button" class="rec-chip" @click="applyProRecipe('av1', pw.recipeAv1)">{{ pw.recipeAv1 }}</button>
		</div>

		<!-- 5-Tab Bar -->
		<div class="pro-tabs">
			<button type="button" :class="{ active: activeTab === 'codec' }" @click="activeTab = 'codec'">{{ pw.tabCodec }}</button>
			<button type="button" :class="{ active: activeTab === 'color' }" @click="activeTab = 'color'">{{ pw.tabColor }}</button>
			<button type="button" :class="{ active: activeTab === 'pipeline' }" @click="activeTab = 'pipeline'">
				{{ pw.tabPipeline }} <em v-if="activePipelineNodes.length">({{ activePipelineNodes.length }})</em>
			</button>
			<button type="button" :class="{ active: activeTab === 'audioMux' }" @click="activeTab = 'audioMux'">{{ pw.tabAudioMux }}</button>
			<button type="button" :class="{ active: activeTab === 'xray' }" @click="activeTab = 'xray'">{{ pw.tabXray }}</button>
			<button type="button" class="pro-tab-cta" @click="emit('openVisualEditor', 'mask')">🎬 {{ st.simpleNcm.visualMaskBtn }}</button>
			<button v-if="filePath" type="button" class="pro-tab-cta" @click="emit('openPreviewLab')">{{ st.previewLab.openBtn }}</button>
		</div>

		<!-- TAB 1: Codec & Rate Control -->
		<div v-if="activeTab === 'codec'" class="pro-pane">
			<div class="pro-grid">
				<label>
					<span>{{ tr.fields.encoder }} <KomorebiParamCoach param-key="codec" /></span>
					<select v-model="appStore.komorebi.video.codec" :disabled="v.container === 'gif'" @change="emit('validate')">
						<option v-for="item in videoCodecOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.hardwareEncoder }} <KomorebiParamCoach param-key="hardwareEncoder" /></span>
					<select v-model="appStore.komorebi.video.hardwareEncoder" @change="emit('validate')">
						<option v-for="item in hardwareOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.container }}</span>
					<select v-model="appStore.komorebi.video.container" @change="emit('validate')">
						<option v-for="item in videoContainerOptions" :key="item.value" :value="item.value" :disabled="item.disabled">{{ item.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.rateControl }} <KomorebiParamCoach param-key="rateControlMode" /></span>
					<select v-model="appStore.komorebi.video.rateControlMode" :disabled="isSpecial" @change="emit('validate')">
						<option value="auto">{{ tr.advanced.rateControlAuto }}</option>
						<option value="crf">{{ tr.advanced.rateControlCrf }}</option>
						<option value="cqp">{{ pw.rcCqp }}</option>
						<option value="vbr">{{ tr.advanced.rateControlVbr }}</option>
						<option value="cbr">{{ pw.rcCbr }}</option>
						<option value="target-size">{{ tr.advanced.rateControlTargetSize }}</option>
					</select>
				</label>
			</div>

			<!-- Visual CRF / CQP Slider with Human Markers -->
			<div v-if="v.rateControlMode === 'crf' || v.rateControlMode === 'cqp'" class="pro-visual-slider">
				<div class="pvs-head">
					<span>{{ v.rateControlMode === 'cqp' ? pw.rcCqp : tr.advanced.customCrf }} ({{ resolvedEncoder }})</span>
					<strong>{{ v.rateControlMode === 'cqp' ? (v.proCodec?.cqpValue ?? 22) : (v.customCrf ?? 22) }}</strong>
				</div>
				<input
					type="range"
					min="10"
					:max="v.codec === 'av1' || v.codec === 'vp9' ? 50 : 40"
					step="1"
					:value="v.rateControlMode === 'cqp' ? (v.proCodec?.cqpValue ?? 22) : (v.customCrf ?? 22)"
					@input="(e) => { const n = Number((e.target as HTMLInputElement).value); if (v.rateControlMode === 'cqp') ensureProCodec().cqpValue = n; else appStore.komorebi.video.customCrf = n; }"
					@change="emit('validate')"
				/>
				<div class="pvs-marks">
					<span>12 无损感</span><span>18 高画质</span><span>23 均衡</span><span>28 小体积</span><span>36 极限</span>
				</div>
			</div>

			<!-- VBR / CBR / Target Size + 2-Pass -->
			<div v-if="v.rateControlMode === 'vbr' || v.rateControlMode === 'cbr' || v.rateControlMode === 'target-size'" class="pro-grid">
				<label v-if="v.rateControlMode === 'target-size'">
					<span>{{ tr.advanced.targetSizeMB }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.targetSizeMB" min="1" max="100000" placeholder="25" @blur="emit('validate')" />
				</label>
				<label v-else>
					<span>{{ tr.advanced.targetBitrate }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.targetVideoBitrateKbps" min="100" max="150000" step="200" placeholder="5000" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ pw.maxrate }}</span>
					<input type="number" :value="v.proCodec?.maxrateKbps" min="0" max="200000" step="200" placeholder="Auto" @input="(e) => { const n = Number((e.target as HTMLInputElement).value); ensureProCodec().maxrateKbps = n > 0 ? n : undefined; }" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ pw.bufsize }}</span>
					<input type="number" :value="v.proCodec?.bufsizeKbps" min="0" max="400000" step="500" placeholder="Auto" @input="(e) => { const n = Number((e.target as HTMLInputElement).value); ensureProCodec().bufsizeKbps = n > 0 ? n : undefined; }" @blur="emit('validate')" />
				</label>
				<label class="pro-check">
					<input type="checkbox" v-model="appStore.komorebi.video.twoPass" @change="emit('validate')" />
					<span>{{ st.proFilters.twoPass }} <KomorebiParamCoach param-key="twoPass" /></span>
				</label>
			</div>

			<!-- Dynamic Encoder-Native Controls -->
			<div class="pro-subbox">
				<div class="pro-subhead">⚙️ {{ resolvedEncoder }}</div>
				<div class="pro-grid">
					<label>
						<span>{{ pw.nativePreset }}</span>
						<select :value="v.proCodec?.nativePreset || ''" @change="(e) => { ensureProCodec().nativePreset = (e.target as HTMLSelectElement).value || undefined; emit('validate'); }">
							<option value="">Auto</option>
							<option v-for="p in nativePresetChoices" :key="p" :value="p">{{ p }}</option>
						</select>
					</label>
					<label v-if="profileChoices.length">
						<span>{{ pw.profile }}</span>
						<select :value="v.proCodec?.profile || 'auto'" @change="(e) => { ensureProCodec().profile = (e.target as HTMLSelectElement).value; emit('validate'); }">
							<option value="auto">Auto</option>
							<option v-for="p in profileChoices" :key="p.value" :value="p.value">{{ p.label }}</option>
						</select>
					</label>
					<label>
						<span>{{ pw.level }}</span>
						<select :value="v.proCodec?.level || 'auto'" @change="(e) => { ensureProCodec().level = (e.target as HTMLSelectElement).value; emit('validate'); }">
							<option value="auto">Auto</option>
							<option v-for="lv in ['3.1', '4.0', '4.1', '4.2', '5.0', '5.1', '5.2', '6.0']" :key="lv" :value="lv">{{ lv }}</option>
						</select>
					</label>
					<label v-if="resolvedEncoder === 'libx264' || resolvedEncoder === 'libx265'">
						<span>{{ pw.tune }}</span>
						<select :value="v.proCodec?.tune || 'auto'" @change="(e) => { ensureProCodec().tune = (e.target as HTMLSelectElement).value; emit('validate'); }">
							<option value="auto">Auto</option>
							<option value="film">film</option>
							<option value="animation">animation</option>
							<option value="grain">grain</option>
							<option value="stillimage">stillimage</option>
							<option value="fastdecode">fastdecode</option>
							<option value="zerolatency">zerolatency</option>
						</select>
					</label>
					<label>
						<span>{{ pw.gopFrames }}</span>
						<input type="number" :value="v.proCodec?.gopFrames" min="1" max="1200" placeholder="Auto (240)" @input="(e) => { const n = Number((e.target as HTMLInputElement).value); ensureProCodec().gopFrames = n > 0 ? n : undefined; }" />
					</label>
					<label>
						<span>{{ pw.bframes }}</span>
						<input type="number" :value="v.proCodec?.bframes" min="0" max="16" placeholder="Auto" @input="(e) => { const raw = (e.target as HTMLInputElement).value; ensureProCodec().bframes = raw === '' ? undefined : Number(raw); }" @blur="emit('validate')" />
					</label>
					<label v-if="resolvedEncoder === 'libx264' || resolvedEncoder === 'libx265'">
						<span>{{ pw.refs }}</span>
						<input type="number" :value="v.proCodec?.refs" min="1" max="16" placeholder="Auto" @input="(e) => { const n = Number((e.target as HTMLInputElement).value); ensureProCodec().refs = n > 0 ? n : undefined; }" />
					</label>
					<!-- Encoder-specific bonus knobs -->
					<label v-if="resolvedEncoder === 'libx265'">
						<span>x265 aq-mode (0–4)</span>
						<input type="number" :value="v.proCodec?.x265AqMode" min="0" max="4" placeholder="Auto" @input="(e) => { const raw = (e.target as HTMLInputElement).value; ensureProCodec().x265AqMode = raw === '' ? undefined : Number(raw); }" />
					</label>
					<label v-if="resolvedEncoder === 'libx265'" class="pro-check">
						<input type="checkbox" :checked="!!v.proCodec?.x265NoSao" @change="(e) => { ensureProCodec().x265NoSao = (e.target as HTMLInputElement).checked; }" />
						<span>x265 no-sao (保锐利细节)</span>
					</label>
					<label v-if="resolvedEncoder === 'libsvtav1'">
						<span>SVT-AV1 film-grain (0–50)</span>
						<input type="number" :value="v.proCodec?.svtFilmGrain" min="0" max="50" placeholder="0" @input="(e) => { const raw = (e.target as HTMLInputElement).value; ensureProCodec().svtFilmGrain = raw === '' ? undefined : Number(raw); }" />
					</label>
					<label v-if="resolvedEncoder.endsWith('_nvenc')">
						<span>NVENC rc-lookahead (0–32)</span>
						<input type="number" :value="v.proCodec?.nvencLookahead" min="0" max="32" placeholder="Auto" @input="(e) => { const raw = (e.target as HTMLInputElement).value; ensureProCodec().nvencLookahead = raw === '' ? undefined : Number(raw); }" />
					</label>
					<label v-if="resolvedEncoder === 'libx264' || resolvedEncoder === 'libx265' || resolvedEncoder === 'libsvtav1'">
						<span>{{ pw.privateParams }}</span>
						<input :value="v.proCodec?.privateEncoderParams || ''" placeholder="psy-rd=2.0:deblock=-1,-1" @input="(e) => { ensureProCodec().privateEncoderParams = (e.target as HTMLInputElement).value; }" @blur="emit('validate')" />
					</label>
				</div>
			</div>
		</div>

		<!-- TAB 2: Color Science & HDR with Live Mini Preview -->
		<div v-else-if="activeTab === 'color'" class="pro-pane pro-color-layout">
			<div class="color-controls">
				<div class="pro-chips-row">
					<button type="button" class="rec-chip" @click="applyColorStandard('sdr')">{{ pw.colorStdSdr }}</button>
					<button type="button" class="rec-chip" @click="applyColorStandard('hdr10')">{{ pw.colorStdHdr10 }}</button>
					<button type="button" class="rec-chip" @click="applyColorStandard('hlg')">{{ pw.colorStdHlg }}</button>
				</div>
				<div class="pro-grid">
					<label>
						<span>{{ pw.proPixFmt }} <KomorebiParamCoach param-key="pixelFormat" /></span>
						<select v-model="appStore.komorebi.video.proPixelFormat" @change="onProPixelFormatChange">
							<option value="auto">Auto</option>
							<option value="yuv420p">yuv420p (8-bit 4:2:0 通用)</option>
							<option value="yuv420p10le">yuv420p10le (10-bit 4:2:0 抗色带)</option>
							<option value="yuv422p10le">yuv422p10le (10-bit 4:2:2 母版)</option>
							<option value="yuv444p">yuv444p (8-bit 4:4:4 锐利文字)</option>
							<option value="yuv444p10le">yuv444p10le (10-bit 4:4:4 无损采样)</option>
						</select>
					</label>
					<label>
						<span>{{ pw.primaries }}</span>
						<select :value="v.color?.primaries || 'auto'" @change="(e) => { ensureColor().primaries = (e.target as HTMLSelectElement).value as any; emit('validate'); }">
							<option value="auto">Auto</option>
							<option value="bt709">BT.709 (SDR)</option>
							<option value="bt2020">BT.2020 (HDR)</option>
							<option value="smpte170m">SMPTE 170M</option>
						</select>
					</label>
					<label>
						<span>{{ pw.transfer }}</span>
						<select :value="v.color?.transfer || 'auto'" @change="(e) => { ensureColor().transfer = (e.target as HTMLSelectElement).value as any; emit('validate'); }">
							<option value="auto">Auto</option>
							<option value="bt709">BT.709</option>
							<option value="smpte2084">PQ (SMPTE 2084 / HDR10)</option>
							<option value="arib-std-b67">HLG (ARIB STD-B67)</option>
						</select>
					</label>
					<label>
						<span>{{ pw.matrix }}</span>
						<select :value="v.color?.matrix || 'auto'" @change="(e) => { ensureColor().matrix = (e.target as HTMLSelectElement).value as any; emit('validate'); }">
							<option value="auto">Auto</option>
							<option value="bt709">BT.709</option>
							<option value="bt2020nc">BT.2020nc</option>
							<option value="smpte170m">SMPTE 170M</option>
						</select>
					</label>
					<label>
						<span>{{ pw.colorRange }}</span>
						<select :value="v.color?.range || 'auto'" @change="(e) => { ensureColor().range = (e.target as HTMLSelectElement).value as any; emit('validate'); }">
							<option value="auto">Auto</option>
							<option value="tv">TV (Limited 16-235)</option>
							<option value="pc">PC (Full 0-255)</option>
						</select>
					</label>
					<label data-pro-field="hdrToSdr" class="pro-check" :class="{ 'pro-field-flash': focusedProField === 'hdrToSdr' }">
						<input type="checkbox" v-model="appStore.komorebi.video.hdrToSdr" @change="emit('validate')" />
						<span>{{ tr.advanced.hdrToSdr }} <KomorebiParamCoach param-key="hdrToSdr" /></span>
					</label>
					<label v-if="v.hdrToSdr">
						<span>{{ pw.tonemapAlgo }}</span>
						<select :value="v.color?.tonemapAlgorithm || 'hable'" @change="(e) => { ensureColor().tonemapAlgorithm = (e.target as HTMLSelectElement).value as any; }">
							<option value="hable">Hable (电影暗部)</option>
							<option value="reinhard">Reinhard (自然)</option>
							<option value="mobius">Mobius (平滑高光)</option>
							<option value="bt2390">BT.2390 (广播标准)</option>
						</select>
					</label>
					<label v-if="v.hdrToSdr">
						<span>{{ pw.tonemapNits }} ({{ v.color?.tonemapPeakNits ?? 100 }})</span>
						<input type="range" min="80" max="250" step="10" :value="v.color?.tonemapPeakNits ?? 100" @input="(e) => { ensureColor().tonemapPeakNits = Number((e.target as HTMLInputElement).value); }" />
					</label>
				</div>

				<!-- Live eq Sliders -->
				<div class="pro-grid eq-row">
					<label>
						<span>{{ ve.brightness }} ({{ (v.color?.brightness ?? 0).toFixed(2) }})</span>
						<input type="range" min="-0.4" max="0.4" step="0.02" :value="v.color?.brightness ?? 0" @input="(e) => { ensureColor().brightness = Number((e.target as HTMLInputElement).value); }" />
					</label>
					<label>
						<span>{{ ve.contrast }} ({{ (v.color?.contrast ?? 1).toFixed(2) }})</span>
						<input type="range" min="0.6" max="1.6" step="0.02" :value="v.color?.contrast ?? 1" @input="(e) => { ensureColor().contrast = Number((e.target as HTMLInputElement).value); }" />
					</label>
					<label>
						<span>{{ ve.saturation }} ({{ (v.color?.saturation ?? 1).toFixed(2) }})</span>
						<input type="range" min="0" max="2.0" step="0.05" :value="v.color?.saturation ?? 1" @input="(e) => { ensureColor().saturation = Number((e.target as HTMLInputElement).value); }" />
					</label>
					<label>
						<span>{{ ve.gamma }} ({{ (v.color?.gamma ?? 1).toFixed(2) }})</span>
						<input type="range" min="0.6" max="1.8" step="0.05" :value="v.color?.gamma ?? 1" @input="(e) => { ensureColor().gamma = Number((e.target as HTMLInputElement).value); }" />
					</label>
				</div>
			</div>

			<!-- Live Embedded Color Preview Card -->
			<div class="color-preview-card">
				<div class="cp-title">{{ pw.liveColorPreview }}</div>
				<div class="cp-frame">
					<img v-if="colorPreviewUrl" :src="colorPreviewUrl" :style="{ filter: colorCssPreviewFilter }" alt="Color Preview" />
					<div v-else class="cp-placeholder" :style="{ filter: colorCssPreviewFilter }">🎨</div>
				</div>
				<button type="button" class="rec-chip" @click="emit('openVisualEditor', 'color')">{{ ve.tabColor }} →</button>
			</div>
		</div>

		<!-- TAB 3: Ordered Filter Pipeline -->
		<div v-else-if="activeTab === 'pipeline'" class="pro-pane">
			<div class="pipeline-strip">
				<div class="pl-head">
					<span>{{ pw.pipelineTitle }}</span>
					<button type="button" class="rec-chip primary" @click="emit('openVisualEditor', 'mask')">{{ pw.openCanvasBtn }}</button>
				</div>
				<div class="pl-nodes">
					<span class="pl-node source">输入源</span>
					<template v-for="node in activePipelineNodes" :key="node.id">
						<span class="pl-arrow">→</span>
						<span class="pl-node-wrap" :class="node.kind">
							<button
								type="button"
								class="pl-node"
								:class="node.kind"
								@click="handlePipelineNodeClick(node)"
							>{{ node.label }}</button>
							<button
								type="button"
								class="pl-node-del"
								title="×"
								@click.stop="removePipelineNode(node)"
							>×</button>
						</span>
					</template>
					<span class="pl-arrow">→</span>
					<span class="pl-node out">{{ resolvedEncoder }}</span>
				</div>
			</div>

			<div class="pro-grid">
				<label data-pro-field="aspectRatio" :class="{ 'pro-field-flash': focusedProField === 'aspectRatio' }">
					<span>{{ tr.fields.aspectRatio }}</span>
					<select v-model="appStore.komorebi.video.aspectRatio" @change="emit('validate')">
						<option v-for="ar in resolvedAspectOptions" :key="ar.value" :value="ar.value">{{ ar.label }}</option>
					</select>
				</label>
				<label data-pro-field="resolution" :class="{ 'pro-field-flash': focusedProField === 'resolution' }">
					<span>{{ tr.fields.resolution }}</span>
					<select v-model="appStore.komorebi.video.resolution" @change="emit('validate')">
						<option v-for="r in resolutionOptions" :key="`${r.value}-${r.label}`" :value="r.value" :disabled="r.disabled">{{ r.label }}</option>
					</select>
				</label>
				<label v-if="v.resolution === 'custom'">
					<span>{{ tr.advanced.customWidth }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.customWidth" min="16" max="7680" step="2" placeholder="1920" @blur="emit('validate')" />
				</label>
				<label v-if="v.resolution === 'custom'">
					<span>{{ tr.advanced.customHeight }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.customHeight" min="16" max="4320" step="2" placeholder="1080" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ tr.advanced.scaleMode }}</span>
					<select v-model="appStore.komorebi.video.scaleMode">
						<option value="pad">{{ tr.advanced.scaleModePad }}</option>
						<option value="crop">{{ tr.advanced.scaleModeCrop }}</option>
						<option value="stretch">{{ tr.advanced.scaleModeStretch }}</option>
					</select>
				</label>
				<label>
					<span>{{ pw.scaleAlgo }}</span>
					<select v-model="appStore.komorebi.video.scaleAlgorithm">
						<option value="auto">Auto</option>
						<option value="lanczos">Lanczos (高清锐利推荐)</option>
						<option value="spline">Spline (柔和无振铃)</option>
						<option value="bicubic">Bicubic (均衡)</option>
						<option value="bilinear">Bilinear (快速)</option>
						<option value="area">Area (大幅缩小防摩尔纹)</option>
						<option value="neighbor">Neighbor (像素风无模糊)</option>
					</select>
				</label>
				<label data-pro-field="frameRate" :class="{ 'pro-field-flash': focusedProField === 'frameRate' }">
					<span>{{ tr.fields.frameRate }}</span>
					<select v-model="appStore.komorebi.video.frameRate" @change="() => { appStore.komorebi.video.gifFps = appStore.komorebi.video.frameRate; emit('validate'); }">
						<option v-for="f in resolvedFrameRateOptions" :key="String(f.value)" :value="f.value" :disabled="f.disabled">{{ f.label }}</option>
					</select>
				</label>
				<label data-pro-field="deband" :class="{ 'pro-field-flash': focusedProField === 'deband' }">
					<span>{{ st.proFilters.deband }} <KomorebiParamCoach param-key="deband" /></span>
					<select v-model="appStore.komorebi.video.debandMode">
						<option :value="undefined">{{ st.proFilters.strengthNone }}</option>
						<option value="light">{{ st.proFilters.strengthLight }}</option>
						<option value="strong">{{ st.proFilters.strengthStrong }}</option>
					</select>
				</label>
				<label data-pro-field="denoise" :class="{ 'pro-field-flash': focusedProField === 'denoise' }">
					<span>{{ st.proFilters.denoise }} <KomorebiParamCoach param-key="denoise" /></span>
					<select v-model="appStore.komorebi.video.denoiseMode">
						<option :value="undefined">{{ st.proFilters.strengthNone }}</option>
						<option value="light">{{ st.proFilters.strengthLight }}</option>
						<option value="strong">{{ st.proFilters.strengthStrong }}</option>
					</select>
				</label>
				<label v-if="v.denoiseMode && v.denoiseMode !== 'none'">
					<span>{{ pw.denoiseEngine }}</span>
					<select v-model="appStore.komorebi.video.denoiseEngine">
						<option value="hqdn3d">hqdn3d (高速实时)</option>
						<option value="nlmeans">nlmeans (电影级精细降噪)</option>
					</select>
				</label>
				<label data-pro-field="sharpen" :class="{ 'pro-field-flash': focusedProField === 'sharpen' }">
					<span>{{ pw.sharpenStrength }} ({{ (v.sharpenStrength ?? 0).toFixed(2) }}) <KomorebiParamCoach param-key="sharpen" /></span>
					<input type="range" min="0" max="1" step="0.05" :value="v.sharpenStrength ?? 0" @input="(e) => { const n = Number((e.target as HTMLInputElement).value); appStore.komorebi.video.sharpenStrength = n > 0 ? n : undefined; }" />
				</label>
				<label data-pro-field="hardsub" :class="{ 'pro-field-flash': focusedProField === 'hardsub' }">
					<span>{{ tr.advanced.burnSubtitle }}</span>
					<select v-model="appStore.komorebi.video.burnSubtitleMode" @change="emit('validate')">
						<option value="none">{{ tr.advanced.burnSubtitleNone }}</option>
						<option value="embedded">{{ tr.advanced.burnSubtitleEmbedded }}</option>
						<option value="external">{{ tr.advanced.burnSubtitleExternal }}</option>
					</select>
				</label>
				<label v-if="v.burnSubtitleMode === 'embedded'">
					<span>{{ tr.advanced.embeddedSubtitleIdx }}</span>
					<select v-model.number="appStore.komorebi.video.embeddedSubtitleIndex">
						<option v-for="s in detectedSubtitleStreams" :key="s.index" :value="s.index">{{ s.label }}</option>
						<option v-if="!detectedSubtitleStreams.length" :value="0">#0</option>
					</select>
				</label>
				<label v-if="v.burnSubtitleMode === 'external'">
					<span>{{ tr.advanced.externalSubtitlePath }}</span>
					<div class="pro-path">
						<input v-model="appStore.komorebi.video.externalSubtitlePath" placeholder="C:/sub.ass" @blur="emit('validate')" />
						<button type="button" @click="emit('chooseExternalSub')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label data-pro-field="deinterlace" class="pro-check" :class="{ 'pro-field-flash': focusedProField === 'deinterlace' }">
					<input type="checkbox" v-model="appStore.komorebi.video.deinterlace" />
					<span>{{ tr.advanced.deinterlace }} (bwdif)</span>
				</label>
				<label data-pro-field="customVf" :class="{ 'pro-field-flash': focusedProField === 'customVf' }">
					<span>{{ pw.customVf }}</span>
					<input v-model="appStore.komorebi.video.customVideoFilter" placeholder="unsharp=5:5:0.8" />
				</label>
			</div>
		</div>

		<!-- TAB 4: Streams, Audio Mastering & Muxing -->
		<div v-else-if="activeTab === 'audioMux'" class="pro-pane">
			<div class="streams-box">
				<div class="sb-title">{{ pw.streamsTitle }}</div>
				<div v-if="!inputInfo?.streams?.length" class="sb-empty">{{ pw.noStreams }}</div>
				<div v-else class="sb-list">
					<div v-for="(s, idx) in inputInfo.streams" :key="idx" class="sb-row">
						<span class="sb-tag" :class="s.type">{{ s.type.toUpperCase() }} #{{ idx }}</span>
						<strong>{{ (s.codec || '?').toUpperCase() }}</strong>
						<span class="sb-info">{{ s.infoText || s.resolution || '' }}</span>
					</div>
				</div>
			</div>

			<div class="pro-chips-row">
				<button type="button" class="rec-chip" @click="applyLufsPreset(-23, -1.5)">{{ pw.lufsBroadcast }}</button>
				<button type="button" class="rec-chip" @click="applyLufsPreset(-16, -1.5)">{{ pw.lufsPodcast }}</button>
				<button type="button" class="rec-chip" @click="applyLufsPreset(-14, -1.0)">{{ pw.lufsStream }}</button>
			</div>

			<div class="pro-grid">
				<label>
					<span>{{ tr.advanced.audioStream }}</span>
					<select v-model="appStore.komorebi.video.audioStreamIndex" @change="emit('validate')">
						<option value="auto">{{ tr.advanced.audioStreamAuto }}</option>
						<option value="all">{{ st.proFilters.audioStreamAll }}</option>
						<option v-for="s in detectedAudioStreams" :key="s.index" :value="s.index">{{ s.label }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.audioCodec }}</span>
					<select v-model="appStore.komorebi.video.audioCodec" @change="emit('validate')">
						<option value="auto">{{ tr.advanced.audioCodecAuto }}</option>
						<option value="copy">{{ tr.advanced.audioCodecCopy }}</option>
						<option value="aac">AAC</option>
						<option value="opus">Opus</option>
						<option value="mp3">MP3</option>
						<option value="flac">FLAC</option>
						<option value="ac3">AC3</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.audioBitrate }}</span>
					<select v-model="appStore.komorebi.video.audioBitrateKbps">
						<option :value="undefined">{{ tr.advanced.audioBitrateAuto }}</option>
						<option v-for="br in [64, 96, 128, 192, 256, 320]" :key="br" :value="br">{{ br }} kbps</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.audioChannels }}</span>
					<select v-model="appStore.komorebi.video.audioChannels" @change="emit('validate')">
						<option value="source">{{ tr.advanced.audioChannelsSource }}</option>
						<option :value="1">1.0 Mono</option>
						<option :value="2">2.0 Stereo</option>
						<option :value="3">2.1</option>
						<option :value="6">5.1 Surround</option>
						<option :value="8">7.1 Surround</option>
					</select>
				</label>
				<label>
					<span>{{ tr.advanced.audioSampleRate }}</span>
					<select v-model="appStore.komorebi.video.audioSampleRate" @change="emit('validate')">
						<option value="source">{{ tr.advanced.audioSampleRateSource }}</option>
						<option :value="22050">22050 Hz</option>
						<option :value="44100">44100 Hz</option>
						<option :value="48000">48000 Hz</option>
						<option :value="96000">96000 Hz</option>
					</select>
				</label>
				<label>
					<span>{{ st.proFilters.audioOffsetMs }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.audioOffsetMs" min="-5000" max="5000" step="50" placeholder="0" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ st.proFilters.audioFadeSec }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.audioFadeSec" min="0" max="15" step="0.5" placeholder="0" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ pw.fadeOutSec }}</span>
					<input type="number" v-model.number="appStore.komorebi.video.audioFadeOutSec" min="0" max="15" step="0.5" placeholder="0" @blur="emit('validate')" />
				</label>
				<label>
					<span>{{ pw.muxQueueSize }}</span>
					<select v-model="appStore.komorebi.video.maxMuxingQueueSize">
						<option :value="undefined">Auto</option>
						<option :value="1024">1024</option>
						<option :value="4096">4096</option>
						<option :value="9999">9999</option>
					</select>
				</label>
				<label class="pro-check"><input type="checkbox" v-model="appStore.komorebi.video.audioLoudnorm" @change="emit('validate')" /><span>{{ tr.advanced.audioLoudnorm }} ({{ v.loudnormTargetI ?? -16 }} LUFS)</span></label>
				<label class="pro-check"><input type="checkbox" v-model="appStore.komorebi.video.audioDenoise" @change="emit('validate')" /><span>{{ st.proFilters.audioDenoise }}</span></label>
				<label class="pro-check"><input type="checkbox" v-model="appStore.komorebi.video.audioTrimSilence" @change="emit('validate')" /><span>{{ st.proFilters.audioTrimSilence }}</span></label>
				<label class="pro-check"><input type="checkbox" v-model="appStore.komorebi.video.keepMetadata" /><span>{{ tr.advanced.keepMetadata }}</span></label>
				<label class="pro-check"><input type="checkbox" :checked="v.keepChapters !== false" @change="(e) => { appStore.komorebi.video.keepChapters = (e.target as HTMLInputElement).checked; }" /><span>{{ pw.keepChapters }}</span></label>
				<label class="pro-check"><input type="checkbox" v-model="appStore.komorebi.video.faststart" /><span>{{ tr.advanced.faststart }}</span></label>
			</div>

			<div class="pro-chips-row">
				<button v-if="selectedLocalVideoPaths.length >= 2" type="button" class="rec-chip" :disabled="powerToolBusy" @click="emit('concat')">{{ st.powerTools.concatBtn(selectedLocalVideoPaths.length) }}</button>
				<button v-if="filePath" type="button" class="rec-chip" :disabled="powerToolBusy" @click="emit('extractSubs')">{{ st.powerTools.extractSubsBtn }}</button>
				<button v-if="filePath" type="button" class="rec-chip" :disabled="powerToolBusy" @click="emit('contactSheet')">{{ st.powerTools.contactSheetBtn }}</button>
			</div>
		</div>

		<!-- TAB 5: Command X-Ray & CLI Sync -->
		<div v-else class="pro-pane">
			<div class="cli-row">
				<input v-model="cliInput" :placeholder="st.powerTools.importCliPrompt" @keydown.enter="importCliCommand" />
				<button type="button" class="rec-chip primary" @click="importCliCommand">{{ st.powerTools.importCliBtn }}</button>
			</div>
			<KomorebiCommandXRay
				v-if="previewArgs.length"
				:args="previewArgs"
				:full-command-text="previewCommandText"
				@highlight-field="handleXRayJump"
				@copy="emit('copyCmd')"
			/>
			<label class="extra-args-row">
				<span>{{ tr.advanced.extraFfmpegArgs }}</span>
				<input v-model="appStore.komorebi.video.extraFfmpegArgs" :placeholder="tr.advanced.extraArgsPlaceholder" @blur="emit('validate')" />
			</label>
		</div>

		<!-- Persistent Output Path & Naming Bar (always visible across all Pro tabs) -->
		<div class="pro-output-bar">
			<label class="pro-out-dir">
				<span>{{ tr.fields.outputDir }}</span>
				<div class="pro-path">
					<input v-model="appStore.komorebi.video.outputDir" :placeholder="tr.placeholders.outputToSourceDir" />
					<button
						v-if="appStore.komorebi.video.outputDir"
						type="button"
						class="pro-path-clear"
						title="×"
						@click="appStore.komorebi.video.outputDir = ''"
					>×</button>
					<button type="button" @click="emit('chooseOutputDir')">{{ tr.actions.choose }}</button>
				</div>
			</label>
			<label class="pro-out-name">
				<span>{{ tr.fields.outputName }}</span>
				<input v-model="appStore.komorebi.video.outputNameTemplate" :placeholder="tr.placeholders.videoOutputName" />
			</label>
		</div>
	</div>
</template>

<style lang="less" scoped>
.pro-workbench {
	display: flex;
	flex-direction: column;
	gap: 10px;
	text-align: left;
}
.pro-recipes {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
	padding: 7px 10px;
	border-radius: 9px;
	background: hwb(var(--primaryColor) / 0.06);
	border: 1px solid hwb(var(--primaryColor) / 0.18);
	.rec-label { font-size: 12px; font-weight: 700; color: hwb(var(--primaryColor)); }
}
.rec-chip {
	height: 26px;
	padding: 0 10px;
	border-radius: 999px;
	border: 1px solid hwb(var(--bg85) / 0.8);
	background: hwb(var(--bg100));
	color: var(--33);
	font-size: 11.5px;
	cursor: pointer;
	&:hover { border-color: hwb(var(--primaryColor)); color: hwb(var(--primaryColor)); }
	&.primary {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
		&:hover { color: #fff; filter: brightness(1.06); }
	}
}
.pro-tabs {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
	border-bottom: 1px solid hwb(var(--bg88) / 0.7);
	padding-bottom: 8px;
	button {
		height: 30px;
		padding: 0 11px;
		border-radius: 8px;
		border: 1px solid hwb(var(--bg88));
		background: hwb(var(--bg100) / 0.8);
		color: var(--44);
		font-size: 12px;
		cursor: pointer;
		em { font-style: normal; opacity: 0.85; }
		&.active {
			background: hwb(var(--primaryColor));
			border-color: hwb(var(--primaryColor));
			color: #fff;
			font-weight: 600;
		}
	}
	.pro-tab-cta {
		margin-left: auto;
		border-color: hwb(var(--primaryColor) / 0.45);
		color: hwb(var(--primaryColor));
		background: hwb(var(--primaryColor) / 0.08);
		font-weight: 600;
	}
}
.pro-pane {
	display: flex;
	flex-direction: column;
	gap: 10px;
}
.pro-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
	gap: 10px 12px;
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 12px;
		color: var(--44);
		select, input:not([type="checkbox"]):not([type="range"]) {
			height: 30px;
			padding: 0 8px;
			border-radius: 7px;
			border: 1px solid hwb(var(--bg85) / 0.85);
			background: hwb(var(--bg100));
			color: var(--22);
			font-size: 12.5px;
		}
		&.pro-check {
			flex-direction: row;
			align-items: center;
			gap: 6px;
			padding-top: 16px;
			color: var(--22);
			cursor: pointer;
		}
	}
}
.pro-visual-slider {
	padding: 9px 12px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	border: 1px solid hwb(var(--bg88) / 0.65);
	.pvs-head {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		margin-bottom: 4px;
		strong { color: hwb(var(--primaryColor)); font-size: 14px; }
	}
	input[type="range"] { width: 100%; }
	.pvs-marks {
		display: flex;
		justify-content: space-between;
		font-size: 10.5px;
		color: var(--66);
	}
}
.pro-subbox {
	padding: 10px 12px;
	border-radius: 9px;
	background: hwb(var(--bg96) / 0.75);
	border: 1px solid hwb(var(--bg88) / 0.6);
	.pro-subhead {
		font-size: 12px;
		font-weight: 700;
		color: var(--22);
		margin-bottom: 8px;
		font-family: Consolas, monospace;
	}
}
.pro-chips-row {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.pro-color-layout {
	display: grid;
	grid-template-columns: 1fr 220px;
	gap: 12px;
	@media (max-width: 780px) {
		grid-template-columns: 1fr;
	}
	.color-controls {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.color-preview-card {
		padding: 10px;
		border-radius: 10px;
		background: hwb(var(--bg95));
		border: 1px solid hwb(var(--bg88));
		display: flex;
		flex-direction: column;
		gap: 8px;
		align-items: center;
		.cp-title { font-size: 12px; font-weight: 600; align-self: flex-start; }
		.cp-frame {
			width: 100%;
			aspect-ratio: 16 / 9;
			border-radius: 7px;
			overflow: hidden;
			background: #0f172a;
			display: flex;
			align-items: center;
			justify-content: center;
			img { width: 100%; height: 100%; object-fit: cover; }
			.cp-placeholder { font-size: 28px; }
		}
	}
}
.pipeline-strip {
	padding: 9px 11px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	border: 1px solid hwb(var(--bg88) / 0.7);
	display: flex;
	flex-direction: column;
	gap: 7px;
	.pl-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		flex-wrap: wrap;
		font-size: 12px;
		font-weight: 600;
	}
	.pl-nodes {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 5px;
	}
	.pl-arrow { color: var(--66); font-size: 12px; }
	.pl-node-wrap {
		display: inline-flex;
		align-items: center;
		border-radius: 6px;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg100));
		overflow: hidden;
		transition: border-color 0.16s ease, box-shadow 0.16s ease;
		&.visual {
			background: hwb(var(--primaryColor) / 0.12);
			border-color: hwb(var(--primaryColor) / 0.45);
		}
		&:hover {
			border-color: hwb(var(--primaryColor));
			box-shadow: 0 2px 6px hwb(var(--primaryColor) / 0.16);
		}
		.pl-node {
			border: none;
			border-radius: 0;
			background: transparent;
			cursor: pointer;
			padding: 3px 6px 3px 8px;
			&:hover { color: hwb(var(--primaryColor)); }
		}
		.pl-node-del {
			border: none;
			border-left: 1px solid hwb(var(--bg85) / 0.7);
			background: transparent;
			color: var(--66);
			font-size: 12px;
			line-height: 1;
			padding: 3px 6px;
			cursor: pointer;
			&:hover {
				background: rgba(220, 38, 38, 0.14);
				color: #dc2626;
			}
		}
	}
	.pl-node {
		padding: 3px 8px;
		border-radius: 6px;
		font-size: 11px;
		font-family: Consolas, monospace;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg100));
		color: var(--33);
		&.visual {
			color: hwb(var(--primaryColor));
			font-weight: 600;
		}
		&.source, &.out { font-weight: 700; background: hwb(var(--bg92)); }
	}
}
.pro-field-flash {
	animation: proFieldHighlight 1.6s ease;
	border-radius: 7px;
	outline: 2px solid hwb(var(--primaryColor));
	outline-offset: 2px;
	background: hwb(var(--primaryColor) / 0.08);
}
@keyframes proFieldHighlight {
	0% { background: hwb(var(--primaryColor) / 0.24); }
	100% { background: transparent; }
}
.streams-box {
	padding: 9px 11px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	border: 1px solid hwb(var(--bg88) / 0.65);
	.sb-title { font-size: 12px; font-weight: 700; margin-bottom: 6px; }
	.sb-empty { font-size: 11.5px; color: var(--66); }
	.sb-list { display: flex; flex-direction: column; gap: 4px; max-height: 110px; overflow: auto; }
	.sb-row {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 11.5px;
		.sb-tag {
			padding: 1px 6px;
			border-radius: 4px;
			font-size: 10px;
			font-weight: 700;
			background: hwb(var(--primaryColor) / 0.14);
			color: hwb(var(--primaryColor));
		}
		.sb-info { color: var(--66); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	}
}
.pro-path {
	display: flex;
	gap: 5px;
	input { flex: 1 1 auto; min-width: 0; }
	button {
		height: 30px;
		padding: 0 9px;
		border-radius: 7px;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg96));
		color: var(--22);
		cursor: pointer;
		font-size: 11.5px;
		white-space: nowrap;
		&:hover { border-color: hwb(var(--primaryColor)); color: hwb(var(--primaryColor)); }
	}
	.pro-path-clear {
		padding: 0 7px;
		color: var(--66);
		&:hover { border-color: #dc2626; color: #dc2626; }
	}
}
.pro-output-bar {
	display: grid;
	grid-template-columns: minmax(260px, 1.45fr) minmax(200px, 1fr);
	gap: 10px 12px;
	padding: 10px 12px;
	border-radius: 9px;
	background: hwb(var(--bg96) / 0.85);
	border: 1px solid hwb(var(--bg88) / 0.75);
	@media (max-width: 680px) {
		grid-template-columns: 1fr;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 12px;
		color: var(--44);
		input {
			height: 30px;
			padding: 0 8px;
			border-radius: 7px;
			border: 1px solid hwb(var(--bg85) / 0.85);
			background: hwb(var(--bg100));
			color: var(--22);
			font-size: 12.5px;
		}
	}
}
.cli-row {
	display: flex;
	gap: 6px;
	input {
		flex: 1 1 auto;
		height: 30px;
		padding: 0 10px;
		border-radius: 7px;
		border: 1px solid hwb(var(--primaryColor) / 0.35);
		background: hwb(var(--bg100));
		color: var(--22);
		font-family: Consolas, monospace;
		font-size: 12px;
	}
}
.extra-args-row {
	display: flex;
	flex-direction: column;
	gap: 4px;
	font-size: 12px;
	input {
		height: 30px;
		padding: 0 10px;
		border-radius: 7px;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg100));
		color: var(--22);
		font-family: Consolas, monospace;
		font-size: 12px;
	}
}
</style>
