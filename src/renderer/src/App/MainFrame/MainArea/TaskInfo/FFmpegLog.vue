<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import { TaskStatus } from '@common/types';
import { diagnoseKomorebiFailure } from '@common/komorebiFailureDoctor';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import {
	buildKomorebiAudioParams,
	buildKomorebiRemuxParams,
	buildKomorebiVideoParams,
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
	type KomorebiAudioPreset,
	type KomorebiRemuxPreset,
	type KomorebiVideoPreset,
} from '@common/komorebiPresets';
import nodeBridge from '@renderer/bridges/nodeBridge';
import Popup from '@renderer/components/Popup/Popup';

const appStore = useAppStore();
const fixing = ref(false);
const selectedTasks = computed(() => {
	const targetId = appStore.showTaskInfo?.[0] ?? [...appStore.selectedTask][0];
	const task = targetId !== undefined ? appStore.currentServer?.data.tasks[targetId] : undefined;
	return task ? { task, id: targetId as number, count: Math.max(1, appStore.selectedTask.size) } : { task: undefined, id: undefined, count: 0 };
});
const fdText = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).failureDoctor);
const failureDiagnosis = computed(() => {
	const task = selectedTasks.value.task;
	if (!task || task.kind === 'ncm' || task.status !== TaskStatus.error) {
		return null;
	}
	return diagnoseKomorebiFailure(task.cmdData || '', task.after?.extra?.komorebiPreset);
});
const canApplyFailureFix = computed(() => {
	const diag = failureDiagnosis.value;
	const task = selectedTasks.value.task;
	if (!diag || !task || diag.actionKind === 'none' || !diag.actionLabelKey) {
		return false;
	}
	const workflow = task.after?.extra?.komorebiWorkflow || 'video-compress';
	if (workflow === 'audio-convert') {
		return diag.actionKind === 'change-output-dir' || Boolean(diag.videoPatch?.extraFfmpegArgs);
	}
	if (workflow === 'remux') {
		return diag.actionKind === 'change-output-dir' || diag.actionKind === 'retry-mkv-container';
	}
	return true;
});

const applyFailureFix = async () => {
	const diag = failureDiagnosis.value;
	const task = selectedTasks.value.task;
	const taskId = selectedTasks.value.id;
	const server = appStore.currentServer;
	if (!diag || !task || task.kind === 'ncm' || taskId === undefined || !server || fixing.value) {
		return;
	}
	const isExclusiveSelection = appStore.selectedTask.size === 1 && appStore.selectedTask.has(taskId);
	fixing.value = true;
	try {
		const workflow = task.after?.extra?.komorebiWorkflow || 'video-compress';
		const inputPaths = (task.after?.input?.files || []).map((f) => f.filePath).filter(Boolean) as string[];
		let rebuilt: any;

		if (workflow === 'audio-convert') {
			const updatedAudio: KomorebiAudioPreset = {
				...defaultKomorebiAudioPreset,
				...(task.after?.extra?.komorebiPreset || appStore.komorebi.audio),
			};
			if (diag.actionKind === 'change-output-dir') {
				const picked = await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
				if (!picked?.[0]) return;
				updatedAudio.outputDir = picked[0];
				if (isExclusiveSelection) appStore.komorebi.audio.outputDir = picked[0];
			} else if (diag.videoPatch?.extraFfmpegArgs) {
				updatedAudio.extraFfmpegArgs = diag.videoPatch.extraFfmpegArgs;
				if (isExclusiveSelection) appStore.komorebi.audio.extraFfmpegArgs = diag.videoPatch.extraFfmpegArgs;
			} else {
				return;
			}
			rebuilt = buildKomorebiAudioParams(inputPaths, updatedAudio);
		} else if (workflow === 'remux') {
			const updatedRemux: KomorebiRemuxPreset = {
				...defaultKomorebiRemuxPreset,
				...(task.after?.extra?.komorebiPreset || appStore.komorebi.remux),
			};
			if (diag.actionKind === 'change-output-dir') {
				const picked = await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
				if (!picked?.[0]) return;
				updatedRemux.outputDir = picked[0];
				if (isExclusiveSelection) appStore.komorebi.remux.outputDir = picked[0];
			} else if (diag.actionKind === 'retry-mkv-container') {
				updatedRemux.container = 'mkv';
				if (isExclusiveSelection) appStore.komorebi.remux.container = 'mkv';
			} else {
				return;
			}
			rebuilt = buildKomorebiRemuxParams(inputPaths, updatedRemux);
		} else {
			const basePreset: KomorebiVideoPreset = {
				...defaultKomorebiVideoPreset,
				...(task.after?.extra?.komorebiPreset || appStore.komorebi.video),
			};
			let updatedPreset: KomorebiVideoPreset = { ...basePreset };

			if (diag.actionKind === 'change-output-dir') {
				const picked = await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
				if (!picked?.[0]) return;
				updatedPreset.outputDir = picked[0];
				if (isExclusiveSelection) appStore.komorebi.video.outputDir = picked[0];
			} else if (diag.actionKind === 'convert-subtitle-utf8' && basePreset.externalSubtitlePath) {
				const res = await server.entity.convertSubtitleToUtf8(basePreset.externalSubtitlePath);
				updatedPreset.externalSubtitlePath = res.utf8Path;
				if (isExclusiveSelection) appStore.komorebi.video.externalSubtitlePath = res.utf8Path;
				Popup({ message: fdText.value.subtitleConverted(res.detectedEncoding), level: 1 });
			} else if (diag.videoPatch) {
				updatedPreset = { ...updatedPreset, ...diag.videoPatch };
				if (isExclusiveSelection) {
					Object.assign(appStore.komorebi.video, diag.videoPatch);
				}
			} else {
				return;
			}
			rebuilt = buildKomorebiVideoParams(inputPaths, updatedPreset);
		}

		await server.entity.setParameters([taskId], [rebuilt]);
		task.after = rebuilt;
		await server.entity.taskReset(taskId);
		await server.entity.taskStart(taskId);
		Popup({ message: fdText.value.fixedAndRetrying, level: 1 });
	} catch (err: any) {
		Popup({ message: err?.message || String(err), level: 3 });
	} finally {
		fixing.value = false;
	}
};

const cmdRef = ref<HTMLTextAreaElement>(null);
watch(() => selectedTasks.value.task?.cmdData, () => {
	const elem = cmdRef.value;
	if (elem) {
		const scrollBottom = elem?.scrollTop + elem.getBoundingClientRect().height;
		if (elem.scrollHeight - scrollBottom < 1) {
			setTimeout(() => {
				elem.scrollTo(0, Number.MAX_SAFE_INTEGER);
			}, 0);
		}
	}
});

onMounted(() => {
	const elem = cmdRef.value;
	if (elem) {
		setTimeout(() => {
			elem.scrollTo(0, Number.MAX_SAFE_INTEGER);
		}, 0);
	}
})

</script>

<template>
	<div class="ffmpegLog">
		<div class="title">{{ !selectedTasks.task ? '您未选择任务' : selectedTasks.task.taskName }}</div>
		<div v-if="failureDiagnosis" class="failure-doctor-card">
			<div class="fd-head">
				<span class="fd-badge">🩺 {{ fdText.header }}</span>
				<span class="fd-title">{{ fdText.texts[failureDiagnosis.titleKey] }}</span>
				<button
					v-if="canApplyFailureFix"
					type="button"
					class="fd-btn"
					:disabled="fixing"
					@click="applyFailureFix"
				>
					{{ fixing ? fdText.fixing : fdText.actions[failureDiagnosis.actionLabelKey!] }}
				</button>
			</div>
			<div class="fd-body">
				<div>{{ fdText.texts[failureDiagnosis.causeKey] }}</div>
				<div class="fd-suggestion">{{ fdText.texts[failureDiagnosis.suggestionKey] }}</div>
				<div v-if="failureDiagnosis.matchedLine" class="fd-matched">
					{{ fdText.matchedLabel }}<code>{{ failureDiagnosis.matchedLine }}</code>
				</div>
			</div>
		</div>
		<div class="code">
			<textarea
				aria-label="任务命令行"
				readonly
				:value="selectedTasks.task?.cmdData"
				ref="cmdRef"
			/>
		</div>
	</div>
</template>

<style lang="less" scoped>
	.ffmpegLog {
		width: 100%;
		height: 100%;
		display: flex;
		flex-direction: column;
		.title {
			font-size: 14px;
			padding: 4px;
		}
		.failure-doctor-card {
			margin: 0 12px 8px;
			padding: 10px 12px;
			border-radius: 8px;
			background: var(--dangerBg);
			border: 1px solid var(--dangerBorder);
			display: flex;
			flex-direction: column;
			gap: 6px;
			font-size: 12px;
			.fd-head {
				display: flex;
				align-items: center;
				gap: 8px;
				flex-wrap: wrap;
			}
			.fd-badge {
				font-weight: 700;
				color: var(--dangerText);
			}
			.fd-title {
				font-weight: 600;
				color: var(--22);
				flex: 1 1 auto;
			}
			.fd-btn {
				height: 26px;
				padding: 0 10px;
				border-radius: 6px;
				border: none;
				background: hwb(var(--primaryColor));
				color: #fff;
				font-size: 12px;
				cursor: pointer;
				&:disabled {
					opacity: 0.6;
					cursor: wait;
				}
			}
			.fd-body {
				color: var(--44);
				line-height: 1.45;
				display: flex;
				flex-direction: column;
				gap: 3px;
			}
			.fd-suggestion {
				color: var(--22);
				font-weight: 500;
			}
			.fd-matched {
				font-size: 11px;
				color: var(--66);
				code {
					font-family: Consolas, monospace;
					word-break: break-all;
				}
			}
		}
		.code {
			width: 100%;
			height: 100%;
			padding: 0 12px 12px;
			box-sizing: border-box;
			textarea {
				border: none;
				background: hwb(var(--bg96) / 0.6);
				outline: none;
				box-sizing: border-box;
				width: 100%;
				height: 100%;
				resize: none;
				color: var(--33);
				font-family: Consolas,monaco,"Noto Mono","黑体","苹方-简","苹方",Roboto;
				font-weight: 400;
				font-size: 12px;
				line-height: 13px; // 52 / 4
				border-radius: 0 2px 2px 0;
				box-shadow: 0 0 1px 1px hwb(0 0% 100% / 0.05), // 外部阴影
							0 3px 6px hwb(0 0% 100% / 0.02) inset; // 内部凹陷阴影
				&:hover {
					background: hwb(var(--bg97) / 0.8);
					box-shadow: 0 0 1px 1px hwb(210deg 0% 0% / 0.5), // 外部阴影
								0 3px 6px hwb(0 0% 100% / 0.02) inset; // 内部凹陷阴影
				}
			}
		}
	}
</style>