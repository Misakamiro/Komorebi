<script setup lang="tsx">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import nodeBridge from '@renderer/bridges/nodeBridge';
import { useAppStore } from '@renderer/stores/appStore';
import { NotificationLevel, TaskStatus, WorkingStatus } from '@common/types';
import { getOutputFileBaseName } from '@common/params/formats';
import { getOutputFileTime } from '@common/utils';
import { showAddTaskPrompt, showOpenFilePrompt } from '@renderer/components/misc/AddTasks';
import Popup from '@renderer/components/Popup/Popup';
import { TaskItem } from './TaskItem/TaskItem';
import showMenu from '@renderer/components/Menu/Menu';
import i11n from '@common/i11n/i11n';
import dropFilesImage from '@renderer/assets/komorebi-guides/drop-files.png';
import ffmpegGuideImage from '@renderer/assets/komorebi-guides/ffmpeg-guide.png';

const appStore = useAppStore();
const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.ffmpegGuide;
});
const trToolbar = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.queueToolbar;
});

type TaskStatusFilter = 'all' | 'active' | 'finished' | 'error';
const statusFilter = ref<TaskStatusFilter>('all');

const taskCounts = computed(() => {
	const list = tasks.value;
	let active = 0;
	let finished = 0;
	let error = 0;
	for (const t of list) {
		if ([TaskStatus.running, TaskStatus.idle_queued, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.stopping, TaskStatus.finishing].includes(t.status)) {
			active++;
		} else if (t.status === TaskStatus.finished) {
			finished++;
		} else if (t.status === TaskStatus.error) {
			error++;
		}
	}
	return { all: list.length, active, finished, error };
});

const filteredTaskIds = computed(() => {
	const list = tasks.value;
	const filter = statusFilter.value;
	return list
		.filter((t) => {
			if (filter === 'all') return true;
			if (filter === 'finished') return t.status === TaskStatus.finished;
			if (filter === 'error') return t.status === TaskStatus.error;
			return [TaskStatus.running, TaskStatus.idle_queued, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.stopping, TaskStatus.finishing].includes(t.status);
		})
		.map((t) => t.id);
});

const handleToolbarAddFiles = () => {
	showOpenFilePrompt().then((fileList) => appStore.addTasks(fileList));
};

const handleToolbarRetryFailed = async () => {
	const entity = appStore.currentServer?.entity;
	if (!entity) return;
	const failedIds = tasks.value.filter((t) => t.status === TaskStatus.error).map((t) => t.id);
	if (!failedIds.length) return;
	await Promise.all(failedIds.map((id) => entity.taskReset(id).catch(() => {})));
	await Promise.all(failedIds.map((id) => entity.taskReady(id).catch(() => {})));
	await entity.queueStart().catch(() => {});
};

const handleToolbarClearFinished = () => {
	const ids = tasks.value.filter((t) => t.status === TaskStatus.finished).map((t) => t.id);
	if (ids.length) {
		appStore.deleteTasks(ids);
	}
};

const handleCycleConcurrency = () => {
	const next = appStore.serviceSettings.maxThreads >= 4 ? 1 : appStore.serviceSettings.maxThreads + 1;
	void appStore.updateServiceSettings({ maxThreads: next });
};

const selectedTask_last = ref(-1);
const taskListRef = ref<HTMLDivElement>();
const itemRefs = ref(new Map());	// index -> TaskItem
const isVisible = ref(new Map<number, boolean>());	// index -> boolean
let observer: IntersectionObserver;

const tasks = computed(() => {
	// console.log('服务器', appStore.currentServer, '任务', appStore.currentServer?.data.tasks);
	const currentServer = appStore.currentServer;
	if (!currentServer) {
		return [];
	}
	const ret = [];
	// 为 tasklist 中的每个条目补充 id（以前我这么设计，是为了节省一个字段，🤔但现在看来这个做法有点“个性”😂）
	for (const [id_s, task] of Object.entries(currentServer.data.tasks)) {
		let id = parseInt(id_s);
		if (id_s !== '-1') {
			ret.push({ ...task, id });
		}
	}
	return ret;
});

// const taskList = computed(() => Object.keys(appStore.currentServer.data.tasks).map((s_id, index) => ({
// 	task: appStore.currentServer.data.tasks[+s_id],
// 	id: +s_id,
// 	index,
// 	selected: appStore.selectedTask.has(+s_id),
// 	shouldHandleHover: true,
// 	onClick: handleTaskClicked,
// })).concat({ task: undefined, id: -1, index: -1 } as any));

// const heightList = computed(() => Object.entries(appStore.currentServer.data.tasks).map(([s_id, task]) => {
// 	const settings = appStore.taskViewSettings;
// 	const uploadFiles = appStore.currentServer.data.uploadFiles.filter((uploadFile) => uploadFile.taskId === +s_id);
// 	const isUploading = uploadFiles.length > 0 && task.status === TaskStatus.initializing;
// 	const showDashboard = [TaskStatus.running, TaskStatus.paused, TaskStatus.paused_queued, TaskStatus.stopping, TaskStatus.finishing].includes(task.status) || isUploading;
// 	let height = 4;
// 	height += settings.showParams ? 24 : 0;
// 	height += showDashboard ? 72 : 0;
// 	height += settings.showCmd ? 64 : 0;
// 	height = Math.max(24, height);
// 	return height;
// }));

const debugLauncher = (() => {
	let clickSpeedCounter = 0;
	let clickSpeedTimer = 0;
	let clickSpeedTimerStatus = false;
	const fn = function (event: MouseEvent) {
		if (!buildInfo.isDev || event.button !== 2) {
			return;
		}
		clickSpeedCounter += 20;
		if (clickSpeedCounter > 100) {
			Popup({
				message: '打开开发者工具',
				level: NotificationLevel.info
			});
			nodeBridge.openDevTools();
			clickSpeedCounter = 0;
			clearInterval(clickSpeedTimer);
			clickSpeedTimerStatus = false;
		} else if (clickSpeedTimerStatus == false) {
			clickSpeedTimerStatus = true;
			clickSpeedTimer = setInterval(() => {
				if (clickSpeedCounter <= 0) {
					clearInterval(clickSpeedTimer);
					clickSpeedTimerStatus = false;
					clickSpeedCounter = 0;
					return;
				}
				clickSpeedCounter -= 1;
			}, 70) as any as number;
		}
	};
	(fn as any).cleanup = () => {
		if (clickSpeedTimer) {
			clearInterval(clickSpeedTimer);
			clickSpeedTimer = 0;
			clickSpeedTimerStatus = false;
			clickSpeedCounter = 0;
		}
	};
	return fn as ((event: MouseEvent) => void) & { cleanup: () => void };
})();

const bindItemRef = (el: any) => {
	if (!el?.$el) {
		for (const [key, elem] of itemRefs.value.entries()) {
			if (!elem?.isConnected) {
				itemRefs.value.delete(key);
			}
		}
		return;
	}
	const index = +el.$el.dataset.index;
	if (itemRefs.value.get(index) !== el.$el) {
		itemRefs.value.set(index, el.$el);
	}
};

watch(() => [appStore.currentServerId, statusFilter.value, filteredTaskIds.value.length] as const, ([srv, filter, len], [prevSrv, prevFilter]) => {
	if (srv !== prevSrv || filter !== prevFilter || selectedTask_last.value >= len) {
		selectedTask_last.value = -1;
	}
});

onBeforeUnmount(() => {
	debugLauncher.cleanup();
	itemRefs.value.clear();
});

const handleTaskClicked = (event: MouseEvent, id: number, index: number) => {
	let currentSelection = new Set(appStore.selectedTask);
	if (event.shiftKey) {
		const visibleIds = filteredTaskIds.value;
		if (selectedTask_last.value !== -1 && visibleIds.length > 0) {
			currentSelection.clear();
			const minIndex = Math.max(0, Math.min(selectedTask_last.value, index));
			const maxIndex = Math.min(visibleIds.length - 1, Math.max(selectedTask_last.value, index));
			for (let i = minIndex; i <= maxIndex; i++) {
				if (visibleIds[i] !== undefined) {
					currentSelection.add(visibleIds[i]);
				}
			}
		} else {
			currentSelection = new Set([id]);
		}
	} else if (event.ctrlKey == true || nodeBridge.os === 'MacOS' && event.metaKey == true) {
		if (currentSelection.has(id)) {
			currentSelection.delete(id);
		} else {
			currentSelection.add(id);
		}
	} else {
		currentSelection.clear();
		currentSelection.add(id);
	}
	selectedTask_last.value = index;
	appStore.selectedTask = new Set([...currentSelection]);
	appStore.applySelectedTask();
};

const handleTaskBatchContextMenu = (event: MouseEvent) => {
	showMenu({
		menu: [
			{ type: 'normal', label: `已选中 ${appStore.selectedTask.size} 个任务`, value: 'description', disabled: true },
			{ type: 'separator',  },
			{ type: 'normal', icon: <span>▶️</span>, label: '立即开始', value: '立即开始选中任务', tooltip: '马上启动所选任务的编码（仅对未启动、排队开始、排队继续任务有效）', onClick: () => {
				for (const taskId of appStore.selectedTask) {
					appStore.currentServer.entity.taskStart(taskId);
				}
			} },
			{ type: 'normal', icon: <span>⏳</span>, label: '排队开始', value: '排队开始选中任务', tooltip: '将所选任务置入准备状态（对未启动任务置入排队开始状态，对已暂停任务置入排队继续状态）', onClick: () => {
				for (const taskId of appStore.selectedTask) {
					appStore.currentServer.entity.taskReady(taskId);
				}
			} },
			{ type: 'normal', icon: <span>⏹️</span>, label: '停止或重置', value: '停止或重置选中任务', tooltip: '对正在运行任务进行软停止，对正在停止任务进行硬停止，对已停止、已完成、出错任务置入未开始状态', onClick: () => {
				for (const taskId of appStore.selectedTask) {
					appStore.currentServer.entity.taskReset(taskId);
				}
			} },
			{ type: 'normal', icon: <span>🗑️</span>, label: '删除', value: '删除选中任务', tooltip: '对未开始、上传中任务进行删除操作（对其他状态任务无效）', onClick: () => {
				appStore.deleteTasks([...appStore.selectedTask]);
			} },
			...(appStore.currentServer.entity.ip !== 'localhost' ? [
				{ type: 'normal' as const, icon: <span>⬇️</span>, label: '下载输出文件', value: '下载输出文件', tooltip: '将所有已完成任务输出文件下载到指定文件夹', onClick: () => {
					const entity = appStore.currentServer.entity;
					const tasks = [...appStore.selectedTask].map((taskId) => appStore.currentServer.data.tasks[taskId]).filter(Boolean);
					if (nodeBridge.env === 'electron') {
						const downloadList = [];
						for (const task of tasks) {
							for (const [s_index, filePath] of Object.entries(task.outputFiles || {})) {
								const output = task.after?.outputs?.[+s_index];
								if (!output || !filePath) continue;
								const newFileBaseName = getOutputFileBaseName(output.mux, task.taskName);
								const url = `http://${entity.ip}:${entity.port}/download/${encodeURIComponent(filePath)}`;
								let fileTime = undefined;
								if (output.mux?.keepFileTime) {
									let { accessTime, createTime, modifyTime } = getOutputFileTime(task, +s_index);
									fileTime = { accessTime, createTime, modifyTime };
								}
								downloadList.push({ url, finalFileBaseName: newFileBaseName, fileTime });
								appStore.downloadMap.set(url, appStore.currentServer.data.id);
							}
						}
						if (downloadList.length) {
							nodeBridge.ipcRenderer?.send('downloadFiles', { sessionId: entity.sessionId, files: downloadList });
						}
					} else {
						const sessionQuery = entity.sessionId ? `&sessionId=${encodeURIComponent(entity.sessionId)}` : '';
						for (const task of tasks) {
							for (const [s_index, filePath] of Object.entries(task.outputFiles || {})) {
								const output = task.after?.outputs?.[+s_index];
								if (!output || !filePath) continue;
								const newFileBaseName = getOutputFileBaseName(output.mux, task.taskName);
								const url = `http://${entity.ip}:${entity.port}/download/${encodeURIComponent(filePath)}`;
								const elem = document.createElement('a');
								elem.href = `${url}?fileBaseName=${encodeURIComponent(newFileBaseName)}${sessionQuery}`;
								elem.click();
							}
						}
					}
				} },
			] : []),
		],
		type: 'action',
		triggerRect: { xMin: event.pageX - 110, xMax: event.pageX + 110, yMin: event.pageY, yMax: event.pageY },
	})
};

const handleDownloadFFmpegClicked = () => {
	nodeBridge.jumpToUrl('https://ffmpeg.org/download.html');
};

// 新任务加入，滚动到底
watch(() => tasks.value.length, (newValue, oldValue) => {
	if (newValue > oldValue) {
		const elem = taskListRef.value?.parentElement;
		if (!elem) {
			return;
		}
		const elemHeight = elem.getBoundingClientRect().height;
		if (elem.scrollTop + elemHeight > elem.scrollHeight - elemHeight * 1) {
			elem.scrollTop = elem.scrollHeight - elem.getBoundingClientRect().height;
		}
	}
});

const handleEntry = (entry: IntersectionObserverEntry, dataset: any) => {
	isVisible.value.set(+dataset.index, entry.isIntersecting);
}
const intersectProps = computed(() => ({ onChange: handleEntry, options: {  } }));

</script>

<template>
	<div class="listarea">
		<div v-if="appStore.currentServer?.data.ffmpegInfo.version" class="queue-toolbar">
			<div class="toolbar-left">
				<button class="tb-btn primary" @click="handleToolbarAddFiles">+ {{ trToolbar.addFiles }}</button>
				<div class="filter-pills">
					<button :class="{ active: statusFilter === 'all' }" @click="statusFilter = 'all'">{{ trToolbar.filterAll }} ({{ taskCounts.all }})</button>
					<button :class="{ active: statusFilter === 'active' }" @click="statusFilter = 'active'">{{ trToolbar.filterActive }} ({{ taskCounts.active }})</button>
					<button :class="{ active: statusFilter === 'finished' }" @click="statusFilter = 'finished'">{{ trToolbar.filterFinished }} ({{ taskCounts.finished }})</button>
					<button v-if="taskCounts.error > 0 || statusFilter === 'error'" :class="{ active: statusFilter === 'error', danger: taskCounts.error > 0 }" @click="statusFilter = 'error'">{{ trToolbar.filterError }} ({{ taskCounts.error }})</button>
				</div>
			</div>
			<div class="toolbar-right">
				<button v-if="taskCounts.error > 0" class="tb-btn warn" @click="handleToolbarRetryFailed">{{ trToolbar.retryFailed }}</button>
				<button v-if="taskCounts.finished > 0" class="tb-btn" @click="handleToolbarClearFinished">{{ trToolbar.clearFinished }}</button>
				<button
					v-if="appStore.currentServer?.entity.ip === 'localhost'"
					class="tb-btn"
					@click="handleCycleConcurrency"
				>
					{{ trToolbar.concurrencyBadge(appStore.serviceSettings.maxThreads) }}
				</button>
			</div>
		</div>
		<div class="tasklist" ref="taskListRef">
			<TransitionGroup name="tasklistTrans">
				<TaskItem
					v-for="(id, index) in (appStore.frontendSettings.useVirtualTaskList ? filteredTaskIds : [])"
					v-intersect="intersectProps"
					:key="id"
					:task="appStore.currentServer.data.tasks[id]"
					:id="id"
					:index="index"
					:show="isVisible.get(index - 2) || isVisible.get(index - 1) || isVisible.get(index) || isVisible.get(index + 1) || isVisible.get(index + 2)"
					:ref="bindItemRef"
					:selected="appStore.selectedTask.has(id)"
					:should-handle-hover="true"
					@click="handleTaskClicked"
					@batchContextMenu="handleTaskBatchContextMenu"
				/>
				<TaskItem
					v-for="(id, index) in (appStore.frontendSettings.useVirtualTaskList ? [] : filteredTaskIds)"
					:key="id"
					:task="appStore.currentServer.data.tasks[id]"
					:id="id"
					:index="index"
					:show="true"
					:selected="appStore.selectedTask.has(id)"
					:should-handle-hover="true"
					@click="handleTaskClicked"
					@batchContextMenu="handleTaskBatchContextMenu"
				/>
			</TransitionGroup>
		</div>
		<div
			v-if="appStore.currentServer?.data.ffmpegInfo.version"
			class="dropfilesdiv"
			@click="appStore.selectedTask = new Set(); appStore.taskSelectionModified = false;"
			@mousedown="debugLauncher($event)"
			@dblclick="nodeBridge.env === 'electron' ? showAddTaskPrompt() : showOpenFilePrompt().then((fileList) => appStore.addTasks(fileList))"
		>
			<img class="dropfilesimage imgNormal" :src="dropFilesImage" alt="" />
		</div>
		<div v-if="!appStore.currentServer?.data.ffmpegInfo.version && appStore.currentServer?.data.ffmpegInfo.scanning" class="noffmpeg">
			<div class="box">
				<img class="guideImage" :src="ffmpegGuideImage" alt="" />
				<div class="right">
					<h2>{{ tr.checkingTitle }}</h2>
					<p class="smallTip">{{ tr.checkingText }}</p>
				</div>
			</div>
		</div>
		<div v-else-if="!appStore.currentServer?.data.ffmpegInfo.version" class="noffmpeg">
			<div class="box">
				<img class="guideImage" :src="ffmpegGuideImage" alt="" />
				<div class="right">
					<h2>{{ tr.missingTitle }}</h2>
					<p class="smallTip">{{ tr.missingTip }}</p>
					<div style="height: 12px" />
					<p>1. <a @click="handleDownloadFFmpegClicked">FFmpeg</a> {{ tr.stepDownload }} <span>{{ appStore.currentServer.data.os || tr.currentOs }}</span></p>
					<p v-if="['Windows', 'unknown'].includes(appStore.currentServer.data.os)">　　2.1. {{ tr.stepWindowsPath }}</p>
					<p v-if="['MacOS', 'Linux'].includes(appStore.currentServer.data.os)">　　2.1. {{ tr.stepUnixPath }}</p>
					<p v-if="['Windows', 'Linux', 'unknown'].includes(appStore.currentServer.data.os)">　　2.2. {{ tr.stepSameDir }}</p>
					<p v-if="appStore.currentServer.data.os === 'MacOS'">　　2.2. {{ tr.stepMacDir(appStore.currentServer.data.isSandboxed ? 'Komorebi.app/Contents/Resources' : 'KomorebiService executable directory') }}</p>
					<div style="height: 4px" />
					<p>{{ tr.restart(appStore.currentServer.entity.ip === 'localhost' ? 'Komorebi' : 'KomorebiService') }}</p>
					<div style="height: 12px" />
				</div>
			</div>
		</div>
	</div>
</template>

<style scoped lang="less">
	.listarea {
		position: relative;
		display: flex;
		flex-direction: column;
		box-sizing: border-box;
		height: 100%;
		padding: 0 0 8px;
		overflow-y: auto;
		.queue-toolbar {
			position: sticky;
			top: 0;
			z-index: 4;
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 8px;
			flex-wrap: wrap;
			padding: 6px 12px;
			margin-bottom: 6px;
			background: hwb(var(--bg97) / 0.9);
			backdrop-filter: blur(8px);
			border-bottom: 1px solid hwb(var(--bg90) / 0.45);
			.toolbar-left, .toolbar-right {
				display: flex;
				align-items: center;
				gap: 6px;
				flex-wrap: wrap;
			}
			.tb-btn {
				height: 24px;
				padding: 0 10px;
				border-radius: 6px;
				border: 1px solid hwb(var(--bg85) / 0.7);
				background: hwb(var(--bg99) / 0.9);
				color: var(--44);
				font-size: 12px;
				cursor: pointer;
				&:hover:not(:disabled) {
					border-color: hwb(var(--primaryColor) / 0.4);
					color: hwb(var(--primaryColor));
				}
				&:disabled {
					opacity: 0.45;
					cursor: default;
				}
				&.primary {
					border-color: hwb(var(--primaryColor) / 0.35);
					background: hwb(var(--primaryColor) / 0.12);
					color: hwb(var(--primaryColor));
					font-weight: 600;
				}
				&.warn {
					border-color: var(--warnBorder);
					background: var(--warnBg);
					color: var(--warnText);
				}
			}
			.filter-pills {
				display: inline-flex;
				align-items: center;
				border: 1px solid hwb(var(--bg88) / 0.65);
				border-radius: 6px;
				overflow: hidden;
				background: hwb(var(--bg99) / 0.7);
				button {
					height: 22px;
					padding: 0 8px;
					border: none;
					border-right: 1px solid hwb(var(--bg88) / 0.5);
					background: transparent;
					color: var(--66);
					font-size: 11.5px;
					cursor: pointer;
					&:last-child {
						border-right: none;
					}
					&.active {
						background: hwb(var(--primaryColor) / 0.14);
						color: hwb(var(--primaryColor));
						font-weight: 600;
					}
					&.danger {
						color: var(--dangerText);
					}
				}
			}
		}
		.tasklist {
			margin-bottom: 14px;
			.tasklistTrans-enter-from {
				--height: 0px !important;
				margin-bottom: 0;
				opacity: 0;
				// transition: all 3s ease, opacity 0.3s linear;	// 进场动画在这里控制 var 无效，需要在子节点直接控制变换的属性
			}
			.tasklistTrans-leave-to {
				--height: 0px !important;
				margin-bottom: 0;
				opacity: 0;
				transform: translateY(-4px);
				transition: height var(--motion-standard) var(--ease-exit), margin-bottom var(--motion-standard) var(--ease-exit), opacity var(--motion-quick) ease, transform var(--motion-standard) var(--ease-exit);
			}
			.tasklistTrans-enter-to, .tasklistTrans-leave-from {
			}
		}
		.dropfilesdiv {
			display: flex;
			width: 100%;
			min-height: 80px;
			flex-grow: 1;
			.dropfilesimage {
				margin: auto;
				width: 100%;
				max-height: 200px;
				height: 100%;
				object-fit: contain;
				opacity: 0.9;
				filter: drop-shadow(0 8px 14px hwb(var(--hoverShadow) / 0.08));
				transform: translateY(0) scale(1);
				transition: transform var(--motion-panel) var(--ease-elegant), opacity var(--motion-standard) ease, filter var(--motion-standard) ease;
				will-change: transform, opacity;
			}
			&:hover .dropfilesimage {
				opacity: 1;
				transform: translateY(-2px) scale(1.015);
				filter: drop-shadow(0 12px 20px hwb(var(--hoverShadow) / 0.12));
			}
			.imgDragging {
				transform: translateY(-4px) scale(1.03);
			}
		}
		.noffmpeg {
			position: absolute;
			left: 0;
			top: 0;
			width: 100%;
			height: 100%;
			display: flex;
			justify-content: center;
			align-items: center;
			.box {
				border-radius: 8px;
				background-color: hwb(var(--bg97) / 0.8);
				box-shadow: 0 3px 2px -2px hwb(var(--highlight)) inset,	// 上亮光
							0 16px 32px 0px hwb(var(--hoverShadow) / 0.02),
							0 6px 6px 0px hwb(var(--hoverShadow) / 0.02),
							0 0 0 1px hwb(var(--highlight) / 0.9);	// 包边
				display: flex;
				justify-content: center;
				align-items: center;
				width: 720px;
				text-align: left;
				transition: width var(--motion-panel) var(--ease-elegant), background-color var(--motion-standard) ease, box-shadow var(--motion-standard) ease;
				@media only screen and (max-width: 760px) {
					width: 660px;
				}
				.guideImage {
					width: 120px;
					height: auto;
					padding-right: 24px;
					object-fit: contain;
					filter: drop-shadow(0 8px 16px hwb(var(--hoverShadow) / 0.1));
					transition: width var(--motion-panel) var(--ease-elegant), padding-right var(--motion-panel) var(--ease-elegant), transform var(--motion-standard) var(--ease-elegant), filter var(--motion-standard) ease;
					will-change: transform;
					@media only screen and (max-width: 680px) {
						width: 0;
						padding-right: 0;
					}
				}
				&:hover .guideImage {
					transform: translateY(-2px);
					filter: drop-shadow(0 12px 20px hwb(var(--hoverShadow) / 0.14));
				}
				.right {
					padding: 0 12px;
					h2 {
						font-size: 20px;
						color: var(--titleText);
					}
					.smallTip {
						margin-top: -16px;
						font-size: 13px;
					}
					p {
						font-size: 15px;
						margin-block-start: 0.5em;
						margin-block-end: 0.5em;
					}
					a {
						color: var(--titleText);
						cursor: pointer;
					}
				}
			}
		}
	}
</style>
