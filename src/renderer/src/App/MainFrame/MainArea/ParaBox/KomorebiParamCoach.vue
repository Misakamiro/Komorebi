<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiGlossaryPack, getKomorebiParamGuide } from '@common/komorebiGlossary';

const props = defineProps<{
	paramKey: string;
}>();

const appStore = useAppStore();
const open = ref(false);

const pack = computed(() => getKomorebiGlossaryPack(appStore.frontendSettings.language));
const guide = computed(() => getKomorebiParamGuide(props.paramKey, appStore.frontendSettings.language));

const meterRows = computed(() => {
	if (!guide.value) return [];
	const imp = guide.value.impact;
	return [
		{ label: pack.value.coach.quality, score: imp.quality },
		{ label: pack.value.coach.smallSize, score: imp.smallSize },
		{ label: pack.value.coach.speed, score: imp.speed },
		{ label: pack.value.coach.compatibility, score: imp.compatibility },
	];
});
</script>

<template>
	<span
		v-if="guide"
		class="param-coach"
		@mouseenter="open = true"
		@mouseleave="open = false"
	>
		<button
			type="button"
			class="coach-trigger"
			:aria-label="guide.title"
			@click.stop.prevent="open = !open"
		>?</button>
		<div v-if="open" class="coach-popover" @click.stop>
			<div class="coach-title">{{ guide.title }}</div>
			<div class="coach-one">{{ guide.oneLiner }}</div>
			<div class="coach-meters">
				<div v-for="row in meterRows" :key="row.label" class="meter-row">
					<span class="meter-label">{{ row.label }}</span>
					<span class="meter-bars">
						<i v-for="n in 5" :key="n" :class="{ filled: n <= row.score }" />
					</span>
				</div>
			</div>
			<div class="coach-tip"><strong>{{ pack.coach.tuningLabel }}</strong>{{ guide.tuningTip }}</div>
			<div class="coach-tip"><strong>{{ pack.coach.whenLabel }}</strong>{{ guide.whenToUse }}</div>
		</div>
	</span>
</template>

<style lang="less" scoped>
.param-coach {
	position: relative;
	display: inline-flex;
	align-items: center;
	margin-left: 4px;
	vertical-align: middle;
}
.coach-trigger {
	width: 15px;
	height: 15px;
	padding: 0;
	border-radius: 50%;
	border: 1px solid hwb(var(--bg80) / 0.7);
	background: hwb(var(--bg97) / 0.8);
	color: var(--55);
	font-size: 10px;
	font-weight: 700;
	line-height: 13px;
	text-align: center;
	cursor: help;
	transition: all 0.16s ease;
	&:hover {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
	}
}
.coach-popover {
	position: absolute;
	left: 0;
	top: calc(100% + 6px);
	z-index: 40;
	width: 268px;
	padding: 10px 12px;
	border-radius: 9px;
	background: hwb(var(--bg100) / 0.97);
	border: 1px solid hwb(var(--primaryColor) / 0.35);
	box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
	color: var(--22);
	font-size: 11.5px;
	line-height: 1.48;
	text-align: left;
	pointer-events: auto;
}
.coach-title {
	font-weight: 700;
	font-size: 12px;
	color: hwb(var(--primaryColor));
	margin-bottom: 4px;
}
.coach-one {
	color: var(--22);
	margin-bottom: 8px;
}
.coach-meters {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: 4px 10px;
	padding: 6px 8px;
	margin-bottom: 7px;
	border-radius: 6px;
	background: hwb(var(--bg95) / 0.7);
}
.meter-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 4px;
	font-size: 10.5px;
	color: var(--55);
}
.meter-bars {
	display: inline-flex;
	gap: 2px;
	i {
		width: 7px;
		height: 6px;
		border-radius: 2px;
		background: hwb(var(--bg85) / 0.7);
		&.filled {
			background: hwb(var(--primaryColor));
		}
	}
}
.coach-tip {
	color: var(--44);
	margin-top: 3px;
	strong {
		color: var(--22);
		font-weight: 600;
	}
}
</style>
