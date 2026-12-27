<script setup lang="ts">
import { computed } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import nodeBridge from '@renderer/bridges/nodeBridge';
import i11n from '@common/i11n/i11n';
import { formatSize } from '@common/utils';
import { TaskStatus } from '@common/types';
import Msgbox from '@renderer/components/Msgbox/Msgbox';
import { ButtonType } from '@renderer/components/Button/Button';

const appStore = useAppStore();

const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.updater;
});
const trSettings = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.settings;
});

const updater = computed(() => appStore.updater);

const updateMirrorModel = computed({
	get: () => appStore.frontendSettings.updateMirrorPrefix || '',
	set: (val: string) => {
		appStore.frontendSettings.updateMirrorPrefix = val.trim();
		appStore.applyFrontendSettings(true);
	},
});

const busyTaskCount = computed(() => {
	let count = 0;
	for (const server of appStore.servers) {
		for (const task of Object.values(server.data.tasks)) {
			if (task && [TaskStatus.running, TaskStatus.paused, TaskStatus.finishing, TaskStatus.stopping].includes(task.status)) {
				count += 1;
			}
		}
	}
	return count;
});

const speedText = computed(() => {
	const bps = updater.value.bytesPerSecond;
	if (!bps || bps <= 0) return '';
	return `${formatSize(bps, appStore.frontendSettings.useIEC)}/s`;
});

const progressText = computed(() => {
	const d = formatSize(updater.value.downloadedBytes, appStore.frontendSettings.useIEC);
	const t = updater.value.totalBytes > 0 ? formatSize(updater.value.totalBytes, appStore.frontendSettings.useIEC) : '?';
	return `${d} / ${t}${speedText.value ? ` · ${speedText.value}` : ''}`;
});

const handlePrimaryAction = () => {
	if (updater.value.status === 'error' && !updater.value.assetName) {
		void appStore.checkForUpdates(true);
		return;
	}
	void appStore.downloadAppUpdate();
};

const close = () => {
	appStore.showUpdateDialog = false;
};

const handleInstall = async () => {
	const busy = busyTaskCount.value;
	if (busy > 0 && updater.value.installMode === 'installer') {
		Msgbox({
			title: tr.value.installNow,
			content: tr.value.confirmBusyTasks(busy),
			buttons: [
				{
					text: tr.value.installNow,
					type: ButtonType.Danger,
					role: 'confirm',
					callback: async () => {
						await appStore.installAppUpdate();
					},
				},
				{ text: tr.value.later },
			],
		});
		return;
	}
	await appStore.installAppUpdate();
};
</script>

<template>
	<Transition name="updateModal">
		<div v-if="appStore.showUpdateDialog" class="update-overlay" @click.self="close">
			<div class="update-card">
				<header class="update-header">
					<div class="update-title">
						<h3>{{ updater.releaseName || `Komorebi v${updater.latestVersion || updater.currentVersion}` }}</h3>
						<span class="version-pill">v{{ updater.currentVersion }} → v{{ updater.latestVersion || updater.currentVersion }}</span>
					</div>
					<button class="close-btn" @click="close">×</button>
				</header>

				<div class="mode-note">
					{{ updater.installMode === 'portable' ? tr.installModePortable : tr.installModeInstaller }}
				</div>

				<div v-if="updater.releaseNotes" class="notes-box">
					<div class="notes-label">{{ tr.releaseNotesTitle }}</div>
					<pre class="notes-content">{{ updater.releaseNotes }}</pre>
				</div>

				<div v-if="updater.status === 'downloading'" class="progress-box">
					<div class="progress-head">
						<span>{{ tr.downloading(updater.downloadPercent.toFixed(1)) }}</span>
						<span>{{ progressText }}</span>
					</div>
					<div class="progress-track">
						<div class="progress-bar" :style="{ width: `${Math.min(100, Math.max(2, updater.downloadPercent))}%` }"></div>
					</div>
				</div>

				<div v-else-if="updater.status === 'downloaded'" class="status-ok">
					{{ tr.downloaded(updater.latestVersion) }}
				</div>

				<div v-else-if="updater.status === 'error'" class="status-err">
					<div>{{ tr.error(updater.errorMessage) }}</div>
					<div class="mirror-quick">
						<input
							v-model="updateMirrorModel"
							class="mirror-input"
							:placeholder="trSettings.updateMirrorPlaceholder"
						/>
						<span class="mirror-hint">{{ trSettings.updateMirrorHint }}</span>
					</div>
				</div>

				<footer class="update-footer">
					<div class="left-actions">
						<button class="ghost" @click="nodeBridge.jumpToUrl(updater.releaseUrl)">{{ tr.openReleasePage }}</button>
						<button
							v-if="updater.latestVersion && updater.status === 'available'"
							class="ghost"
							@click="appStore.skipUpdateVersion(updater.latestVersion)"
						>{{ tr.skipVersion }}</button>
					</div>
					<div class="right-actions">
						<button v-if="updater.status === 'downloading'" class="secondary" @click="appStore.cancelAppUpdateDownload()">{{ tr.cancelBtn }}</button>
						<template v-else-if="updater.status === 'downloaded'">
							<button class="secondary" @click="close">{{ tr.later }}</button>
							<button class="primary" @click="handleInstall">
								{{ updater.installMode === 'portable' ? tr.openPortableFolder : tr.installNow }}
							</button>
						</template>
						<template v-else>
							<button class="secondary" @click="close">{{ tr.later }}</button>
							<button
								v-if="updater.status === 'available' || updater.status === 'error'"
								class="primary"
								@click="handlePrimaryAction"
							>{{ updater.status === 'error' && !updater.assetName ? tr.checkNow : tr.downloadBtn }}</button>
						</template>
					</div>
				</footer>
			</div>
		</div>
	</Transition>
</template>

<style scoped lang="less">
.update-overlay {
	position: fixed;
	inset: 0;
	z-index: 950;
	background: rgba(15, 23, 42, 0.42);
	backdrop-filter: blur(4px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 20px;
}
.update-card {
	width: min(560px, 94vw);
	max-height: 82vh;
	display: flex;
	flex-direction: column;
	gap: 12px;
	padding: 18px 20px;
	border-radius: 12px;
	background: hwb(var(--bg99) / 0.96);
	border: 1px solid hwb(var(--bg85) / 0.65);
	box-shadow: 0 20px 44px rgba(0, 0, 0, 0.22);
	color: var(--33);
	text-align: left;
}
.update-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 12px;
	.update-title {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
		h3 {
			margin: 0;
			font-size: 16px;
			color: var(--titleText);
		}
	}
	.version-pill {
		font-size: 12px;
		padding: 2px 8px;
		border-radius: 999px;
		background: hwb(var(--primaryColor) / 0.12);
		color: hwb(var(--primaryColor));
		font-weight: 600;
	}
	.close-btn {
		width: 28px;
		height: 28px;
		border: none;
		border-radius: 6px;
		background: transparent;
		font-size: 18px;
		color: var(--66);
		cursor: pointer;
		&:hover {
			background: hwb(var(--bg90) / 0.5);
		}
	}
}
.mode-note {
	font-size: 12px;
	color: var(--66);
}
.notes-box {
	display: flex;
	flex-direction: column;
	gap: 6px;
	min-height: 0;
	.notes-label {
		font-size: 12px;
		font-weight: 600;
		color: var(--55);
	}
	.notes-content {
		margin: 0;
		padding: 10px 12px;
		max-height: 220px;
		overflow: auto;
		border-radius: 8px;
		background: hwb(var(--bg96) / 0.8);
		border: 1px solid hwb(var(--bg90) / 0.6);
		font-family: inherit;
		font-size: 12.5px;
		line-height: 1.55;
		white-space: pre-wrap;
		word-break: break-word;
	}
}
.progress-box {
	display: flex;
	flex-direction: column;
	gap: 6px;
	.progress-head {
		display: flex;
		justify-content: space-between;
		font-size: 12px;
		color: var(--55);
	}
	.progress-track {
		height: 8px;
		border-radius: 999px;
		background: hwb(var(--bg90) / 0.7);
		overflow: hidden;
	}
	.progress-bar {
		height: 100%;
		border-radius: 999px;
		background: hwb(var(--primaryColor));
		transition: width 0.18s ease;
	}
}
.status-ok {
	font-size: 13px;
	padding: 8px 10px;
	border-radius: 8px;
	background: var(--okBg);
	border: 1px solid var(--okBorder);
	color: var(--okText);
}
.status-err {
	font-size: 13px;
	padding: 8px 10px;
	border-radius: 8px;
	background: var(--dangerBg);
	border: 1px solid var(--dangerBorder);
	color: var(--dangerText);
	display: flex;
	flex-direction: column;
	gap: 8px;
	.mirror-quick {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.mirror-input {
		height: 30px;
		padding: 0 10px;
		border-radius: 6px;
		border: 1px solid var(--dangerBorder);
		background: hwb(var(--bg100));
		color: var(--22);
		font-size: 12.5px;
		outline: none;
	}
	.mirror-hint {
		font-size: 11px;
		color: var(--55);
	}
}
.update-footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	margin-top: 4px;
	flex-wrap: wrap;
	.left-actions, .right-actions {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	button {
		height: 32px;
		padding: 0 14px;
		border-radius: 7px;
		font-size: 13px;
		cursor: pointer;
	}
	.ghost {
		border: none;
		background: transparent;
		color: var(--66);
		padding: 0 8px;
		&:hover {
			color: hwb(var(--primaryColor));
			background: hwb(var(--primaryColor) / 0.08);
		}
	}
	.secondary {
		border: 1px solid hwb(var(--bg85) / 0.8);
		background: hwb(var(--bg98));
		color: var(--44);
	}
	.primary {
		border: none;
		background: hwb(var(--primaryColor));
		color: #fff;
		font-weight: 600;
	}
}
.updateModal-enter-active, .updateModal-leave-active {
	transition: opacity 0.2s ease;
}
.updateModal-enter-from, .updateModal-leave-to {
	opacity: 0;
}
</style>
