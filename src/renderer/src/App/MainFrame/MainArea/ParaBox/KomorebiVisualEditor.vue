<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import { formatTrimSeconds } from '@common/komorebiValidator';
import { parseTimeString } from '@common/utils';
import type {
	KomorebiColorConfig,
	KomorebiCropRect,
	KomorebiFlipMode,
	KomorebiPrivacyBox,
	KomorebiPrivacyStyle,
	KomorebiRotateMode,
	KomorebiWatermarkConfig,
} from '@common/komorebiPresets';
import nodeBridge from '@renderer/bridges/nodeBridge';
import Popup from '@renderer/components/Popup/Popup';

export type VisualEditorTab = 'mask' | 'crop' | 'watermark' | 'trim' | 'color';

const props = defineProps<{
	initialTab?: VisualEditorTab;
	taskId?: number;
	filePath?: string;
	durationSec?: number;
	sourceWidth?: number;
	sourceHeight?: number;
	saveHandler?: (payload: VisualEditorAppliedPayload) => Promise<{ ok: boolean; error?: string }>;
}>();

export interface VisualEditorAppliedPayload {
	taskId?: number;
	privacyBoxes?: KomorebiPrivacyBox[];
	cropRect?: KomorebiCropRect;
	watermark?: KomorebiWatermarkConfig;
	trimStart?: string;
	trimEnd?: string;
	trimModified: boolean;
	rotate: KomorebiRotateMode;
	flip: KomorebiFlipMode;
	color: KomorebiColorConfig;
}

const emit = defineEmits<{
	(e: 'close'): void;
	(e: 'applied', payload: VisualEditorAppliedPayload): void;
}>();

const appStore = useAppStore();
const t = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).visualEditor);

const activeTab = ref<VisualEditorTab>(props.initialTab || 'mask');
const decodedW = ref<number | undefined>(undefined);
const decodedH = ref<number | undefined>(undefined);
const frameIsHdr = ref(false);
const frameToneMapped = ref(false);
const hdrPreviewMode = ref<'auto' | 'raw'>('auto');
const userModifiedOverlays = ref(false);
const srcW = computed(() => decodedW.value || (props.sourceWidth && props.sourceWidth >= 32 ? props.sourceWidth : 1920));
const srcH = computed(() => decodedH.value || (props.sourceHeight && props.sourceHeight >= 32 ? props.sourceHeight : 1080));
const totalDur = computed(() => (props.durationSec && props.durationSec > 0.5 ? props.durationSec : 30));

const frameDataUrl = ref('');
const loadingFrame = ref(false);
const frameError = ref('');
const lastFrameTs = ref(0);
const scanningCrop = ref(false);
const canvasWrapRef = ref<HTMLDivElement | null>(null);
const wrapSize = ref({ w: 720, h: 400 });
const windowHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 800);
const stageRef = ref<HTMLDivElement | null>(null);
const hasVideoSource = computed(() => Boolean(props.filePath || props.taskId !== undefined));

// Exact 1:1 stage box fitted to true decoded display aspect ratio (eliminates internal letterbox/pillarbox offset on portrait/4:3/21:9 videos)
const stageBox = computed(() => {
	const maxW = Math.max(200, Math.min(820, wrapSize.value.w - 20));
	const maxH = Math.max(240, Math.min(410, Math.round(windowHeight.value * 0.46)));
	const aspect = srcW.value / Math.max(1, srcH.value);
	let w = maxW;
	let h = w / aspect;
	if (h > maxH) {
		h = maxH;
		w = h * aspect;
	}
	return { w: Math.max(80, Math.round(w)), h: Math.max(80, Math.round(h)) };
});

// Working local copies so Cancel never pollutes preset
interface PctBox {
	id: string;
	xPct: number;
	yPct: number;
	wPct: number;
	hPct: number;
	style: KomorebiPrivacyStyle;
	strength: number;
}

const getInitialTargetVideoPreset = () => {
	if (props.taskId !== undefined) {
		const task = appStore.currentServer?.data.tasks[props.taskId];
		if (task?.after?.extra?.komorebiWorkflow === 'video-compress' && task.after.extra.komorebiPreset) {
			return task.after.extra.komorebiPreset;
		}
	}
	return appStore.komorebi.video;
};

const initMasks = (): PctBox[] => {
	const srcPreset = getInitialTargetVideoPreset();
	const existing = srcPreset.privacyBoxes || [];
	const legacy = (!existing.length && srcPreset.watermark?.mode === 'blur' && srcPreset.watermark.blurRect)
		? [{ ...srcPreset.watermark.blurRect, style: 'blur' as const, strength: 5 }]
		: [];
	return [...existing, ...legacy].slice(0, 8).map((b, idx) => ({
		id: b.id || `mask-${Date.now()}-${idx}`,
		xPct: Math.max(0, Math.min(95, (b.x / srcW.value) * 100)),
		yPct: Math.max(0, Math.min(95, (b.y / srcH.value) * 100)),
		wPct: Math.max(4, Math.min(100, (b.width / srcW.value) * 100)),
		hPct: Math.max(4, Math.min(100, (b.height / srcH.value) * 100)),
		style: b.style || 'blur',
		strength: b.strength || 5,
	}));
};

const masks = ref<PctBox[]>(initMasks());
const selectedMaskId = ref<string>(masks.value[0]?.id || '');
const defaultMaskStyle = ref<KomorebiPrivacyStyle>('mosaic');
const defaultMaskStrength = ref<number>(5);

const activeMask = computed(() => masks.value.find((m) => m.id === selectedMaskId.value) || null);

// Crop state in percent (0-100)
const initCrop = () => {
	const c = getInitialTargetVideoPreset().cropRect;
	if (!c || c.width < 16 || c.height < 16) {
		return { x: 0, y: 0, w: 100, h: 100, enabled: false };
	}
	return {
		x: Math.max(0, Math.min(90, (c.x / srcW.value) * 100)),
		y: Math.max(0, Math.min(90, (c.y / srcH.value) * 100)),
		w: Math.max(10, Math.min(100, (c.width / srcW.value) * 100)),
		h: Math.max(10, Math.min(100, (c.height / srcH.value) * 100)),
		enabled: true,
	};
};
const cropState = ref(initCrop());
const cropAspectLock = ref<number | null>(null);

// Watermark state
const positionToPercent = (pos?: string): { x: number; y: number } => {
	switch (pos) {
		case 'top-left': return { x: 14, y: 12 };
		case 'top-right': return { x: 86, y: 12 };
		case 'bottom-left': return { x: 14, y: 88 };
		case 'center': return { x: 50, y: 50 };
		case 'bottom-right':
		default: return { x: 86, y: 88 };
	}
};
const initWm = (): KomorebiWatermarkConfig => {
	const w = getInitialTargetVideoPreset().watermark;
	const fallbackPos = positionToPercent(w?.position);
	return {
		mode: w && (w.mode === 'text' || w.mode === 'image') ? w.mode : 'none',
		text: w?.text || 'Komorebi',
		imagePath: w?.imagePath || '',
		position: w?.position || 'bottom-right',
		xPercent: typeof w?.xPercent === 'number' ? w.xPercent : fallbackPos.x,
		yPercent: typeof w?.yPercent === 'number' ? w.yPercent : fallbackPos.y,
		color: w?.color || '#ffffff',
		opacity: typeof w?.opacity === 'number' ? w.opacity : 0.82,
		fontSize: typeof w?.fontSize === 'number' ? w.fontSize : 28,
	};
};
const wmState = ref<KomorebiWatermarkConfig>(initWm());

// Trim state (seconds)
const hasKnownDuration = computed(() => Boolean(props.durationSec && props.durationSec > 0.5));
const parseInitSec = (raw?: string, fallback = 0) => {
	if (!raw?.trim()) return fallback;
	const parsed = parseTimeString(raw.trim());
	if (!Number.isFinite(parsed) || parsed < 0) return fallback;
	return hasKnownDuration.value ? Math.min(totalDur.value, parsed) : parsed;
};
const userModifiedTrim = ref(false);
const trimStartSec = ref(parseInitSec(getInitialTargetVideoPreset().trimStart, 0));
const trimEndSec = ref(parseInitSec(getInitialTargetVideoPreset().trimEnd, totalDur.value));

watch(totalDur, (nextDur) => {
	if (!userModifiedTrim.value && !getInitialTargetVideoPreset().trimEnd?.trim()) {
		trimEndSec.value = nextDur;
	} else if (hasKnownDuration.value) {
		trimEndSec.value = Math.min(nextDur, trimEndSec.value);
	}
	trimStartSec.value = Math.min(Math.max(0, trimEndSec.value - 0.5), trimStartSec.value);
});

// Rotate / Flip / Color state
const initColor = () => {
	const c = getInitialTargetVideoPreset().color;
	return {
		brightness: c?.brightness ?? 0,
		contrast: c?.contrast ?? 1,
		saturation: c?.saturation ?? 1,
		gamma: c?.gamma ?? 1,
	};
};
const rotateState = ref<KomorebiRotateMode>(getInitialTargetVideoPreset().rotate || 'none');
const flipState = ref<KomorebiFlipMode>(getInitialTargetVideoPreset().flip || 'none');
const colorState = ref<Required<Pick<KomorebiColorConfig, 'brightness' | 'contrast' | 'saturation' | 'gamma'>>>(initColor());
const saving = ref(false);
const saveError = ref('');

const previewCssTransform = computed(() => {
	// Only apply CSS rotation/flip preview on the Color/Rotate tab; Mask/Crop tabs strictly stay in FFmpeg's pre-rotate source coordinate space
	if (activeTab.value !== 'color') return '';
	const parts: string[] = [];
	if (rotateState.value !== 'none') parts.push(`rotate(${rotateState.value}deg)`);
	if (flipState.value === 'hflip') parts.push('scaleX(-1)');
	if (flipState.value === 'vflip') parts.push('scaleY(-1)');
	return parts.join(' ');
});

const gammaFilterId = `ve-gamma-${Math.random().toString(36).slice(2, 8)}`;
const gammaExponent = computed(() => {
	const g = Math.max(0.5, Math.min(2.5, Number(colorState.value.gamma) || 1));
	return Number((1 / g).toFixed(4));
});

const previewCssFilter = computed(() => {
	const b = 1 + colorState.value.brightness;
	const c = colorState.value.contrast;
	const s = colorState.value.saturation;
	const gPart = Math.abs((colorState.value.gamma ?? 1) - 1) >= 0.01 ? ` url(#${gammaFilterId})` : '';
	return `brightness(${b.toFixed(2)}) contrast(${c.toFixed(2)}) saturate(${s.toFixed(2)})${gPart}`;
});

let frameDebounce: ReturnType<typeof setTimeout> | null = null;
let frameRequestSeq = 0;
const loadFrameAt = async (ts: number) => {
	const server = appStore.currentServer;
	lastFrameTs.value = ts;
	const reqSeq = ++frameRequestSeq;
	if (!server?.entity || (!props.filePath && props.taskId === undefined)) {
		frameError.value = '';
		loadingFrame.value = false;
		return;
	}
	loadingFrame.value = true;
	frameError.value = '';
	try {
		const res = await server.entity.extractPreviewFrame({
			taskId: props.taskId,
			filePath: props.filePath,
			timestampSec: ts,
			hdrPreview: hdrPreviewMode.value,
			tonemapAlgorithm: appStore.komorebi.video.color?.tonemapAlgorithm,
			tonemapPeakNits: appStore.komorebi.video.color?.tonemapPeakNits,
		});
		if (reqSeq !== frameRequestSeq) return;
		if (res?.dataUrl) {
			const prevW = srcW.value;
			const prevH = srcH.value;
			if (res.sourceWidth && res.sourceWidth >= 32 && res.sourceHeight && res.sourceHeight >= 32) {
				decodedW.value = res.sourceWidth;
				decodedH.value = res.sourceHeight;
				// If initial props had coded (unrotated) dimensions and user hasn't dragged yet, re-project stored pixel overlays onto true display dimensions
				if (!userModifiedOverlays.value && (res.sourceWidth !== prevW || res.sourceHeight !== prevH)) {
					masks.value = initMasks();
					cropState.value = initCrop();
				}
			}
			frameIsHdr.value = Boolean(res.isHdr);
			frameToneMapped.value = Boolean(res.hdrToneMapped);
			frameDataUrl.value = res.dataUrl;
		} else {
			frameError.value = t.value.frameError;
		}
	} catch (err: any) {
		if (reqSeq !== frameRequestSeq) return;
		frameError.value = err?.message || t.value.frameError;
	} finally {
		if (reqSeq === frameRequestSeq) {
			loadingFrame.value = false;
		}
	}
};

const scheduleFrameLoad = (ts: number) => {
	if (frameDebounce) clearTimeout(frameDebounce);
	frameDebounce = setTimeout(() => {
		void loadFrameAt(ts);
	}, 180);
};

// Pointer interaction state
type DragKind = 'new-mask' | 'move-mask' | 'resize-mask' | 'move-crop' | 'resize-crop-br' | 'resize-crop-tl' | 'move-wm';
let drag: {
	kind: DragKind;
	startX: number;
	startY: number;
	origX: number;
	origY: number;
	origW: number;
	origH: number;
	targetId?: string;
} | null = null;

const getRelPct = (e: MouseEvent) => {
	const el = stageRef.value;
	if (!el) return { x: 0, y: 0 };
	const rect = el.getBoundingClientRect();
	const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100));
	const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / Math.max(1, rect.height)) * 100));
	return { x, y };
};

const onStageMouseDown = (e: MouseEvent) => {
	if (activeTab.value !== 'mask') return;
	if (masks.value.length >= 8) return;
	userModifiedOverlays.value = true;
	const pt = getRelPct(e);
	const id = `mask-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
	const box: PctBox = {
		id,
		xPct: pt.x,
		yPct: pt.y,
		wPct: 2,
		hPct: 2,
		style: defaultMaskStyle.value,
		strength: defaultMaskStrength.value,
	};
	masks.value.push(box);
	selectedMaskId.value = id;
	drag = { kind: 'new-mask', startX: pt.x, startY: pt.y, origX: pt.x, origY: pt.y, origW: 2, origH: 2, targetId: id };
};

const startMaskMove = (e: MouseEvent, box: PctBox) => {
	e.stopPropagation();
	userModifiedOverlays.value = true;
	selectedMaskId.value = box.id;
	const pt = getRelPct(e);
	drag = { kind: 'move-mask', startX: pt.x, startY: pt.y, origX: box.xPct, origY: box.yPct, origW: box.wPct, origH: box.hPct, targetId: box.id };
};

const startMaskResize = (e: MouseEvent, box: PctBox) => {
	e.stopPropagation();
	userModifiedOverlays.value = true;
	selectedMaskId.value = box.id;
	const pt = getRelPct(e);
	drag = { kind: 'resize-mask', startX: pt.x, startY: pt.y, origX: box.xPct, origY: box.yPct, origW: box.wPct, origH: box.hPct, targetId: box.id };
};

const startCropDrag = (e: MouseEvent, kind: 'move-crop' | 'resize-crop-br' | 'resize-crop-tl') => {
	e.stopPropagation();
	userModifiedOverlays.value = true;
	cropState.value.enabled = true;
	const pt = getRelPct(e);
	drag = { kind, startX: pt.x, startY: pt.y, origX: cropState.value.x, origY: cropState.value.y, origW: cropState.value.w, origH: cropState.value.h };
};

const startWmDrag = (e: MouseEvent) => {
	e.stopPropagation();
	const pt = getRelPct(e);
	drag = {
		kind: 'move-wm',
		startX: pt.x,
		startY: pt.y,
		origX: wmState.value.xPercent ?? 82,
		origY: wmState.value.yPercent ?? 88,
		origW: 0,
		origH: 0,
	};
};

const onWindowMouseMove = (e: MouseEvent) => {
	if (!drag) return;
	const pt = getRelPct(e);
	const dx = pt.x - drag.startX;
	const dy = pt.y - drag.startY;

	if (drag.kind === 'new-mask') {
		const box = masks.value.find((m) => m.id === drag!.targetId);
		if (!box) return;
		box.xPct = Math.min(drag.origX, pt.x);
		box.yPct = Math.min(drag.origY, pt.y);
		box.wPct = Math.max(3, Math.abs(pt.x - drag.origX));
		box.hPct = Math.max(3, Math.abs(pt.y - drag.origY));
	} else if (drag.kind === 'move-mask') {
		const box = masks.value.find((m) => m.id === drag!.targetId);
		if (!box) return;
		box.xPct = Math.max(0, Math.min(100 - box.wPct, drag.origX + dx));
		box.yPct = Math.max(0, Math.min(100 - box.hPct, drag.origY + dy));
	} else if (drag.kind === 'resize-mask') {
		const box = masks.value.find((m) => m.id === drag!.targetId);
		if (!box) return;
		box.wPct = Math.max(4, Math.min(100 - box.xPct, drag.origW + dx));
		box.hPct = Math.max(4, Math.min(100 - box.yPct, drag.origH + dy));
	} else if (drag.kind === 'move-crop') {
		cropState.value.x = Math.max(0, Math.min(100 - cropState.value.w, drag.origX + dx));
		cropState.value.y = Math.max(0, Math.min(100 - cropState.value.h, drag.origY + dy));
	} else if (drag.kind === 'resize-crop-br') {
		const maxW = Math.max(10, 100 - cropState.value.x);
		const maxH = Math.max(10, 100 - cropState.value.y);
		let nextW = Math.max(10, Math.min(maxW, drag.origW + dx));
		let nextH = Math.max(10, Math.min(maxH, drag.origH + dy));
		if (cropAspectLock.value) {
			const srcRatio = srcW.value / srcH.value;
			nextH = (nextW * srcRatio) / cropAspectLock.value;
			if (nextH > maxH) {
				nextH = maxH;
				nextW = (nextH * cropAspectLock.value) / srcRatio;
			}
			if (nextW > maxW) {
				nextW = maxW;
				nextH = (nextW * srcRatio) / cropAspectLock.value;
			}
		}
		cropState.value.w = Math.max(10, Math.min(maxW, nextW));
		cropState.value.h = Math.max(10, Math.min(maxH, nextH));
	} else if (drag.kind === 'resize-crop-tl') {
		const anchorRight = drag.origX + drag.origW;
		const anchorBottom = drag.origY + drag.origH;
		let newW = Math.max(10, Math.min(anchorRight, anchorRight - (drag.origX + dx)));
		let newH = Math.max(10, Math.min(anchorBottom, anchorBottom - (drag.origY + dy)));
		if (cropAspectLock.value) {
			const srcRatio = srcW.value / srcH.value;
			newH = (newW * srcRatio) / cropAspectLock.value;
			if (newH > anchorBottom) {
				newH = anchorBottom;
				newW = (newH * cropAspectLock.value) / srcRatio;
			}
			if (newW > anchorRight) {
				newW = anchorRight;
				newH = (newW * srcRatio) / cropAspectLock.value;
			}
			newW = Math.max(10, newW);
			newH = Math.max(10, newH);
		}
		cropState.value.w = newW;
		cropState.value.h = newH;
		cropState.value.x = Math.max(0, anchorRight - newW);
		cropState.value.y = Math.max(0, anchorBottom - newH);
	} else if (drag.kind === 'move-wm') {
		wmState.value.xPercent = Math.round(Math.max(4, Math.min(96, drag.origX + dx)) * 10) / 10;
		wmState.value.yPercent = Math.round(Math.max(4, Math.min(96, drag.origY + dy)) * 10) / 10;
	}
};

const onWindowMouseUp = () => {
	if (drag?.kind === 'new-mask') {
		const idx = masks.value.findIndex((m) => m.id === drag!.targetId);
		if (idx >= 0 && masks.value[idx].wPct < 3.5 && masks.value[idx].hPct < 3.5) {
			// Single click creates a handy default 18%x12% box right where clicked
			masks.value[idx].wPct = Math.min(18, 100 - masks.value[idx].xPct);
			masks.value[idx].hPct = Math.min(12, 100 - masks.value[idx].yPct);
		}
	}
	drag = null;
};

const removeMask = (id: string) => {
	userModifiedOverlays.value = true;
	masks.value = masks.value.filter((m) => m.id !== id);
	if (selectedMaskId.value === id) {
		selectedMaskId.value = masks.value[0]?.id || '';
	}
};

const applyAspectLock = (ratio: number | null) => {
	cropAspectLock.value = ratio;
	if (!ratio) return;
	userModifiedOverlays.value = true;
	cropState.value.enabled = true;
	const srcRatio = srcW.value / srcH.value;
	if (ratio > srcRatio) {
		const w = 100;
		const h = (w * srcRatio) / ratio;
		cropState.value = { x: 0, y: (100 - h) / 2, w, h, enabled: true };
	} else {
		const h = 100;
		const w = (h * ratio) / srcRatio;
		cropState.value = { x: (100 - w) / 2, y: 0, w, h, enabled: true };
	}
};

const autoSnapBlackBars = async () => {
	const server = appStore.currentServer;
	if (!server?.entity || (!props.filePath && props.taskId === undefined) || scanningCrop.value) return;
	scanningCrop.value = true;
	try {
		const res = await server.entity.detectCropBars({
			taskId: props.taskId,
			filePath: props.filePath,
			durationSec: props.durationSec,
			sourceWidth: srcW.value,
			sourceHeight: srcH.value,
		});
		if (res.detected && res.cropRect) {
			if (res.sourceWidth && res.sourceWidth >= 32 && res.sourceHeight && res.sourceHeight >= 32) {
				decodedW.value = res.sourceWidth;
				decodedH.value = res.sourceHeight;
			}
			userModifiedOverlays.value = true;
			cropAspectLock.value = null;
			cropState.value = {
				x: (res.cropRect.x / srcW.value) * 100,
				y: (res.cropRect.y / srcH.value) * 100,
				w: (res.cropRect.width / srcW.value) * 100,
				h: (res.cropRect.height / srcH.value) * 100,
				enabled: true,
			};
			Popup({ message: getKomorebiStudioText(appStore.frontendSettings.language).doctor.cropFound(res.cropRect.width, res.cropRect.height, res.savedPercent || 0), level: 1 });
		} else {
			Popup({ message: getKomorebiStudioText(appStore.frontendSettings.language).doctor.cropNone, level: 0 });
		}
	} catch (err: any) {
		Popup({ message: err?.message || String(err), level: 3 });
	} finally {
		scanningCrop.value = false;
	}
};

const pickWmLogo = async () => {
	const files = (await nodeBridge.showOpenDialog({
		properties: ['openFile'],
		filters: [{ name: 'Images', extensions: ['png', 'webp', 'jpg', 'jpeg'] }],
	})) || [];
	if (files[0]) {
		wmState.value.imagePath = files[0];
		wmState.value.mode = 'image';
	}
};

const rotateStep = (dir: -1 | 1) => {
	const order: KomorebiRotateMode[] = ['none', '90', '180', '270'];
	const idx = order.indexOf(rotateState.value);
	rotateState.value = order[(idx + dir + 4) % 4];
};

const computedCropPixels = computed<KomorebiCropRect | undefined>(() => {
	if (!cropState.value.enabled) return undefined;
	if (cropState.value.x <= 0.5 && cropState.value.y <= 0.5 && cropState.value.w >= 99 && cropState.value.h >= 99) {
		return undefined;
	}
	const floorEven = (n: number) => Math.max(16, Math.floor(n / 2) * 2);
	const x = Math.max(0, Math.min(Math.max(0, srcW.value - 16), Math.floor(((cropState.value.x / 100) * srcW.value) / 2) * 2));
	const y = Math.max(0, Math.min(Math.max(0, srcH.value - 16), Math.floor(((cropState.value.y / 100) * srcH.value) / 2) * 2));
	const maxW = Math.max(16, srcW.value - x);
	const maxH = Math.max(16, srcH.value - y);
	return {
		x,
		y,
		width: floorEven(Math.min(maxW, (cropState.value.w / 100) * srcW.value)),
		height: floorEven(Math.min(maxH, (cropState.value.h / 100) * srcH.value)),
	};
});

const applyAndClose = async () => {
	if (saving.value) return;
	const floorEven = (n: number) => Math.max(16, Math.floor(n / 2) * 2);
	const boxes: KomorebiPrivacyBox[] = masks.value.map((m) => {
		const x = Math.max(0, Math.min(Math.max(0, srcW.value - 16), Math.floor(((m.xPct / 100) * srcW.value) / 2) * 2));
		const y = Math.max(0, Math.min(Math.max(0, srcH.value - 16), Math.floor(((m.yPct / 100) * srcH.value) / 2) * 2));
		const maxW = Math.max(16, srcW.value - x);
		const maxH = Math.max(16, srcH.value - y);
		return {
			id: m.id,
			x,
			y,
			width: floorEven(Math.min(maxW, (m.wPct / 100) * srcW.value)),
			height: floorEven(Math.min(maxH, (m.hPct / 100) * srcH.value)),
			style: m.style,
			strength: m.strength,
		};
	});
	const nextBoxes = boxes.length ? boxes : undefined;
	const nextCrop = computedCropPixels.value;
	const nextWatermark: KomorebiWatermarkConfig = wmState.value.mode === 'none'
		? { mode: 'none' }
		: { ...wmState.value };
	const nextTrimStart = trimStartSec.value > 0.1 ? formatTrimSeconds(trimStartSec.value) : '';
	const nextTrimEnd = trimEndSec.value < totalDur.value - 0.1 ? formatTrimSeconds(trimEndSec.value) : '';
	const nextColor: KomorebiColorConfig = {
		...(getInitialTargetVideoPreset().color || {}),
		...colorState.value,
	};
	const payload: VisualEditorAppliedPayload = {
		taskId: props.taskId,
		privacyBoxes: nextBoxes,
		cropRect: nextCrop,
		watermark: nextWatermark,
		trimStart: userModifiedTrim.value ? nextTrimStart : undefined,
		trimEnd: userModifiedTrim.value ? nextTrimEnd : undefined,
		trimModified: userModifiedTrim.value,
		rotate: rotateState.value,
		flip: flipState.value,
		color: nextColor,
	};
	if (props.saveHandler) {
		saving.value = true;
		saveError.value = '';
		try {
			const res = await props.saveHandler(payload);
			if (!res?.ok) {
				saveError.value = res?.error || '保存失败：任务可能已开始运行或不可编辑，请停止任务后再试。';
				return;
			}
			emit('close');
		} finally {
			saving.value = false;
		}
		return;
	}
	emit('applied', payload);
	emit('close');
};

const toggleHdrPreview = () => {
	hdrPreviewMode.value = hdrPreviewMode.value === 'auto' ? 'raw' : 'auto';
	void loadFrameAt(lastFrameTs.value);
};

watch(() => [props.filePath, props.taskId] as const, () => {
	frameDataUrl.value = '';
	frameError.value = '';
	saveError.value = '';
	decodedW.value = undefined;
	decodedH.value = undefined;
	frameIsHdr.value = false;
	frameToneMapped.value = false;
	userModifiedOverlays.value = false;
	userModifiedTrim.value = false;
	const targetPreset = getInitialTargetVideoPreset();
	masks.value = initMasks();
	selectedMaskId.value = masks.value[0]?.id || '';
	cropState.value = initCrop();
	cropAspectLock.value = null;
	wmState.value = initWm();
	trimStartSec.value = parseInitSec(targetPreset.trimStart, 0);
	trimEndSec.value = parseInitSec(targetPreset.trimEnd, totalDur.value);
	rotateState.value = targetPreset.rotate || 'none';
	flipState.value = targetPreset.flip || 'none';
	colorState.value = initColor();
	if (hasVideoSource.value) {
		void loadFrameAt(trimStartSec.value > 0 ? trimStartSec.value : (totalDur.value > 4 ? Math.round(totalDur.value * 0.3 * 10) / 10 : 0));
	}
});

const onWindowResize = () => {
	windowHeight.value = window.innerHeight;
};

let wrapResizeObserver: ResizeObserver | null = null;
onMounted(() => {
	window.addEventListener('mousemove', onWindowMouseMove);
	window.addEventListener('mouseup', onWindowMouseUp);
	window.addEventListener('resize', onWindowResize);
	if (canvasWrapRef.value && typeof ResizeObserver !== 'undefined') {
		wrapResizeObserver = new ResizeObserver((entries) => {
			const rect = entries[0]?.contentRect;
			if (rect && rect.width > 0) {
				wrapSize.value = { w: rect.width, h: rect.height };
			}
		});
		wrapResizeObserver.observe(canvasWrapRef.value);
	}
	void loadFrameAt(trimStartSec.value > 0 ? trimStartSec.value : (totalDur.value > 4 ? Math.round(totalDur.value * 0.3 * 10) / 10 : 0));
});

onBeforeUnmount(() => {
	window.removeEventListener('mousemove', onWindowMouseMove);
	window.removeEventListener('mouseup', onWindowMouseUp);
	window.removeEventListener('resize', onWindowResize);
	wrapResizeObserver?.disconnect();
	wrapResizeObserver = null;
	if (frameDebounce) clearTimeout(frameDebounce);
});
</script>

<template>
	<Teleport to="body">
		<div class="ve-backdrop" @click.self="emit('close')">
		<svg width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">
			<defs>
				<filter :id="gammaFilterId" color-interpolation-filters="sRGB">
					<feComponentTransfer>
						<feFuncR type="gamma" :exponent="gammaExponent" />
						<feFuncG type="gamma" :exponent="gammaExponent" />
						<feFuncB type="gamma" :exponent="gammaExponent" />
					</feComponentTransfer>
				</filter>
			</defs>
		</svg>
		<div class="ve-modal">
			<header class="ve-head">
				<div>
					<h3>{{ t.title }}</h3>
					<p>{{ t.subtitle }} · {{ srcW }}×{{ srcH }}</p>
				</div>
				<div class="ve-head-right">
					<button
						v-if="frameIsHdr"
						type="button"
						class="ve-hdr-badge"
						:class="{ active: frameToneMapped }"
						@click="toggleHdrPreview"
					>
						HDR {{ frameToneMapped ? '色彩映射: 开' : '原始画面' }}
					</button>
					<button type="button" class="ve-close" @click="emit('close')">×</button>
				</div>
			</header>

			<div class="ve-tabs">
				<button type="button" :class="{ active: activeTab === 'mask' }" @click="activeTab = 'mask'">
					{{ t.tabMask }} <em v-if="masks.length">({{ masks.length }})</em>
				</button>
				<button type="button" :class="{ active: activeTab === 'crop' }" @click="activeTab = 'crop'">
					{{ t.tabCrop }} <em v-if="computedCropPixels">●</em>
				</button>
				<button type="button" :class="{ active: activeTab === 'watermark' }" @click="activeTab = 'watermark'">
					{{ t.tabWatermark }} <em v-if="wmState.mode !== 'none'">●</em>
				</button>
				<button type="button" :class="{ active: activeTab === 'trim' }" @click="activeTab = 'trim'">
					{{ t.tabTrim }}
				</button>
				<button type="button" :class="{ active: activeTab === 'color' }" @click="activeTab = 'color'">
					{{ t.tabColor }}
				</button>
			</div>

			<!-- Tool-specific compact controls above canvas -->
			<div class="ve-toolbar">
				<template v-if="activeTab === 'mask'">
					<span class="ve-hint">{{ t.maskHint }}</span>
					<div class="ve-tool-row">
						<button
							v-for="st in ([{ v: 'mosaic', l: t.styleMosaic }, { v: 'blur', l: t.styleBlur }, { v: 'solid', l: t.styleSolid }] as const)"
							:key="st.v"
							type="button"
							class="ve-chip"
							:class="{ active: (activeMask ? activeMask.style : defaultMaskStyle) === st.v }"
							@click="() => { defaultMaskStyle = st.v; if (activeMask) activeMask.style = st.v; }"
						>{{ st.l }}</button>
						<label class="ve-slider-inline" v-if="(activeMask ? activeMask.style : defaultMaskStyle) !== 'solid'">
							<span>{{ t.strength }}: {{ activeMask ? activeMask.strength : defaultMaskStrength }}</span>
							<input
								type="range"
								min="1"
								max="10"
								:value="activeMask ? activeMask.strength : defaultMaskStrength"
								@input="(e) => { const v = Number((e.target as HTMLInputElement).value); defaultMaskStrength = v; if (activeMask) activeMask.strength = v; }"
							/>
						</label>
						<button v-if="masks.length" type="button" class="ve-chip danger" @click="() => { userModifiedOverlays = true; masks = []; selectedMaskId = ''; }">{{ t.clearMasks }}</button>
					</div>
				</template>

				<template v-else-if="activeTab === 'crop'">
					<span class="ve-hint">{{ t.cropHint }}</span>
					<div class="ve-tool-row">
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === null }" @click="applyAspectLock(null)">{{ t.ratioFree }}</button>
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === 16 / 9 }" @click="applyAspectLock(16 / 9)">16:9</button>
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === 9 / 16 }" @click="applyAspectLock(9 / 16)">9:16</button>
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === 1 }" @click="applyAspectLock(1)">1:1</button>
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === 4 / 3 }" @click="applyAspectLock(4 / 3)">4:3</button>
						<button type="button" class="ve-chip" :class="{ active: cropAspectLock === 21 / 9 }" @click="applyAspectLock(21 / 9)">21:9</button>
						<button type="button" class="ve-chip primary" :disabled="scanningCrop || !filePath" @click="autoSnapBlackBars">{{ t.autoBlackBar }}</button>
						<button type="button" class="ve-chip" @click="() => { userModifiedOverlays = true; cropAspectLock = null; cropState = { x: 0, y: 0, w: 100, h: 100, enabled: false }; }">{{ t.resetCrop }}</button>
					</div>
				</template>

				<template v-else-if="activeTab === 'watermark'">
					<span class="ve-hint">{{ t.wmHint }}</span>
					<div class="ve-tool-row">
						<button type="button" class="ve-chip" :class="{ active: wmState.mode === 'none' }" @click="wmState.mode = 'none'">{{ t.wmModeNone }}</button>
						<button type="button" class="ve-chip" :class="{ active: wmState.mode === 'text' }" @click="wmState.mode = 'text'">{{ t.wmModeText }}</button>
						<button type="button" class="ve-chip" :class="{ active: wmState.mode === 'image' }" @click="pickWmLogo">{{ t.wmModeImage }}</button>
						<input v-if="wmState.mode === 'text'" class="ve-input" v-model="wmState.text" placeholder="Komorebi" />
						<label v-if="wmState.mode === 'text'" class="ve-slider-inline">
							<span>{{ t.wmSize }} {{ wmState.fontSize }}</span>
							<input type="range" min="14" max="72" v-model.number="wmState.fontSize" />
						</label>
						<input v-if="wmState.mode === 'text'" type="color" v-model="wmState.color" class="ve-color-pick" :title="t.wmColor" />
						<label v-if="wmState.mode !== 'none'" class="ve-slider-inline">
							<span>{{ t.wmOpacity }} {{ Math.round((wmState.opacity ?? 0.8) * 100) }}%</span>
							<input type="range" min="0.15" max="1" step="0.05" v-model.number="wmState.opacity" />
						</label>
					</div>
				</template>

				<template v-else-if="activeTab === 'trim'">
					<span class="ve-hint">{{ t.trimHint }}</span>
					<div class="ve-tool-row">
						<span>{{ t.trimStartLabel }}: <strong>{{ formatTrimSeconds(trimStartSec) }}</strong></span>
						<span>→</span>
						<span>{{ t.trimEndLabel }}: <strong>{{ formatTrimSeconds(trimEndSec) }}</strong></span>
						<button type="button" class="ve-chip" @click="() => { userModifiedTrim = true; trimStartSec = 0; trimEndSec = totalDur; }">{{ t.trimReset }}</button>
					</div>
				</template>

				<template v-else-if="activeTab === 'color'">
					<div class="ve-tool-row">
						<button type="button" class="ve-chip" @click="rotateStep(-1)">{{ t.rotateLeft }}</button>
						<button type="button" class="ve-chip" @click="rotateStep(1)">{{ t.rotateRight }}</button>
						<button type="button" class="ve-chip" :class="{ active: flipState === 'hflip' }" @click="flipState = flipState === 'hflip' ? 'none' : 'hflip'">{{ t.flipH }}</button>
						<button type="button" class="ve-chip" :class="{ active: flipState === 'vflip' }" @click="flipState = flipState === 'vflip' ? 'none' : 'vflip'">{{ t.flipV }}</button>
						<button type="button" class="ve-chip" @click="colorState = { brightness: -0.04, contrast: 1.14, saturation: 0.92, gamma: 1.0 }">{{ t.colorCinema }}</button>
						<button type="button" class="ve-chip" @click="colorState = { brightness: 0.05, contrast: 1.08, saturation: 1.24, gamma: 1.0 }">{{ t.colorVivid }}</button>
						<button type="button" class="ve-chip" @click="() => { rotateState = 'none'; flipState = 'none'; colorState = { brightness: 0, contrast: 1, saturation: 1, gamma: 1 }; }">{{ t.colorReset }}</button>
					</div>
				</template>
			</div>

			<!-- Main Interactive Canvas -->
			<div ref="canvasWrapRef" class="ve-canvas-wrap">
				<div
					ref="stageRef"
					class="ve-stage"
					:class="{ 'cursor-crosshair': activeTab === 'mask' }"
					:style="{ width: `${stageBox.w}px`, height: `${stageBox.h}px` }"
					@mousedown="onStageMouseDown"
				>
					<img
						v-if="frameDataUrl"
						:src="frameDataUrl"
						class="ve-frame-img"
						:style="{ transform: previewCssTransform, filter: previewCssFilter }"
						draggable="false"
						alt="Video Frame"
					/>
					<div v-else class="ve-demo-bg" :style="{ transform: previewCssTransform, filter: previewCssFilter }">
						<span v-if="loadingFrame">⏳ {{ t.loadingFrame }}</span>
						<div v-else-if="hasVideoSource && frameError" class="ve-frame-err">
							<span>⚠️ {{ frameError }}</span>
							<button type="button" class="ve-chip primary" @mousedown.stop @click.stop="loadFrameAt(lastFrameTs)">{{ t.retryFrame }}</button>
						</div>
						<span v-else-if="hasVideoSource">⏳ {{ t.loadingFrame }}</span>
						<span v-else>{{ t.noVideoDemo }}</span>
					</div>

					<!-- Privacy Mask Boxes (always visible, interactive in mask tab) -->
					<div
						v-for="box in masks"
						:key="box.id"
						class="ve-mask-box"
						:class="[`style-${box.style}`, { selected: activeTab === 'mask' && selectedMaskId === box.id, interactive: activeTab === 'mask' }]"
						:style="{
							left: `${box.xPct}%`,
							top: `${box.yPct}%`,
							width: `${box.wPct}%`,
							height: `${box.hPct}%`,
							backdropFilter: box.style === 'blur' ? `blur(${Math.max(3, box.strength * 2.4)}px)` : box.style === 'mosaic' ? `blur(${Math.max(2, box.strength * 1.4)}px)` : 'none',
						}"
						@mousedown="(e) => activeTab === 'mask' && startMaskMove(e, box)"
					>
						<template v-if="activeTab === 'mask'">
							<button type="button" class="mask-del" @mousedown.stop @click.stop="removeMask(box.id)">×</button>
							<div class="mask-handle" @mousedown="(e) => startMaskResize(e, box)" />
						</template>
					</div>

					<!-- Interactive Crop Overlay -->
					<div
						v-if="activeTab === 'crop' || computedCropPixels"
						class="ve-crop-box"
						:class="{ editing: activeTab === 'crop' }"
						:style="{
							left: `${cropState.x}%`,
							top: `${cropState.y}%`,
							width: `${cropState.w}%`,
							height: `${cropState.h}%`,
						}"
						@mousedown="(e) => activeTab === 'crop' && startCropDrag(e, 'move-crop')"
					>
						<div class="crop-grid" />
						<template v-if="activeTab === 'crop'">
							<div class="crop-handle tl" @mousedown="(e) => startCropDrag(e, 'resize-crop-tl')" />
							<div class="crop-handle br" @mousedown="(e) => startCropDrag(e, 'resize-crop-br')" />
						</template>
					</div>

					<!-- Draggable Watermark Overlay -->
					<div
						v-if="wmState.mode !== 'none'"
						class="ve-wm-overlay"
						:class="{ draggable: activeTab === 'watermark' }"
						:style="{
							left: `${wmState.xPercent ?? 82}%`,
							top: `${wmState.yPercent ?? 88}%`,
							opacity: wmState.opacity ?? 0.82,
							color: wmState.color || '#ffffff',
							fontSize: `${Math.max(10, Math.round((wmState.fontSize || 28) * (stageBox.h / Math.max(1, srcH))))}px`,
						}"
						@mousedown="(e) => activeTab === 'watermark' && startWmDrag(e)"
					>
						<span v-if="wmState.mode === 'text'">{{ wmState.text || 'Komorebi' }}</span>
						<span v-else class="wm-img-badge">🖼️ {{ wmState.imagePath?.split(/[\\/]/).pop() || 'Logo' }}</span>
					</div>
				</div>
			</div>

			<!-- Bottom contextual slider row (Trim timeline or Color sliders) -->
			<div v-if="activeTab === 'trim'" class="ve-timeline-box">
				<div class="tl-track">
					<div
						class="tl-selected"
						:style="{
							left: `${(trimStartSec / totalDur) * 100}%`,
							width: `${Math.max(1, ((trimEndSec - trimStartSec) / totalDur) * 100)}%`,
						}"
					/>
					<input
						type="range"
						class="tl-range"
						min="0"
						:max="totalDur"
						step="0.2"
						:value="trimStartSec"
						@input="(e) => { userModifiedTrim = true; const v = Math.min(trimEndSec - 0.5, Number((e.target as HTMLInputElement).value)); trimStartSec = Math.max(0, v); scheduleFrameLoad(trimStartSec); }"
					/>
					<input
						type="range"
						class="tl-range"
						min="0"
						:max="totalDur"
						step="0.2"
						:value="trimEndSec"
						@input="(e) => { userModifiedTrim = true; const v = Math.max(trimStartSec + 0.5, Number((e.target as HTMLInputElement).value)); trimEndSec = Math.min(totalDur, v); scheduleFrameLoad(trimEndSec); }"
					/>
				</div>
			</div>
			<div v-else-if="activeTab === 'color'" class="ve-color-sliders">
				<label><span>{{ t.brightness }} ({{ colorState.brightness.toFixed(2) }})</span><input type="range" min="-0.4" max="0.4" step="0.02" v-model.number="colorState.brightness" /></label>
				<label><span>{{ t.contrast }} ({{ colorState.contrast.toFixed(2) }})</span><input type="range" min="0.6" max="1.6" step="0.02" v-model.number="colorState.contrast" /></label>
				<label><span>{{ t.saturation }} ({{ colorState.saturation.toFixed(2) }})</span><input type="range" min="0" max="2.0" step="0.05" v-model.number="colorState.saturation" /></label>
				<label><span>{{ t.gamma }} ({{ colorState.gamma.toFixed(2) }})</span><input type="range" min="0.6" max="1.8" step="0.05" v-model.number="colorState.gamma" /></label>
			</div>

			<div v-if="saveError" class="ve-save-error">⚠️ {{ saveError }}</div>
			<footer class="ve-foot">
				<div class="ve-summary-chips">
					<span v-if="masks.length" class="sum-chip">🕵️ {{ t.maskCount(masks.length) }}</span>
					<span v-if="computedCropPixels" class="sum-chip">✂️ {{ computedCropPixels.width }}×{{ computedCropPixels.height }}</span>
					<span v-if="wmState.mode !== 'none'" class="sum-chip">🏷️ {{ wmState.mode === 'text' ? wmState.text : 'Logo' }}</span>
					<span v-if="trimStartSec > 0.1 || trimEndSec < totalDur - 0.1" class="sum-chip">🎞️ {{ formatTrimSeconds(trimStartSec) }} - {{ formatTrimSeconds(trimEndSec) }}</span>
				</div>
				<div class="ve-foot-actions">
					<button type="button" class="ve-btn" :disabled="saving" @click="emit('close')">{{ t.cancelBtn }}</button>
					<button type="button" class="ve-btn primary" :disabled="saving" @click="applyAndClose">{{ saving ? '...' : t.applyBtn }}</button>
				</div>
			</footer>
		</div>
	</div>
	</Teleport>
</template>

<style lang="less" scoped>
.ve-save-error {
	padding: 8px 12px;
	border-radius: 8px;
	background: var(--dangerBg);
	border: 1px solid var(--dangerBorder);
	color: var(--dangerText);
	font-size: 12px;
	line-height: 1.45;
}
.ve-backdrop {
	position: fixed;
	inset: 0;
	z-index: 1200;
	background: rgba(15, 23, 42, 0.66);
	backdrop-filter: blur(6px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 16px;
}
.ve-modal {
	width: min(960px, 96vw);
	max-height: 94vh;
	overflow: auto;
	background: hwb(var(--bg98));
	color: var(--22);
	border-radius: 14px;
	border: 1px solid hwb(var(--bg85) / 0.75);
	box-shadow: 0 24px 64px rgba(0, 0, 0, 0.34);
	padding: 14px 18px;
	display: flex;
	flex-direction: column;
	gap: 10px;
	text-align: left;
}
.ve-head {
	display: flex;
	justify-content: space-between;
	align-items: flex-start;
	gap: 12px;
	h3 { margin: 0; font-size: 16px; color: var(--22); }
	p { margin: 3px 0 0; font-size: 12px; color: var(--66); }
}
.ve-head-right {
	display: flex;
	align-items: center;
	gap: 8px;
}
.ve-hdr-badge {
	height: 24px;
	padding: 0 9px;
	border-radius: 999px;
	border: 1px solid var(--warnBorder);
	background: var(--warnBg);
	color: var(--warnText);
	font-size: 11px;
	font-weight: 600;
	cursor: pointer;
	&.active {
		border-color: var(--okBorder);
		background: var(--okBg);
		color: var(--okText);
	}
}
.ve-close {
	width: 28px;
	height: 28px;
	border: none;
	border-radius: 8px;
	background: transparent;
	font-size: 20px;
	color: var(--55);
	cursor: pointer;
	&:hover { background: hwb(var(--bg90)); }
}
.ve-tabs {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	button {
		height: 30px;
		padding: 0 12px;
		border-radius: 8px;
		border: 1px solid hwb(var(--bg88));
		background: hwb(var(--bg100));
		color: var(--44);
		font-size: 12.5px;
		cursor: pointer;
		em { font-style: normal; color: hwb(var(--primaryColor)); margin-left: 3px; }
		&.active {
			background: hwb(var(--primaryColor));
			border-color: hwb(var(--primaryColor));
			color: #fff;
			font-weight: 600;
			em { color: #fff; }
		}
	}
}
.ve-toolbar {
	padding: 8px 10px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.ve-hint { font-size: 11.5px; color: var(--55); }
.ve-tool-row {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 7px;
	font-size: 12px;
}
.ve-chip {
	height: 26px;
	padding: 0 10px;
	border-radius: 6px;
	border: 1px solid hwb(var(--bg85));
	background: hwb(var(--bg100));
	color: var(--33);
	font-size: 11.5px;
	cursor: pointer;
	&.active {
		background: hwb(var(--primaryColor) / 0.18);
		border-color: var(--primaryText);
		color: var(--primaryText);
		font-weight: 600;
	}
	&.primary {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
	}
	&.danger {
		color: var(--dangerText);
		border-color: var(--dangerBorder);
		background: var(--dangerBg);
	}
	&:disabled { opacity: 0.5; cursor: not-allowed; }
}
.ve-input {
	height: 26px;
	padding: 0 8px;
	border-radius: 6px;
	border: 1px solid hwb(var(--bg85));
	background: hwb(var(--bg100));
	color: var(--22);
	font-size: 12px;
	width: 150px;
}
.ve-color-pick { width: 28px; height: 26px; border: none; background: transparent; cursor: pointer; }
.ve-slider-inline {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	font-size: 11.5px;
	input { width: 88px; }
}
.ve-canvas-wrap {
	display: flex;
	justify-content: center;
	align-items: center;
	background: #0f172a;
	border-radius: 10px;
	padding: 10px;
	min-height: 280px;
	overflow: hidden;
}
.ve-stage {
	position: relative;
	flex: 0 0 auto;
	background: #1e293b;
	overflow: hidden;
	user-select: none;
	border-radius: 6px;
	box-shadow: 0 4px 18px rgba(0, 0, 0, 0.45);
	&.cursor-crosshair { cursor: crosshair; }
}
.ve-frame-img {
	width: 100%;
	height: 100%;
	object-fit: fill;
	display: block;
	pointer-events: none;
}
.ve-demo-bg {
	width: 100%;
	height: 100%;
	min-height: 260px;
	display: flex;
	align-items: center;
	justify-content: center;
	color: #cbd5e1;
	font-size: 13px;
	text-align: center;
	padding: 20px;
	background: repeating-conic-gradient(#1e293b 0% 25%, #334155 0% 50%) 50% / 24px 24px;
}
.ve-frame-err {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: 8px;
	max-width: 85%;
	color: #fca5a5;
}
.ve-mask-box {
	position: absolute;
	box-sizing: border-box;
	border: 1.5px dashed rgba(255, 255, 255, 0.85);
	pointer-events: none;
	&.interactive { pointer-events: auto; cursor: move; }
	&.selected { border: 2px solid #38bdf8; box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.5); }
	&.style-solid { background: rgba(0, 0, 0, 0.94); }
	&.style-mosaic {
		background-image:
			linear-gradient(45deg, rgba(255, 255, 255, 0.16) 25%, transparent 25%),
			linear-gradient(-45deg, rgba(255, 255, 255, 0.16) 25%, transparent 25%),
			linear-gradient(45deg, transparent 75%, rgba(0, 0, 0, 0.2) 75%),
			linear-gradient(-45deg, transparent 75%, rgba(0, 0, 0, 0.2) 75%);
		background-size: 12px 12px;
		background-color: rgba(15, 23, 42, 0.22);
	}
	&.style-blur { background: rgba(255, 255, 255, 0.08); }
	.mask-del {
		position: absolute;
		top: -10px;
		right: -10px;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		border: none;
		background: #ef4444;
		color: #fff;
		font-size: 12px;
		line-height: 20px;
		padding: 0;
		cursor: pointer;
	}
	.mask-handle {
		position: absolute;
		right: -5px;
		bottom: -5px;
		width: 12px;
		height: 12px;
		border-radius: 3px;
		background: #38bdf8;
		border: 1.5px solid #fff;
		cursor: nwse-resize;
	}
}
.ve-crop-box {
	position: absolute;
	box-sizing: border-box;
	border: 2px solid #facc15;
	box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.52);
	pointer-events: none;
	&.editing { pointer-events: auto; cursor: move; }
	.crop-grid {
		position: absolute;
		inset: 0;
		background:
			linear-gradient(to right, transparent 33.3%, rgba(255, 255, 255, 0.35) 33.3%, rgba(255, 255, 255, 0.35) 33.7%, transparent 33.7%, transparent 66.6%, rgba(255, 255, 255, 0.35) 66.6%, rgba(255, 255, 255, 0.35) 67%, transparent 67%),
			linear-gradient(to bottom, transparent 33.3%, rgba(255, 255, 255, 0.35) 33.3%, rgba(255, 255, 255, 0.35) 33.7%, transparent 33.7%, transparent 66.6%, rgba(255, 255, 255, 0.35) 66.6%, rgba(255, 255, 255, 0.35) 67%, transparent 67%);
		pointer-events: none;
	}
	.crop-handle {
		position: absolute;
		width: 14px;
		height: 14px;
		background: #facc15;
		border: 2px solid #fff;
		border-radius: 3px;
		cursor: nwse-resize;
		&.tl { top: -7px; left: -7px; }
		&.br { bottom: -7px; right: -7px; }
	}
}
.ve-wm-overlay {
	position: absolute;
	transform: translate(-50%, -50%);
	font-weight: 700;
	text-shadow: 1px 1px 4px rgba(0, 0, 0, 0.8);
	white-space: nowrap;
	pointer-events: none;
	padding: 3px 8px;
	border-radius: 5px;
	&.draggable {
		pointer-events: auto;
		cursor: grab;
		border: 1.5px dashed rgba(255, 255, 255, 0.75);
		background: rgba(0, 0, 0, 0.25);
	}
	.wm-img-badge {
		font-size: 13px;
		color: #fff;
	}
}
.ve-timeline-box {
	padding: 8px 12px;
	border-radius: 9px;
	background: hwb(var(--bg95));
}
.tl-track {
	position: relative;
	height: 28px;
	background: hwb(var(--bg88));
	border-radius: 6px;
}
.tl-selected {
	position: absolute;
	top: 0;
	bottom: 0;
	background: hwb(var(--primaryColor) / 0.35);
	border-left: 3px solid hwb(var(--primaryColor));
	border-right: 3px solid hwb(var(--primaryColor));
	pointer-events: none;
}
.tl-range {
	position: absolute;
	inset: 0;
	width: 100%;
	margin: 0;
	background: transparent;
	pointer-events: none;
	-webkit-appearance: none;
	&::-webkit-slider-thumb {
		-webkit-appearance: none;
		pointer-events: auto;
		width: 16px;
		height: 28px;
		border-radius: 4px;
		background: hwb(var(--primaryColor));
		cursor: ew-resize;
		border: 2px solid #fff;
	}
}
.ve-color-sliders {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
	gap: 8px 14px;
	padding: 8px 12px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	font-size: 12px;
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
}
.ve-foot {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	flex-wrap: wrap;
}
.ve-summary-chips {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
	.sum-chip {
		font-size: 11.5px;
		padding: 3px 9px;
		border-radius: 999px;
		background: var(--tipBg);
		border: 1px solid var(--tipBorder);
		color: var(--primaryText);
		font-weight: 600;
	}
}
.ve-foot-actions {
	display: flex;
	gap: 8px;
}
.ve-btn {
	height: 32px;
	padding: 0 14px;
	border-radius: 8px;
	border: 1px solid hwb(var(--bg85));
	background: hwb(var(--bg100));
	color: var(--33);
	font-size: 12.5px;
	cursor: pointer;
	&.primary {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
		font-weight: 600;
	}
}
</style>
