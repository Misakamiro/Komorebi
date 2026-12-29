<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import RadioList, { Props as RadioListProps } from '@renderer/components/RadioList/RadioList.vue';
import { useTooltip } from '@renderer/common/tooltipUtil';
import i11n, { languageOptions } from '@common/i11n/i11n';
import { getKomorebiStudioText } from '@common/komorebiStudioI18n';
import nodeBridge from '@renderer/bridges/nodeBridge';
import Popup from '@renderer/components/Popup/Popup';

const appStore = useAppStore();

const dataRadixList: RadioListProps['list'] = [
	{ value: false, caption: '1000 进制 (SI)' },
	{ value: true, caption: '1024 进制 (IEC)' },
];
const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.settings;
});
const trUpdater = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.updater;
});
const languageList = computed<RadioListProps['list']>(() => languageOptions);
const colorThemeList = computed<RadioListProps['list']>(() => [
	{ value: 'light', caption: tr.value.light },
	{ value: 'dark', caption: tr.value.dark },
	{ value: 'system', caption: tr.value.system },
]);
const animationSpeedList = computed<RadioListProps['list']>(() => [
	{ value: 'default', caption: tr.value.animationDefault },
	{ value: 'fast', caption: tr.value.animationFast },
	{ value: 'slow', caption: tr.value.animationSlow },
]);
const useVirtualTaskListList = computed<RadioListProps['list']>(() => [
	{ value: true, caption: tr.value.enableVirtualTaskList },
	{ value: false, caption: tr.value.fullRenderTaskList },
]);
const autoCheckUpdateList = computed<RadioListProps['list']>(() => [
	{ value: true, caption: tr.value.autoCheckUpdateOn },
	{ value: false, caption: tr.value.autoCheckUpdateOff },
]);
const concurrencyList: RadioListProps['list'] = [
	{ value: 1, caption: '1' },
	{ value: 2, caption: '2' },
	{ value: 3, caption: '3' },
	{ value: 4, caption: '4' },
];
const preserveUnfinishedList = computed<RadioListProps['list']>(() => [
	{ value: true, caption: tr.value.preserveUnfinishedOn },
	{ value: false, caption: tr.value.preserveUnfinishedOff },
]);
const detectedGpuText = computed(() => {
	const list = appStore.currentServer?.data.ffmpegInfo?.availableHardwareEncoders || [];
	return list.length ? list.join(', ') : tr.value.noGpuDetected;
});

const updaterStatusText = computed(() => {
	const u = appStore.updater;
	if (u.status === 'checking') return trUpdater.value.checking;
	if (u.status === 'available') return trUpdater.value.available(u.latestVersion);
	if (u.status === 'downloading') return trUpdater.value.downloading(u.downloadPercent.toFixed(1));
	if (u.status === 'downloaded') return trUpdater.value.downloaded(u.latestVersion);
	if (u.status === 'up-to-date') return trUpdater.value.upToDate(u.currentVersion);
	if (u.status === 'error') return trUpdater.value.error(u.errorMessage);
	return `v${u.currentVersion}`;
});

const handleSettingChange = (key: keyof typeof appStore.frontendSettings, value: any) => {
	(appStore.frontendSettings[key] as any) = value;
	appStore.applyFrontendSettings(true);
};

interface UiWatchRule {
	id: string;
	enabled: boolean;
	watchDir: string;
	outputDir: string;
	workflow: 'video-compress';
	profileName?: string;
	videoPreset?: Record<string, any>;
	recursive?: boolean;
	stableSeconds?: number;
	_origProfileName?: string;
}

const wfText = computed(() => getKomorebiStudioText(appStore.frontendSettings.language).watchFolder);
const watchRules = ref<UiWatchRule[]>([]);
const watchLoaded = ref(false);
const watchLoadError = ref(false);
const watchSaving = ref(false);

const stripPerFilePresetEdits = (preset?: Record<string, any>) => {
	if (!preset) return undefined;
	const cloned = JSON.parse(JSON.stringify(preset));
	delete cloned.cropRect;
	delete cloned.privacyBoxes;
	return cloned;
};

let watchLoadSeq = 0;

const loadWatchFolders = async () => {
	const seq = ++watchLoadSeq;
	watchLoadError.value = false;
	const server = appStore.currentServer;
	if (!server?.entity) {
		watchLoaded.value = false;
		watchLoadError.value = true;
		return;
	}
	const serverId = server.data.id;
	try {
		const res = await server.entity.getWatchFolders();
		if (seq !== watchLoadSeq || appStore.currentServerId !== serverId) {
			return;
		}
		if (Array.isArray(res?.rules)) {
			watchRules.value = res.rules.map((r: any) => ({ ...r, _origProfileName: r.profileName }));
			watchLoaded.value = true;
			watchLoadError.value = false;
		} else {
			watchLoaded.value = false;
			watchLoadError.value = true;
		}
	} catch {
		if (seq !== watchLoadSeq || appStore.currentServerId !== serverId) {
			return;
		}
		watchLoaded.value = false;
		watchLoadError.value = true;
	}
};

const addWatchRule = () => {
	if (!watchLoaded.value || watchRules.value.length >= 5) return;
	watchRules.value.push({
		id: `wf-${Date.now()}`,
		enabled: false,
		watchDir: '',
		outputDir: '',
		workflow: 'video-compress',
		recursive: false,
		stableSeconds: 3,
		videoPreset: stripPerFilePresetEdits(appStore.komorebi.video),
		_origProfileName: undefined,
	});
};

const pickWatchDir = async (rule: UiWatchRule, field: 'watchDir' | 'outputDir') => {
	const picked = await nodeBridge.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
	if (picked?.[0]) {
		rule[field] = picked[0];
	}
};

const saveWatchRules = async (): Promise<boolean> => {
	const server = appStore.currentServer;
	if (!server?.entity || watchSaving.value || !watchLoaded.value) return false;
	watchSaving.value = true;
	try {
		const payload = watchRules.value.map((r) => {
			const { _origProfileName, ...cleanRule } = r;
			const matchedProfile = r.profileName
				? appStore.komorebiProfiles.find((p) => p.name === r.profileName && p.workflow === 'video-compress')
				: undefined;
			// Preserve an existing rule's own videoPreset unless user explicitly changed its profileName or it has no preset yet
			const nextPreset = matchedProfile
				? stripPerFilePresetEdits(matchedProfile.preset)
				: (r.videoPreset && r.profileName === _origProfileName)
					? stripPerFilePresetEdits(r.videoPreset)
					: stripPerFilePresetEdits(appStore.komorebi.video);
			return {
				...cleanRule,
				recursive: Boolean(r.recursive),
				videoPreset: nextPreset,
			};
		});
		const res = await server.entity.setWatchFolders(payload);
		watchRules.value = (res.rules || payload).map((r: any) => ({ ...r, _origProfileName: r.profileName }));
		Popup({ message: wfText.value.saved, level: 1 });
		return true;
	} catch (err: any) {
		Popup({ message: err?.message || wfText.value.sameDirError, level: 3 });
		return false;
	} finally {
		watchSaving.value = false;
	}
};

const removeWatchRule = async (idx: number) => {
	const snapshot = watchRules.value.map((r) => ({ ...r }));
	watchRules.value.splice(idx, 1);
	const ok = await saveWatchRules();
	if (!ok) {
		watchRules.value = snapshot;
	}
};

watch(
	() => [appStore.currentServerId, appStore.currentServer?.entity.status] as const,
	() => {
		watchLoaded.value = false;
		watchRules.value = [];
		void loadWatchFolders();
	},
);

onMounted(() => {
	void loadWatchFolders();
});
</script>

<template>
	<div class="localSettings">
		<div class="gridArea">
			<span>{{ tr.language }}</span>
			<RadioList :list="languageList" :value="appStore.frontendSettings.language" @change="(value) => handleSettingChange('language', value)" />
			<span>{{ tr.dataRadix }}</span>
			<RadioList :list="dataRadixList" :value="appStore.frontendSettings.useIEC" @change="(value) => handleSettingChange('useIEC', value)" />
			<span>{{ tr.colorTheme }}</span>
			<RadioList :list="colorThemeList" :value="appStore.frontendSettings.colorThemeMode" @change="(value) => handleSettingChange('colorThemeMode', value)" />
			<span>{{ tr.animationSpeed }}</span>
			<RadioList :list="animationSpeedList" :value="appStore.frontendSettings.animationSpeed" @change="(value) => handleSettingChange('animationSpeed', value)" />
			<span v-bind="useTooltip(tr.useVirtualTaskListDesc, 't')">{{ tr.taskListPerformance }}</span>
			<RadioList v-bind="useTooltip(tr.useVirtualTaskListDesc, 't')" :list="useVirtualTaskListList" :value="appStore.frontendSettings.useVirtualTaskList" @change="(value) => handleSettingChange('useVirtualTaskList', value)" />
			<span>{{ tr.autoCheckUpdate }}</span>
			<RadioList :list="autoCheckUpdateList" :value="appStore.frontendSettings.autoCheckUpdate" @change="(value) => handleSettingChange('autoCheckUpdate', value)" />
			<span>{{ tr.maxConcurrency }}</span>
			<RadioList :list="concurrencyList" :value="appStore.serviceSettings.maxThreads" @change="(value) => appStore.updateServiceSettings({ maxThreads: value })" />
			<span>{{ tr.preserveUnfinished }}</span>
			<RadioList :list="preserveUnfinishedList" :value="appStore.serviceSettings.preserveUnfinishedTasks" @change="(value) => appStore.updateServiceSettings({ preserveUnfinishedTasks: value })" />
			<span>{{ tr.postQueueAction }}</span>
			<select
				class="settingSelect"
				:value="appStore.frontendSettings.postQueueAction"
				@change="(e) => handleSettingChange('postQueueAction', (e.target as HTMLSelectElement).value)"
			>
				<option value="none">{{ tr.postQueueNone }}</option>
				<option value="notify">{{ tr.postQueueNotify }}</option>
				<option value="open-output">{{ tr.postQueueOpenOutput }}</option>
				<option value="sleep">{{ tr.postQueueSleep }}</option>
				<option value="shutdown">{{ tr.postQueueShutdown }}</option>
			</select>
			<span>{{ tr.gpuEncoders }}</span>
			<div class="updateRow">
				<button
					class="updateBtn"
					:disabled="appStore.serviceSettings.reprobingGpu"
					@click="appStore.reprobeLocalHardware()"
				>
					{{ appStore.serviceSettings.reprobingGpu ? tr.reprobingGpu : tr.reprobeGpu }}
				</button>
				<span class="updateStatus">{{ detectedGpuText }}</span>
			</div>
			<span>{{ tr.updateMirror }}</span>
			<div class="mirrorBox">
				<input
					class="settingInput"
					:value="appStore.frontendSettings.updateMirrorPrefix"
					:placeholder="tr.updateMirrorPlaceholder"
					@change="(e) => handleSettingChange('updateMirrorPrefix', (e.target as HTMLInputElement).value.trim())"
				/>
				<span class="mirrorHint">{{ tr.updateMirrorHint }}</span>
			</div>
			<span>{{ tr.softwareUpdate }}</span>
			<div class="updateRow">
				<button
					class="updateBtn"
					:disabled="appStore.updater.status === 'checking' || appStore.updater.status === 'downloading'"
					@click="appStore.updater.status === 'available' || appStore.updater.status === 'downloaded' ? (appStore.showUpdateDialog = true) : appStore.checkForUpdates(true)"
				>
					{{ appStore.updater.status === 'available' || appStore.updater.status === 'downloaded' ? trUpdater.downloadBtn : trUpdater.checkNow }}
				</button>
				<span class="updateStatus">{{ updaterStatusText }}</span>
			</div>
			<span>{{ wfText.title }}</span>
			<div class="watchFolderBox">
				<div class="mirrorHint">{{ wfText.desc }}</div>
				<div v-if="!watchRules.length" class="mirrorHint">{{ wfText.empty }}</div>
				<div v-for="(rule, idx) in watchRules" :key="rule.id" class="wfRuleCard">
					<div class="wfRow">
						<label class="wfCheck">
							<input type="checkbox" v-model="rule.enabled" />
							<span>{{ wfText.enabled }}</span>
						</label>
						<label class="wfCheck">
							<input type="checkbox" v-model="rule.recursive" />
							<span>{{ i11n.frontend.komorebi.options.recursive }}</span>
						</label>
						<select class="settingSelect wfProfile" v-model="rule.profileName">
							<option :value="undefined">{{ wfText.defaultProfile }}</option>
							<option
								v-for="prof in appStore.komorebiProfiles.filter((p) => p.workflow === 'video-compress')"
								:key="prof.id"
								:value="prof.name"
							>
								{{ prof.name }}
							</option>
						</select>
						<button type="button" class="updateBtn" @click="removeWatchRule(idx)">{{ wfText.remove }}</button>
					</div>
					<div class="wfPathRow">
						<input class="settingInput" v-model="rule.watchDir" :placeholder="wfText.watchDir" />
						<button type="button" class="updateBtn" @click="pickWatchDir(rule, 'watchDir')">{{ wfText.choose }}</button>
					</div>
					<div class="wfPathRow">
						<input class="settingInput" v-model="rule.outputDir" :placeholder="wfText.outputDir" />
						<button type="button" class="updateBtn" @click="pickWatchDir(rule, 'outputDir')">{{ wfText.choose }}</button>
					</div>
				</div>
				<div class="updateRow">
					<button type="button" class="updateBtn" :disabled="!watchLoaded || watchRules.length >= 5" @click="addWatchRule">{{ wfText.addRule }}</button>
					<button v-if="watchRules.length" type="button" class="updateBtn" :disabled="watchSaving || !watchLoaded" @click="saveWatchRules">{{ wfText.saveRules }}</button>
					<button v-if="!watchLoaded && watchLoadError" type="button" class="updateBtn" @click="loadWatchFolders">重试加载</button>
				</div>
			</div>
		</div>
	</div>
</template>

<style lang="less">
	.localSettings {
		font-size: 15px;
		.gridArea {
			width: 100%;
			display: grid;
			grid-template-columns: minmax(150px, 240px) minmax(320px, 520px);
			justify-content: center;
			align-items: center;
			row-gap: 16px;
			column-gap: 20px;
			&>span {
				font-size: 15px;
			}
			.radioList {
				flex-direction: row;
				min-height: unset;
				padding: 0;
				justify-content: flex-start;
				align-content: flex-start;
			}
			.updateRow {
				display: flex;
				align-items: center;
				gap: 12px;
				flex-wrap: wrap;
			}
			.updateBtn {
				height: 30px;
				padding: 0 14px;
				border-radius: 6px;
				border: 1px solid hwb(var(--primaryColor) / 0.35);
				background: hwb(var(--primaryColor) / 0.1);
				color: hwb(var(--primaryColor));
				font-size: 13px;
				cursor: pointer;
				&:disabled {
					opacity: 0.55;
					cursor: default;
				}
			}
			.updateStatus {
				font-size: 13px;
				color: var(--66);
			}
			.settingSelect, .settingInput {
				height: 30px;
				max-width: 360px;
				width: 100%;
				box-sizing: border-box;
				padding: 0 10px;
				border-radius: 6px;
				border: 1px solid hwb(var(--bg85) / 0.8);
				background: hwb(var(--bg100) / 0.9);
				color: var(--33);
				font-size: 13px;
				outline: none;
			}
			.mirrorBox {
				display: flex;
				flex-direction: column;
				gap: 4px;
			}
			.mirrorHint {
				font-size: 11.5px;
				color: var(--66);
			}
			.watchFolderBox {
				display: flex;
				flex-direction: column;
				gap: 8px;
			}
			.wfRuleCard {
				display: flex;
				flex-direction: column;
				gap: 6px;
				padding: 8px 10px;
				border-radius: 8px;
				background: hwb(var(--bg95) / 0.8);
				border: 1px solid hwb(var(--bg88) / 0.7);
			}
			.wfRow, .wfPathRow {
				display: flex;
				align-items: center;
				gap: 8px;
			}
			.wfCheck {
				display: flex;
				align-items: center;
				gap: 4px;
				font-size: 12.5px;
			}
			.wfProfile {
				flex: 1 1 auto;
			}
		}
	}
</style>
