import { h, nextTick, VNodeRef } from 'vue';
import { defineStore } from 'pinia';
import CryptoJS from 'crypto-js';
import { FFmpegCodecDetail, FFmpegDemuxerDetail, FFmpegFilterDetail, FFmpegMuxerDetail, NcmTaskParams, Notification, NotificationLevel, OutputParams, TaskStatus, WorkingStatus } from '@common/types';
import { version } from '@common/constants'; 
import { Server } from '@renderer/types';
import { defaultParams } from "@common/defaultParams";
import {
	buildKomorebiAudioParams,
	buildKomorebiRemuxParams,
	buildKomorebiVideoParams,
	clearKomorebiCpuFallbackState,
	clearKomorebiRemuxFallbackState,
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
	getKomorebiAudioSceneDefinition,
	getKomorebiMediaHints,
	getKomorebiVideoSceneDefinition,
	KomorebiAudioPreset,
	KomorebiAudioScene,
	KomorebiMode,
	KomorebiRemuxPreset,
	KomorebiVideoPreset,
	KomorebiVideoScene,
	KomorebiWorkflow,
	normalizeKomorebiAudioPreset,
	normalizeKomorebiRemuxPreset,
	normalizeKomorebiVideoPreset,
} from '@common/komorebiPresets';
import {
	createCustomProfile,
	KomorebiCustomProfile,
	KomorebiNcmProfilePreset,
	MAX_CUSTOM_PROFILES,
	parseAndValidateImportedProfiles,
	sanitizeProfilePreset,
	serializeProfilesBundle,
	updateCustomProfile,
} from '@common/komorebiProfiles';
import type { UpdaterState } from '@common/updaterTypes';
import { getPathBaseName, normalizeFilesystemPathForKomorebi } from '@common/filePath';
import { ServiceBridge, ServiceBridgeStatus } from '@renderer/bridges/serviceBridge'
import { LanguageCode, setLanguage } from '@common/i11n/i11n';
import i11n from '@common/i11n/i11n';
import { randomString, replaceOutputParams } from '@common/utils';
import { getMenuItemByValue } from '@common/menu';
import { allVcodecs, builtInVcodecs } from '@common/params/vcodecs';
import { allAcodecs, builtInAcodecs } from '@common/params/acodecs';
import { allMuxers, builtInMuxers } from '@common/params/formats';
import path from '@common/path';
import { parseFFmpegCodecsToCodecsList, parseFFmpegFiltersToFiltersList, parseFFmpegMuDeMuxersToList } from '@common/params/parser';
import { clearServerRuntimeTimers, handleCmdUpdate, handleFFmpegInfo, handleProgressUpdate, handleTasklistUpdate, handleNotificationUpdate, handleTaskUpdate, handleWorkingStatusUpdate } from '@renderer/logic/eventsHandler';
import { getKomorebiWorkflowForPaths, isKomorebiDroppablePath, isKomorebiKnownInputPath } from '@common/mediaExtensions';
import nodeBridge from '@renderer/bridges/nodeBridge';
import { addUploadTask, cancelUploadFile } from '../logic/transferManager2';
import { validateAndFixKomorebiVideoPreset } from '@common/komorebiValidator';
import { getLimitaion } from '../logic/limitaions';
import Popup from '@renderer/components/Popup/Popup';

const { trimExt } = path;

type KomorebiNcmPreset = NcmTaskParams & {
	rawInputs: string;
};

interface StoreState {
	// 鐣岄潰绫?
	showMenuCenter: 0 | 1 | 2; // 0锛氬叧闂€€1锛氬紑鍚彍鍗曟爮銆€2锛氬叏寮€
	showInfoCenter: boolean;
	showTransferCenter: boolean;
	showTaskInfo: [taskId: number, tab: 0 | 1 | 2, params?: any] | undefined;
	showDragFilesOverlay: boolean;
	paraSelected: number,
	komorebiMode: KomorebiMode;
	komorebi: {
		workflow: KomorebiWorkflow;
		video: KomorebiVideoPreset;
		audio: KomorebiAudioPreset;
		remux: KomorebiRemuxPreset;
		ncm: KomorebiNcmPreset;
	};
	komorebiProfiles: KomorebiCustomProfile[];
	activeKomorebiProfileId: Record<KomorebiWorkflow, string>;
	draggerPos: number,
	taskViewSettings: {
		showParams: boolean,
		showDashboard: boolean,
		showCmd: boolean,
		cmdDisplay: 'input' | 'output',
		paramsVisibility: {
			duration: 'all' | 'input' | 'none',
			format: 'all' | 'input' | 'none',
			smpte: 'all' | 'input' | 'none',
			video: 'all' | 'input' | 'none',
			audio: 'all' | 'input' | 'none',
		},
	},
	frontendSettings: {
		colorTheme: string,
		colorThemeMode: 'light' | 'dark' | 'system',
		language: LanguageCode,
		animationSpeed: 'default' | 'fast' | 'slow',
		useIEC: boolean,
		useVirtualTaskList: boolean,
		autoCheckUpdate: boolean,
		skippedUpdateVersion: string,
		postQueueAction: 'none' | 'notify' | 'open-output' | 'sleep' | 'shutdown',
		updateMirrorPrefix: string,
		experienceMode: 'simple' | 'studio' | 'pro',
	},
	serviceSettings: {
		maxThreads: number,
		preserveUnfinishedTasks: boolean,
		reprobingGpu: boolean,
	},
	powerCountdown: {
		action: 'sleep' | 'shutdown',
		secondsLeft: number,
	} | null,
	updater: UpdaterState,
	showUpdateDialog: boolean,
	unreadNotificationCount: number,
	componentRefs: { [key: string]: VNodeRef | Element },
	// 闈炵晫闈㈢被
	notifications: Notification[],
	servers: Server[];
	currentServerId: string;
	selectedTask: Set<number>,
	taskSelectionModified: boolean;	// 淇敼鍙傛暟鍚庢樉绀烘彁绀烘槸鍚﹀簲鐢ㄥ埌鎵€鏈変换鍔★紝鏇存敼 selectedTask 鏃跺幓闄ゆ樉绀?
	globalParams: OutputParams;
	presetName: string | undefined;
	availablePresets: string[];
	downloadMap: Map<string, string>;	// <url, serverId>
	latestVersion?: string;
	functionLevel: number;
	queueTogglePending: boolean;
	suppressLiveSync: boolean;
}

// useStore 鍙互鏄?useUser銆乽seCart 涔嬬被鐨勪换浣曚笢瑗?// 绗竴涓弬鏁版槸搴旂敤绋嬪簭涓?store 鐨勫敮涓€ id
export const useAppStore = defineStore('app', {
	// other options...
	// 鎺ㄨ崘浣跨敤 瀹屾暣绫诲瀷鎺ㄦ柇鐨勭澶村嚱鏁?
	state: (): StoreState => {
		return {
			// 鎵€鏈夎繖浜涘睘鎬ч兘灏嗚嚜鍔ㄦ帹鏂叾绫诲瀷
			// 鐣岄潰绫?
			showMenuCenter: 0,
			showInfoCenter: false,
			showTransferCenter: false,
			showTaskInfo: undefined,
			showDragFilesOverlay: false,
			paraSelected: 1,
			komorebiMode: 'normal',
			komorebi: {
				workflow: 'video-compress',
				video: JSON.parse(JSON.stringify(defaultKomorebiVideoPreset)),
				audio: JSON.parse(JSON.stringify(defaultKomorebiAudioPreset)),
				remux: JSON.parse(JSON.stringify(defaultKomorebiRemuxPreset)),
				ncm: {
					rawInputs: '',
					inputs: [],
					outputDir: '',
					outputNameTemplate: '',
					recursive: true,
					deleteSource: false,
					targetFormat: 'auto',
					qualityMode: 'copy',
				},
			},
			komorebiProfiles: [],
			activeKomorebiProfileId: {
				'video-compress': '',
				'audio-convert': '',
				remux: '',
				ncm: '',
			},
			draggerPos: 0.57,
			taskViewSettings: {
				showParams: true,
				showDashboard: true,
				showCmd: true,
				cmdDisplay: 'input',
				paramsVisibility: {
					duration: 'none',
					format: 'none',
					smpte: 'none',
					video: 'none',
					audio: 'none',
				},
			},
			frontendSettings: {
				colorTheme: 'themeLight',
				colorThemeMode: 'system',
				language: 'zh-CN',
				animationSpeed: 'default',
				useIEC: false,
				useVirtualTaskList: true,
				autoCheckUpdate: true,
				skippedUpdateVersion: '',
				postQueueAction: 'notify',
				updateMirrorPrefix: '',
				experienceMode: 'studio',
			},
			serviceSettings: {
				maxThreads: 2,
				preserveUnfinishedTasks: true,
				reprobingGpu: false,
			},
			powerCountdown: null,
			updater: {
				status: 'idle',
				currentVersion: version.replace(/\s+\*$/, ''),
				latestVersion: '',
				releaseName: '',
				releaseNotes: '',
				releaseUrl: 'https://github.com/Misakamiro/Komorebi/releases',
				publishedAt: '',
				installMode: 'installer',
				assetName: '',
				assetSize: 0,
				downloadedBytes: 0,
				totalBytes: 0,
				downloadPercent: 0,
				bytesPerSecond: 0,
				downloadedFilePath: '',
				errorMessage: '',
				checkedAt: 0,
			},
			showUpdateDialog: false,
			unreadNotificationCount: 0,
			componentRefs: {},
			// 闈炵晫闈㈢被
			notifications: [],
			servers: [],
			currentServerId: undefined,
			selectedTask: new Set(),
			taskSelectionModified: false,
			globalParams: JSON.parse(JSON.stringify(defaultParams)),
			presetName: '',
			availablePresets: [],
			downloadMap: new Map(),
			latestVersion: undefined,
			functionLevel: 100,
			queueTogglePending: false,
			suppressLiveSync: false,
		};
	},
	getters: {
		currentServer: (state) => {
			return state.servers.find((server) => server.data.id === state.currentServerId);
		},
		localServer: (state) => {
			// app 鍒濆鍖栭€昏緫涓細閫氳繃璇嗗埆 nodeBridge.env 娣诲姞涓€涓?localhost 鏈嶅姟鍣ㄣ€傞櫎姝や互澶栨病鏈夋坊鍔?localhost 鐨勬笭閬?
			return state.servers.length && state.servers[0].entity.ip === 'localhost' ? state.servers[0] : undefined;
		},
	},
	actions: {
		// #region 浠诲姟澶勭悊
		/**
		 * 娣诲姞涓€绯诲垪浠诲姟銆備粎鏀寔鏈湴鏂囦欢鍜岃繙绋嬭矾寰勶紝鏈湴鏂囦欢澶归渶灞曞紑鍚庡啀浼犲叆锛屾湭鐭ヨ矾寰勪紶鍏ユ棤鏁?		 * Promise 鏈€缁堜細鍦ㄥ悗绔繑鍥炰换鍔℃洿鏂帮紙鎴?200ms 瓒呮椂锛夊悗锛屽苟灏?globalParams 鏇挎崲鍚?resolve
		 */
		addTasks (inputList: string[] | FileList, type: 'multiTask' | 'multiInput' = 'multiTask') {
			return new Promise(async (resolve) => {
				const 这 = useAppStore();
				const server = 这.currentServer;
				const rawItems = Array.from((inputList || []) as ArrayLike<string | File>);
				if (!rawItems.length) {
					resolve([]);
					return;
				}
				if (!server?.entity) {
					Popup({ message: '请先连接本地或远端服务。', level: NotificationLevel.warning });
					resolve([]);
					return;
				}

				function allTimerFinish() {
					Promise.all(newlyAddedTaskIds).then((ids) => {
						const validIds = ids.filter((id) => typeof id === 'number' && id >= 0);
						const idSet = new Set(validIds);
						const finish = () => {
							clearTimeout(timer);
							server.entity.off('taskUpdate', handler);
							const readyIds = validIds.filter((id) => Boolean(server.data.tasks[id]));
							这.selectedTask = new Set(readyIds.length ? readyIds : validIds);
							这.applySelectedTask();
							resolve(validIds);
						};
						const handler = (payload?: { taskId?: number }) => {
							if (payload?.taskId !== undefined && idSet.size && !idSet.has(payload.taskId)) {
								return;
							}
							if (validIds.every((id) => Boolean(server.data.tasks[id]))) {
								finish();
							}
						};
						const timer = setTimeout(finish, 250);
						server.entity.on('taskUpdate', handler);
						if (validIds.length && validIds.every((id) => Boolean(server.data.tasks[id]))) {
							finish();
						}
					});
				}

				// 自动展开本地目录（修复从菜单选择文件夹被按扩展名误拒的问题）
				const inputItems: Array<string | File> = [];
				const stringEntries: Array<{ idx: number; value: string }> = [];
				rawItems.forEach((item, idx) => {
					if (typeof item === 'string' && item.trim()) {
						stringEntries.push({ idx, value: item.trim() });
					}
				});
				const dirResults = new Map<number, string[]>();
				if (stringEntries.length && nodeBridge.env === 'electron') {
					try {
						const categorized = await nodeBridge.getPathsCategorized(stringEntries.map((e) => e.value).join('\n'));
						for (let i = 0; i < stringEntries.length; i++) {
							if (categorized?.lineResults?.[i] === 'ld') {
								const expanded = await nodeBridge.listItemsInDirectory(stringEntries[i].value, { mode: 'getFiles', recursive: true, fullPath: true });
								dirResults.set(stringEntries[i].idx, expanded);
							}
						}
					} catch {}
				}
				rawItems.forEach((item, idx) => {
					if (dirResults.has(idx)) {
						inputItems.push(...(dirResults.get(idx) || []));
					} else {
						inputItems.push(item);
					}
				});

				const isRemoteService = server.entity.ip !== 'localhost';
				const newlyAddedTaskIds: Promise<number>[] = [];
				const inputPathOf = (input: string | File) => typeof input === 'string' ? input : ((input as any).path || input.name || '');
				const supportedInputItems = inputItems.filter((input) => isKomorebiKnownInputPath(inputPathOf(input)));
				const nextWorkflow = getKomorebiWorkflowForPaths(supportedInputItems.map(inputPathOf), 这.komorebi.workflow);
				let dropDelayCount = 0;

				if (!supportedInputItems.length || !nextWorkflow) {
					Popup({ message: '没有找到 Komorebi 支持的媒体文件。请检查文件格式或路径是否正确。', level: NotificationLevel.warning });
					resolve([]);
					return;
				}
				if (supportedInputItems.length !== inputItems.length) {
					Popup({ message: `已跳过 ${inputItems.length - supportedInputItems.length} 个不支持的文件。`, level: NotificationLevel.warning });
				}
				if (nextWorkflow !== 这.komorebi.workflow) {
					这.suppressLiveSync = true;
					这.selectedTask = new Set();
					这.komorebi.workflow = nextWorkflow;
					void nextTick(() => {
						这.suppressLiveSync = false;
					});
				}
				if (nextWorkflow === 'ncm') {
					const taskId = await 这.addNcmTasksFromInputs(supportedInputItems);
					resolve(typeof taskId === 'number' ? [taskId] : []);
					return;
				}

				if (type === 'multiTask') {
					let needStopCuzLimit = false;	// 因为使用 setTimeout 逐个添加，需要用标记位停止后续添加。
					let finishedAddAttempts = 0;
					const finishAddAttempt = () => {
						finishedAddAttempts++;
						if (finishedAddAttempts === supportedInputItems.length) {
							allTimerFinish();
						}
					};
					for (const input of supportedInputItems) {
						setTimeout(async () => {	// 保留轻微错峰，避免大量任务同时进入列表时界面过于生硬。
							if (needStopCuzLimit) {
								finishAddAttempt();
								return;
							}
							const fileBaseName = typeof input === 'string' ? getPathBaseName(input) : input.name;
							const fileType = typeof input === 'string' ? (await nodeBridge.getPathsCategorized(input)).lineResults?.[0] : 'lf';
							const needUpload = fileType === 'lf' && isRemoteService;	// 远程服务需要上传本地文件；本地 Electron 任务直接使用原路径。
							// console.log('添加任务', input, fileType);
							if (needUpload) {
								const limitedFileSizeGB = getLimitaion('maxUploadSizeGB');
								const stats = typeof input === 'string' ? await nodeBridge.getLocalFileStats(input) : null;
								const fileSize = typeof input === 'string' ? (stats?.size ?? 0) : input.size;
								if (fileSize > limitedFileSizeGB * 1000 * 1000 * 1000) {
									Popup({
										message: `${fileBaseName} 文件大小超过 ${limitedFileSizeGB} GB，暂不支持上传操作`,
										level: 2,
									});
									finishAddAttempt();
									return;
								}
							}
							const inputName = `[uploading] ${fileBaseName}`
							let promise: Promise<number> = 这.addTask(
								trimExt(fileBaseName),
								[needUpload ? inputName : (typeof input === 'string' ? input : input.path)],
								server as any,
							);	// 远程文件先用占位名建任务，本地文件直接用路径建任务。
							if (needUpload) {
								// addTask 后后端会先发 tasklistUpdate，再 resolve addTask；上传流程不依赖完整 task 内容。
								promise.then(async (taskId) => {
									if (typeof taskId !== 'number' || taskId < 0) return;
									const file = await addUploadTask(server as any, input, taskId, fileBaseName, inputName);
									server.data.uploadFiles.push(file);
								}).catch((uploadErr) => {
									console.warn(`启动远程上传失败 (${fileBaseName}):`, uploadErr);
									Popup({ message: `${fileBaseName} 上传启动失败`, level: NotificationLevel.error });
								});
							}
							newlyAddedTaskIds.push(promise);
							finishAddAttempt();
						}, dropDelayCount);
						// console.log(dropDelayCount)
						dropDelayCount += 66.67;
					}
				} else if (type === 'multiInput') {
					/**
					 * 本地：无需上传，字符串原样传入，File 读取 .path。
					 * 远程：文件先生成 inputName 占位符再上传；文件夹暂不支持远程拖入。
					 */
					// 先添加占位符任务，然后收集输入并落盘占位参数，最后再启动上传，防止 mergeUploaded 早于 setParameters 到达
					const firstFileBaseName = typeof supportedInputItems[0] === 'string' ? trimExt(getPathBaseName(supportedInputItems[0])) : supportedInputItems[0]?.name;
					const taskId = await 这.addTask(
						firstFileBaseName ? trimExt(firstFileBaseName) : `新任务 ${new Date().toISOString()}`,
						[],
						server as any,
					);
					if (typeof taskId !== 'number' || taskId < 0) {
						allTimerFinish();
						return;
					}
					newlyAddedTaskIds.push(Promise.resolve(taskId));

					const inputPaths: string[] = [];
					const pendingUploads: Array<{ input: string | File; fileBaseName: string; inputName: string }> = [];
					for (const input of supportedInputItems) {
						const fileBaseName = typeof input === 'string' ? getPathBaseName(input) : input.name;
						const fileType = typeof input === 'string' ? (await nodeBridge.getPathsCategorized(input)).lineResults?.[0] : 'lf';
						const needUpload = fileType === 'lf' && isRemoteService;
						if (needUpload) {
							const limitedFileSizeGB = getLimitaion('maxUploadSizeGB');
							const stats = typeof input === 'string' ? await nodeBridge.getLocalFileStats(input) : null;
							const fileSize = typeof input === 'string' ? (stats?.size ?? 0) : input.size;
							if (fileSize > limitedFileSizeGB * 1000 * 1000 * 1000) {
								Popup({
									message: `${fileBaseName} 文件大小超过 ${limitedFileSizeGB} GB，暂不支持上传操作`,
									level: 2,
								});
								continue;
							}
							const inputName = `[uploading] ${fileBaseName}`;
							inputPaths.push(inputName);
							pendingUploads.push({ input, fileBaseName, inputName });
						} else {
							inputPaths.push(typeof input === 'string' ? input : input.path);
						}
					}

					// 使用已捕获的 server 写入输入占位列表（新拖入文件剥离单文件专属裁切/打码避免串片）
					const params = 这.buildKomorebiParamsForInputs(inputPaths, { stripPerFileEdits: true }) || 这.globalParams;
					try {
						await server.entity.setParameters([taskId], [{
							...params,
							input: {
								files: inputPaths.map((filePath, index) => ({
									filePath: normalizeFilesystemPathForKomorebi(filePath),
									demuxer: params.input.files[index]?.demuxer ?? '自动',
									begin: params.input.files[index]?.begin ?? '',
									end: params.input.files[index]?.end ?? '',
									hwaccel: params.input.files[index]?.hwaccel ?? '自动',
									realtime: params.input.files[index]?.realtime ?? false,
									detail: params.input.files[index]?.detail ?? {},
									custom: params.input.files[index]?.custom ?? '',
								})),
							},
						}]);
						for (const item of pendingUploads) {
							try {
								const file = await addUploadTask(server as any, item.input, taskId, item.fileBaseName, item.inputName);
								server.data.uploadFiles.push(file);
							} catch (uploadErr) {
								console.warn(`启动多输入远程上传失败 (${item.fileBaseName}):`, uploadErr);
								Popup({ message: `${item.fileBaseName} 上传启动失败`, level: NotificationLevel.error });
							}
						}
					} catch (paramErr) {
						console.warn('设置多输入任务参数失败:', paramErr);
						Popup({ message: '设置多输入任务参数失败，请重试。', level: NotificationLevel.error });
					}
					allTimerFinish();
				}
			});
		},
		/**
		 * 娣诲姞浠诲姟
		 * path 灏嗚嚜鍔ㄦ坊鍔犲埌 params 涓幓
		 * @param path 杈撳叆鏂囦欢鐨勮矾寰勩€傝嫢涓鸿繙绋嬩换鍔″垯闇€瀹氫箟涓€涓崰浣嶇锛屽畬鎴愪笂浼犲悗閫氳繃 service.mergeUploaded 淇鏂囦欢鍚?		 */
		addTask(fileName: string, paths: string[], targetServer?: Server): Promise<number> {
			const 这 = useAppStore();
			const currentBridge = targetServer?.entity || 这.currentServer?.entity;
			if (!currentBridge) {
				return Promise.resolve(-1);
			}
			const params: OutputParams = JSON.parse(JSON.stringify(这.buildKomorebiParamsForInputs(paths, { stripPerFileEdits: true }) || 这.globalParams));
			params.input.files = paths.map((path, index) => ({
				filePath: normalizeFilesystemPathForKomorebi(path),
				demuxer: params.input.files[index]?.demuxer ?? '自动',
				begin: params.input.files[index]?.begin ?? '',
				end: params.input.files[index]?.end ?? '',
				hwaccel: params.input.files[index]?.hwaccel ?? '自动',
				realtime: params.input.files[index]?.realtime ?? false,
				detail: params.input.files[index]?.detail ?? {},
				custom: params.input.files[index]?.custom ?? '',
			}));
			const result = currentBridge.taskAdd(fileName, params);
			return result;
		},
		getKomorebiCurrentInputPaths(): string[] {
			const store = useAppStore();
			const selectedId = [...store.selectedTask][0];
			const sourceParams = selectedId !== undefined
				? store.currentServer?.data.tasks[selectedId]?.after
				: store.globalParams;
			return (sourceParams?.input.files || [])
				.map((file) => file.filePath)
				.filter((filePath) => filePath && !filePath.startsWith('[')) as string[];
		},
		buildKomorebiCurrentParams(): OutputParams | undefined {
			const store = useAppStore();
			const inputs = store.getKomorebiCurrentInputPaths();
			return store.buildKomorebiParamsForInputs(inputs);
		},
		buildKomorebiParamsForInputs(inputs: string[], options?: { stripPerFileEdits?: boolean; silent?: boolean }): OutputParams | undefined {
			const store = useAppStore();
			if (store.komorebi.workflow === 'video-compress') {
				const rawPreset: KomorebiVideoPreset = options?.stripPerFileEdits
					? { ...store.komorebi.video, cropRect: undefined, privacyBoxes: undefined }
					: store.komorebi.video;
				const normalized = normalizeKomorebiVideoPreset(rawPreset);
				if (!options?.stripPerFileEdits && normalized.codec !== store.komorebi.video.codec) {
					store.komorebi.video.codec = normalized.codec;
					if (!options?.silent) {
						Popup({ message: '当前封装与视频编码不兼容，已自动修正为更稳定的编码组合。', level: NotificationLevel.warning });
					}
				}
				const built = buildKomorebiVideoParams(inputs, rawPreset);
				clearKomorebiCpuFallbackState(built);
				clearKomorebiRemuxFallbackState(built);
				return built;
			}
			if (store.komorebi.workflow === 'audio-convert') {
				return buildKomorebiAudioParams(inputs, store.komorebi.audio);
			}
			if (store.komorebi.workflow === 'remux') {
				return buildKomorebiRemuxParams(inputs, store.komorebi.remux);
			}
			return undefined;
		},
		persistKomorebiGlobalDefaults(): void {
			const store = useAppStore();
			clearTimeout((window as any).__komorebiSaveDefaultsTimer);
			(window as any).__komorebiSaveDefaultsTimer = setTimeout(() => {
				const params = store.buildKomorebiParamsForInputs([], { stripPerFileEdits: true, silent: true });
				if (params) {
					store.globalParams = params;
				}
				const cleanVideo: KomorebiVideoPreset = { ...store.komorebi.video, cropRect: undefined, privacyBoxes: undefined };
				void Promise.all([
					params ? nodeBridge.localStorage.set('globalParams', store.globalParams) : Promise.resolve(),
					nodeBridge.localStorage.set('komorebi.video', cleanVideo),
					nodeBridge.localStorage.set('komorebi.audio', store.komorebi.audio),
					nodeBridge.localStorage.set('komorebi.remux', store.komorebi.remux),
					nodeBridge.localStorage.set('komorebi.ncm', store.getCurrentNcmParams()),
				]).catch(() => {});
			}, 450);
		},
		async hydrateKomorebiGlobalPresets(): Promise<void> {
			const store = useAppStore();
			store.suppressLiveSync = true;
			try {
				const [savedVideo, savedAudio, savedRemux, savedNcm] = await Promise.all([
					nodeBridge.localStorage.get('komorebi.video'),
					nodeBridge.localStorage.get('komorebi.audio'),
					nodeBridge.localStorage.get('komorebi.remux'),
					nodeBridge.localStorage.get('komorebi.ncm'),
				]);
				if (savedVideo && typeof savedVideo === 'object') {
					store.komorebi.video = normalizeKomorebiVideoPreset({ ...defaultKomorebiVideoPreset, ...savedVideo });
				}
				if (savedAudio && typeof savedAudio === 'object') {
					store.komorebi.audio = { ...defaultKomorebiAudioPreset, ...savedAudio };
				}
				if (savedRemux && typeof savedRemux === 'object') {
					store.komorebi.remux = normalizeKomorebiRemuxPreset({ ...defaultKomorebiRemuxPreset, ...savedRemux });
				}
				if (savedNcm && typeof savedNcm === 'object') {
					store.komorebi.ncm = { ...store.komorebi.ncm, ...savedNcm, inputs: [], rawInputs: '' };
				}
			} catch (err) {
				console.warn('Failed to hydrate Komorebi global presets:', err);
			} finally {
				void nextTick(() => {
					store.suppressLiveSync = false;
				});
			}
		},
		async applyKomorebiPerFileEditsToTask(
			targetTaskId: number | undefined,
			patch: Partial<KomorebiVideoPreset>,
			options?: { silent?: boolean },
		): Promise<{ ok: boolean; reason?: 'invalid' | 'active' | 'unsupported' | 'network'; error?: string; preset?: KomorebiVideoPreset }> {
			const store = useAppStore();
			const silent = !!options?.silent;
			const targetServer = store.currentServer;
			if (!targetServer?.data || targetTaskId === undefined || targetTaskId < 0) {
				return { ok: false, reason: 'invalid', error: '未选中有效的视频任务。' };
			}
			const task = targetServer.data.tasks[targetTaskId];
			const editableStatuses = new Set([TaskStatus.idle, TaskStatus.idle_queued, TaskStatus.finished, TaskStatus.error]);
			if (!task || task.kind === 'ncm') {
				const msg = '当前目标任务不支持视频画布编辑。';
				if (!silent) Popup({ message: msg, level: NotificationLevel.warning });
				return { ok: false, reason: 'unsupported', error: msg };
			}
			if (!editableStatuses.has(task.status)) {
				const msg = '该任务正在运行或已暂停，无法保存打码/裁切设置，请先停止任务后重新应用。';
				if (!silent) Popup({ message: msg, level: NotificationLevel.warning });
				return { ok: false, reason: 'active', error: msg };
			}
			const inputs = (task.after?.input?.files || [])
				.map((file) => file.filePath)
				.filter(Boolean) as string[];
			const primaryInputPath = inputs[0] || '';
			if (
				task.after?.extra?.komorebiWorkflow === 'audio-convert'
				|| (primaryInputPath && !primaryInputPath.startsWith('[') && !isKomorebiDroppablePath('video-compress', primaryInputPath))
			) {
				const msg = '纯音频任务不支持视频打码/裁切编辑。';
				if (!silent) Popup({ message: msg, level: NotificationLevel.warning });
				return { ok: false, reason: 'unsupported', error: msg };
			}
			const existingPreset = task.after?.extra?.komorebiWorkflow === 'video-compress'
				? (task.after.extra.komorebiPreset as KomorebiVideoPreset | undefined)
				: undefined;
			const basePreset: KomorebiVideoPreset = existingPreset
				? JSON.parse(JSON.stringify(existingPreset))
				: { ...store.komorebi.video, cropRect: undefined, privacyBoxes: undefined };
			const normalized = normalizeKomorebiVideoPreset({
				...basePreset,
				...patch,
			});
			const primaryBefore = task.before?.find((inp) => inp?.streams?.some((s) => `${s.type || ''}`.toLowerCase() === 'video')) || task.before?.[0];
			const mediaHints = getKomorebiMediaHints(primaryBefore);
			const { preset: validatedPreset } = validateAndFixKomorebiVideoPreset(normalized, {
				mediaHints,
				availableEncoders: targetServer.data.ffmpegInfo?.availableHardwareEncoders || [],
				sourceDurationSec: mediaHints.durationSec,
			});
			const built = buildKomorebiVideoParams(inputs, validatedPreset);
			clearKomorebiCpuFallbackState(built);
			clearKomorebiRemuxFallbackState(built);
			try {
				const res = await targetServer.entity.setParameters([targetTaskId], [built]);
				if (!res.appliedIds.includes(targetTaskId)) {
					const skip = res.skipped.find((s) => s.taskId === targetTaskId);
					const msg = skip?.reason === 'active'
						? '该任务已开始运行，后端未写入新打码/裁切设置，请停止任务后重新应用。'
						: '后端未应用本次画布编辑，请确认任务仍存在且处于可编辑状态。';
					if (!silent) Popup({ message: msg, level: NotificationLevel.warning });
					return { ok: false, reason: skip?.reason === 'active' ? 'active' : 'invalid', error: msg };
				}
			} catch (error) {
				const msg = `保存画布编辑失败：${error instanceof Error ? error.message : String(error)}`;
				if (!silent) Popup({ message: msg, level: NotificationLevel.error });
				return { ok: false, reason: 'network', error: msg };
			}
			const freshTask = targetServer.data.tasks[targetTaskId];
			if (freshTask) {
				freshTask.after = built;
				if (freshTask.status === TaskStatus.finished || freshTask.status === TaskStatus.error) {
					freshTask.status = TaskStatus.idle;
					freshTask.dashboard.progress = 0;
					freshTask.dashboard_smooth.progress = 0;
				}
			}
			return { ok: true, preset: validatedPreset };
		},
		async applyKomorebiNormalPreset(target: 'global' | 'selected' | 'all' = 'selected', options?: { silent?: boolean }): Promise<void> {
			const store = useAppStore();
			const silent = !!options?.silent;
			if (target === 'all' && store.komorebi.workflow === 'ncm') {
				await store.applyKomorebiNcmPreset('all', options);
				return;
			}
			const selectedIds = [...store.selectedTask];
			if (target === 'selected' && !selectedIds.length && store.komorebi.workflow !== 'ncm') {
				if (!silent) {
					Popup({ message: '请先选中任务，或使用“设为全局参数”。', level: NotificationLevel.warning });
				}
				return;
			}
			const params = store.buildKomorebiCurrentParams();
			if (!params) {
				if (!silent) {
					await store.addNcmTasks();
				}
				return;
			}
			if (target === 'global') {
				const cleanGlobal = store.buildKomorebiParamsForInputs([], { stripPerFileEdits: true, silent }) || params;
				store.globalParams = cleanGlobal;
				store.taskSelectionModified = false;
				await Promise.all([
					nodeBridge.localStorage.set('globalParams', store.globalParams),
					nodeBridge.localStorage.set('komorebi.video', { ...store.komorebi.video, cropRect: undefined, privacyBoxes: undefined }),
					nodeBridge.localStorage.set('komorebi.audio', store.komorebi.audio),
					nodeBridge.localStorage.set('komorebi.remux', store.komorebi.remux),
				]);
				if (!silent) {
					Popup({ message: '已将 Komorebi 预设设为全局参数（重启后仍保留）。', level: NotificationLevel.ok });
				}
				return;
			}
			const targetServer = store.currentServer;
			if (targetServer?.data) {
				const editableStatuses = new Set([TaskStatus.idle, TaskStatus.idle_queued, TaskStatus.finished, TaskStatus.error]);
				const rawIds = target === 'all'
					? Object.keys(targetServer.data.tasks).map(Number).filter((id) => id >= 0)
					: selectedIds;
				const ids = rawIds.filter((id) => {
					const task = targetServer.data.tasks[id];
					if (!task || task.kind === 'ncm') return false;
					if (!editableStatuses.has(task.status)) return false;
					const primaryInput = task.after?.input?.files?.[0]?.filePath || '';
					if (primaryInput && !primaryInput.startsWith('[') && !isKomorebiDroppablePath(store.komorebi.workflow, primaryInput)) {
						return false;
					}
					return true;
				});
				if (!ids.length) {
					if (silent) {
						// 选中任务均处于运行/暂停态时，仍持久化全局默认参数供后续新任务使用
						store.persistKomorebiGlobalDefaults();
					} else {
						Popup({ message: target === 'all' ? '没有可应用当前预设的空闲兼容任务（已跳过 NCM、运行中或不兼容格式任务）。' : '没有可更新的选中任务。', level: NotificationLevel.warning });
					}
					return;
				}
				const isMultiTarget = target === 'all' || ids.length > 1;
				const paramsList = ids.map((id) => {
					const existingTask = targetServer.data.tasks[id];
					const originalFiles = existingTask?.after.input.files || [];
					const inputs = originalFiles
						.map((file) => file.filePath)
						.filter(Boolean) as string[];
					let taskParams: OutputParams | undefined;
					if (isMultiTarget && store.komorebi.workflow === 'video-compress') {
						// 批量/全量应用时保留每个目标任务各自的单文件裁切与打码，防止串片污染
						const existingPreset = existingTask?.after?.extra?.komorebiWorkflow === 'video-compress'
							? (existingTask.after.extra.komorebiPreset as KomorebiVideoPreset | undefined)
							: undefined;
						const mergedForTask: KomorebiVideoPreset = {
							...store.komorebi.video,
							cropRect: existingPreset?.cropRect ? JSON.parse(JSON.stringify(existingPreset.cropRect)) : undefined,
							privacyBoxes: existingPreset?.privacyBoxes ? JSON.parse(JSON.stringify(existingPreset.privacyBoxes)) : undefined,
						};
						taskParams = buildKomorebiVideoParams(inputs, mergedForTask);
					} else {
						taskParams = store.buildKomorebiParamsForInputs(inputs, { silent });
					}
					if (taskParams) {
						clearKomorebiCpuFallbackState(taskParams);
						clearKomorebiRemuxFallbackState(taskParams);
					}
					return taskParams;
				}).filter(Boolean) as OutputParams[];
				if (paramsList.length === ids.length) {
					let appliedSet: Set<number>;
					try {
						const res = await targetServer.entity.setParameters(ids, paramsList);
						appliedSet = new Set(res.appliedIds);
					} catch (error) {
						if (!silent) {
							Popup({ message: `应用参数失败：${error instanceof Error ? error.message : String(error)}`, level: NotificationLevel.error });
						}
						return;
					}
					ids.forEach((id, index) => {
						if (!appliedSet.has(id)) return;
						const task = targetServer.data.tasks[id];
						if (task) {
							task.after = paramsList[index];
							if (task.status === TaskStatus.finished || task.status === TaskStatus.error) {
								task.status = TaskStatus.idle;
								task.dashboard.progress = 0;
								task.dashboard_smooth.progress = 0;
							}
						}
					});
					store.persistKomorebiGlobalDefaults();
					if (target === 'all') {
						store.globalParams = params;
						store.taskSelectionModified = false;
						if (!silent) {
							Popup({ message: `已将当前 Komorebi 预设同步到全部 ${ids.length} 个任务。`, level: NotificationLevel.ok });
						}
					} else {
						store.taskSelectionModified = false;
						if (!silent) {
							Popup({ message: '已将 Komorebi 预设应用到选中任务。', level: NotificationLevel.ok });
						}
					}
					return;
				}
			}
			if (!silent) {
				Popup({ message: '没有可更新的选中任务。', level: NotificationLevel.warning });
			}
		},
		getCurrentNcmParams(inputs: string[] = []): NcmTaskParams {
			const store = useAppStore();
			return {
				inputs,
				outputDir: store.komorebi.ncm.outputDir,
				outputNameTemplate: store.komorebi.ncm.outputNameTemplate,
				recursive: store.komorebi.ncm.recursive,
				deleteSource: store.komorebi.ncm.deleteSource,
				targetFormat: store.komorebi.ncm.targetFormat,
				qualityMode: store.komorebi.ncm.qualityMode,
			};
		},
		async expandNcmInputs(rawInputs: Array<string | File>): Promise<string[]> {
			const store = useAppStore();
			const inputs = rawInputs
				.map((input: any) => typeof input === 'string' ? input : input.path)
				.map((input) => (input || '').trim().replace(/^["']|["']$/g, ''))
				.filter(Boolean);
			const expanded: string[] = [];
			const categorized = await nodeBridge.getPathsCategorized(inputs.join('\n'));
			for (let i = 0; i < inputs.length; i++) {
				if (categorized.lineResults[i] === 'ld') {
					const files = await nodeBridge.listItemsInDirectory(inputs[i], { mode: 'getFiles', recursive: store.komorebi.ncm.recursive, fullPath: true });
					expanded.push(...files.filter((file) => file.toLowerCase().endsWith('.ncm')));
				} else if (inputs[i].toLowerCase().endsWith('.ncm')) {
					expanded.push(inputs[i]);
				}
			}
			return [...new Set(expanded)];
		},
		async applyKomorebiNcmPreset(target: 'global' | 'selected' | 'all' = 'selected', options?: { silent?: boolean }): Promise<void> {
			const store = useAppStore();
			const silent = !!options?.silent;
			if (target === 'global') {
				await nodeBridge.localStorage.set('komorebi.ncm', store.getCurrentNcmParams());
				if (!silent) {
					Popup({ message: '已将 NCM 参数设为全局参数，之后拖入的 NCM 会使用这套设置。', level: NotificationLevel.ok });
				}
				return;
			}
			const targetServer = store.currentServer;
			const candidateIds = target === 'all'
				? Object.keys(targetServer?.data.tasks || {}).map(Number).filter((id) => id >= 0)
				: [...store.selectedTask];
			const ids = candidateIds.filter((id) => {
				const t = targetServer?.data.tasks[id];
				return t?.kind === 'ncm' && t.status !== TaskStatus.running;
			});
			if (!ids.length) {
				if (!silent) {
					Popup({ message: target === 'all' ? '当前列表中没有 NCM 任务。' : '请先选中 NCM 任务。', level: NotificationLevel.warning });
				}
				return;
			}
			const bridge = targetServer?.entity;
			if (!bridge || !targetServer) {
				if (!silent) {
					Popup({ message: '请先连接本地服务。', level: NotificationLevel.warning });
				}
				return;
			}
			const params = store.getCurrentNcmParams();
			try {
				await bridge.setNcmParameters(ids, params);
			} catch (error) {
				if (!silent) {
					Popup({ message: `应用 NCM 参数失败：${error instanceof Error ? error.message : String(error)}`, level: NotificationLevel.error });
				}
				return;
			}
			ids.forEach((id) => {
				const task = targetServer.data.tasks[id];
				if (task?.ncm) {
					task.ncm = { ...task.ncm, ...params, inputs: task.ncm.inputs };
					if (task.status === TaskStatus.finished || task.status === TaskStatus.error) {
						task.status = TaskStatus.idle;
						task.dashboard.progress = 0;
						task.dashboard_smooth.progress = 0;
					}
				}
			});
			store.persistKomorebiGlobalDefaults();
			if (!silent) {
				Popup({ message: target === 'all' ? `已将 NCM 参数应用到全部 ${ids.length} 个 NCM 任务。` : '已将 NCM 参数应用到选中任务。', level: NotificationLevel.ok });
			}
		},
		async addNcmTasks(): Promise<number | undefined> {
			const store = useAppStore();
			const currentBridge = store.currentServer?.entity;
			if (!currentBridge) {
				Popup({ message: '请先连接本地服务。', level: NotificationLevel.warning });
				return;
			}
			if (currentBridge.ip !== 'localhost') {
				Popup({ message: 'NCM 转换只支持本地桌面服务。', level: NotificationLevel.warning });
				return;
			}
			const inputs = store.komorebi.ncm.rawInputs
				.split(/\r?\n/)
				.map((input) => input.trim())
				.filter(Boolean);
			if (!inputs.length) {
				Popup({ message: '请先添加 .ncm 文件或文件夹。', level: NotificationLevel.warning });
				return;
			}
			if (store.komorebi.ncm.deleteSource) {
				const confirmed = window.confirm('确认在 NCM 转换成功后删除源文件？此操作不可撤销。');
				if (!confirmed) {
					return;
				}
			}
			const expandedInputs = await store.expandNcmInputs(inputs);
			if (!expandedInputs.length) {
				Popup({ message: '没有找到 .ncm 文件。', level: NotificationLevel.warning });
				return;
			}
			const taskIds: number[] = [];
			for (const input of expandedInputs) {
				const taskId = await currentBridge.taskAddNcm(store.getCurrentNcmParams([input]));
				if (typeof taskId === 'number' && taskId >= 0) {
					taskIds.push(taskId);
				}
			}
			if (taskIds.length) {
				store.selectedTask = new Set(taskIds);
				Popup({ message: `已添加 ${taskIds.length} 个 NCM 转换任务`, level: NotificationLevel.ok });
			}
			return taskIds[0];
		},
		async addNcmTasksFromInputs(rawInputs: Array<string | File>): Promise<number | undefined> {
			const store = useAppStore();
			const currentBridge = store.currentServer?.entity;
			if (!currentBridge) {
				Popup({ message: '请先连接本地服务。', level: NotificationLevel.warning });
				return;
			}
			if (currentBridge.ip !== 'localhost') {
				Popup({ message: 'NCM 转换仅支持本地服务，请切换到本地服务后再拖入 .ncm 文件。', level: NotificationLevel.warning });
				return;
			}
			const inputs = await store.expandNcmInputs(rawInputs);
			if (!inputs.length) {
				Popup({ message: '没有找到 .ncm 文件。', level: NotificationLevel.warning });
				return;
			}
			if (store.komorebi.ncm.deleteSource) {
				const confirmed = window.confirm('确认在 NCM 转换成功后删除源文件？此操作不可撤销。');
				if (!confirmed) {
					return;
				}
			}
			const taskIds: number[] = [];
			for (const input of inputs) {
				const taskId = await currentBridge.taskAddNcm(store.getCurrentNcmParams([input]));
				if (typeof taskId === 'number' && taskId >= 0) {
					taskIds.push(taskId);
				}
			}
			store.selectedTask = new Set(taskIds);
			Popup({ message: `已添加 ${taskIds.length} 个 NCM 转换任务`, level: NotificationLevel.ok });
			return taskIds[0];
		},
		/**
		 * 鑾峰彇 service 鐨?taskList 鏇存柊鍒版湰鍦?		 */
		updateTaskList(server: Server) {
			const 这 = useAppStore();
			server.entity.getTaskList().then((content) => {
				handleTasklistUpdate(server, content);
				这.recalcChangedParams();
			});
		},
		/**
		 * 鑾峰彇 service 鐨?task 鏇存柊鍒版湰鍦?		 */
		updateTask(server: Server, taskId: number) {
			const 这 = useAppStore();
			server.entity.getTask(taskId).then((content) => {
				handleTaskUpdate(server, taskId, content);
				这.recalcChangedParams();
			});
		},
		/**
		 * 妫€鏌ユ瘡涓换鍔＄殑涓婁紶鐘舵€侊紝璋冪敤 entity.deleteTask
		 * @param taskIds 
		 */
		deleteTasks(taskIds: number[]) {
			const 这 = useAppStore();
			const server = 这.currentServer;
			if (!server) {
				return;
			}
			const deletingSet = new Set(taskIds);
			for (const taskId of taskIds) {
				const uploadFiles = server.data.uploadFiles.filter((uploadFile) => uploadFile.taskId === taskId);
				for (const uploadFile of uploadFiles) {
					cancelUploadFile(uploadFile);
				}
				server.entity.taskDelete(taskId);
			}
			server.data.uploadFiles = server.data.uploadFiles.filter((uploadFile) => !deletingSet.has(uploadFile.taskId));
		},
		applySelectedTask() {
			const 这 = useAppStore();
			const tasks = 这.currentServer?.data.tasks;
			if (tasks && 这.selectedTask.size > 0) {
				for (const id of 这.selectedTask) {
					if (tasks[id]?.after) {
						这.globalParams = replaceOutputParams(tasks[id].after, 这.globalParams, true);
						clearKomorebiCpuFallbackState(这.globalParams);
						clearKomorebiRemuxFallbackState(这.globalParams);
					}
				}
			}
			这.globalParams.extra.presetName = '';
			这.presetName = '';
		},
		startNpause () {
			const 这 = useAppStore();
			if (这.queueTogglePending || !这.currentServer || 这.currentServer.entity.status !== ServiceBridgeStatus.Connected) {
				return;
			}
			const data = 这.currentServer.data;
			const entity = 这.currentServer.entity;
			这.queueTogglePending = true;
			const operation = data.workingStatus === WorkingStatus.idle
				? (async () => {
					const allEntries = Object.entries(data.tasks || {})
						.filter(([k, t]) => k !== '-1' && Boolean(t))
						.map(([k, t]) => ({ id: Number(k), task: t }));
					const hasReady = allEntries.some(({ task }) => [
						TaskStatus.idle,
						TaskStatus.idle_queued,
						TaskStatus.paused,
						TaskStatus.paused_queued,
					].includes(task.status));
					if (!hasReady) {
						const selectedRestart = [...这.selectedTask].filter((id) => {
							const st = data.tasks[id]?.status;
							return st === TaskStatus.finished || st === TaskStatus.error;
						});
						const fallbackSingle = !selectedRestart.length && allEntries.length === 1
							&& (allEntries[0].task.status === TaskStatus.finished || allEntries[0].task.status === TaskStatus.error)
							? [allEntries[0].id]
							: [];
						const toReset = selectedRestart.length ? selectedRestart : fallbackSingle;
						if (toReset.length) {
							await Promise.all(toReset.map((id) => entity.taskReset(id).catch(() => {})));
						}
					}
					await entity.queueStart();
				})()
				: entity.queuePause();
			operation.catch((error) => {
				console.warn('Queue toggle failed', error);
				Popup({ message: '队列状态切换失败，请稍后再试。', level: NotificationLevel.warning });
			}).finally(() => {
				setTimeout(() => {
					这.queueTogglePending = false;
				}, 250);
			});
		},
		// #endregion 任务处理
		// #region 参数处理
		/**
		 * 修改 globalParams 后需要调用此函数。
		 * 函数会把修改后的全局参数应用到当前选择的任务项，然后保存到本地磁盘。
		 * 对于用户操作，将预设参数置为未保存。
		 */
		applyParameters(behavior: 'modifyTask' | 'applyToAllTasks' | 'loadPreset' | 'verifyDefaults' = 'modifyTask', selection?: Set<number>) {
			const 这 = useAppStore();
			// 某些临时不匹配的参数可能导致 getFFmpegParaArray 报错；后续规范化会修正，先允许流程继续。

			// 变更预设参数
			if (behavior === 'modifyTask') {
				这.globalParams.extra.presetName = '';
				这.presetName = '';
			}

			const entity = 这.currentServer?.entity;
			const data = 这.currentServer?.data;
			if (data) {
				// 这.globalParams
				// 鏀堕泦闇€瑕佹壒閲忔洿鏂扮殑杈撳嚭鍙傛暟锛屼氦缁?service銆傚悓鏃舵湰鍦版浛鎹竴娆?task.after
				let needToUpdateIds: number[] = [];
				let needToUpdateParams: OutputParams[] = [];
				for (const id of selection || 这.selectedTask) {
					let task = data.tasks[id];
					if (!task?.after) {
						continue;
					}
					const needToReplaceAll = behavior === 'modifyTask' && 这.selectedTask.size === 1;
					task.after = replaceOutputParams(这.globalParams, task.after, needToReplaceAll);
					needToUpdateIds.push(id);
					needToUpdateParams.push(task.after);
				}
				if (needToUpdateIds.length) {
					// paraArray 鐢?service 绠楀嚭鍚庡洖濉湰鍦?					// 鏇存柊鏂瑰紡鏄?taskUpdate
					// 娉ㄦ剰鍥炲～鏈湴鏃朵篃浼氫骇鐢熶竴娆?task.after 鏇存柊
					entity.setParameters(needToUpdateIds, needToUpdateParams);
				}

				这.taskSelectionModified = true;
			}

			// 瀛樼洏
			clearTimeout((window as any).saveAllParaTimer);
			(window as any).saveAllParaTimer = setTimeout(() => {
				nodeBridge.localStorage.set('globalParams', 这.globalParams);
				console.log('Parameters saved');
			}, 700);
		},
		/**
		 * 鍒囨崲缂栫爜鍣ㄤ箣鍚庢垨鑰呯涓€娆′娇鐢?FFBox 闇€瑕侀缃竴浜涢粯璁ゅ€硷紝閫氳繃璋冪敤姝ゅ嚱鏁拌繘琛?		 * 骞朵細璋冪敤涓€娆?applyParameters 浠ュ瓨鍌ㄥ苟灏嗗綋鍓嶉厤缃簲鐢ㄥ埌鎵€閫変换鍔′笂
		 */
		checkAndApplyCodecDefaults(who: { video?: true, audio?: true, mux?: true }, outputIndex = 0) {
			const 这 = useAppStore();
			if (who.video) {
				const v = 这.globalParams.outputs[outputIndex].video;
				const vcodec = getMenuItemByValue(builtInVcodecs, v.vcodec) ?? getMenuItemByValue(allVcodecs, v.vcodec)
				for (const parameter of ((vcodec as any)?.extra?.parameters || [])) {
					if (parameter.optional) {
						continue;	// 榛樿涓嶅惎鐢ㄥ彲閫夊弬鏁般€傚湪鍕鹃€夊悗鎵嶈鍙栭粯璁ゅ€?
					}
					if (parameter.mode === 'combo') {
						const defaultValue = parameter.default ?? parameter.items[0].value;
						console.log(`参数 ${parameter.parameter} 重置为默认值或首项：${defaultValue}`);
						v.detail[parameter.parameter] = defaultValue;
					} else if (parameter.mode == 'slider') {
						const defaultValue = parameter.default ?? ((parameter.max ?? 1) + (parameter.min ?? 0)) / 2;
						console.log(`参数 ${parameter.parameter} 重置为默认值或中间值：${defaultValue}`);
						v.detail[parameter.parameter] = defaultValue;
					}
				}
			}
			if (who.audio) {
				const a = 这.globalParams.outputs[outputIndex].audio;
				const acodec = getMenuItemByValue(builtInAcodecs, a.acodec) ?? getMenuItemByValue(allAcodecs, a.acodec)
				for (const parameter of ((acodec as any)?.extra?.parameters || [])) {
					if (parameter.optional) {
						continue;	// 榛樿涓嶅惎鐢ㄥ彲閫夊弬鏁般€傚湪鍕鹃€夊悗鎵嶈鍙栭粯璁ゅ€?
					}
					if (parameter.mode === 'combo') {
						const defaultValue = parameter.default ?? parameter.items[0].value;
						console.log(`参数 ${parameter.parameter} 重置为默认值或首项：${defaultValue}`);
						a.detail[parameter.parameter] = defaultValue;
					} else if (parameter.mode == 'slider') {
						const defaultValue = parameter.default ?? ((parameter.max ?? 1) + (parameter.min ?? 0)) / 2;
						console.log(`参数 ${parameter.parameter} 重置为默认值或中间值：${defaultValue}`);
						a.detail[parameter.parameter] = defaultValue;
					}
				}
			}
			if (who.mux) {
				const m = 这.globalParams.outputs[outputIndex].mux;
				const muxer = getMenuItemByValue(builtInMuxers, m.format) ?? getMenuItemByValue(allMuxers, m.format)
				for (const parameter of ((muxer as any)?.extra?.parameters || [])) {
					if (parameter.optional) {
						continue;	// 榛樿涓嶅惎鐢ㄥ彲閫夊弬鏁般€傚湪鍕鹃€夊悗鎵嶈鍙栭粯璁ゅ€?
					}
					if (parameter.mode === 'combo') {
						const defaultValue = parameter.default ?? parameter.items[0].value;
						console.log(`参数 ${parameter.parameter} 重置为默认值或首项：${defaultValue}`);
						m.detail[parameter.parameter] = defaultValue;
					} else if (parameter.mode == 'slider') {
						const defaultValue = parameter.default ?? ((parameter.max ?? 1) + (parameter.min ?? 0)) / 2;
						console.log(`参数 ${parameter.parameter} 重置为默认值或中间值：${defaultValue}`);
						m.detail[parameter.parameter] = defaultValue;
					}
				}
			}
			这.applyParameters('verifyDefaults');
		},
		/**
		 * 妫€鏌ユ湁澶氬皯鍙傛暟鏄潪鈥滀笉閲嶆柊缂栫爜鈥濈殑锛屼互姝ゆ洿鏀圭晫闈㈡樉绀哄舰寮忥紙paramsVisibility锛?		 * 鍦ㄦ湇鍔″櫒鍒濇鍔犺浇鍜屼慨鏀瑰弬鏁版椂璋冪敤
		 * 鐩墠鍧囦互绗竴涓緭鍏ュ拰绗竴涓緭鍑虹殑鍙傛暟涓哄噯
		 */
		recalcChangedParams() {
			const 这 = useAppStore();
			const paramsVisibility = {
				duration: 0,
				format: 0,
				smpte: 0,
				video: 0,
				audio: 0,
			};
			for (const [index, task] of Object.entries(这.currentServer?.data.tasks || {})) {
				if (index === '-1' || task.after.input.files.length !== 1 || task.after.outputs.length !== 1) {
					continue;
				}
				const after = task.after;
				if (after.input.files[0].begin || after.input.files[0].end || after.outputs[0].mux.begin || after.outputs[0].mux.end) {
					paramsVisibility.duration = Math.max(paramsVisibility.duration, 2);
				} else {
					paramsVisibility.duration = Math.max(paramsVisibility.duration, 1);
				}
				if (after.outputs[0].mux.format === '无' || after.outputs[0].mux.format === task.before[0]?.demuxer) {
					paramsVisibility.format = Math.max(paramsVisibility.format, 1);
				} else {
					paramsVisibility.format = Math.max(paramsVisibility.format, 2);
				}
				if (after.outputs[0].video.vcodec !== '禁用视频') {
					if (after.outputs[0].video.vcodec !== '不重新编码') {
						paramsVisibility.video = Math.max(paramsVisibility.video, 2);
						if (after.outputs[0].video.resolution !== '不改变' || task.after.outputs[0].video.framerate !== '不改变') {
							paramsVisibility.smpte = Math.max(paramsVisibility.smpte, 2);
						} else {
							paramsVisibility.smpte = Math.max(paramsVisibility.smpte, 1);
						}
					} else {
						paramsVisibility.video = Math.max(paramsVisibility.video, 1);
					}
				}
				if (after.outputs[0].audio.acodec !== '禁用音频') {
					if (after.outputs[0].audio.acodec !== '不重新编码') {
						paramsVisibility.audio = Math.max(paramsVisibility.audio, 2);
					} else {
						paramsVisibility.audio = Math.max(paramsVisibility.audio, 1);
					}
				}
			}
			const newVisibility = {
				duration: (['none', 'input', 'all'] as any)[paramsVisibility.duration],
				format: (['none', 'input', 'all'] as any)[paramsVisibility.format],
				smpte: (['none', 'input', 'all'] as any)[paramsVisibility.smpte],
				video: (['none', 'input', 'all'] as any)[paramsVisibility.video],
				audio: (['none', 'input', 'all'] as any)[paramsVisibility.audio],
			};
			if (
				这.taskViewSettings.paramsVisibility.duration !== newVisibility.duration ||
				这.taskViewSettings.paramsVisibility.format !== newVisibility.format ||
				这.taskViewSettings.paramsVisibility.smpte !== newVisibility.smpte ||
				这.taskViewSettings.paramsVisibility.video !== newVisibility.video ||
				这.taskViewSettings.paramsVisibility.audio !== newVisibility.audio
			) {
				这.taskViewSettings.paramsVisibility = newVisibility;
			}
			// 这.taskViewSettings.paramsVisibility = {
			// 	duration: (['none', 'input', 'all'] as any)[paramsVisibility.duration],
			// 	format: (['none', 'input', 'all'] as any)[paramsVisibility.format],
			// 	smpte: (['none', 'input', 'all'] as any)[paramsVisibility.smpte],
			// 	video: (['none', 'input', 'all'] as any)[paramsVisibility.video],
			// 	audio: (['none', 'input', 'all'] as any)[paramsVisibility.audio],
			// };
			// console.log('recalcChangedParams', 这.taskViewSettings.paramsVisibility);
		},
		/**
		 * 鎸夊悕绉拌浇鍏ラ璁惧苟鏇存柊閰嶇疆锛堝惈鎵€閫変换鍔￠厤缃級
		 */
		async loadPreset(name: string) {
			const 这 = useAppStore();
			const secureName = name.replaceAll('.', '_');
			const legacyMojibakeDefaultName = String.fromCharCode(27035, 27199, 57723, 38320, 23943, 30086);
			if (secureName === '默认配置' || secureName === legacyMojibakeDefaultName) {
				这.globalParams = JSON.parse(JSON.stringify(defaultParams));
				这.presetName = secureName;
				这.checkAndApplyCodecDefaults({ video: true, audio: true });
			} else {
				const params = await nodeBridge.localStorage.get(`presets.${secureName}`);
				if (params) {
					这.globalParams = params;
				}
				这.presetName = secureName;
				这.applyParameters('loadPreset');
			}
			if (这.selectedTask.size > 0) {
				// 这个操作约等于 applySelectedTask。
				// 选中任务后切换预设时，全局参数中的输入文件名会被替换；这里用任务参数回填，避免后续修改覆盖任务自己的输入信息。
				const fisrtSelectedTaskId = [...这.selectedTask][0];
				const firstTask = 这.currentServer?.data.tasks[fisrtSelectedTaskId];
				if (firstTask?.after) {
					这.globalParams = replaceOutputParams(firstTask.after, 这.globalParams, true);
				}
			}
		},
		savePreset(name: string) {
			const 这 = useAppStore();
			const secureName = name.replaceAll('.', '_');
			return nodeBridge.localStorage.set(`presets.${secureName}`, 这.globalParams).then(() => {
				这.presetName = secureName;
				这.loadPresetList();
			});
		},
		editPreset(oldName: string, newName: string) {
			const 这 = useAppStore();
			const secureOldName = oldName.replaceAll('.', '_');
			const secureNewName = newName.replaceAll('.', '_');
			async function f() {
				const oldPreset = await nodeBridge.localStorage.get(`presets.${secureOldName}`);
				nodeBridge.localStorage.set(`presets.${secureNewName}`, oldPreset);
				if (newName !== oldName) {
					nodeBridge.localStorage.delete(`presets.${secureOldName}`);
				}
				这.presetName = secureNewName;
				这.loadPresetList();
			}
			return f();
		},
		deletePreset(name: string) {
			const 这 = useAppStore();
			const secureName = name.replaceAll('.', '_');
			return nodeBridge.localStorage.delete(`presets.${secureName}`).then(() => {
				这.presetName = '';
				这.loadPresetList();
			});
		},
		/**
		 * 閫氳繃 electronStore.get('presets') 寰楀埌鐨?key 鏇存柊褰撳墠鍙敤鐨勯璁捐彍鍗?		 */
		loadPresetList() {
			const 这 = useAppStore();
			nodeBridge.localStorage.get('presets').then((presets) => {
				try {
					这.availablePresets = Object.keys(presets);
				} catch (error) {
					nodeBridge.localStorage.set('presets', {});
				}
			});
		},
		fetchAVOptions() {
			const 这 = useAppStore();
			const entity = 这.currentServer?.entity;
			if (entity?.status === ServiceBridgeStatus.Connected) {
				entity.getAVOptions().then((result: { codecs: { video: FFmpegCodecDetail[], audio: FFmpegCodecDetail[] }, formats: { muxer: FFmpegMuxerDetail[], demuxer: FFmpegDemuxerDetail[] }, filters: FFmpegFilterDetail[] }) => {
					parseFFmpegCodecsToCodecsList(result.codecs);
					parseFFmpegFiltersToFiltersList(result.filters);
					parseFFmpegMuDeMuxersToList(result.formats);
					nodeBridge.localStorage.set('ffmpegCodecs', result.codecs);
					nodeBridge.localStorage.set('ffmpegFormats', result.formats);
					nodeBridge.localStorage.set('ffmpegFilters', result.filters);
					Popup({ message: `Fetched FFmpeg capabilities from ${这.currentServer.data.name}: ${result.codecs.video.length} video codecs, ${result.codecs.audio.length} audio codecs, ${result.formats.demuxer.length} demuxers, ${result.formats.muxer.length} muxers, ${result.filters.length} filters.`, level: NotificationLevel.ok });
					window?.dispatchEvent(new CustomEvent('finished-fetch-codecs'));
				});
			} else {
				Popup({ message: '请先连接当前标签的服务。', level: NotificationLevel.error });
			}
		},
		// #endregion 鍙傛暟澶勭悊
		// #region 閫氱煡澶勭悊
		/**
		 * 鑾峰彇 service 鐨?notifications 鏇存柊鍒版湰鍦?		 */
		updateNotifications(server: Server) {
			server.entity.getNotifications().then((result) => {
				server.data.notifications = result;
			}).catch(() => {});
		},
		pushMsg(message: string, level: NotificationLevel) {
			const 这 = useAppStore();
			Popup({ message, level });
			这.notifications.push({
				time: new Date().getTime(),
				content: message,
				level,
			})
		},
		setUnreadNotifationCount(clear = false) {
			const 这 = useAppStore();
			这.unreadNotificationCount = clear ? 0 : 这.unreadNotificationCount + 1;
		},
		// #endregion 閫氱煡澶勭悊
		// #region 鏈嶅姟鍣ㄥ鐞?
		/**
		 * 鑾峰彇 service 鐨勭増鏈拰灞炴€ф洿鏂板埌鏈湴
		 */
		async updateServerProperties(server: Server) {
			const [versionResponse, properties, workingStatus] = await Promise.all([
				fetch(`http://${server.entity.ip}:${server.entity.port}/api/v1/system/version`, { method: 'get' }),
				server.entity.getProperties(),
				server.entity.getWorkingStatus(),
			]);
			const text = versionResponse.ok ? (await versionResponse.text()).trim() : '';
			if (text) {
				server.data.version = text;
				if (['3.0', '4.0', '4.1', '4.2', '4.3', '4.4', '4.5', '5.0', '5.1', '5.2'].includes(text)) {
					Popup({ message: `服务端版本 ${text} 与客户端版本 ${version} 不兼容，请更换服务端或客户端。`, level: NotificationLevel.warning });
				} else if (text !== version) {
					Popup({ message: `服务端版本 ${text} 与客户端版本 ${version} 不一致，部分操作可能异常。`, level: NotificationLevel.warning });
				}
			}

			// properties
			server.data.os = properties.os;
			server.data.isSandboxed = properties.isSandboxed;
			server.data.machineId = properties.machineId;
			server.data.functionLevel = properties.functionLevel;
			// 避免旧 HTTP 快照覆盖已经由 WebSocket 推到的 hardwareProbed: true 结果
			if (!(server.data.ffmpegInfo?.hardwareProbed && !properties.ffmpegInfo?.hardwareProbed)) {
				server.data.ffmpegInfo = properties.ffmpegInfo;
			}
			if (server.entity.ip === 'localhost' && Number.isFinite(properties.maxThreads) && properties.maxThreads >= 1) {
				this.serviceSettings.maxThreads = properties.maxThreads;
			}

			// workingStatus：重连时若服务端已在运行，启动前端 overallProgressTimer 确保进度条与队列完成状态同步
			if (workingStatus === WorkingStatus.running) {
				handleWorkingStatusUpdate(server, 'start');
			} else if (workingStatus === WorkingStatus.idle) {
				server.data.workingStatus = WorkingStatus.idle;
			}
		},
		/**
		 * 娣诲姞鏈嶅姟鍣ㄦ爣绛鹃〉
		 */
		addServer() {
			const 这 = useAppStore();
			const id = randomString(6);
			这.servers.push({
				data: {
					id: id,
					name: 'Not connected',
					tasks: [],
					notifications: [],
					uploadFiles: [],
					downloadFiles: [],
					ffmpegInfo: { version: '', scanning: false, videoEncodersCount: 0, audioEncodersCount: 0, muxersCount: 0, demuxersCount: 0, filtersCount: 0 },
					version: '',
					workingStatus: WorkingStatus.idle,
					progress: 0,
					overallProgressTimerID: NaN,
					functionLevel: 100,
				},
				entity: new ServiceBridge(),
			});
			这.selectedTask.clear();
			这.currentServerId = id;
			return id;
		},
		/**
		 * 鍏抽棴鏈嶅姟鍣ㄦ爣绛鹃〉
		 * TODO 鏆傛湭瀹炵幇涓婁紶涓嬭浇涓柇閫昏緫
		 */
		removeServer(serverId: string) {
			const 这 = useAppStore();
			const index = 这.servers.findIndex((server) => server.data.id === serverId);
			if (index > -1) {
				const targetServer = 这.servers[index];
				for (const uploadFile of targetServer.data.uploadFiles || []) {
					cancelUploadFile(uploadFile);
				}
				targetServer.data.uploadFiles = [];
				clearServerRuntimeTimers(targetServer.data);
				targetServer.entity.removeAllListeners();
				targetServer.entity.disconnect();
				这.servers.splice(index, 1);
			}
			if (这.currentServerId === serverId) {
				const nextIndex = Math.max(0, Math.min(index - 1, 这.servers.length - 1));
				这.currentServerId = 这.servers[nextIndex]?.data.id || '';
			}
		},
		/**
		 * 初始化服务器连接并挂载事件监听。
		 */
		initializeServer(serverId: string, ip: string, port: number, username: string, password: string, retryCount = 0) {
			const 这 = useAppStore();
			const server = 这.servers.find((server) => server.data.id === serverId) as Server | undefined;
			if (!server || !ip) {
				return Promise.reject();
			}
			const entity = server.entity;
			const _port = port ?? 33269;
			console.log('初始化服务器连接', server.data);

			const destroy = () => {
				clearServerRuntimeTimers(server.data);
				for (const eventName of ['connected', 'disconnected', 'error', 'ffmpegInfo', 'workingStatusUpdate', 'tasklistUpdate', 'taskUpdate', 'cmdUpdate', 'progressUpdate', 'notificationUpdate'] as any[]) {
					entity.removeAllListeners(eventName);
				}
			};
			destroy();
			// 若已有进行中的旧连接，先断开并重置状态，避免并发 connect() 静默忽略导致监听器失聪
			entity.disconnect();
			return new Promise((resolve, reject) => {
				entity.on('connected', async () => {
					server.data.name = ip === 'localhost' ? 'Local server' : ip;
					console.log(`成功连接到服务 ${server.entity.ip}`);
					这.pushMsg(`成功连接到服务 ${server.data.name}`, NotificationLevel.ok);
					server.data.tasks = [];
					server.data.ffmpegInfo = { version: '', scanning: true, videoEncodersCount: 0, audioEncodersCount: 0, muxersCount: 0, demuxersCount: 0, filtersCount: 0, availableHardwareEncoders: [] };
					try {
						await 这.updateServerProperties(server);
					} catch (error) {
						console.error('Failed to update server properties', error);
					}
					这.updateTaskList(server);
					这.updateNotifications(server);
					resolve(server);
				});
				entity.on('disconnected', () => {
					console.log(`Disconnected from server ${server.entity.ip}`);
					这.pushMsg(`Disconnected from server ${server.data.name}`, NotificationLevel.warning);
					destroy();
				});
				entity.on('error', (reason) => {
					destroy();
					const isConnectionError = reason.includes('连接失败') || reason.includes('连接超时') || reason.includes('连接已关闭') || reason.includes('WebSocket');
					if (retryCount && isConnectionError) {
						console.log(`服务器 ${server.entity.ip} ${reason}，剩余重试次数 ${retryCount}`);
						setTimeout(() => {
							if (!这.servers.some((item) => item.data.id === serverId)) {
								reject('Server removed');
								return;
							}
							这.initializeServer(serverId, ip, port, username, password, retryCount - 1)
								.then(resolve)
								.catch(reject);
						}, 450);
					} else {
						console.log(`服务器 ${server.entity.ip} ${reason}`);
						这.pushMsg(`服务器 ${server.data.name} ${reason}`, NotificationLevel.error);
						reject(reason);
					}
				});

				entity.on('ffmpegInfo', (data) => {
					handleFFmpegInfo(server, data);
				});
				entity.on('workingStatusUpdate', (data) => {
					handleWorkingStatusUpdate(server, data.value);
				});
				entity.on('tasklistUpdate', (data) => {
					handleTasklistUpdate(server, data.content);
					这.recalcChangedParams();
				});
				entity.on('taskUpdate', (data) => {
					handleTaskUpdate(server, data.taskId, data.task);
					这.recalcChangedParams();
				});
				entity.on('cmdUpdate', (data) => {
					handleCmdUpdate(server, data.taskId, data.content, data.append);
				});
				entity.on('progressUpdate', (data) => {
					handleProgressUpdate(server, data.taskId, data.time, data.status, 这.functionLevel);
				});
				entity.on('notificationUpdate', (data) => {
					handleNotificationUpdate(server, data.notificationId, data.notification);
				});

				entity.connect(ip, _port, username, password);
			});
		},
		/**
		 * 重新连接已掉线或未成功连接的服务器。
		 */
		reConnectServer(serverId: string) {
			const 这 = useAppStore();
			const server = 这.servers.find((server) => server.data.id === serverId) as Server;
			const entity = server.entity;
			这.initializeServer(serverId, entity.ip, entity.port, entity.username, entity.password);
		},
		// #endregion 鏈嶅姟鍣ㄥ鐞?		// #region 鍏朵粬
		async activateBackend(userInput: string): Promise<number | false> {
			const 这 = useAppStore();
			const result = await 这.currentServer?.entity.activate(userInput).catch(() => false);
			if (result && Number.isFinite(+result)) {
				这.currentServer!.data.functionLevel = +result;
				return +result;
			}
			return false;
		},
		async activateFrontend(userInput: string): Promise<number | false> {
			const 这 = useAppStore();
			这.functionLevel = 100;
			这.currentServer && (这.currentServer.data.functionLevel = 100);
			return 100;
			if (nodeBridge.env === 'electron') {
				/**
				 * 瀹㈡埛绔拰绠＄悊绔潎浣跨敤鏈哄櫒鐮?+ 鍥哄畾鐮佸叡 32 浣嶄綔涓?key
				 * 绠＄悊绔娇鐢ㄨ繖涓?key 瀵?functionLevel 鍔犲瘑锛屽緱鍒扮殑鍔犲瘑瀛楃涓茬敱鐢ㄦ埛杈撳叆鍒?userInput 涓幓
				 * 瀹㈡埛绔皢 userInput 浣跨敤 key 瑙ｅ瘑锛屽鏋?userInput 涓嶆槸鐬庣紪鐨勶紝閭ｄ箞灏辫兘瑙ｅ嚭姝ｇ‘鐨?functionLevel
				 */
				const machineId = await nodeBridge.getMachineId();
				const fixedCode = 'd324c697ebfc42b7';
				const key = machineId + fixedCode;
				const decrypted = CryptoJS.AES.decrypt(userInput, key)
				const decryptedString = CryptoJS.enc.Utf8.stringify(decrypted);
				if ((+decryptedString).toString() === decryptedString) {
					这.functionLevel = parseInt(decryptedString);
					nodeBridge.localStorage.set('frontendSettings.activationCode', userInput);
					return parseInt(decryptedString);
				} else {
					return false;
				}
			}
		},
		/**
		 * 淇敼鍓嶇璁剧疆鍚庤皟鐢?		 * 鍑芥暟灏嗕慨鏀瑰悗鐨勫叏灞€鍙傛暟搴旂敤鍒板綋鍓嶉€夋嫨鐨勪换鍔￠」锛岀劧鍚庝繚瀛樺埌鏈湴纾佺洏
		 * 瀵逛簬鐢ㄦ埛鎿嶄綔锛岃繘琛屽瓨鐩?		 */
		applyFrontendSettings(isUserInteraction: boolean) {
			const 这 = useAppStore();
			const legacyTheme = 这.frontendSettings.colorTheme;
			const themeMode = 这.frontendSettings.colorThemeMode
				|| (legacyTheme === 'themeDark' ? 'dark' : legacyTheme === 'themeLight' ? 'light' : 'system');
			const systemPrefersDark = typeof window !== 'undefined'
				&& window.matchMedia?.('(prefers-color-scheme: dark)').matches;
			const effectiveTheme = themeMode === 'system'
				? (systemPrefersDark ? 'themeDark' : 'themeLight')
				: themeMode === 'dark' ? 'themeDark' : 'themeLight';
			const animationSpeed = ['fast', 'slow'].includes(这.frontendSettings.animationSpeed)
				? 这.frontendSettings.animationSpeed
				: 'default';
			const motionProfiles = {
				default: { quick: '0.24s', standard: '0.42s', panel: '0.58s', soft: '0.72s', press: '0.16s', dashboard: '0.42s', stagger: '0.06s', float: '2.8s', spin: '1s' },
				fast: { quick: '0.16s', standard: '0.28s', panel: '0.36s', soft: '0.46s', press: '0.1s', dashboard: '0.28s', stagger: '0.03s', float: '2.1s', spin: '0.78s' },
				slow: { quick: '0.34s', standard: '0.62s', panel: '0.82s', soft: '1.02s', press: '0.2s', dashboard: '0.66s', stagger: '0.1s', float: '3.6s', spin: '1.32s' },
			} as const;

			if (isUserInteraction) {
				// 存盘
				clearTimeout((window as any).saveFrontendSettingsTimer);
				(window as any).saveFrontendSettingsTimer = setTimeout(() => {
					nodeBridge.localStorage.set('frontendSettings', 这.frontendSettings);
					console.log('Settings saved');
				}, 700);
			}

			这.frontendSettings.colorThemeMode = themeMode;
			这.frontendSettings.language = setLanguage(这.frontendSettings.language);
			这.frontendSettings.colorTheme = effectiveTheme;
			这.frontendSettings.animationSpeed = animationSpeed;
			document.body.className = effectiveTheme;
			document.documentElement.setAttribute('data-animation-speed', animationSpeed);
			document.body.setAttribute('data-animation-speed', animationSpeed);
			for (const [name, value] of Object.entries(motionProfiles[animationSpeed])) {
				document.documentElement.style.setProperty(`--motion-${name}`, value);
				document.body.style.setProperty(`--motion-${name}`, value);
			}
			nodeBridge.setBlurBehindWindow(false);
			// document.body.setAttribute('data-color_theme', 这.frontendSettings.colorTheme);

			window.frontendSettings ||= {};
			window.frontendSettings.useIEC = 这.frontendSettings.useIEC;
			window.frontendSettings.language = 这.frontendSettings.language;
			window.frontendSettings.colorThemeMode = themeMode;
			window.frontendSettings.colorTheme = effectiveTheme;
			window.frontendSettings.animationSpeed = animationSpeed;
		},

		// #region 自定义方案与场景推荐
		async hydrateKomorebiProfiles() {
			const 这 = useAppStore();
			try {
				const raw = await nodeBridge.localStorage.get('komorebiCustomProfiles_v1');
				if (Array.isArray(raw)) {
					const valid: KomorebiCustomProfile[] = [];
					for (const item of raw) {
						if (item && typeof item === 'object' && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.workflow === 'string' && item.preset) {
							valid.push({
								...item,
								preset: sanitizeProfilePreset(item.workflow as KomorebiWorkflow, item.preset),
							});
						}
					}
					这.komorebiProfiles = valid.slice(0, MAX_CUSTOM_PROFILES);
				}
			} catch (err) {
				console.warn('Failed to hydrate Komorebi custom profiles:', err);
			}
		},
		saveKomorebiProfiles() {
			const 这 = useAppStore();
			try {
				nodeBridge.localStorage.set('komorebiCustomProfiles_v1', JSON.parse(JSON.stringify(这.komorebiProfiles)));
			} catch (err) {
				console.warn('Failed to save Komorebi custom profiles:', err);
			}
		},
		getCurrentWorkflowProfilePayload(workflow: KomorebiWorkflow) {
			const 这 = useAppStore();
			if (workflow === 'video-compress') {
				return normalizeKomorebiVideoPreset({ ...这.komorebi.video, cropRect: undefined, privacyBoxes: undefined });
			}
			if (workflow === 'audio-convert') {
				return normalizeKomorebiAudioPreset({ ...这.komorebi.audio });
			}
			if (workflow === 'remux') {
				return normalizeKomorebiRemuxPreset({ ...这.komorebi.remux });
			}
			const ncm = 这.komorebi.ncm;
			const payload: KomorebiNcmProfilePreset = {
				outputDir: ncm.outputDir,
				outputNameTemplate: ncm.outputNameTemplate,
				recursive: ncm.recursive,
				deleteSource: ncm.deleteSource,
				targetFormat: ncm.targetFormat,
				qualityMode: ncm.qualityMode,
			};
			return payload;
		},
		saveCurrentAsKomorebiProfile(name: string, description?: string) {
			const 这 = useAppStore();
			const workflow = 这.komorebi.workflow;
			if (这.komorebiProfiles.length >= MAX_CUSTOM_PROFILES) {
				Popup({ message: `自定义方案数量已达上限 (${MAX_CUSTOM_PROFILES})`, level: NotificationLevel.warning });
				return undefined;
			}
			const payload = 这.getCurrentWorkflowProfilePayload(workflow);
			const profile = createCustomProfile(workflow, name, payload, description);
			这.komorebiProfiles.unshift(profile);
			这.activeKomorebiProfileId[workflow] = profile.id;
			这.saveKomorebiProfiles();
			return profile;
		},
		updateActiveKomorebiProfile() {
			const 这 = useAppStore();
			const workflow = 这.komorebi.workflow;
			const activeId = 这.activeKomorebiProfileId[workflow];
			if (!activeId) return undefined;
			const index = 这.komorebiProfiles.findIndex((p) => p.id === activeId && p.workflow === workflow);
			if (index < 0) return undefined;
			const updated = updateCustomProfile(这.komorebiProfiles[index], {
				preset: 这.getCurrentWorkflowProfilePayload(workflow),
			});
			这.komorebiProfiles.splice(index, 1, updated);
			这.saveKomorebiProfiles();
			return updated;
		},
		applyKomorebiCustomProfile(profileId: string) {
			const 这 = useAppStore();
			const workflow = 这.komorebi.workflow;
			if (!profileId) {
				这.activeKomorebiProfileId[workflow] = '';
				return;
			}
			const found = 这.komorebiProfiles.find((p) => p.id === profileId && p.workflow === workflow);
			if (!found) {
				这.activeKomorebiProfileId[workflow] = '';
				return;
			}
			这.activeKomorebiProfileId[workflow] = found.id;
			const cloned = JSON.parse(JSON.stringify(found.preset));
			if (workflow === 'video-compress') {
				这.komorebi.video = normalizeKomorebiVideoPreset(cloned);
			} else if (workflow === 'audio-convert') {
				这.komorebi.audio = normalizeKomorebiAudioPreset(cloned);
			} else if (workflow === 'remux') {
				这.komorebi.remux = normalizeKomorebiRemuxPreset(cloned);
			} else if (workflow === 'ncm') {
				这.komorebi.ncm = { ...这.komorebi.ncm, ...cloned };
			}
		},
		renameKomorebiProfile(profileId: string, newName: string) {
			const 这 = useAppStore();
			const index = 这.komorebiProfiles.findIndex((p) => p.id === profileId);
			if (index < 0) return undefined;
			const updated = updateCustomProfile(这.komorebiProfiles[index], { name: newName });
			这.komorebiProfiles.splice(index, 1, updated);
			这.saveKomorebiProfiles();
			return updated;
		},
		deleteKomorebiProfile(profileId: string) {
			const 这 = useAppStore();
			const index = 这.komorebiProfiles.findIndex((p) => p.id === profileId);
			if (index < 0) return undefined;
			const [removed] = 这.komorebiProfiles.splice(index, 1);
			if (这.activeKomorebiProfileId[removed.workflow] === profileId) {
				这.activeKomorebiProfileId[removed.workflow] = '';
			}
			这.saveKomorebiProfiles();
			return removed;
		},
		resetCurrentKomorebiWorkflowToDefault() {
			const 这 = useAppStore();
			const workflow = 这.komorebi.workflow;
			这.activeKomorebiProfileId[workflow] = '';
			if (workflow === 'video-compress') {
				这.komorebi.video = JSON.parse(JSON.stringify(defaultKomorebiVideoPreset));
			} else if (workflow === 'audio-convert') {
				这.komorebi.audio = JSON.parse(JSON.stringify(defaultKomorebiAudioPreset));
			} else if (workflow === 'remux') {
				这.komorebi.remux = JSON.parse(JSON.stringify(defaultKomorebiRemuxPreset));
			} else {
				这.komorebi.ncm = {
					...这.komorebi.ncm,
					outputDir: '',
					outputNameTemplate: '',
					recursive: true,
					deleteSource: false,
					targetFormat: 'auto',
					qualityMode: 'copy',
				};
			}
		},
		exportKomorebiProfilesJson(): string {
			const 这 = useAppStore();
			return serializeProfilesBundle(这.komorebiProfiles);
		},
		importKomorebiProfilesJson(rawJson: string): { importedCount: number; error?: string } {
			const 这 = useAppStore();
			const res = parseAndValidateImportedProfiles(rawJson, 这.komorebiProfiles);
			if (res.error) {
				return { importedCount: 0, error: res.error };
			}
			if (res.imported.length > 0) {
				这.komorebiProfiles = [...res.imported, ...这.komorebiProfiles].slice(0, MAX_CUSTOM_PROFILES);
				这.saveKomorebiProfiles();
			}
			return { importedCount: res.imported.length };
		},
		applyKomorebiVideoSceneDefaults(scene: KomorebiVideoScene) {
			const 这 = useAppStore();
			const def = getKomorebiVideoSceneDefinition(scene);
			const current = 这.komorebi.video;
			const next: KomorebiVideoPreset = {
				...current,
				scene: def.value,
				...def.recommended,
				// Preserve user paths & explicit external audio
				outputDir: current.outputDir,
				outputNameTemplate: current.outputNameTemplate,
				externalAudio: current.externalAudio,
				audioSource: current.audioSource,
				hardwareEncoder: current.hardwareEncoder,
				encodeSpeed: current.encodeSpeed,
			};
			这.komorebi.video = normalizeKomorebiVideoPreset(next);
		},
		applyKomorebiAudioSceneDefaults(scene: KomorebiAudioScene) {
			const 这 = useAppStore();
			const def = getKomorebiAudioSceneDefinition(scene);
			const current = 这.komorebi.audio;
			这.komorebi.audio = normalizeKomorebiAudioPreset({
				...current,
				scene: def.value,
				...def.recommended,
				outputDir: current.outputDir,
				outputNameTemplate: current.outputNameTemplate,
			});
		},
		// #endregion 自定义方案与场景推荐

		// #region 软件自动更新
		syncUpdaterState(nextState?: UpdaterState) {
			const 这 = useAppStore();
			if (!nextState) return;
			这.updater = { ...nextState };
			if (nextState.latestVersion) {
				这.latestVersion = nextState.latestVersion;
			}
		},
		async checkForUpdates(manual = false) {
			const 这 = useAppStore();
			if (nodeBridge.env !== 'electron') {
				if (manual) {
					Popup({ message: '请在桌面端使用自动更新功能。', level: NotificationLevel.info });
				}
				return;
			}
			const state = await nodeBridge.updaterCheck(这.frontendSettings.updateMirrorPrefix);
			if (state) {
				这.syncUpdaterState(state);
				if (manual) {
					if (state.status === 'available' || state.status === 'downloaded') {
						这.showUpdateDialog = true;
					} else if (state.status === 'up-to-date') {
						Popup({ message: `当前已是最新版本 (v${state.currentVersion})`, level: NotificationLevel.ok });
					} else if (state.status === 'error') {
						Popup({ message: `检查更新失败：${state.errorMessage}`, level: NotificationLevel.warning });
					}
				}
			}
		},
		async downloadAppUpdate() {
			const 这 = useAppStore();
			const state = await nodeBridge.updaterDownload(这.frontendSettings.updateMirrorPrefix);
			if (state) {
				这.syncUpdaterState(state);
			}
		},
		async cancelAppUpdateDownload() {
			const 这 = useAppStore();
			const state = await nodeBridge.updaterCancel();
			if (state) {
				这.syncUpdaterState(state);
			}
		},
		async installAppUpdate() {
			const res = await nodeBridge.updaterInstall();
			if (!res.ok) {
				Popup({ message: res.error || '安装更新失败', level: NotificationLevel.error });
			} else if (res.action === 'revealed') {
				Popup({ message: '已打开新版便携压缩包所在文件夹，请解压覆盖使用。', level: NotificationLevel.ok });
			}
			return res;
		},
		skipUpdateVersion(ver: string) {
			const 这 = useAppStore();
			这.frontendSettings.skippedUpdateVersion = ver;
			这.showUpdateDialog = false;
			这.applyFrontendSettings(true);
		},
		// #endregion 软件自动更新

		// #region 本地服务设置与队列完成动作
		async hydrateServiceSettings() {
			const 这 = useAppStore();
			if (nodeBridge.env !== 'electron') return;
			try {
				const svc = (await nodeBridge.localConfig.get('service')) || {};
				if (Number.isFinite(svc.maxThreads) && svc.maxThreads >= 1) {
					这.serviceSettings.maxThreads = Math.min(8, Math.max(1, Math.round(svc.maxThreads)));
				}
				if (typeof svc.preserveUnfinishedTasks === 'boolean') {
					这.serviceSettings.preserveUnfinishedTasks = svc.preserveUnfinishedTasks;
				}
			} catch {}
		},
		async updateServiceSettings(patch: { maxThreads?: number; preserveUnfinishedTasks?: boolean }) {
			const 这 = useAppStore();
			if (patch.maxThreads !== undefined) {
				这.serviceSettings.maxThreads = Math.min(8, Math.max(1, Math.round(patch.maxThreads)));
			}
			if (patch.preserveUnfinishedTasks !== undefined) {
				这.serviceSettings.preserveUnfinishedTasks = patch.preserveUnfinishedTasks;
			}
			if (nodeBridge.env === 'electron') {
				try {
					const existing = (await nodeBridge.localConfig.get('service')) || {};
					await nodeBridge.localConfig.set('service', {
						...existing,
						maxThreads: 这.serviceSettings.maxThreads,
						preserveUnfinishedTasks: 这.serviceSettings.preserveUnfinishedTasks,
					});
					await 这.localServer?.entity.initSettings();
				} catch (err) {
					console.warn('Failed to update local service settings:', err);
				}
			}
		},
		async reprobeLocalHardware() {
			const 这 = useAppStore();
			const server = 这.currentServer;
			if (!server?.entity || 这.serviceSettings.reprobingGpu) return;
			这.serviceSettings.reprobingGpu = true;
			try {
				const res = await server.entity.reprobeHardwareEncoders();
				if (server.data.ffmpegInfo && Array.isArray(res?.availableHardwareEncoders)) {
					server.data.ffmpegInfo.availableHardwareEncoders = res.availableHardwareEncoders;
					server.data.ffmpegInfo.hardwareProbed = true;
				}
			} catch (err) {
				console.warn('GPU reprobe failed:', err);
			} finally {
				这.serviceSettings.reprobingGpu = false;
			}
		},
		cancelPowerCountdown() {
			const 这 = useAppStore();
			if ((window as any).__komorebiPowerTimer) {
				clearInterval((window as any).__komorebiPowerTimer);
				(window as any).__komorebiPowerTimer = null;
			}
			这.powerCountdown = null;
		},
		handleQueueCompleted(server: Server) {
			const 这 = useAppStore();
			const taskList = Object.values(server.data.tasks || {}).filter(Boolean);
			const hasStillActiveOrPaused = taskList.some((t) => [
				TaskStatus.running,
				TaskStatus.paused,
				TaskStatus.paused_queued,
				TaskStatus.idle_queued,
				TaskStatus.stopping,
				TaskStatus.finishing,
			].includes(t.status));
			if (hasStillActiveOrPaused) {
				return;
			}
			const finishedTasks = taskList.filter((t) => t.status === TaskStatus.finished);
			const errorTasks = taskList.filter((t) => t.status === TaskStatus.error);
			if (finishedTasks.length === 0 && errorTasks.length === 0) {
				return;
			}
			const action = 这.frontendSettings.postQueueAction || 'notify';
			const qt = i11n.frontend.queueToolbar;
			const body = qt.queueDoneBody(finishedTasks.length, errorTasks.length);
			if (action === 'none') {
				Popup({ message: body, level: errorTasks.length > 0 ? NotificationLevel.warning : NotificationLevel.ok });
				return;
			}
			if (nodeBridge.env === 'electron') {
				nodeBridge.showSystemNotification(qt.queueDoneTitle, body);
			}
			Popup({ message: body, level: errorTasks.length > 0 ? NotificationLevel.warning : NotificationLevel.ok });

			if (action === 'open-output' && server.entity.ip === 'localhost' && finishedTasks.length > 0) {
				const lastOutput = finishedTasks[finishedTasks.length - 1]?.outputFiles?.[0];
				if (lastOutput) {
					nodeBridge.revealInFolder(lastOutput);
				}
				return;
			}
			if ((action === 'sleep' || action === 'shutdown') && nodeBridge.env === 'electron') {
				这.cancelPowerCountdown();
				这.powerCountdown = { action, secondsLeft: 60 };
				(window as any).__komorebiPowerTimer = setInterval(() => {
					const hasActiveWork = 这.servers.some((s) =>
						s.data.workingStatus === WorkingStatus.running
						|| Object.values(s.data.tasks || {}).some((t) => t && [
							TaskStatus.running,
							TaskStatus.paused,
							TaskStatus.idle_queued,
							TaskStatus.paused_queued,
							TaskStatus.stopping,
							TaskStatus.finishing,
						].includes(t.status)),
					);
					if (!这.powerCountdown || hasActiveWork) {
						这.cancelPowerCountdown();
						return;
					}
					if (这.powerCountdown.secondsLeft <= 1) {
						const pendingAction = 这.powerCountdown.action;
						这.cancelPowerCountdown();
						void nodeBridge.performPowerAction(pendingAction);
					} else {
						这.powerCountdown.secondsLeft -= 1;
					}
				}, 1000);
			}
		},
		// #endregion 本地服务设置与队列完成动作
		
		// #endregion 鍏朵粬
	},
});
