import type { KomorebiVideoCodec, KomorebiVideoContainer, KomorebiVideoPreset } from './komorebiPresets';
import { formatTrimSeconds, sanitizeExtraFfmpegArgs } from './komorebiValidator';
import { parseTimeString } from './utils';

export interface KomorebiCliImportResult {
	patch: Partial<KomorebiVideoPreset>;
	recognizedFields: string[];
	extraArgs: string;
	blockedTokens: string[];
}

const tokenizeShellLine = (raw: string): string[] => {
	const tokens: string[] = [];
	let current = '';
	let quote: '"' | "'" | null = null;
	const text = String(raw || '').replace(/\\\r?\n/g, ' ').trim();
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === '\\' && quote === '"' && i + 1 < text.length) {
				current += text[++i];
			} else if (ch === quote) {
				quote = null;
			} else {
				current += ch;
			}
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (/\s/.test(ch)) {
			if (current) {
				tokens.push(current);
				current = '';
			}
		} else {
			current += ch;
		}
	}
	if (current) tokens.push(current);
	return tokens;
};

const parseBitrateToKbps = (val: string): number | undefined => {
	const m = String(val || '').trim().match(/^(\d+(?:\.\d+)?)\s*([kKmM])?$/);
	if (!m) return undefined;
	const n = Number(m[1]);
	if (!Number.isFinite(n) || n <= 0) return undefined;
	const unit = (m[2] || '').toLowerCase();
	if (unit === 'm') return Math.round(n * 1000);
	if (unit === 'k') return Math.round(n);
	return n > 10000 ? Math.round(n / 1000) : Math.round(n);
};

const CONTAINER_EXT_MAP: Record<string, KomorebiVideoContainer> = {
	mp4: 'mp4',
	mkv: 'mkv',
	webm: 'webm',
	mov: 'mov',
	m4v: 'm4v',
	flv: 'flv',
	ts: 'ts',
	avi: 'avi',
	gif: 'gif',
	amv: 'amv',
};

/**
 * Reverse-parse an external FFmpeg CLI command string into Komorebi UI preset fields,
 * sanitizing any unrecognized trailing flags into extraFfmpegArgs.
 */
export function parseFfmpegCliToPreset(rawCommand: string): KomorebiCliImportResult {
	const tokens = tokenizeShellLine(rawCommand);
	const patch: Partial<KomorebiVideoPreset> = {};
	const recognized = new Set<string>();
	const leftover: string[] = [];

	let i = 0;
	if (tokens[0] && /(?:^|[\\/])ffmpeg(?:\.exe)?$/i.test(tokens[0])) {
		i = 1;
	}

	const mark = (field: string) => recognized.add(field);
	let parsedDurationArg = '';

	for (; i < tokens.length; i++) {
		const tok = tokens[i];
		const next = tokens[i + 1];

		if (tok === '-y' || tok === '-n' || tok === '-hide_banner' || tok === '-nostdin') {
			continue;
		}
		if (tok === '-i' && next) {
			i++;
			continue;
		}
		if ((tok === '-c:v' || tok === '-vcodec') && next) {
			const v = next.toLowerCase();
			if (v.includes('265') || v.includes('hevc')) {
				patch.codec = 'hevc' as KomorebiVideoCodec;
			} else if (v.includes('av1') || v.includes('svtav1')) {
				patch.codec = 'av1';
			} else if (v.includes('vp9')) {
				patch.codec = 'vp9';
			} else if (v.includes('mpeg4')) {
				patch.codec = 'mpeg4';
			} else if (v.includes('264') || v.includes('avc')) {
				patch.codec = 'h264';
			}
			if (v.endsWith('_nvenc')) patch.hardwareEncoder = 'nvidia';
			else if (v.endsWith('_qsv')) patch.hardwareEncoder = 'intel';
			else if (v.endsWith('_amf')) patch.hardwareEncoder = 'amd';
			else if (v.startsWith('lib')) patch.hardwareEncoder = 'cpu';
			mark('codec');
			i++;
		} else if ((tok === '-crf' || tok === '-cq' || tok === '-global_quality') && next) {
			const crf = Number(next);
			if (Number.isFinite(crf)) {
				patch.rateControlMode = 'crf';
				patch.customCrf = Math.round(crf);
				mark('customCrf');
			}
			i++;
		} else if (tok === '-b:v' && next) {
			const kbps = parseBitrateToKbps(next);
			if (kbps && kbps > 0) {
				patch.rateControlMode = 'vbr';
				patch.targetVideoBitrateKbps = kbps;
				mark('targetVideoBitrateKbps');
			}
			i++;
		} else if (tok === '-pix_fmt' && next) {
			if (/10|p010/i.test(next)) patch.pixelFormat = '10bit';
			else patch.pixelFormat = '8bit';
			mark('pixelFormat');
			i++;
		} else if (tok === '-r' && next) {
			const fps = Number(next);
			const supported = [5, 10, 12, 15, 24, 25, 30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240];
			if (supported.includes(Math.round(fps))) {
				patch.frameRate = Math.round(fps) as KomorebiVideoPreset['frameRate'];
				mark('frameRate');
			}
			i++;
		} else if (tok === '-s' && next) {
			const m = next.match(/^(\d+)[x:](\d+)$/i);
			if (m) {
				patch.resolution = 'custom';
				patch.customWidth = Number(m[1]);
				patch.customHeight = Number(m[2]);
				mark('resolution');
			}
			i++;
		} else if (tok === '-g' && next) {
			const g = Number(next);
			if (Number.isFinite(g) && g > 0) {
				patch.keyintMode = g <= 60 ? 'short' : g >= 280 ? 'long' : 'standard';
				mark('keyintMode');
			}
			i++;
		} else if (tok === '-ss' && next) {
			patch.trimStart = next;
			mark('trimStart');
			i++;
		} else if (tok === '-to' && next) {
			patch.trimEnd = next;
			mark('trimEnd');
			i++;
		} else if (tok === '-t' && next) {
			parsedDurationArg = next;
			mark('trimEnd');
			i++;
		} else if ((tok === '-c:a' || tok === '-acodec') && next) {
			const a = next.toLowerCase();
			if (a === 'copy') patch.audioCodec = 'copy';
			else if (a.includes('opus')) patch.audioCodec = 'opus';
			else if (a.includes('mp3') || a.includes('lame')) patch.audioCodec = 'mp3';
			else if (a.includes('flac')) patch.audioCodec = 'flac';
			else if (a.includes('ac3')) patch.audioCodec = 'ac3';
			else if (a.includes('aac')) patch.audioCodec = 'aac';
			mark('audioCodec');
			i++;
		} else if (tok === '-an') {
			patch.audioSource = 'none';
			mark('audioSource');
		} else if (tok === '-b:a' && next) {
			const kbps = parseBitrateToKbps(next);
			if (kbps) {
				patch.audioBitrateKbps = kbps;
				mark('audioBitrateKbps');
			}
			i++;
		} else if (tok === '-ac' && next) {
			const ch = Number(next);
			if (ch === 1 || ch === 2 || ch === 3 || ch === 6 || ch === 8) {
				patch.audioChannels = ch as any;
				mark('audioChannels');
			}
			i++;
		} else if (tok === '-ar' && next) {
			const sr = Number(next);
			if (sr === 22050 || sr === 44100 || sr === 48000 || sr === 96000) {
				patch.audioSampleRate = sr as any;
				mark('audioSampleRate');
			}
			i++;
		} else if (tok === '-movflags' && next) {
			if (next.includes('faststart')) {
				patch.faststart = true;
				mark('faststart');
			}
			i++;
		} else if (tok === '-pass' && next) {
			patch.twoPass = true;
			mark('twoPass');
			i++;
		} else if (tok === '-sn') {
			patch.subtitleMode = 'none';
			mark('subtitleMode');
		} else if (tok === '-c:s' && next) {
			if (next === 'copy') {
				patch.subtitleMode = 'copy';
				mark('subtitleMode');
			}
			i++;
		} else if (tok === '-vf' && next) {
			const vf = next;
			if (/transpose=2,transpose=2|transpose=1,transpose=1/.test(vf)) { patch.rotate = '180'; mark('rotate'); }
			else if (/transpose=1/.test(vf)) { patch.rotate = '90'; mark('rotate'); }
			else if (/transpose=2/.test(vf)) { patch.rotate = '270'; mark('rotate'); }
			if (/\bhflip\b/.test(vf)) { patch.flip = 'hflip'; mark('flip'); }
			else if (/\bvflip\b/.test(vf)) { patch.flip = 'vflip'; mark('flip'); }
			if (/\b(?:yadif|bwdif)\b/.test(vf)) { patch.deinterlace = true; mark('deinterlace'); }
			if (/\btonemap=/.test(vf)) { patch.hdrToSdr = true; mark('hdrToSdr'); }
			if (/\bdeband\b/.test(vf)) { patch.debandMode = 'light'; mark('debandMode'); }
			if (/\bhqdn3d\b/.test(vf)) { patch.denoiseMode = 'light'; mark('denoiseMode'); }
			if (/\bcas=/.test(vf)) { patch.sharpenMode = 'light'; mark('sharpenMode'); }
			const cropMatch = vf.match(/\bcrop=(\d+):(\d+):(\d+):(\d+)/);
			if (cropMatch) {
				patch.cropRect = {
					width: Number(cropMatch[1]),
					height: Number(cropMatch[2]),
					x: Number(cropMatch[3]),
					y: Number(cropMatch[4]),
				};
				mark('cropRect');
			}
			const speedMatch = vf.match(/setpts=PTS\/(\d+(?:\.\d+)?)/i);
			const mulSpeedMatch = vf.match(/setpts=(\d+(?:\.\d+)?)\*PTS/i);
			if (speedMatch) {
				patch.playbackSpeed = Number(speedMatch[1]);
				mark('playbackSpeed');
			} else if (mulSpeedMatch && Number(mulSpeedMatch[1]) > 0) {
				patch.playbackSpeed = Math.round((1 / Number(mulSpeedMatch[1])) * 100) / 100;
				mark('playbackSpeed');
			}
			const scaleHeightMatch = vf.match(/scale=-?\d+:(\d+)/);
			if (scaleHeightMatch) {
				const h = Number(scaleHeightMatch[1]);
				const hMap: Record<number, KomorebiVideoPreset['resolution']> = {
					480: '480p', 720: '720p', 1080: '1080p', 1440: '1440p', 2160: '2160p',
				};
				if (hMap[h]) {
					patch.resolution = hMap[h];
					mark('resolution');
				}
			}
			i++;
		} else if (tok === '-af' && next) {
			const af = next;
			if (/loudnorm/.test(af)) { patch.audioLoudnorm = true; mark('audioLoudnorm'); }
			if (/afftdn/.test(af)) { patch.audioDenoise = true; mark('audioDenoise'); }
			if (/silenceremove/.test(af)) { patch.audioTrimSilence = true; mark('audioTrimSilence'); }
			const delayMatch = af.match(/adelay=(\d+)/);
			if (delayMatch) { patch.audioOffsetMs = Number(delayMatch[1]); mark('audioOffsetMs'); }
			const fadeMatch = af.match(/afade=[^\s,]*d=(\d+(?:\.\d+)?)/);
			if (fadeMatch) { patch.audioFadeSec = Number(fadeMatch[1]); mark('audioFadeSec'); }
			i++;
		} else if (i === tokens.length - 1 && !tok.startsWith('-')) {
			// Output filename -> detect container
			const extMatch = tok.toLowerCase().match(/\.([a-z0-9]+)$/);
			if (extMatch && CONTAINER_EXT_MAP[extMatch[1]]) {
				patch.container = CONTAINER_EXT_MAP[extMatch[1]];
				mark('container');
			}
		} else if (tok === '-preset' && next) {
			const p = next.toLowerCase();
			if (['ultrafast', 'superfast', 'veryfast', 'faster', 'p1', 'p2'].includes(p)) {
				patch.encodeSpeed = 'fast';
			} else {
				patch.encodeSpeed = 'balanced';
			}
			patch.proCodec = { ...(patch.proCodec || {}), nativePreset: p };
			mark('encodeSpeed');
			i++;
		} else {
			leftover.push(tok);
		}
	}

	// Resolve -t duration relative to -ss start time so trimEnd >= trimStart
	if (parsedDurationArg && !patch.trimEnd) {
		const durSec = parseTimeString(parsedDurationArg);
		const startSec = patch.trimStart ? parseTimeString(patch.trimStart) : 0;
		if (Number.isFinite(durSec) && durSec > 0) {
			const safeStart = Number.isFinite(startSec) && startSec >= 0 ? startSec : 0;
			patch.trimEnd = formatTrimSeconds(safeStart + durSec);
		} else {
			patch.trimEnd = parsedDurationArg;
		}
	}

	const requotedLeftover = leftover
		.map((t) => (/\s/.test(t) ? `"${t.replace(/"/g, '\\"')}"` : t))
		.join(' ');
	const sanitized = sanitizeExtraFfmpegArgs(requotedLeftover);
	if (sanitized.sanitizedText) {
		patch.extraFfmpegArgs = sanitized.sanitizedText;
	}
	return {
		patch,
		recognizedFields: [...recognized],
		extraArgs: sanitized.sanitizedText,
		blockedTokens: sanitized.blockedTokens,
	};
}
