<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import RadioList, { Props as RadioListProps } from '@renderer/components/RadioList/RadioList.vue';
import { useTooltip } from '@renderer/common/tooltipUtil';
import i11n, { languageOptions } from '@common/i11n/i11n';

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
		}
	}
</style>
