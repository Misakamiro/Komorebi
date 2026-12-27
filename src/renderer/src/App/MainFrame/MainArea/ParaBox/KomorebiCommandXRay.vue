<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiGlossaryPack, parseCommandXRayTokens, type KomorebiXRayToken } from '@common/komorebiGlossary';

const props = defineProps<{
	args: string[];
	fullCommandText: string;
}>();

const emit = defineEmits<{
	(e: 'highlightField', fieldKey: string): void;
	(e: 'copy'): void;
}>();

const appStore = useAppStore();
const activeToken = ref<KomorebiXRayToken | null>(null);

const pack = computed(() => getKomorebiGlossaryPack(appStore.frontendSettings.language));
const tokens = computed(() => parseCommandXRayTokens(props.args, appStore.frontendSettings.language));

const selectToken = (tok: KomorebiXRayToken) => {
	activeToken.value = tok;
	if (tok.fieldKey) {
		emit('highlightField', tok.fieldKey);
	}
};
</script>

<template>
	<div class="xray-box">
		<div class="xray-header">
			<div>
				<span class="xray-title">🔍 {{ pack.xray.title }}</span>
				<span class="xray-sub">{{ pack.xray.subtitle }}</span>
			</div>
			<button type="button" class="xray-copy" @click="emit('copy')">📋</button>
		</div>
		<div class="xray-pills">
			<span class="xray-exe">ffmpeg</span>
			<button
				v-for="tok in tokens"
				:key="tok.id"
				type="button"
				class="xray-pill"
				:class="[`cat-${tok.category}`, { active: activeToken?.id === tok.id, clickable: !!tok.fieldKey }]"
				@mouseenter="activeToken = tok"
				@click="selectToken(tok)"
			>
				{{ tok.label }}
			</button>
		</div>
		<div v-if="activeToken" class="xray-explain">
			<span class="xray-cat-badge" :class="`cat-${activeToken.category}`">
				{{ pack.xray.categories[activeToken.category] }}
			</span>
			<code class="xray-code">{{ activeToken.raw }}</code>
			<span class="xray-text">{{ activeToken.explain }}</span>
			<button
				v-if="activeToken.fieldKey"
				type="button"
				class="xray-jump"
				@click="emit('highlightField', activeToken.fieldKey)"
			>
				{{ pack.xray.clickHint }}
			</button>
		</div>
	</div>
</template>

<style lang="less" scoped>
.xray-box {
	margin-top: 8px;
	padding: 10px 12px;
	border-radius: 9px;
	background: hwb(var(--bg96) / 0.85);
	border: 1px solid hwb(var(--bg88) / 0.65);
	display: flex;
	flex-direction: column;
	gap: 8px;
}
.xray-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}
.xray-title {
	font-size: 12px;
	font-weight: 700;
	color: var(--22);
	margin-right: 8px;
}
.xray-sub {
	font-size: 11px;
	color: var(--66);
}
.xray-copy {
	border: 1px solid hwb(var(--bg85) / 0.7);
	background: hwb(var(--bg100) / 0.8);
	border-radius: 6px;
	padding: 2px 8px;
	font-size: 12px;
	cursor: pointer;
	&:hover {
		border-color: hwb(var(--primaryColor));
	}
}
.xray-pills {
	display: flex;
	flex-wrap: wrap;
	gap: 5px;
	align-items: center;
}
.xray-exe {
	font-family: Consolas, monospace;
	font-size: 11.5px;
	font-weight: 700;
	color: var(--44);
	padding: 2px 6px;
}
.xray-pill {
	font-family: Consolas, monospace;
	font-size: 11px;
	padding: 3px 7px;
	border-radius: 6px;
	border: 1px solid transparent;
	cursor: default;
	transition: transform 0.12s ease, box-shadow 0.12s ease;
	max-width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	&.clickable {
		cursor: pointer;
	}
	&.active,
	&:hover {
		transform: translateY(-1px);
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.12);
	}
	&.cat-input { background: hwb(210deg 88% 0%); color: hwb(210deg 10% 35%); border-color: hwb(210deg 65% 10%); }
	&.cat-hw { background: hwb(280deg 88% 0%); color: hwb(280deg 15% 35%); border-color: hwb(280deg 65% 10%); }
	&.cat-video { background: hwb(150deg 86% 2%); color: hwb(150deg 10% 42%); border-color: hwb(150deg 58% 15%); }
	&.cat-filter { background: hwb(35deg 86% 0%); color: hwb(35deg 12% 45%); border-color: hwb(35deg 58% 10%); }
	&.cat-audio { background: hwb(335deg 88% 0%); color: hwb(335deg 15% 38%); border-color: hwb(335deg 65% 10%); }
	&.cat-mux { background: hwb(190deg 86% 2%); color: hwb(190deg 12% 40%); border-color: hwb(190deg 58% 12%); }
	&.cat-extra { background: hwb(var(--bg90) / 0.8); color: var(--33); border-color: hwb(var(--bg80) / 0.8); }
}
.xray-explain {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 6px;
	padding: 7px 9px;
	border-radius: 7px;
	background: hwb(var(--bg100) / 0.88);
	border-left: 3px solid hwb(var(--primaryColor));
	font-size: 11.5px;
	line-height: 1.45;
}
.xray-cat-badge {
	font-size: 10.5px;
	font-weight: 700;
	padding: 1px 6px;
	border-radius: 4px;
	background: hwb(var(--primaryColor) / 0.14);
	color: hwb(var(--primaryColor));
}
.xray-code {
	font-family: Consolas, monospace;
	font-size: 11px;
	padding: 1px 5px;
	border-radius: 4px;
	background: hwb(var(--bg93) / 0.9);
	color: var(--22);
}
.xray-text {
	color: var(--33);
	flex: 1 1 220px;
}
.xray-jump {
	border: none;
	background: transparent;
	color: hwb(var(--primaryColor));
	font-size: 11px;
	cursor: pointer;
	text-decoration: underline;
}
</style>
