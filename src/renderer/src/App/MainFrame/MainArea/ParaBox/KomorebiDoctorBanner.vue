<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import type { KomorebiCropRect } from '@common/komorebiPresets';
import type { KomorebiDiagnosticItem, KomorebiDiagnosticPatch } from '@common/komorebiDoctor';
import { getKomorebiStudioText, resolveStudioText } from '@common/komorebiStudioI18n';

const props = defineProps<{
	diagnostics: KomorebiDiagnosticItem[];
	cropRect?: KomorebiCropRect;
	scanningCrop?: boolean;
}>();

const emit = defineEmits<{
	(e: 'apply', patch: KomorebiDiagnosticPatch): void;
	(e: 'clearCrop'): void;
}>();

const appStore = useAppStore();
const expandedWhy = ref<Record<string, boolean>>({});
const showAll = ref(false);

const st = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).doctor);

const visibleDiagnostics = computed(() => (
	showAll.value ? props.diagnostics : props.diagnostics.slice(0, 2)
));

const toggleWhy = (id: string) => {
	expandedWhy.value = { ...expandedWhy.value, [id]: !expandedWhy.value[id] };
};
</script>

<template>
	<div v-if="diagnostics.length || cropRect || scanningCrop" class="komorebi-doctor">
		<div v-if="cropRect" class="doctor-crop-chip">
			<span>✂️ {{ st.cropAppliedBadge(cropRect.width, cropRect.height, cropRect.x, cropRect.y) }}</span>
			<button type="button" class="doctor-link" @click="emit('clearCrop')">{{ st.clearCrop }}</button>
		</div>
		<div v-if="scanningCrop" class="doctor-scanning">
			<span>⏳ {{ st.scanningCrop }}</span>
		</div>
		<div
			v-for="item in visibleDiagnostics"
			:key="item.id"
			class="doctor-card"
			:class="`sev-${item.severity}`"
		>
			<div class="doctor-head">
				<span class="doctor-icon">
					{{ item.severity === 'warning' ? '⚠️' : item.severity === 'opportunity' ? '⚡' : '💡' }}
				</span>
				<div class="doctor-copy">
					<div class="doctor-title">{{ resolveStudioText(st.items[item.titleKey], item.params) }}</div>
					<div class="doctor-detail">{{ resolveStudioText(st.items[item.detailKey], item.params) }}</div>
				</div>
				<div class="doctor-actions">
					<button
						v-if="item.actionLabelKey && item.applyPatch"
						type="button"
						class="doctor-btn primary"
						:disabled="scanningCrop && item.applyPatch.triggerCropDetect"
						@click="emit('apply', item.applyPatch)"
					>
						{{ st.actions[item.actionLabelKey] || item.actionLabelKey }}
					</button>
					<button
						v-if="item.secondaryActionLabelKey && item.secondaryApplyPatch"
						type="button"
						class="doctor-btn"
						@click="emit('apply', item.secondaryApplyPatch)"
					>
						{{ st.actions[item.secondaryActionLabelKey] || item.secondaryActionLabelKey }}
					</button>
					<button type="button" class="doctor-link" @click="toggleWhy(item.id)">
						{{ expandedWhy[item.id] ? st.hideWhyButton : st.whyButton }}
					</button>
				</div>
			</div>
			<div v-if="expandedWhy[item.id]" class="doctor-learn">
				{{ resolveStudioText(st.items[item.learnMoreKey], item.params) }}
			</div>
		</div>
		<button
			v-if="diagnostics.length > 2"
			type="button"
			class="doctor-more"
			@click="showAll = !showAll"
		>
			{{ showAll ? '▲' : `▼ +${diagnostics.length - 2}` }}
		</button>
	</div>
</template>

<style lang="less" scoped>
.komorebi-doctor {
	display: flex;
	flex-direction: column;
	gap: 6px;
	margin-bottom: 10px;
}
.doctor-crop-chip,
.doctor-scanning {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	padding: 5px 10px;
	border-radius: 7px;
	font-size: 12px;
	background: var(--tipBg);
	color: var(--primaryText);
	border: 1px solid var(--tipBorder);
}
.doctor-card {
	display: flex;
	flex-direction: column;
	gap: 6px;
	padding: 8px 10px;
	border-radius: 8px;
	font-size: 12px;
	border: 1px solid hwb(var(--bg85) / 0.65);
	background: hwb(var(--bg100) / 0.72);
	text-align: left;
	&.sev-warning {
		background: var(--warnBg);
		border-color: var(--warnBorder);
		.doctor-title { color: var(--warnText); }
	}
	&.sev-opportunity {
		background: var(--okBg);
		border-color: var(--okBorder);
		.doctor-title { color: var(--okText); }
	}
	&.sev-tip {
		background: var(--tipBg);
		border-color: var(--tipBorder);
		.doctor-title { color: var(--tipText); }
	}
}
.doctor-head {
	display: flex;
	align-items: flex-start;
	gap: 8px;
}
.doctor-icon {
	flex: 0 0 auto;
	font-size: 13px;
	line-height: 1.4;
}
.doctor-copy {
	flex: 1 1 auto;
	min-width: 0;
}
.doctor-title {
	font-weight: 600;
	color: var(--22);
	line-height: 1.35;
}
.doctor-detail {
	color: var(--55);
	margin-top: 2px;
	line-height: 1.4;
}
.doctor-actions {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
}
.doctor-btn {
	height: 24px;
	padding: 0 9px;
	border-radius: 6px;
	border: 1px solid hwb(var(--bg85) / 0.85);
	background: hwb(var(--bg100) / 0.92);
	color: var(--22);
	font-size: 11px;
	cursor: pointer;
	&:hover:not(:disabled) {
		background: var(--tipBg);
		border-color: var(--tipBorder);
		color: var(--primaryText);
	}
	&.primary {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
		&:hover:not(:disabled) {
			filter: brightness(1.08);
			color: #fff;
		}
	}
	&:disabled {
		opacity: 0.55;
		cursor: wait;
	}
}
.doctor-link {
	border: none;
	background: transparent;
	color: var(--primaryText);
	font-size: 11px;
	font-weight: 500;
	cursor: pointer;
	padding: 2px 4px;
	text-decoration: underline;
}
.doctor-learn {
	padding: 6px 8px;
	border-radius: 6px;
	background: hwb(var(--bg97) / 0.82);
	color: var(--33);
	font-size: 11.5px;
	line-height: 1.5;
	border-left: 2px solid var(--primaryText);
}
.doctor-more {
	align-self: flex-start;
	border: none;
	background: transparent;
	color: var(--55);
	font-size: 11px;
	cursor: pointer;
	padding: 0 4px;
	&:hover {
		color: var(--primaryText);
	}
}
</style>
