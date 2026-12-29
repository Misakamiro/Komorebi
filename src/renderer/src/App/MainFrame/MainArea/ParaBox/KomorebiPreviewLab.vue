<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import type { KomorebiVideoPreset } from '@common/komorebiPresets';
import { formatSize } from '@common/utils';

const props = defineProps<{
	taskId?: number;
	filePath?: string;
	durationSec?: number;
}>();

export interface PreviewLabApplyPatch {
	rateControlMode: KomorebiVideoPreset['rateControlMode'];
	customCrf?: number;
	targetVideoBitrateKbps?: number;
	targetSizeMB?: number;
}

const emit = defineEmits<{
	(e: 'close'): void;
	(e: 'applyPreset', patch: PreviewLabApplyPatch): void;
}>();

const appStore = useAppStore();
const t = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).previewLab);

const buildInitialPreviewPreset = (): KomorebiVideoPreset => {
	const base: KomorebiVideoPreset = JSON.parse(JSON.stringify(appStore.komorebi.video));
	if (props.taskId !== undefined) {
		const task = appStore.currentServer?.data.tasks[props.taskId];
		if (task?.after?.extra?.komorebiWorkflow === 'video-compress' && task.after.extra.komorebiPreset) {
			const tp = task.after.extra.komorebiPreset as KomorebiVideoPreset;
			// 多选时面板会剥离单文件裁切/打码，试压副本必须合并目标任务自己的裁切/打码与单文件视觉参数
			if (tp.cropRect) base.cropRect = JSON.parse(JSON.stringify(tp.cropRect));
			if (tp.privacyBoxes?.length) base.privacyBoxes = JSON.parse(JSON.stringify(tp.privacyBoxes));
			if (tp.watermark && tp.watermark.mode !== 'none' && (!base.watermark || base.watermark.mode === 'none')) {
				base.watermark = JSON.parse(JSON.stringify(tp.watermark));
			}
			if (tp.rotate && tp.rotate !== 'none' && (!base.rotate || base.rotate === 'none')) base.rotate = tp.rotate;
			if (tp.flip && tp.flip !== 'none' && (!base.flip || base.flip === 'none')) base.flip = tp.flip;
		}
	}
	return base;
};

const workingPreset = ref<KomorebiVideoPreset>(buildInitialPreviewPreset());
const hasTweaked = ref(false);

const safeDuration = computed(() => (props.durationSec && props.durationSec > 1 ? props.durationSec : 30));
const startSec = ref(Math.round(Math.max(0, safeDuration.value > 8 ? safeDuration.value * 0.35 : 0) * 10) / 10);
const clipLen = ref(5);
const computeVmaf = ref(false);
const splitPercent = ref(50);
const zoomLevel = ref<1 | 2 | 4>(1);
const loading = ref(false);
const errorText = ref('');

// Transform viewport divider % into scaled inner container coordinates (transform-origin: center)
const innerSplitPercent = computed(() => {
	const mapped = 50 + (splitPercent.value - 50) / zoomLevel.value;
	return Math.max(0, Math.min(100, mapped));
});

const supportsCrfTweak = computed(() => {
	const c = workingPreset.value.container;
	const codec = workingPreset.value.codec;
	return c !== 'gif' && c !== 'amv' && codec !== 'mpeg4';
});

const draftTweakBadge = computed(() => {
	if (!hasTweaked.value) return '';
	const v = workingPreset.value;
	if (v.rateControlMode === 'target-size' && v.targetSizeMB) return `目标 ${v.targetSizeMB} MB`;
	if ((v.rateControlMode === 'vbr' || v.rateControlMode === 'cbr') && v.targetVideoBitrateKbps) return `${v.targetVideoBitrateKbps} kbps`;
	if (v.rateControlMode === 'crf' && v.customCrf !== undefined) return `CRF ${v.customCrf}`;
	return '';
});

watch([clipLen, safeDuration], () => {
	const maxStart = Math.max(0, Math.floor(safeDuration.value - clipLen.value));
	if (startSec.value > maxStart) {
		startSec.value = maxStart;
	}
});

const result = ref<{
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
} | null>(null);

const qualityVerdict = computed(() => {
	const ssim = result.value?.ssim;
	if (ssim === undefined) return '';
	if (ssim >= 0.985) return t.value.verdictExcellent;
	if (ssim >= 0.965) return t.value.verdictGood;
	if (ssim >= 0.935) return t.value.verdictFair;
	return t.value.verdictSoft;
});

const savingsPercent = computed(() => {
	if (!result.value) return 0;
	return Math.round((1 - result.value.projectedRatio) * 100);
});

const formatPreviewBytes = (bytes?: number) => {
	if (!Number.isFinite(bytes) || bytes === undefined || bytes < 0) return '-';
	const useIEC = appStore.frontendSettings.useIEC;
	const unit = useIEC ? 1024 : 1000;
	if (bytes < unit * unit) {
		const kb = bytes / unit;
		return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} ${useIEC ? 'KiB' : 'KB'}`;
	}
	return formatSize(bytes, useIEC);
};

const runPreview = async () => {
	const server = appStore.currentServer;
	if (!server?.entity || (!props.filePath && props.taskId === undefined)) {
		errorText.value = t.value.needVideoTask;
		return;
	}
	loading.value = true;
	errorText.value = '';
	try {
		const res = await server.entity.runPreviewEncode({
			taskId: props.taskId,
			filePath: props.filePath,
			preset: JSON.parse(JSON.stringify(workingPreset.value)),
			startSec: startSec.value,
			durationSec: clipLen.value,
			computeVmaf: computeVmaf.value,
		});
		result.value = res;
	} catch (err: any) {
		errorText.value = err?.message || String(err);
	} finally {
		loading.value = false;
	}
};

const tweakAndRetry = async (delta: number) => {
	const v = workingPreset.value;
	if (v.container === 'gif' || v.container === 'amv' || v.codec === 'mpeg4') return;
	// 仅在独立试压副本上微调，绝不直接篡改共享预设或实时写入任务；且保留原有目标体积/码率模式
	if (v.rateControlMode === 'target-size' && typeof v.targetSizeMB === 'number' && v.targetSizeMB > 0) {
		const factor = delta < 0 ? 1.2 : 0.8;
		v.targetSizeMB = Math.max(1, Math.min(20000, Math.round(v.targetSizeMB * factor * 10) / 10));
	} else if ((v.rateControlMode === 'vbr' || v.rateControlMode === 'cbr') && typeof v.targetVideoBitrateKbps === 'number' && v.targetVideoBitrateKbps > 0) {
		const factor = delta < 0 ? 1.2 : 0.8;
		v.targetVideoBitrateKbps = Math.max(100, Math.min(200000, Math.round(v.targetVideoBitrateKbps * factor)));
	} else {
		const qIdx = Math.max(0, Math.min(3, (v.quality || 2) - 1));
		const baseMap: Record<string, number[]> = {
			av1: [26, 32, 38, 44],
			vp9: [26, 31, 36, 42],
			hevc: [22, 26, 30, 34],
			h264: [20, 23, 27, 31],
		};
		const maxCrf = (v.codec === 'av1' || v.codec === 'vp9') ? 63 : 51;
		const fallbackCrf = (baseMap[v.codec] || baseMap.h264)[qIdx];
		const cur = (v.rateControlMode === 'crf' && Number.isFinite(v.customCrf)) ? v.customCrf! : fallbackCrf;
		v.rateControlMode = 'crf';
		v.customCrf = Math.max(10, Math.min(maxCrf, Math.round(cur + delta)));
	}
	hasTweaked.value = true;
	await runPreview();
};

const confirmAndClose = () => {
	if (hasTweaked.value) {
		const v = workingPreset.value;
		emit('applyPreset', {
			rateControlMode: v.rateControlMode,
			customCrf: v.customCrf,
			targetVideoBitrateKbps: v.targetVideoBitrateKbps,
			targetSizeMB: v.targetSizeMB,
		});
	}
	emit('close');
};

onMounted(() => {
	void runPreview();
});
</script>

<template>
	<Teleport to="body">
	<div class="preview-lab-backdrop" @click.self="emit('close')">
		<div class="preview-lab-modal">
			<div class="lab-head">
				<div>
					<h3>{{ t.title }}</h3>
					<p>{{ t.subtitle }}</p>
				</div>
				<button type="button" class="lab-close" @click="emit('close')">×</button>
			</div>

			<div class="lab-controls">
				<label>
					<span>{{ t.startTime }}: <strong>{{ startSec }}s</strong></span>
					<input
						type="range"
						min="0"
						:max="Math.max(0, Math.floor(safeDuration - clipLen))"
						step="0.5"
						v-model.number="startSec"
					/>
				</label>
				<label class="len-select">
					<span>{{ t.clipLen }}</span>
					<select v-model.number="clipLen">
						<option :value="3">3s</option>
						<option :value="5">5s</option>
						<option :value="8">8s</option>
					</select>
				</label>
				<label class="vmaf-check">
					<input type="checkbox" v-model="computeVmaf" />
					<span>{{ t.enableVmaf }}</span>
				</label>
				<button type="button" class="lab-run-btn" :disabled="loading" @click="runPreview">
					{{ loading ? t.running : t.runBtn }}
				</button>
			</div>

			<div v-if="errorText" class="lab-error">{{ errorText }}</div>

			<div class="lab-stage">
				<div v-if="loading && !result" class="lab-loading">⏳ {{ t.running }}</div>
				<div v-else-if="result && result.beforeDataUrl && result.afterDataUrl" class="compare-wrap">
					<div class="compare-viewport">
						<div class="compare-inner" :style="{ transform: `scale(${zoomLevel})` }">
							<img :src="result.afterDataUrl" class="cmp-img after" alt="After" />
							<div class="cmp-before-clip" :style="{ clipPath: `inset(0 ${100 - innerSplitPercent}% 0 0)` }">
								<img :src="result.beforeDataUrl" class="cmp-img before" alt="Before" />
							</div>
						</div>
						<div class="cmp-divider" :style="{ left: `${splitPercent}%` }" />
						<span class="cmp-tag left">{{ t.beforeLabel }}</span>
						<span class="cmp-tag right">{{ t.afterLabel }}</span>
						<input
							type="range"
							class="cmp-slider"
							min="0"
							max="100"
							step="0.5"
							v-model.number="splitPercent"
						/>
					</div>
					<div class="zoom-bar">
						<span>{{ t.zoomLabel }}:</span>
						<button v-for="z in ([1, 2, 4] as const)" :key="z" type="button" :class="{ active: zoomLevel === z }" @click="zoomLevel = z">
							{{ z }}×
						</button>
					</div>
				</div>
			</div>

			<div v-if="result" class="lab-metrics">
				<div class="metric-card">
					<div class="m-label">{{ t.projectedSize }}</div>
					<div class="m-val">
						{{ formatPreviewBytes(result.projectedFullBytes) }}
						<span class="m-delta" :class="{ good: savingsPercent > 0, warn: savingsPercent < 0 }">
							{{ savingsPercent >= 0 ? `-${savingsPercent}%` : `+${Math.abs(savingsPercent)}%` }}
						</span>
					</div>
					<div class="m-sub">{{ t.sourceSize }}: {{ formatPreviewBytes(result.sourceBytes) }} · {{ t.encodeSpeedMs(result.encodeMs) }}</div>
				</div>
				<div v-if="result.ssim !== undefined || result.psnr !== undefined || result.vmaf !== undefined" class="metric-card">
					<div class="m-label">SSIM / PSNR {{ result.vmaf !== undefined ? '/ VMAF' : '' }}</div>
					<div class="m-val">
						<template v-if="result.ssim !== undefined">SSIM {{ result.ssim.toFixed(4) }}</template>
						<span v-if="result.psnr !== undefined" class="m-psnr">{{ result.ssim !== undefined ? '· ' : '' }}{{ result.psnr.toFixed(1) }} dB</span>
						<span v-if="result.vmaf !== undefined" class="m-psnr">{{ (result.ssim !== undefined || result.psnr !== undefined) ? '· ' : '' }}VMAF {{ result.vmaf.toFixed(1) }}</span>
					</div>
					<div class="m-sub">{{ qualityVerdict }}</div>
				</div>
			</div>

			<div class="lab-footer">
				<span v-if="draftTweakBadge" class="draft-badge">试调草稿：{{ draftTweakBadge }}</span>
				<button type="button" class="lab-btn" :disabled="loading || !supportsCrfTweak" @click="tweakAndRetry(-2)">{{ t.sharperBtn }}</button>
				<button type="button" class="lab-btn" :disabled="loading || !supportsCrfTweak" @click="tweakAndRetry(2)">{{ t.smallerBtn }}</button>
				<button type="button" class="lab-btn primary" @click="confirmAndClose">{{ hasTweaked ? '应用试调并返回' : t.closeBtn }}</button>
			</div>
		</div>
	</div>
	</Teleport>
</template>

<style lang="less" scoped>
.preview-lab-backdrop {
	position: fixed;
	inset: 0;
	z-index: 1200;
	background: rgba(15, 23, 42, 0.66);
	backdrop-filter: blur(6px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 18px;
}
.preview-lab-modal {
	width: min(920px, 95vw);
	max-height: 92vh;
	overflow: auto;
	background: hwb(var(--bg98));
	color: var(--22);
	border-radius: 14px;
	border: 1px solid hwb(var(--bg85) / 0.7);
	box-shadow: 0 24px 60px rgba(0, 0, 0, 0.3);
	padding: 16px 18px;
	display: flex;
	flex-direction: column;
	gap: 12px;
}
.lab-head {
	display: flex;
	justify-content: space-between;
	align-items: flex-start;
	gap: 12px;
	h3 { margin: 0; font-size: 16px; }
	p { margin: 3px 0 0; font-size: 12px; color: var(--66); }
}
.lab-close {
	width: 28px;
	height: 28px;
	border: none;
	border-radius: 8px;
	background: transparent;
	color: var(--55);
	font-size: 20px;
	cursor: pointer;
	&:hover { background: hwb(var(--bg90)); }
}
.lab-controls {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 12px;
	padding: 9px 12px;
	border-radius: 10px;
	background: hwb(var(--bg95));
	font-size: 12px;
	label {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	select {
		height: 26px;
		padding: 0 6px;
		border-radius: 6px;
		border: 1px solid hwb(var(--bg82));
		background: hwb(var(--bg99));
		color: var(--22);
		font-size: 12px;
	}
	.vmaf-check { cursor: pointer; }
}
.lab-run-btn {
	margin-left: auto;
	height: 30px;
	padding: 0 14px;
	border-radius: 8px;
	border: none;
	background: hwb(var(--primaryColor));
	color: #fff;
	font-size: 12.5px;
	font-weight: 600;
	cursor: pointer;
	&:disabled { opacity: 0.6; cursor: wait; }
}
.lab-error {
	padding: 9px 12px;
	border-radius: 8px;
	background: var(--dangerBg);
	border: 1px solid var(--dangerBorder);
	color: var(--dangerText);
	font-size: 12px;
	line-height: 1.5;
	white-space: pre-wrap;
	word-break: break-word;
	text-align: left;
	max-height: 130px;
	overflow: auto;
}
.lab-stage {
	min-height: 260px;
	border-radius: 10px;
	background: #0f172a;
	display: flex;
	flex-direction: column;
	align-items: stretch;
	justify-content: center;
	overflow: hidden;
	position: relative;
}
.lab-loading {
	color: #e5e7eb;
	font-size: 13px;
	text-align: center;
	padding: 40px 16px;
}
.compare-wrap {
	width: 100%;
	display: flex;
	flex-direction: column;
}
.compare-viewport {
	position: relative;
	width: 100%;
	height: min(370px, 46vh);
	overflow: hidden;
	background: #0b0f19;
}
.compare-inner {
	position: relative;
	width: 100%;
	height: 100%;
	transform-origin: center center;
	transition: transform 0.2s ease;
}
.cmp-img {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	object-fit: contain;
	user-select: none;
	pointer-events: none;
}
.cmp-before-clip {
	position: absolute;
	inset: 0;
}
.cmp-divider {
	position: absolute;
	top: 0;
	bottom: 0;
	width: 2px;
	background: #fff;
	box-shadow: 0 0 8px rgba(0, 0, 0, 0.7);
	pointer-events: none;
}
.cmp-tag {
	position: absolute;
	top: 10px;
	padding: 2px 8px;
	border-radius: 999px;
	background: rgba(15, 23, 42, 0.72);
	color: #fff;
	font-size: 11px;
	pointer-events: none;
	&.left { left: 10px; }
	&.right { right: 10px; }
}
.cmp-slider {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	margin: 0;
	opacity: 0;
	cursor: ew-resize;
}
.zoom-bar {
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 6px;
	padding: 6px 10px;
	background: rgba(15, 23, 42, 0.9);
	color: #cbd5e1;
	font-size: 11.5px;
	button {
		border: 1px solid rgba(255, 255, 255, 0.2);
		background: transparent;
		color: #e2e8f0;
		border-radius: 5px;
		padding: 1px 8px;
		font-size: 11px;
		cursor: pointer;
		&.active {
			background: hwb(var(--primaryColor));
			border-color: hwb(var(--primaryColor));
			color: #fff;
		}
	}
}
.lab-metrics {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
	gap: 10px;
}
.metric-card {
	padding: 10px 12px;
	border-radius: 9px;
	background: hwb(var(--bg95));
	border: 1px solid hwb(var(--bg88) / 0.7);
	.m-label { font-size: 11px; color: var(--66); }
	.m-val { font-size: 15px; font-weight: 700; color: var(--22); margin-top: 2px; }
	.m-sub { font-size: 11.5px; color: var(--55); margin-top: 2px; }
	.m-delta {
		margin-left: 6px;
		font-size: 12px;
		padding: 1px 7px;
		border-radius: 999px;
		&.good { background: var(--okBg); color: var(--okText); border: 1px solid var(--okBorder); }
		&.warn { background: var(--dangerBg); color: var(--dangerText); border: 1px solid var(--dangerBorder); }
	}
	.m-psnr { font-size: 12.5px; font-weight: 500; color: var(--44); margin-left: 4px; }
}
.lab-footer {
	display: flex;
	justify-content: flex-end;
	gap: 8px;
	flex-wrap: wrap;
}
.lab-btn {
	height: 32px;
	padding: 0 13px;
	border-radius: 8px;
	border: 1px solid hwb(var(--bg85) / 0.8);
	background: hwb(var(--bg100));
	color: var(--22);
	font-size: 12.5px;
	cursor: pointer;
	&:hover:not(:disabled) { border-color: hwb(var(--primaryColor)); color: hwb(var(--primaryColor)); }
	&.primary {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
		&:hover { color: #fff; filter: brightness(1.06); }
	}
	&:disabled { opacity: 0.55; cursor: wait; }
}
</style>
