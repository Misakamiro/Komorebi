<script setup lang="ts">
import { computed, ref } from 'vue';
import { useAppStore } from '@renderer/stores/appStore';
import i11n from '@common/i11n/i11n';
import { buildProfileSummary } from '@common/komorebiProfiles';
import Popup from '@renderer/components/Popup/Popup';
import { NotificationLevel } from '@common/types';

const appStore = useAppStore();

const tr = computed(() => {
	appStore.frontendSettings.language;
	return i11n.frontend.komorebi.profiles;
});

const workflow = computed(() => appStore.komorebi.workflow);
const workflowProfiles = computed(() => appStore.komorebiProfiles.filter((p) => p.workflow === workflow.value));
const activeProfileId = computed({
	get: () => appStore.activeKomorebiProfileId[workflow.value] || '',
	set: (val: string) => appStore.applyKomorebiCustomProfile(val),
});
const activeProfile = computed(() => workflowProfiles.value.find((p) => p.id === activeProfileId.value));

type ModalMode = null | 'save' | 'rename' | 'import';
const modalMode = ref<ModalMode>(null);
const inputName = ref('');
const inputDesc = ref('');
const inputJson = ref('');

const openSaveModal = () => {
	inputName.value = activeProfile.value ? `${activeProfile.value.name} (2)` : '';
	inputDesc.value = '';
	modalMode.value = 'save';
};

const openRenameModal = () => {
	if (!activeProfile.value) return;
	inputName.value = activeProfile.value.name;
	modalMode.value = 'rename';
};

const openImportModal = () => {
	inputJson.value = '';
	modalMode.value = 'import';
};

const closeModal = () => {
	modalMode.value = null;
};

const submitModal = () => {
	if (modalMode.value === 'save') {
		const name = inputName.value.trim();
		if (!name) return;
		const created = appStore.saveCurrentAsKomorebiProfile(name, inputDesc.value.trim());
		if (created) {
			Popup({ message: tr.value.savedMsg(created.name), level: NotificationLevel.ok });
		}
		closeModal();
		return;
	}
	if (modalMode.value === 'rename' && activeProfile.value) {
		const name = inputName.value.trim();
		if (!name) return;
		const updated = appStore.renameKomorebiProfile(activeProfile.value.id, name);
		if (updated) {
			Popup({ message: tr.value.updatedMsg(updated.name), level: NotificationLevel.ok });
		}
		closeModal();
		return;
	}
	if (modalMode.value === 'import') {
		const res = appStore.importKomorebiProfilesJson(inputJson.value);
		if (res.error || res.importedCount === 0) {
			Popup({ message: tr.value.importFailedMsg, level: NotificationLevel.warning });
		} else {
			Popup({ message: tr.value.importedMsg(res.importedCount), level: NotificationLevel.ok });
			closeModal();
		}
	}
};

const handleUpdateActive = () => {
	const updated = appStore.updateActiveKomorebiProfile();
	if (updated) {
		Popup({ message: tr.value.updatedMsg(updated.name), level: NotificationLevel.ok });
	}
};

const handleDeleteActive = () => {
	if (!activeProfile.value) return;
	const removed = appStore.deleteKomorebiProfile(activeProfile.value.id);
	if (removed) {
		Popup({ message: tr.value.deletedMsg(removed.name), level: NotificationLevel.info });
	}
};

const handleExport = async () => {
	const json = appStore.exportKomorebiProfilesJson();
	try {
		await navigator.clipboard.writeText(json);
		Popup({ message: tr.value.exportedMsg, level: NotificationLevel.ok });
	} catch {
		inputJson.value = json;
		modalMode.value = 'import';
	}
};

const handleReset = () => {
	appStore.resetCurrentKomorebiWorkflowToDefault();
};
</script>

<template>
	<div class="profile-bar">
		<div class="profile-select-group">
			<span class="bar-label">{{ tr.label }}</span>
			<select v-model="activeProfileId" class="profile-select">
				<option value="">{{ tr.defaultPreset }}</option>
				<optgroup v-if="workflowProfiles.length" :label="tr.customGroup">
					<option v-for="p in workflowProfiles" :key="p.id" :value="p.id">
						{{ p.name }} ({{ buildProfileSummary(p) }})
					</option>
				</optgroup>
			</select>
		</div>
		<div class="profile-actions">
			<button class="chip-btn primary-chip" @click="openSaveModal">{{ tr.saveAs }}</button>
			<button v-if="activeProfile" class="chip-btn" @click="handleUpdateActive">{{ tr.update }}</button>
			<button v-if="activeProfile" class="chip-btn" @click="openRenameModal">{{ tr.rename }}</button>
			<button v-if="activeProfile" class="chip-btn danger-chip" @click="handleDeleteActive">{{ tr.remove }}</button>
			<button class="chip-btn" @click="handleExport" :disabled="!appStore.komorebiProfiles.length">{{ tr.exportAll }}</button>
			<button class="chip-btn" @click="openImportModal">{{ tr.importJson }}</button>
			<button class="chip-btn" @click="handleReset">{{ tr.resetDefault }}</button>
		</div>

		<Teleport to="body">
			<div v-if="modalMode" class="profile-modal-mask" @click.self="closeModal">
				<div class="profile-modal">
					<h4>
						{{ modalMode === 'save' ? tr.saveDialogTitle : modalMode === 'rename' ? tr.renameDialogTitle : tr.importDialogTitle }}
					</h4>
					<template v-if="modalMode === 'save' || modalMode === 'rename'">
						<input
							v-model="inputName"
							class="modal-input"
							:placeholder="tr.namePlaceholder"
							maxlength="48"
							@keyup.enter="submitModal"
						/>
						<input
							v-if="modalMode === 'save'"
							v-model="inputDesc"
							class="modal-input"
							:placeholder="tr.descPlaceholder"
							maxlength="120"
							@keyup.enter="submitModal"
						/>
					</template>
					<textarea
						v-else
						v-model="inputJson"
						class="modal-textarea"
						:placeholder="tr.importPlaceholder"
						rows="8"
					/>
					<div class="modal-footer">
						<button class="modal-btn" @click="closeModal">{{ tr.confirmCancel }}</button>
						<button class="modal-btn primary" @click="submitModal">{{ tr.confirmSave }}</button>
					</div>
				</div>
			</div>
		</Teleport>
	</div>
</template>

<style scoped lang="less">
.profile-bar {
	max-width: 1120px;
	margin: 0 auto 10px;
	padding: 8px 12px;
	border-radius: 8px;
	background: hwb(var(--bg99) / 0.72);
	border: 1px solid hwb(var(--bg90) / 0.45);
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	flex-wrap: wrap;
}
.profile-select-group {
	display: flex;
	align-items: center;
	gap: 8px;
	flex: 1 1 280px;
	min-width: 220px;
	.bar-label {
		font-size: 12.5px;
		font-weight: 600;
		color: var(--55);
		white-space: nowrap;
	}
	.profile-select {
		flex: 1 1 auto;
		height: 28px;
		min-width: 0;
		border: 1px solid hwb(var(--bg90) / 0.6);
		border-radius: 6px;
		padding: 0 8px;
		background: hwb(var(--bg100) / 0.9);
		color: var(--33);
		font-size: 12.5px;
		outline: none;
	}
}
.profile-actions {
	display: flex;
	align-items: center;
	gap: 6px;
	flex-wrap: wrap;
}
.chip-btn {
	height: 26px;
	padding: 0 10px;
	border-radius: 6px;
	border: 1px solid hwb(var(--bg85) / 0.7);
	background: hwb(var(--bg98) / 0.9);
	color: var(--44);
	font-size: 12px;
	cursor: pointer;
	transition: background var(--motion-standard) ease, border-color var(--motion-standard) ease;
	&:hover:not(:disabled) {
		border-color: hwb(var(--primaryColor) / 0.4);
		color: hwb(var(--primaryColor));
	}
	&:disabled {
		opacity: 0.45;
		cursor: default;
	}
	&.primary-chip {
		border-color: hwb(var(--primaryColor) / 0.32);
		background: hwb(var(--primaryColor) / 0.1);
		color: hwb(var(--primaryColor));
		font-weight: 600;
	}
	&.danger-chip:hover:not(:disabled) {
		border-color: rgba(220, 38, 38, 0.45);
		color: #dc2626;
	}
}
.profile-modal-mask {
	position: fixed;
	inset: 0;
	z-index: 960;
	background: rgba(15, 23, 42, 0.38);
	backdrop-filter: blur(3px);
	display: flex;
	align-items: center;
	justify-content: center;
	padding: 16px;
}
.profile-modal {
	width: min(440px, 92vw);
	padding: 16px 18px;
	border-radius: 10px;
	background: hwb(var(--bg99) / 0.98);
	border: 1px solid hwb(var(--bg85) / 0.7);
	box-shadow: 0 16px 36px rgba(0, 0, 0, 0.22);
	display: flex;
	flex-direction: column;
	gap: 10px;
	h4 {
		margin: 0;
		font-size: 15px;
		color: var(--titleText);
		text-align: left;
	}
	.modal-input, .modal-textarea {
		width: 100%;
		box-sizing: border-box;
		border: 1px solid hwb(var(--bg85) / 0.8);
		border-radius: 6px;
		padding: 6px 10px;
		background: hwb(var(--bg100));
		color: var(--33);
		font-size: 13px;
		outline: none;
		&:focus {
			border-color: hwb(var(--primaryColor) / 0.6);
		}
	}
	.modal-textarea {
		resize: vertical;
		font-family: Consolas, monospace;
		font-size: 12px;
	}
	.modal-footer {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 4px;
	}
	.modal-btn {
		height: 30px;
		padding: 0 14px;
		border-radius: 6px;
		border: 1px solid hwb(var(--bg85) / 0.8);
		background: hwb(var(--bg98));
		color: var(--44);
		font-size: 13px;
		cursor: pointer;
		&.primary {
			border: none;
			background: hwb(var(--primaryColor));
			color: #fff;
		}
	}
}
</style>
