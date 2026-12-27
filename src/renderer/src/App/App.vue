<script setup lang="ts">
// 以下这句对全局有效
/// <reference types="vite-svg-loader" />
import { computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue'
import { useAppStore } from '@renderer/stores/appStore';
import { handleCloseConfirm } from '@renderer/logic/eventsHandler';
import { Server } from '@renderer/types';
import { buildNumber, version } from '@common/constants';
import { parseFFmpegCodecsToCodecsList, parseFFmpegFiltersToFiltersList, parseFFmpegMuDeMuxersToList } from '@common/params/parser';
import Popup from '@renderer/components/Popup/Popup';
import nodeBridge from '@renderer/bridges/nodeBridge';
import MainFrame from './MainFrame/MainFrame.vue';
import i11n from '@common/i11n/i11n';

const UpdateDialog = defineAsyncComponent(() => import('@renderer/components/misc/UpdateDialog.vue'));

const appStore = useAppStore();
const trQueue = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.queueToolbar;
});
let colorSchemeMediaQuery: MediaQueryList | undefined;
let colorSchemeListener: (() => void) | undefined;
let autoUpdateTimer: ReturnType<typeof setTimeout> | null = null;
const ipcCleanups: Array<() => void> = [];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

onMounted(async () => {
	colorSchemeMediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
	colorSchemeListener = () => {
		if (appStore.frontendSettings.colorThemeMode === 'system') {
			appStore.applyFrontendSettings(false);
		}
	};
	colorSchemeMediaQuery?.addEventListener?.('change', colorSchemeListener);

	// 挂载调试变量
	if (buildInfo.isDev) {
		(window as any).appStore = appStore;
		(window as any).nodeBridge = nodeBridge;
	}

	// 初始化本地服务器
	const firstServerId = appStore.addServer();
	if (nodeBridge.env === 'electron') {
		// electron 环境自动连接 localhost
		if (location.href.startsWith('file')) {
			// 打包后的 electron 环境首先启动 service 再连接
			let servicePort = 33269;
			Promise.race([
				nodeBridge.startService().then((port) => {
					if (Number.isFinite(port)) {
						servicePort = port;
					}
				}).catch((error) => {
					console.warn('Start local service failed', error);
				}),
				wait(5000),
			]).finally(() => {
				appStore.initializeServer(firstServerId, 'localhost', servicePort, '', '', 10).catch((error) => {
					console.warn('Initialize local server failed', error);
				});
			});
		} else {
			appStore.initializeServer(firstServerId, 'localhost', 33269, '', '');
		}
	}

	// 挂载退出确认
	const registerIpc = (channel: string, listener: (...args: any[]) => void) => {
		const cleanup = (nodeBridge.ipcRenderer as any)?.on(channel, listener);
		if (typeof cleanup === 'function') {
			ipcCleanups.push(cleanup);
		}
	};

	registerIpc("exitConfirm", () => {
		handleCloseConfirm();
	});

	// 挂载下载进度指示
	registerIpc("downloadStatusChange", (event, params: { url: string, status: 'started' | 'interrupted' | 'completed' | 'cancelled', finalFilePath?: string }) => {
		const serverId = appStore.downloadMap.get(params.url);
		const server = appStore.servers.find((server) => server.data.id === serverId);
		if (!server) {
			return;
		}
		let downloadFile = server.data.downloadFiles.find((item) => item.url === params.url);
		if (params.status === 'started' && !downloadFile) {
			downloadFile = {
				url: params.url,
				transferred: 0,
				size: NaN,
				status: 'downloading',
			};
			server.data.downloadFiles.push(downloadFile);
		} else if (downloadFile && (params.status === 'cancelled' || params.status === 'interrupted')) {
			downloadFile.status = 'error';
			appStore.downloadMap.delete(params.url);
		} else if (downloadFile && params.status === 'completed') {
			downloadFile.status = 'finished';
			if (Number.isFinite(downloadFile.size)) {
				downloadFile.transferred = downloadFile.size;
			}
			appStore.downloadMap.delete(params.url);
		}
		if (params.finalFilePath && downloadFile) {
			downloadFile.finalFilePath = params.finalFilePath;
		}
	});
	registerIpc("downloadProgress", (event, params: { url: string, loaded: number, total: number }) => {
		const serverId = appStore.downloadMap.get(params.url);
		const server = appStore.servers.find((server) => server.data.id === serverId);
		if (!server) {
			return;
		}
		const downloadFile = server.data.downloadFiles.find((downloadFile) => downloadFile.url === params.url);
		if (downloadFile) {
			downloadFile.transferred = params.loaded;
			downloadFile.size = params.total;
		}
	});

	// 挂载主进程 console 信息回传
	registerIpc("debugMessage", (event, ...message) => {
		console.log(...message);
	});

	// 初始化或加载配置
	window.frontendSettings = {};
	appStore.loadPresetList();
	(async () => {
		const ffmpegCodecs = await nodeBridge.localStorage.get('ffmpegCodecs');
		if (ffmpegCodecs) {
			parseFFmpegCodecsToCodecsList(ffmpegCodecs);
		}
		const ffmpegFormats = await nodeBridge.localStorage.get('ffmpegFormats');
		if (ffmpegFormats) {
			parseFFmpegMuDeMuxersToList(ffmpegFormats);
		}
		const ffmpegFilters = await nodeBridge.localStorage.get('ffmpegFilters');
		if (ffmpegFilters) {
			parseFFmpegFiltersToFiltersList(ffmpegFilters);
		}

		const storedBuildNumber = await nodeBridge.localStorage.get('version.buildNumber');
		if (!storedBuildNumber || storedBuildNumber != buildNumber) {
			Popup({
				message: i11n.frontend.dialogs.welcome(version),
				level: 0,
			});
			nodeBridge.localStorage.set('version.buildNumber', buildNumber);
			appStore.checkAndApplyCodecDefaults({ video: true, audio: true });
		} else {
			const globalParams = await nodeBridge.localStorage.get('globalParams');
			if (globalParams) {
				appStore.globalParams = globalParams;
			}
		}
		await appStore.hydrateKomorebiGlobalPresets();
		appStore.hydrateKomorebiProfiles();
		void appStore.hydrateServiceSettings();
		const storedFrontendSettings = await nodeBridge.localStorage.get('frontendSettings') || {};
		if (!storedFrontendSettings.colorThemeMode && storedFrontendSettings.colorTheme) {
			storedFrontendSettings.colorThemeMode = storedFrontendSettings.colorTheme === 'themeDark' ? 'dark' : 'light';
		}
		const validFrontendSettings = ['colorTheme', 'colorThemeMode', 'language', 'animationSpeed', 'useIEC', 'useVirtualTaskList', 'autoCheckUpdate', 'skippedUpdateVersion', 'postQueueAction', 'updateMirrorPrefix', 'experienceMode'];
		for (const key of Object.keys(storedFrontendSettings)) {
			if (!validFrontendSettings.includes(key)) {
				delete storedFrontendSettings[key];
			}
		}
		appStore.frontendSettings = Object.assign(appStore.frontendSettings, storedFrontendSettings);
		appStore.applyFrontendSettings(false);

		if (nodeBridge.env === 'electron') {
			const unsubUpdater = nodeBridge.onUpdaterStateChange((state) => {
				appStore.syncUpdaterState(state);
			});
			ipcCleanups.push(unsubUpdater);
			nodeBridge.updaterGetState().then((initial) => {
				if (initial) {
					appStore.syncUpdaterState(initial);
				}
			}).catch(() => {});
			if (appStore.frontendSettings.autoCheckUpdate !== false) {
				autoUpdateTimer = setTimeout(() => {
					autoUpdateTimer = null;
					void appStore.checkForUpdates(false);
				}, 3000);
			}
		}
	})();

	// 激活
	nodeBridge.localStorage.get('frontendSettings.activationCode').then(async (value) => {
		const result = await appStore.activateFrontend(value);
		console.log('前端激活结果', result);
	});					

	setTimeout(() => {
		nodeBridge.appReady();
	}, 0);
});

onUnmounted(() => {
	appStore.cancelPowerCountdown();
	if (autoUpdateTimer) {
		clearTimeout(autoUpdateTimer);
		autoUpdateTimer = null;
	}
	if (colorSchemeMediaQuery && colorSchemeListener) {
		colorSchemeMediaQuery.removeEventListener?.('change', colorSchemeListener);
	}
	while (ipcCleanups.length) {
		try {
			ipcCleanups.pop()?.();
		} catch {}
	}
});
</script>

<template>
	<MainFrame />
	<UpdateDialog v-if="appStore.showUpdateDialog" />
	<div v-if="appStore.powerCountdown" class="power-countdown-mask">
		<div class="power-countdown-card">
			<h3>{{ trQueue.powerCountdownTitle(appStore.powerCountdown.action === 'shutdown' ? trQueue.shutdownWord : trQueue.sleepWord) }}</h3>
			<p>{{ trQueue.powerCountdownDesc(appStore.powerCountdown.action === 'shutdown' ? trQueue.shutdownWord : trQueue.sleepWord, appStore.powerCountdown.secondsLeft) }}</p>
			<button class="power-cancel-btn" @click="appStore.cancelPowerCountdown()">{{ trQueue.cancelPowerAction }}</button>
		</div>
	</div>
</template>

<style src="./theme.css"></style>
<style>
	html {
		overflow: hidden;
	}
	body {
		--motion-quick: 0.32s;
		--motion-standard: 0.56s;
		--motion-panel: 0.78s;
		--motion-soft: 0.96s;
		--motion-press: 0.18s;
		--motion-dashboard: 0.5s;
		--motion-stagger: 0.08s;
		--motion-float: 2.8s;
		--motion-spin: 1s;
		--ease-elegant: cubic-bezier(0.22, 1, 0.36, 1);
		--ease-standard: cubic-bezier(0.2, 0.8, 0.2, 1);
		--ease-exit: cubic-bezier(0.4, 0, 0.2, 1);
		width: 100vw;
		height: 100vh;
		margin: 0;
		font-weight: 400;
        font-family: MiSans, PingFang SC, 苹方, 微软雅黑, HarmonyOS Sans, HarmonyOS Sans SC, Noto Sans S Chinese, 思源黑体, Product Sans, Segoe UI, Avenir, Arial, Consolas, Helvetica, sans-serif, 黑体;
		-webkit-font-smoothing: grayscale;
		-moz-osx-font-smoothing: grayscale;
		text-align: center;
		position: relative;
		overflow: hidden;
		user-select: none;
		background: hwb(var(--bg92));
		transition: background var(--motion-standard) ease, color var(--motion-standard) ease;
	}
	#app {
		height: 100vh;
		overflow: hidden;
		position: relative;
	}
	button, input, select, textarea {
		font-family: inherit;
	}
	button {
		-webkit-tap-highlight-color: transparent;
	}
	* {
		scrollbar-color: hwb(var(--bg80, 0 80% 20%) / 0.45) transparent;
	}
	.power-countdown-mask {
		position: fixed;
		inset: 0;
		z-index: 980;
		background: rgba(15, 23, 42, 0.48);
		backdrop-filter: blur(4px);
		display: flex;
		align-items: center;
		justify-content: center;
	}
	.power-countdown-card {
		width: min(420px, 90vw);
		padding: 20px 22px;
		border-radius: 12px;
		background: hwb(var(--bg99) / 0.98);
		border: 1px solid rgba(217, 119, 6, 0.45);
		box-shadow: 0 20px 44px rgba(0, 0, 0, 0.25);
		color: var(--33);
		h3 {
			margin: 0 0 8px;
			font-size: 16px;
			color: #b45309;
		}
		p {
			margin: 0 0 16px;
			font-size: 13.5px;
			line-height: 1.6;
		}
		.power-cancel-btn {
			height: 34px;
			padding: 0 22px;
			border-radius: 8px;
			border: none;
			background: hwb(var(--primaryColor));
			color: #fff;
			font-size: 13.5px;
			font-weight: 600;
			cursor: pointer;
		}
	}
</style>
