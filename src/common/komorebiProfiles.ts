import {
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
	komorebiNcmFormats,
	type KomorebiAudioPreset,
	type KomorebiRemuxPreset,
	type KomorebiVideoPreset,
	type KomorebiWorkflow,
} from './komorebiPresets';
import type { NcmTaskParams } from './types';
import {
	validateAndFixKomorebiAudioPreset,
	validateAndFixKomorebiRemuxPreset,
	validateAndFixKomorebiVideoPreset,
} from './komorebiValidator';

export type KomorebiNcmProfilePreset = Pick<
	NcmTaskParams,
	'outputDir' | 'outputNameTemplate' | 'recursive' | 'deleteSource' | 'targetFormat' | 'qualityMode'
>;

export type KomorebiProfilePresetPayload =
	| KomorebiVideoPreset
	| KomorebiAudioPreset
	| KomorebiRemuxPreset
	| KomorebiNcmProfilePreset;

export interface KomorebiCustomProfile {
	id: string;
	name: string;
	description?: string;
	workflow: KomorebiWorkflow;
	preset: KomorebiProfilePresetPayload;
	createdAt: number;
	updatedAt: number;
}

export interface KomorebiProfileExportBundle {
	schema: 'komorebi-profiles';
	version: 1;
	exportedAt: number;
	profiles: KomorebiCustomProfile[];
}

export const MAX_CUSTOM_PROFILES = 60;
const VALID_WORKFLOWS: readonly KomorebiWorkflow[] = ['video-compress', 'audio-convert', 'remux', 'ncm'];

const generateProfileId = () => `kp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export function sanitizeProfileName(raw: unknown): string {
	return String(raw ?? '')
		.replace(/[\r\n\0\t]/g, ' ')
		.trim()
		.slice(0, 48);
}

export function sanitizeProfileDescription(raw: unknown): string {
	return String(raw ?? '')
		.replace(/[\r\n\0\t]/g, ' ')
		.trim()
		.slice(0, 120);
}

export function sanitizeProfilePreset(
	workflow: KomorebiWorkflow,
	rawPreset: unknown,
): KomorebiProfilePresetPayload {
	const base = (rawPreset && typeof rawPreset === 'object' ? JSON.parse(JSON.stringify(rawPreset)) : {}) as Record<string, any>;
	if (workflow === 'video-compress') {
		const merged: KomorebiVideoPreset = {
			...defaultKomorebiVideoPreset,
			...base,
			// Never persist per-file pixel geometry into reusable profiles
			cropRect: undefined,
			privacyBoxes: undefined,
		};
		return validateAndFixKomorebiVideoPreset(merged).preset;
	}
	if (workflow === 'audio-convert') {
		return validateAndFixKomorebiAudioPreset({ ...defaultKomorebiAudioPreset, ...base } as KomorebiAudioPreset).preset;
	}
	if (workflow === 'remux') {
		return validateAndFixKomorebiRemuxPreset({ ...defaultKomorebiRemuxPreset, ...base } as KomorebiRemuxPreset).preset;
	}
	const validNcmFormats = new Set(komorebiNcmFormats.map((f) => f.value));
	const rawTarget = typeof base.targetFormat === 'string' ? base.targetFormat : 'auto';
	return {
		outputDir: typeof base.outputDir === 'string' ? base.outputDir : '',
		outputNameTemplate: typeof base.outputNameTemplate === 'string' ? base.outputNameTemplate : '',
		recursive: typeof base.recursive === 'boolean' ? base.recursive : true,
		deleteSource: typeof base.deleteSource === 'boolean' ? base.deleteSource : false,
		targetFormat: (validNcmFormats.has(rawTarget as any) ? rawTarget : 'auto') as NcmTaskParams['targetFormat'],
		qualityMode: (['copy', 'standard', 'small'] as const).includes(base.qualityMode) ? base.qualityMode : 'copy',
	};
}

export function createCustomProfile(
	workflow: KomorebiWorkflow,
	name: string,
	preset: KomorebiProfilePresetPayload,
	description?: string,
): KomorebiCustomProfile {
	const now = Date.now();
	const safeName = sanitizeProfileName(name) || `Scheme ${new Date(now).toLocaleTimeString()}`;
	const safeDesc = sanitizeProfileDescription(description);
	return {
		id: generateProfileId(),
		name: safeName,
		description: safeDesc || undefined,
		workflow,
		preset: sanitizeProfilePreset(workflow, preset),
		createdAt: now,
		updatedAt: now,
	};
}

export function updateCustomProfile(
	existing: KomorebiCustomProfile,
	patch: { name?: string; description?: string; preset?: KomorebiProfilePresetPayload },
): KomorebiCustomProfile {
	const nextName = patch.name !== undefined ? sanitizeProfileName(patch.name) || existing.name : existing.name;
	const nextDesc = patch.description !== undefined ? sanitizeProfileDescription(patch.description) || undefined : existing.description;
	const nextPreset = patch.preset !== undefined
		? sanitizeProfilePreset(existing.workflow, patch.preset)
		: existing.preset;
	return {
		...existing,
		name: nextName,
		description: nextDesc,
		preset: nextPreset,
		updatedAt: Date.now(),
	};
}

export function serializeProfilesBundle(profiles: KomorebiCustomProfile[]): string {
	const bundle: KomorebiProfileExportBundle = {
		schema: 'komorebi-profiles',
		version: 1,
		exportedAt: Date.now(),
		profiles,
	};
	return JSON.stringify(bundle, null, 2);
}

export function parseAndValidateImportedProfiles(
	rawJson: string,
	existingProfiles: KomorebiCustomProfile[] = [],
): { imported: KomorebiCustomProfile[]; skipped: number; error?: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		return { imported: [], skipped: 0, error: 'INVALID_JSON' };
	}

	let candidates: unknown[] = [];
	if (Array.isArray(parsed)) {
		candidates = parsed;
	} else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as any).profiles)) {
		candidates = (parsed as any).profiles;
	} else if (parsed && typeof parsed === 'object' && typeof (parsed as any).workflow === 'string' && (parsed as any).preset) {
		candidates = [parsed];
	} else {
		return { imported: [], skipped: 0, error: 'UNSUPPORTED_SCHEMA' };
	}

	const existingIds = new Set(existingProfiles.map((p) => p.id));
	const remainingCapacity = Math.max(0, MAX_CUSTOM_PROFILES - existingProfiles.length);
	const imported: KomorebiCustomProfile[] = [];
	let skipped = 0;

	for (const item of candidates) {
		if (imported.length >= remainingCapacity) {
			skipped += 1;
			continue;
		}
		if (!item || typeof item !== 'object') {
			skipped += 1;
			continue;
		}
		const obj = item as Record<string, unknown>;
		const workflow = obj.workflow as KomorebiWorkflow;
		if (!VALID_WORKFLOWS.includes(workflow) || !obj.preset || typeof obj.preset !== 'object') {
			skipped += 1;
			continue;
		}
		const name = sanitizeProfileName(obj.name);
		if (!name) {
			skipped += 1;
			continue;
		}
		const profile = createCustomProfile(
			workflow,
			name,
			obj.preset as KomorebiProfilePresetPayload,
			typeof obj.description === 'string' ? obj.description : undefined,
		);
		while (existingIds.has(profile.id)) {
			profile.id = generateProfileId();
		}
		existingIds.add(profile.id);
		imported.push(profile);
	}

	return { imported, skipped };
}

export function buildProfileSummary(profile: KomorebiCustomProfile): string {
	if (profile.workflow === 'video-compress') {
		const p = profile.preset as KomorebiVideoPreset;
		const parts = [
			(p.codec || 'hevc').toUpperCase(),
			(p.container || 'mp4').toUpperCase(),
		];
		if (p.rateControlMode === 'crf' && p.customCrf !== undefined) {
			parts.push(`CRF ${p.customCrf}`);
		} else if (p.rateControlMode === 'vbr' && p.targetVideoBitrateKbps) {
			parts.push(`${p.targetVideoBitrateKbps}k`);
		} else {
			parts.push(`Q${p.quality || 2}`);
		}
		if (p.pixelFormat && p.pixelFormat !== 'auto') {
			parts.push(p.pixelFormat);
		}
		if (p.resolution === 'custom' && p.customWidth && p.customHeight) {
			parts.push(`${p.customWidth}x${p.customHeight}`);
		} else if (p.resolution && p.resolution !== 'source') {
			parts.push(p.resolution);
		}
		return parts.join(' · ');
	}
	if (profile.workflow === 'audio-convert') {
		const p = profile.preset as KomorebiAudioPreset;
		const parts = [(p.format || 'mp3').toUpperCase()];
		if (p.customBitrateKbps) {
			parts.push(`${p.customBitrateKbps}k`);
		} else {
			parts.push(`Q${p.quality || 2}`);
		}
		if (p.loudnorm) {
			parts.push('Loudnorm');
		}
		return parts.join(' · ');
	}
	if (profile.workflow === 'remux') {
		const p = profile.preset as KomorebiRemuxPreset;
		return `${(p.container || 'mp4').toUpperCase()}${p.resolution && p.resolution !== 'source' ? ` · ${p.resolution}` : ''}`;
	}
	const p = profile.preset as KomorebiNcmProfilePreset;
	return `${(p.targetFormat || 'auto').toUpperCase()} · ${p.qualityMode || 'copy'}`;
}
