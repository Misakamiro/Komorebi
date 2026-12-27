import type { KomorebiVideoPreset } from './komorebiPresets';

export type KomorebiFailureActionKind =
	| 'retry-cpu'
	| 'retry-safe-8bit'
	| 'retry-tolerant-timestamps'
	| 'convert-subtitle-utf8'
	| 'change-output-dir'
	| 'retry-mkv-container'
	| 'none';

export interface KomorebiFailureDiagnosis {
	code: string;
	titleKey: string;
	causeKey: string;
	suggestionKey: string;
	actionKind: KomorebiFailureActionKind;
	actionLabelKey?: string;
	videoPatch?: Partial<KomorebiVideoPreset>;
	matchedLine?: string;
}

const findMatchingLine = (text: string, regex: RegExp): string | undefined => {
	const lines = text.split(/\r?\n/);
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i].trim();
		if (line && regex.test(line)) {
			return line.slice(0, 180);
		}
	}
	return undefined;
};

/**
 * Post-Failure Self-Healing Doctor:
 * Inspects FFmpeg stderr logs of a failed task and produces plain-language diagnosis
 * plus an executable 1-click auto-fix & retry action wherever safe.
 */
export function diagnoseKomorebiFailure(
	cmdLog: string,
	activePreset?: Partial<KomorebiVideoPreset>,
): KomorebiFailureDiagnosis | null {
	const text = String(cmdLog || '');
	if (!text.trim()) {
		return null;
	}
	// Focus on the tail where FFmpeg emits fatal diagnostics
	const tail = text.slice(-12000);

	// 1. Out of disk space
	if (/No space left on device|Not enough space/i.test(tail)) {
		return {
			code: 'DISK_FULL',
			titleKey: 'diskFullTitle',
			causeKey: 'diskFullCause',
			suggestionKey: 'diskFullSuggestion',
			actionKind: 'change-output-dir',
			actionLabelKey: 'chooseAnotherDir',
			matchedLine: findMatchingLine(tail, /No space left on device|Not enough space/i),
		};
	}

	// 2. Output file locked / permission denied
	if (/Permission denied|Access is denied|Operation not permitted|EBUSY/i.test(tail)) {
		return {
			code: 'PERMISSION_DENIED',
			titleKey: 'permissionDeniedTitle',
			causeKey: 'permissionDeniedCause',
			suggestionKey: 'permissionDeniedSuggestion',
			actionKind: 'change-output-dir',
			actionLabelKey: 'chooseAnotherDir',
			matchedLine: findMatchingLine(tail, /Permission denied|Access is denied|Operation not permitted|EBUSY/i),
		};
	}

	// 3. External subtitle encoding / libass / filter parse error
	if (
		/\[Parsed_subtitles|Unable to open .*?\.(?:srt|ass|ssa|vtt|sub)|Invalid UTF-8|character encoding|iconv|libass.*error|Error initializing filter 'subtitles'/i.test(tail)
		&& activePreset?.burnSubtitleMode === 'external'
		&& activePreset?.externalSubtitlePath
	) {
		return {
			code: 'SUBTITLE_ENCODING',
			titleKey: 'subtitleEncodingTitle',
			causeKey: 'subtitleEncodingCause',
			suggestionKey: 'subtitleEncodingSuggestion',
			actionKind: 'convert-subtitle-utf8',
			actionLabelKey: 'fixSubtitleUtf8AndRetry',
			matchedLine: findMatchingLine(tail, /subtitles|UTF-8|iconv|libass/i),
		};
	}

	// 4. Hardware encoder / device / dimension / 10-bit limit failure
	if (/nvenc|qsv|amf|cuda|d3d11|OpenEncodeSessionEx failed|MFX|AMFQueryVersion|exceeds 4096|not supported by hardware/i.test(tail)
		&& /error|failed|incompatible|unsupported|invalid/i.test(tail)) {
		return {
			code: 'HARDWARE_ENCODER_FAILED',
			titleKey: 'hwFailedTitle',
			causeKey: 'hwFailedCause',
			suggestionKey: 'hwFailedSuggestion',
			actionKind: 'retry-cpu',
			actionLabelKey: 'switchCpuAndRetry',
			videoPatch: { hardwareEncoder: 'cpu' },
			matchedLine: findMatchingLine(tail, /nvenc|qsv|amf|cuda|d3d11|OpenEncodeSessionEx|MFX|AMFQueryVersion|4096/i),
		};
	}

	// 5. Odd dimensions or incompatible pixel format
	if (/height not divisible by 2|width not divisible by 2|Incompatible pixel format|Unsupported pixel format/i.test(tail)) {
		return {
			code: 'PIXEL_OR_DIM_INCOMPATIBLE',
			titleKey: 'pixelDimTitle',
			causeKey: 'pixelDimCause',
			suggestionKey: 'pixelDimSuggestion',
			actionKind: 'retry-safe-8bit',
			actionLabelKey: 'fixSafe8bitAndRetry',
			videoPatch: { pixelFormat: '8bit', hardwareEncoder: 'cpu' },
			matchedLine: findMatchingLine(tail, /not divisible by 2|pixel format/i),
		};
	}

	// 6. Container / codec incompatibility
	if (/Could not find tag for codec|codec not currently supported in container|Only VP8 or VP9|Track \d+ codec .* not supported/i.test(tail)) {
		return {
			code: 'CONTAINER_CODEC_MISMATCH',
			titleKey: 'containerMismatchTitle',
			causeKey: 'containerMismatchCause',
			suggestionKey: 'containerMismatchSuggestion',
			actionKind: 'retry-mkv-container',
			actionLabelKey: 'switchMkvAndRetry',
			videoPatch: { container: 'mkv' },
			matchedLine: findMatchingLine(tail, /Could not find tag|not currently supported|Only VP8/i),
		};
	}

	// 7. Corrupt timestamps / broken moov / non-monotonous DTS
	if (/Non-monotonous DTS|Application provided invalid, non monotonically increasing dts|moov atom not found|Invalid data found when processing input/i.test(tail)) {
		return {
			code: 'CORRUPT_TIMESTAMPS',
			titleKey: 'corruptTimestampsTitle',
			causeKey: 'corruptTimestampsCause',
			suggestionKey: 'corruptTimestampsSuggestion',
			actionKind: 'retry-tolerant-timestamps',
			actionLabelKey: 'enableTolerantAndRetry',
			videoPatch: {
				extraFfmpegArgs: `${(activePreset?.extraFfmpegArgs || '').trim()} -err_detect ignore_err -max_muxing_queue_size 4096`.trim(),
			},
			matchedLine: findMatchingLine(tail, /Non-monotonous|moov atom|Invalid data found/i),
		};
	}

	// 8. Missing input file / path error
	if (/No such file or directory/i.test(tail)) {
		return {
			code: 'INPUT_MISSING',
			titleKey: 'inputMissingTitle',
			causeKey: 'inputMissingCause',
			suggestionKey: 'inputMissingSuggestion',
			actionKind: 'none',
			matchedLine: findMatchingLine(tail, /No such file or directory/i),
		};
	}

	// 9. Generic fallback with last error line extracted
	const lastErrorLine = findMatchingLine(tail, /\b(error|failed|invalid|unable to)\b/i);
	if (lastErrorLine) {
		return {
			code: 'GENERIC_ERROR',
			titleKey: 'genericErrorTitle',
			causeKey: 'genericErrorCause',
			suggestionKey: 'genericErrorSuggestion',
			actionKind: 'retry-cpu',
			actionLabelKey: 'switchCpuAndRetry',
			videoPatch: { hardwareEncoder: 'cpu' },
			matchedLine: lastErrorLine,
		};
	}

	return null;
}
