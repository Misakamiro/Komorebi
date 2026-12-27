<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiGlossaryPack } from '@common/komorebiGlossary';
import { defaultKomorebiVideoPreset } from '@common/komorebiPresets';
import Popup from '@renderer/components/Popup/Popup';

const emit = defineEmits<{
	(e: 'openStudio', focusAdvanced?: boolean): void;
}>();

const appStore = useAppStore();
const selectedGoalId = ref<string>('shrink');
const pack = computed(() => getKomorebiGlossaryPack(appStore.frontendSettings.language));

const applyGoal = (goalId: string, label: string) => {
	selectedGoalId.value = goalId;
	if (goalId === 'shrink') {
		appStore.komorebi.workflow = 'video-compress';
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'general',
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			hardwareEncoder: 'auto',
			rateControlMode: 'auto',
			faststart: true,
		});
	} else if (goalId === 'social') {
		appStore.komorebi.workflow = 'video-compress';
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			quality: 2,
			pixelFormat: '8bit',
			faststart: true,
		});
	} else if (goalId === 'edit') {
		appStore.komorebi.workflow = 'video-compress';
		emit('openStudio', true);
		return;
	} else if (goalId === 'audio') {
		appStore.komorebi.workflow = 'audio-convert';
		Object.assign(appStore.komorebi.audio, {
			scene: 'music',
			format: 'mp3',
			quality: 2,
		});
	} else if (goalId === 'remux') {
		appStore.komorebi.workflow = 'remux';
		appStore.komorebi.remux.container = 'mp4';
	}
	Popup({ message: pack.value.wizard.appliedNote(label), level: 1 });
};

const applyPlatform = (platformId: string, label: string) => {
	appStore.komorebi.workflow = 'video-compress';
	if (platformId === 'wechat25') {
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			pixelFormat: '8bit',
			rateControlMode: 'target-size',
			targetSizeMB: 24,
			faststart: true,
		});
	} else if (platformId === 'discord10') {
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			pixelFormat: '8bit',
			resolution: '720p',
			rateControlMode: 'target-size',
			targetSizeMB: 9.5,
			faststart: true,
		});
	} else if (platformId === 'douyin') {
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			pixelFormat: '8bit',
			aspectRatio: '9:16',
			resolution: '1080p',
			scaleMode: 'crop',
			audioLoudnorm: true,
			faststart: true,
		});
	} else if (platformId === 'bilibili') {
		Object.assign(appStore.komorebi.video, {
			...defaultKomorebiVideoPreset,
			scene: 'screen',
			codec: 'h264',
			container: 'mp4',
			quality: 1,
			resolution: '1080p',
			frameRate: 60,
			pixelFormat: '8bit',
			audioBitrateKbps: 192,
			faststart: true,
		});
	}
	Popup({ message: pack.value.wizard.appliedNote(label), level: 1 });
};
</script>

<template>
	<div class="simple-wizard">
		<div class="wizard-head">
			<h3>{{ pack.wizard.headline }}</h3>
			<p>{{ pack.wizard.subline }}</p>
		</div>
		<div class="goal-grid">
			<button
				v-for="goal in pack.wizard.goals"
				:key="goal.id"
				type="button"
				class="goal-card"
				:class="{ active: selectedGoalId === goal.id }"
				@click="applyGoal(goal.id, goal.title)"
			>
				<div class="goal-top">
					<span class="goal-icon">{{ goal.icon }}</span>
					<span class="goal-tag">{{ goal.tag }}</span>
				</div>
				<div class="goal-title">{{ goal.title }}</div>
				<div class="goal-desc">{{ goal.desc }}</div>
			</button>
		</div>

		<div class="platform-strip">
			<div class="platform-label">{{ pack.wizard.platformPresetsTitle }}</div>
			<div class="platform-chips">
				<button
					v-for="plat in pack.wizard.platforms"
					:key="plat.id"
					type="button"
					class="platform-chip"
					:title="plat.desc"
					@click="applyPlatform(plat.id, plat.label)"
				>
					{{ plat.label }}
				</button>
			</div>
		</div>

		<div class="wizard-bridge">
			<button type="button" class="bridge-btn" @click="emit('openStudio', false)">
				{{ pack.wizard.toStudioBtn }}
			</button>
		</div>
	</div>
</template>

<style lang="less" scoped>
.simple-wizard {
	display: flex;
	flex-direction: column;
	gap: 12px;
	padding: 8px 4px 12px;
}
.wizard-head {
	h3 {
		margin: 0;
		font-size: 15px;
		color: var(--22);
	}
	p {
		margin: 4px 0 0;
		font-size: 12px;
		color: var(--66);
	}
}
.goal-grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
	gap: 8px;
}
.goal-card {
	text-align: left;
	padding: 10px 12px;
	border-radius: 10px;
	border: 1px solid hwb(var(--bg88) / 0.7);
	background: hwb(var(--bg100) / 0.72);
	cursor: pointer;
	display: flex;
	flex-direction: column;
	gap: 5px;
	transition: border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease;
	&:hover {
		border-color: hwb(var(--primaryColor) / 0.65);
		transform: translateY(-2px);
		box-shadow: 0 6px 16px rgba(0, 0, 0, 0.08);
	}
	&.active {
		border-color: hwb(var(--primaryColor));
		background: hwb(var(--primaryColor) / 0.08);
	}
}
.goal-top {
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.goal-icon {
	font-size: 18px;
}
.goal-tag {
	font-size: 10px;
	padding: 1px 6px;
	border-radius: 999px;
	background: hwb(var(--primaryColor) / 0.12);
	color: hwb(var(--primaryColor));
	font-weight: 600;
}
.goal-title {
	font-size: 13px;
	font-weight: 700;
	color: var(--22);
}
.goal-desc {
	font-size: 11.5px;
	color: var(--55);
	line-height: 1.4;
}
.platform-strip {
	padding: 9px 11px;
	border-radius: 9px;
	background: hwb(var(--bg96) / 0.72);
	border: 1px solid hwb(var(--bg90) / 0.55);
	display: flex;
	flex-direction: column;
	gap: 7px;
}
.platform-label {
	font-size: 12px;
	font-weight: 600;
	color: var(--33);
}
.platform-chips {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.platform-chip {
	height: 28px;
	padding: 0 11px;
	border-radius: 999px;
	border: 1px solid hwb(var(--primaryColor) / 0.35);
	background: hwb(var(--bg100) / 0.9);
	color: hwb(var(--primaryColor));
	font-size: 12px;
	font-weight: 600;
	cursor: pointer;
	&:hover {
		background: hwb(var(--primaryColor));
		color: #fff;
	}
}
.wizard-bridge {
	display: flex;
	justify-content: flex-end;
}
.bridge-btn {
	border: none;
	background: transparent;
	color: hwb(var(--primaryColor));
	font-size: 12.5px;
	font-weight: 600;
	cursor: pointer;
	padding: 4px 6px;
	&:hover {
		text-decoration: underline;
	}
}
</style>
