<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { getKomorebiGlossaryPack } from '@common/komorebiGlossary';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import { defaultKomorebiAudioPreset, defaultKomorebiVideoPreset, getKomorebiMediaHints, type KomorebiWorkflow } from '@common/komorebiPresets';
import { getFileExtension, getKomorebiInputKind, isKomorebiDroppablePath } from '@common/mediaExtensions';
import i11n from '@common/i11n/i11n';
import nodeBridge from '@renderer/bridges/nodeBridge';
import Popup from '@renderer/components/Popup/Popup';
import type { VisualEditorTab } from './KomorebiVisualEditor.vue';

const props = defineProps<{
	estimateVideoSize?: string;
	hasKnownVideoInput?: boolean;
	selectedTaskCount: number;
	selectedNcmTaskCount: number;
}>();

const emit = defineEmits<{
	(e: 'openStudio'): void;
	(e: 'openPro'): void;
	(e: 'openVisualEditor', tab: VisualEditorTab): void;
	(e: 'openPreviewLab'): void;
	(e: 'validate'): void;
}>();

const appStore = useAppStore();
const activeChip = ref('');

const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.komorebi;
});
const pack = computed(() => getKomorebiGlossaryPack(appStore.frontendSettings.language));
const st = computed(() => getKomorebiStudioText(appStore.frontendSettings.language));
const sn = computed(() => st.value.simpleNcm);

const selectedTasks = computed(() => [...appStore.selectedTask].map((id) => appStore.currentServer?.data.tasks[id]).filter(Boolean));
const selectedInputPaths = computed(() => selectedTasks.value.flatMap((task) => {
	if (task.kind === 'ncm') return task.ncm?.inputs || [];
	return (task.after?.input?.files || []).map((f) => f.filePath).filter((p) => p && !p.startsWith('['));
}));

const getSwitchBlockReason = (target: KomorebiWorkflow): string => {
	if (!selectedTasks.value.length) return '';
	const hasNcm = selectedTasks.value.some((t) => t.kind === 'ncm');
	const hasFfmpeg = selectedTasks.value.some((t) => t.kind !== 'ncm');
	if (target === 'ncm' && hasFfmpeg) return tr.value.workflowGuard.ffmpegOnly;
	if (target !== 'ncm' && hasNcm) return tr.value.workflowGuard.ncmOnly;
	const firstBad = selectedInputPaths.value.find((fp) => !isKomorebiDroppablePath(target, fp));
	if (!firstBad) return '';
	const kind = getKomorebiInputKind(firstBad);
	if (kind === 'audio' && target === 'video-compress') return tr.value.workflowGuard.audioCannotVideo;
	if (kind === 'ncm') return tr.value.workflowGuard.ncmCannotFfmpeg;
	return tr.value.workflowGuard.unsupportedExtension(getFileExtension(firstBad));
};

const safeSwitchWorkflow = (target: KomorebiWorkflow): boolean => {
	const reason = getSwitchBlockReason(target);
	if (reason) {
		Popup({ message: tr.value.workflowGuard.blocked(target, reason), level: 2 });
		return false;
	}
	if (appStore.komorebi.workflow !== target) {
		appStore.komorebi.workflow = target;
	}
	return true;
};

const autoApplyNormal = (label: string) => {
	emit('validate');
	if (props.selectedTaskCount > 0) {
		void appStore.applyKomorebiNormalPreset('selected', { silent: true });
	} else {
		appStore.persistKomorebiGlobalDefaults();
	}
	Popup({ message: pack.value.wizard.appliedNote(label), level: 1 });
};

const autoApplyNcm = (label: string) => {
	if (props.selectedNcmTaskCount > 0) {
		void appStore.applyKomorebiNcmPreset('selected', { silent: true });
	} else {
		appStore.persistKomorebiGlobalDefaults();
	}
	Popup({ message: pack.value.wizard.appliedNote(label), level: 1 });
};

const pickVideoGoal = (id: string, label: string) => {
	if (!safeSwitchWorkflow('video-compress')) return;
	activeChip.value = id;
	const keepVisuals = {
		privacyBoxes: appStore.komorebi.video.privacyBoxes,
		cropRect: appStore.komorebi.video.cropRect,
		watermark: appStore.komorebi.video.watermark,
		trimStart: appStore.komorebi.video.trimStart,
		trimEnd: appStore.komorebi.video.trimEnd,
		outputDir: appStore.komorebi.video.outputDir,
	};
	// Full replacement (never Object.assign) so stale Pro fields like proPixelFormat / proCodec never leak into Simple Mode recipes
	if (id === 'shrink') {
		appStore.komorebi.video = { ...defaultKomorebiVideoPreset, ...keepVisuals, scene: 'general', codec: 'hevc', container: 'mp4', quality: 2, faststart: true };
	} else if (id === 'wechat25') {
		appStore.komorebi.video = { ...defaultKomorebiVideoPreset, ...keepVisuals, scene: 'social', codec: 'h264', container: 'mp4', pixelFormat: '8bit', rateControlMode: 'target-size', targetSizeMB: 24, faststart: true };
	} else if (id === 'discord10') {
		appStore.komorebi.video = { ...defaultKomorebiVideoPreset, ...keepVisuals, scene: 'social', codec: 'h264', container: 'mp4', pixelFormat: '8bit', resolution: '720p', rateControlMode: 'target-size', targetSizeMB: 9.5, faststart: true };
	} else if (id === 'douyin') {
		const primaryInput = selectedTasks.value[0]?.before?.find((inp) => inp.streams?.some((s) => `${s.type || ''}`.toLowerCase() === 'video'));
		const hints = getKomorebiMediaHints(primaryInput);
		const useFull1080Vertical = (hints.videoHeight || 0) >= 1920;
		appStore.komorebi.video = {
			...defaultKomorebiVideoPreset,
			...keepVisuals,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			pixelFormat: '8bit',
			aspectRatio: '9:16',
			resolution: useFull1080Vertical ? 'custom' : 'source',
			customWidth: useFull1080Vertical ? 1080 : undefined,
			customHeight: useFull1080Vertical ? 1920 : undefined,
			scaleMode: 'crop',
			audioLoudnorm: true,
			faststart: true,
		};
	} else if (id === 'bilibili') {
		const primaryInput = selectedTasks.value[0]?.before?.find((inp) => inp.streams?.some((s) => `${s.type || ''}`.toLowerCase() === 'video'));
		const hints = getKomorebiMediaHints(primaryInput);
		const safeRes = (hints.videoHeight && hints.videoHeight < 1080) ? 'source' : '1080p';
		const safeFps = (hints.videoFps && hints.videoFps < 55) ? 'auto' : 60;
		appStore.komorebi.video = { ...defaultKomorebiVideoPreset, ...keepVisuals, scene: 'screen', codec: 'h264', container: 'mp4', quality: 1, resolution: safeRes, frameRate: safeFps, pixelFormat: '8bit', audioBitrateKbps: 192, faststart: true };
	}
	autoApplyNormal(label);
};

const onSimpleQualityChange = () => {
	appStore.komorebi.video.rateControlMode = 'auto';
	appStore.komorebi.video.customCrf = undefined;
	emit('validate');
};

const pickAudioGoal = (id: 'music' | 'lossless' | 'voice' | 'compact', label: string) => {
	if (!safeSwitchWorkflow('audio-convert')) return;
	activeChip.value = `audio-${id}`;
	const keepOutput = {
		outputDir: appStore.komorebi.audio.outputDir,
		outputNameTemplate: appStore.komorebi.audio.outputNameTemplate,
	};
	if (id === 'music') {
		appStore.komorebi.audio = { ...defaultKomorebiAudioPreset, ...keepOutput, scene: 'music', format: 'mp3', quality: 2, loudnorm: false };
	} else if (id === 'lossless') {
		appStore.komorebi.audio = { ...defaultKomorebiAudioPreset, ...keepOutput, scene: 'lossless', format: 'flac', quality: 1, loudnorm: false };
	} else if (id === 'voice') {
		appStore.komorebi.audio = { ...defaultKomorebiAudioPreset, ...keepOutput, scene: 'voice', format: 'opus', quality: 3, sampleRate: 48000, channels: 1, loudnorm: true };
	} else {
		appStore.komorebi.audio = { ...defaultKomorebiAudioPreset, ...keepOutput, scene: 'compact', format: 'aac', quality: 3, sampleRate: 44100, channels: 2, loudnorm: false };
	}
	autoApplyNormal(label);
};

const pickRemuxGoal = (container: 'mp4' | 'mkv' | 'mov', label: string) => {
	if (!safeSwitchWorkflow('remux')) return;
	activeChip.value = `remux-${container}`;
	appStore.komorebi.remux.container = container;
	autoApplyNormal(label);
};

const pickNcmGoal = (id: 'direct' | 'mp3' | 'flac' | 'aac', label: string) => {
	if (!safeSwitchWorkflow('ncm')) return;
	activeChip.value = `ncm-${id}`;
	if (id === 'direct') Object.assign(appStore.komorebi.ncm, { targetFormat: 'auto', qualityMode: 'copy' });
	else if (id === 'mp3') Object.assign(appStore.komorebi.ncm, { targetFormat: 'mp3', qualityMode: 'standard' });
	else if (id === 'flac') Object.assign(appStore.komorebi.ncm, { targetFormat: 'flac', qualityMode: 'copy' });
	else Object.assign(appStore.komorebi.ncm, { targetFormat: 'aac', qualityMode: 'small' });
	autoApplyNcm(label);
};

const chooseDir = async (target: 'video' | 'audio' | 'remux' | 'ncm') => {
	const res = await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
	if (res?.[0]) {
		appStore.komorebi[target].outputDir = res[0];
	}
};

const maskCount = computed(() => appStore.komorebi.video.privacyBoxes?.length || 0);
</script>

<template>
	<div class="simple-panel">
		<!-- VIDEO COMPRESS SIMPLE VIEW -->
		<template v-if="appStore.komorebi.workflow === 'video-compress'">
			<div v-if="estimateVideoSize" class="simple-estimate">{{ estimateVideoSize }}</div>

			<div class="chip-group">
				<button type="button" class="s-chip" :class="{ active: activeChip === 'shrink' }" @click="pickVideoGoal('shrink', '极速瘦身')">📦 {{ pack.wizard.goals[0].title }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'wechat25' }" @click="pickVideoGoal('wechat25', pack.wizard.platforms[0].label)">💬 {{ pack.wizard.platforms[0].label }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'discord10' }" @click="pickVideoGoal('discord10', pack.wizard.platforms[1].label)">🎮 {{ pack.wizard.platforms[1].label }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'douyin' }" @click="pickVideoGoal('douyin', pack.wizard.platforms[2].label)">📱 {{ pack.wizard.platforms[2].label }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'bilibili' }" @click="pickVideoGoal('bilibili', pack.wizard.platforms[3].label)">📺 {{ pack.wizard.platforms[3].label }}</button>
				<button type="button" class="s-chip subtle" @click="safeSwitchWorkflow('remux')">⚡ {{ pack.wizard.goals[4].title }} →</button>
			</div>

			<!-- Visual Drag Tools Bar (Zero Coordinates!) -->
			<div class="visual-bar">
				<span class="vb-title">{{ sn.visualBarTitle }}</span>
				<div class="vb-btns">
					<button type="button" class="vb-btn" @click="emit('openVisualEditor', 'mask')">
						{{ sn.visualMaskBtn }} <em v-if="maskCount">({{ maskCount }})</em>
					</button>
					<button type="button" class="vb-btn" @click="emit('openVisualEditor', 'crop')">
						{{ sn.visualCropBtn }} <em v-if="appStore.komorebi.video.cropRect">●</em>
					</button>
					<button type="button" class="vb-btn" @click="emit('openVisualEditor', 'watermark')">
						{{ sn.visualWmBtn }} <em v-if="appStore.komorebi.video.watermark && appStore.komorebi.video.watermark.mode !== 'none'">●</em>
					</button>
					<button type="button" class="vb-btn" @click="emit('openVisualEditor', 'trim')">
						{{ sn.visualTrimBtn }} <em v-if="appStore.komorebi.video.trimStart || appStore.komorebi.video.trimEnd">●</em>
					</button>
					<button v-if="hasKnownVideoInput" type="button" class="vb-btn accent" @click="emit('openPreviewLab')">
						{{ st.previewLab.openBtn }}
					</button>
				</div>
			</div>

			<!-- Minimal 3 intuitive fields -->
			<div class="simple-grid">
				<label>
					<span>{{ tr.fields.quality }}</span>
					<select v-model.number="appStore.komorebi.video.quality" @change="onSimpleQualityChange">
						<option :value="1">{{ tr.options.qualityHigh }}</option>
						<option :value="2">{{ tr.options.qualityBalanced }}</option>
						<option :value="3">{{ tr.options.qualitySmall }}</option>
						<option :value="4">{{ tr.options.qualityTiny }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.container }}</span>
					<select v-model="appStore.komorebi.video.container" @change="emit('validate')">
						<option value="mp4">MP4</option>
						<option value="mkv">MKV</option>
						<option value="mov">MOV</option>
						<option value="gif">GIF</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="s-path">
						<input v-model="appStore.komorebi.video.outputDir" :placeholder="tr.placeholders.outputToSourceDir" />
						<button type="button" @click="chooseDir('video')">{{ tr.actions.choose }}</button>
					</div>
				</label>
			</div>
		</template>

		<!-- AUDIO CONVERT SIMPLE VIEW -->
		<template v-else-if="appStore.komorebi.workflow === 'audio-convert'">
			<div class="chip-group">
				<button type="button" class="s-chip" :class="{ active: activeChip === 'audio-music' }" @click="pickAudioGoal('music', 'MP3')">🎵 {{ tr.audioScenes.music }} (MP3)</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'audio-lossless' }" @click="pickAudioGoal('lossless', 'FLAC')">💎 {{ tr.audioScenes.lossless }} (FLAC)</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'audio-voice' }" @click="pickAudioGoal('voice', 'Opus')">🎙️ {{ tr.audioScenes.voice }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'audio-compact' }" @click="pickAudioGoal('compact', 'AAC')">📦 {{ tr.audioScenes.compact }}</button>
			</div>
			<div class="ncm-bridge-tip">
				<button type="button" class="bridge-link" @click="safeSwitchWorkflow('ncm')">{{ sn.gotoNcmHint }}</button>
			</div>
			<div class="simple-grid">
				<label>
					<span>{{ tr.fields.targetFormat }}</span>
					<select v-model="appStore.komorebi.audio.format">
						<option value="mp3">MP3</option>
						<option value="flac">FLAC</option>
						<option value="wav">WAV</option>
						<option value="m4a">M4A</option>
						<option value="aac">AAC</option>
						<option value="opus">OPUS</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.qualityPreset }}</span>
					<select v-model.number="appStore.komorebi.audio.quality">
						<option :value="1">{{ tr.options.audioLossless320 }}</option>
						<option :value="2">{{ tr.options.audio192 }}</option>
						<option :value="3">{{ tr.options.audio128 }}</option>
						<option :value="4">{{ tr.options.audio64 }}</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="s-path">
						<input v-model="appStore.komorebi.audio.outputDir" :placeholder="tr.placeholders.outputToSourceDir" />
						<button type="button" @click="chooseDir('audio')">{{ tr.actions.choose }}</button>
					</div>
				</label>
			</div>
		</template>

		<!-- REMUX SIMPLE VIEW -->
		<template v-else-if="appStore.komorebi.workflow === 'remux'">
			<div class="chip-group">
				<button type="button" class="s-chip" :class="{ active: appStore.komorebi.remux.container === 'mp4' }" @click="pickRemuxGoal('mp4', 'MP4')">⚡ MP4 通用无损</button>
				<button type="button" class="s-chip" :class="{ active: appStore.komorebi.remux.container === 'mkv' }" @click="pickRemuxGoal('mkv', 'MKV')">⚡ MKV 万能无损</button>
				<button type="button" class="s-chip" :class="{ active: appStore.komorebi.remux.container === 'mov' }" @click="pickRemuxGoal('mov', 'MOV')">⚡ MOV 剪辑无损</button>
			</div>
			<div class="simple-grid">
				<label>
					<span>{{ tr.fields.targetContainer }}</span>
					<select v-model="appStore.komorebi.remux.container">
						<option value="mp4">MP4</option>
						<option value="mkv">MKV</option>
						<option value="mov">MOV</option>
						<option value="flv">FLV</option>
						<option value="ts">TS</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="s-path">
						<input v-model="appStore.komorebi.remux.outputDir" :placeholder="tr.placeholders.outputToSourceDir" />
						<button type="button" @click="chooseDir('remux')">{{ tr.actions.choose }}</button>
					</div>
				</label>
			</div>
		</template>

		<!-- NCM SIMPLE VIEW (Dedicated & Guarded!) -->
		<template v-else>
			<div class="chip-group">
				<button type="button" class="s-chip" :class="{ active: activeChip === 'ncm-direct' }" @click="pickNcmGoal('direct', sn.ncmDirect)">{{ sn.ncmDirect }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'ncm-mp3' }" @click="pickNcmGoal('mp3', sn.ncmMp3)">{{ sn.ncmMp3 }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'ncm-flac' }" @click="pickNcmGoal('flac', sn.ncmFlac)">{{ sn.ncmFlac }}</button>
				<button type="button" class="s-chip" :class="{ active: activeChip === 'ncm-aac' }" @click="pickNcmGoal('aac', sn.ncmAac)">{{ sn.ncmAac }}</button>
			</div>
			<div class="simple-grid">
				<label>
					<span>{{ tr.fields.convertFormat }}</span>
					<select v-model="appStore.komorebi.ncm.targetFormat">
						<option value="auto">{{ sn.ncmDirect }}</option>
						<option value="mp3">MP3</option>
						<option value="flac">FLAC</option>
						<option value="wav">WAV</option>
						<option value="aac">AAC</option>
						<option value="m4a">M4A</option>
					</select>
				</label>
				<label>
					<span>{{ tr.fields.outputDir }}</span>
					<div class="s-path">
						<input v-model="appStore.komorebi.ncm.outputDir" :placeholder="tr.placeholders.outputToSourceRoot" />
						<button type="button" @click="chooseDir('ncm')">{{ tr.actions.choose }}</button>
					</div>
				</label>
				<label class="s-check">
					<input type="checkbox" v-model="appStore.komorebi.ncm.recursive" />
					<span>{{ tr.options.recursive }}</span>
				</label>
			</div>
		</template>

		<div class="simple-footer-links">
			<button type="button" class="bridge-link" @click="emit('openStudio')">{{ sn.openStudioBtn }}</button>
			<button type="button" class="bridge-link" @click="emit('openPro')">{{ sn.openProBtn }}</button>
		</div>
	</div>
</template>

<style lang="less" scoped>
.simple-panel {
	max-width: 1120px;
	margin: 0 auto;
	display: flex;
	flex-direction: column;
	gap: 10px;
	text-align: left;
}
.simple-estimate {
	font-size: 13px;
	font-weight: 600;
	color: hwb(var(--primaryColor));
	padding: 6px 10px;
	border-radius: 8px;
	background: hwb(var(--primaryColor) / 0.08);
}
.chip-group {
	display: flex;
	flex-wrap: wrap;
	gap: 7px;
}
.s-chip {
	height: 32px;
	padding: 0 12px;
	border-radius: 999px;
	border: 1px solid hwb(var(--bg85) / 0.8);
	background: hwb(var(--bg100));
	color: var(--22);
	font-size: 12.5px;
	font-weight: 500;
	cursor: pointer;
	transition: all 0.15s ease;
	&:hover {
		border-color: hwb(var(--primaryColor));
		color: hwb(var(--primaryColor));
	}
	&.active {
		background: hwb(var(--primaryColor));
		border-color: hwb(var(--primaryColor));
		color: #fff;
		font-weight: 600;
	}
	&.subtle {
		background: hwb(var(--bg95));
		color: var(--55);
	}
}
.visual-bar {
	padding: 9px 12px;
	border-radius: 10px;
	background: hwb(var(--bg96) / 0.85);
	border: 1px solid hwb(var(--primaryColor) / 0.22);
	display: flex;
	flex-direction: column;
	gap: 7px;
	.vb-title { font-size: 12px; font-weight: 600; color: var(--33); }
	.vb-btns { display: flex; flex-wrap: wrap; gap: 7px; }
	.vb-btn {
		height: 30px;
		padding: 0 12px;
		border-radius: 8px;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg100));
		color: var(--22);
		font-size: 12px;
		font-weight: 600;
		cursor: pointer;
		em { font-style: normal; color: hwb(var(--primaryColor)); margin-left: 3px; }
		&:hover { border-color: hwb(var(--primaryColor)); color: hwb(var(--primaryColor)); }
		&.accent {
			background: hwb(var(--primaryColor) / 0.1);
			border-color: hwb(var(--primaryColor) / 0.4);
			color: hwb(var(--primaryColor));
		}
	}
}
.ncm-bridge-tip {
	padding: 6px 10px;
	border-radius: 8px;
	background: hwb(var(--bg95));
}
.simple-grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
	gap: 10px 14px;
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		font-size: 12px;
		color: var(--44);
		select, input:not([type="checkbox"]) {
			height: 32px;
			padding: 0 9px;
			border-radius: 8px;
			border: 1px solid hwb(var(--bg85));
			background: hwb(var(--bg100));
			color: var(--22);
			font-size: 13px;
		}
		&.s-check {
			flex-direction: row;
			align-items: center;
			gap: 6px;
			padding-top: 18px;
			color: var(--22);
		}
	}
}
.s-path {
	display: flex;
	gap: 6px;
	input { flex: 1 1 auto; min-width: 0; }
	button {
		height: 32px;
		padding: 0 10px;
		border-radius: 8px;
		border: 1px solid hwb(var(--bg85));
		background: hwb(var(--bg95));
		color: var(--22);
		cursor: pointer;
		font-size: 12px;
	}
}
.simple-footer-links {
	display: flex;
	justify-content: flex-end;
	gap: 14px;
	flex-wrap: wrap;
}
.bridge-link {
	border: none;
	background: transparent;
	color: hwb(var(--primaryColor));
	font-size: 12px;
	font-weight: 600;
	cursor: pointer;
	padding: 2px 4px;
	&:hover { text-decoration: underline; }
}
</style>
