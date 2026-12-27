<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import { formatSize } from '@common/utils';
import Popup from '@renderer/components/Popup/Popup';

const props = defineProps<{
	taskId?: number;
	filePath?: string;
	durationSec?: number;
}>();

const emit = defineEmits<{
	(e: 'close'): void;
	(e: 'adjustCrf', delta: number): void;
}>();

const appStore = useAppStore();
const t = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).previewLab);

const safeDuration = computed(() => (props.durationSec && props.durationSec > 1 ? props.durationSec : 30));
const startSec = ref(Math.round(Math.max(0, safeDuration.value > 8 ? safeDuration.value * 0.35 : 0) * 10) / 10);
const clipLen = ref(5);
const computeVmaf = ref(false);
const splitPercent = ref(50);
const zoomLevel = ref<1 | 2 | 4>(1);
const loading = ref(false);
const errorText = ref('');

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
			preset: JSON.parse(JSON.stringify(appStore.komorebi.video)),
			startSec: startSec.value,
			durationSec: clipLen.value,
			computeVmaf: computeVmaf.value,
		});
		result.value = res;
	} catch (err: any) {
		errorText.value = err?.message || String(err);
		Popup({ message: errorText.value, level: 3 });
	} finally {
		loading.value = false;
	}
};

const tweakAndRetry = async (delta: number) => {
	emit('adjustCrf', delta);
	await runPreview();
};

onMounted(() => {
	void runPreview();
});
</script>

<template>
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
							<div class="cmp-before-clip" :style="{ clipPath: `inset(0 ${100 - splitPercent}% 0 0)` }">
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
						{{ formatSize(result.projectedFullBytes / 1024, false) }}
						<span class="m-delta" :class="{ good: savingsPercent > 0, warn: savingsPercent < 0 }">
							{{ savingsPercent >= 0 ? `-${savingsPercent}%` : `+${Math.abs(savingsPercent)}%` }}
						</span>
					</div>
					<div class="m-sub">{{ t.sourceSize }}: {{ formatSize(result.sourceBytes / 1024, false) }} · {{ t.encodeSpeedMs(result.encodeMs) }}</div>
				</div>
				<div v-if="result.ssim !== undefined" class="metric-card">
					<div class="m-label">SSIM / PSNR {{ result.vmaf !== undefined ? '/ VMAF' : '' }}</div>
					<div class="m-val">
						SSIM {{ result.ssim.toFixed(4) }}
						<span v-if="result.psnr !== undefined" class="m-psnr">· {{ result.psnr.toFixed(1) }} dB</span>
						<span v-if="result.vmaf !== undefined" class="m-psnr">· VMAF {{ result.vmaf.toFixed(1) }}</span>
					</div>
					<div class="m-sub">{{ qualityVerdict }}</div>
				</div>
			</div>

			<div class="lab-footer">
				<button type="button" class="lab-btn" :disabled="loading" @click="tweakAndRetry(-2)">{{ t.sharperBtn }}</button>
				<button type="button" class="lab-btn" :disabled="loading" @click="tweakAndRetry(2)">{{ t.smallerBtn }}</button>
				<button type="button" class="lab-btn primary" @click="emit('close')">{{ t.closeBtn }}</button>
			</div>
		</div>
	</div>
</template>

<style lang="less" scoped>
.preview-lab-backdrop {
	position: fixed;
	inset: 0;
	z-index: 95;
	background: rgba(15, 23, 42, 0.56);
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
	padding: 8px 10px;
	border-radius: 8px;
	background: hwb(358deg 90% 0%);
	color: hwb(358deg 15% 30%);
	font-size: 12px;
}
.lab-stage {
	min-height: 280px;
	border-radius: 10px;
	background: #111827;
	display: flex;
	align-items: center;
	justify-content: center;
	overflow: hidden;
	position: relative;
}
.lab-loading {
	color: #e5e7eb;
	font-size: 13px;
}
.compare-wrap {
	width: 100%;
	display: flex;
	flex-direction: column;
}
.compare-viewport {
	position: relative;
	width: 100%;
	max-height: 430px;
	aspect-ratio: 16 / 9;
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
		padding: 1px 6px;
		border-radius: 999px;
		&.good { background: hwb(145deg 84% 2%); color: hwb(145deg 10% 42%); }
		&.warn { background: hwb(358deg 88% 0%); color: hwb(358deg 12% 35%); }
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
