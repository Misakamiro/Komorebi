import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = Module.createRequire(import.meta.url);
const ts = require(path.join(rootDir, 'node_modules', 'typescript'));

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveKomorebiAlias(request, parent, isMain, options) {
	if (request.startsWith('@common/')) {
		return path.join(rootDir, 'src', 'common', `${request.slice('@common/'.length)}.ts`);
	}
	return originalResolveFilename.call(this, request, parent, isMain, options);
};

require.extensions['.ts'] = (module, filename) => {
	const source = fs.readFileSync(filename, 'utf8');
	const output = ts.transpileModule(source, {
		compilerOptions: {
			esModuleInterop: true,
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2020,
		},
		fileName: filename,
	}).outputText;
	module._compile(output, filename);
};

const {
	buildKomorebiFFmpegArgs,
	buildKomorebiVideoParams,
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	defaultKomorebiVideoPreset,
} = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const {
	sanitizeExtraFfmpegArgs,
	validateAndFixKomorebiAudioPreset,
	validateAndFixKomorebiRemuxPreset,
	validateAndFixKomorebiVideoPreset,
} = require(path.join(rootDir, 'src', 'common', 'komorebiValidator.ts'));

// 1. Container <-> video & audio codec conflicts
{
	const res = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		container: 'webm',
		codec: 'h264',
		audioCodec: 'aac',
		subtitleMode: 'copy',
	});
	assert.equal(res.preset.codec, 'av1');
	assert.equal(res.preset.audioCodec, 'opus');
	assert.equal(res.preset.subtitleMode, 'none');
	assert.ok(res.corrections.some((c) => c.code === 'CONTAINER_VIDEO_CODEC'));
	assert.ok(res.corrections.some((c) => c.code === 'CONTAINER_AUDIO_CODEC'));
	assert.ok(res.corrections.some((c) => c.code === 'SUBTITLE_CONTAINER_UNSUPPORTED'));

	const flvRes = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		container: 'flv',
		codec: 'hevc',
		audioCodec: 'opus',
	});
	assert.equal(flvRes.preset.codec, 'h264');
	assert.equal(flvRes.preset.audioCodec, 'aac');
	console.log('PASS container <-> video/audio/subtitle conflict auto-correction');
}

// 2. 10-bit H.264 HW fallback, audio copy + filter conflict, Opus sample rate, odd custom dims, H264 HW > 4096
{
	const res = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		container: 'mp4',
		codec: 'h264',
		hardwareEncoder: 'nvidia',
		pixelFormat: '10bit',
		rateControlMode: 'crf',
		customCrf: 99,
		resolution: 'custom',
		customWidth: 4099,
		customHeight: 2161,
		audioCodec: 'copy',
		audioLoudnorm: true,
		trimStart: '00:01:00',
		trimEnd: '00:00:30',
	}, { resolvedEncoder: 'h264_nvenc', sourceDurationSec: 120 });

	assert.equal(res.preset.pixelFormat, '8bit', 'h264_nvenc 10-bit must auto-fallback to 8-bit');
	assert.equal(res.preset.customCrf, 51, 'CRF 99 must clamp to 51');
	assert.equal(res.preset.customWidth, 4100, 'Odd customWidth must align even');
	assert.equal(res.preset.customHeight, 2162, 'Odd customHeight must align even');
	assert.equal(res.preset.hardwareEncoder, 'cpu', 'H.264 HW > 4096px must auto-switch to CPU');
	assert.equal(res.preset.audioCodec, 'aac', 'Audio copy with loudnorm must auto-switch to re-encode');
	assert.equal(res.preset.trimEnd, '', 'trimEnd <= trimStart must be auto-cleared');

	const opusRes = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		container: 'mkv',
		audioCodec: 'opus',
		audioSampleRate: 44100,
	});
	assert.equal(opusRes.preset.audioSampleRate, 48000, 'Opus 44100 Hz must align to 48000 Hz');
	console.log('PASS 10-bit HW, copy+filter, Opus 48kHz, custom dims & trim auto-correction');
}

// 3. Audio preset bounds (WMA, MP3, Opus, volumeDb) & Remux subtitle guard
{
	const wmaRes = validateAndFixKomorebiAudioPreset({
		...defaultKomorebiAudioPreset,
		format: 'wma',
		sampleRate: 96000,
		channels: 6,
		volumeDb: 90,
	});
	assert.equal(wmaRes.preset.sampleRate, 48000);
	assert.equal(wmaRes.preset.channels, 2);
	assert.equal(wmaRes.preset.volumeDb, 30);

	const mp3Res = validateAndFixKomorebiAudioPreset({
		...defaultKomorebiAudioPreset,
		format: 'mp3',
		customBitrateKbps: 999,
		channels: 6,
	});
	assert.equal(mp3Res.preset.customBitrateKbps, 320);
	assert.equal(mp3Res.preset.channels, 2);

	const remuxRes = validateAndFixKomorebiRemuxPreset({
		...defaultKomorebiRemuxPreset,
		container: 'avi',
		subtitleMode: 'copy',
	});
	assert.equal(remuxRes.preset.subtitleMode, 'none');
	console.log('PASS audio encoder caps & remux subtitle auto-correction');
}

// 4. Extra FFmpeg args security sanitizer
{
	const sanitized = sanitizeExtraFfmpegArgs('-i evil.mp4 -y -color_primaries bt709 -f null "unclosed');
	assert.deepEqual(sanitized.tokens, ['-color_primaries', 'bt709']);
	assert.ok(sanitized.blockedTokens.includes('-i'));
	assert.ok(sanitized.blockedTokens.includes('evil.mp4'));
	assert.ok(sanitized.blockedTokens.includes('-y'));
	assert.ok(sanitized.blockedTokens.includes('-f'));
	assert.ok(sanitized.blockedTokens.includes('unclosed'));
	assert.equal(sanitized.hadUnclosedQuote, true);

	const barePath = sanitizeExtraFfmpegArgs('C:\\Windows\\system32\\evil.exe -color_trc bt709');
	assert.deepEqual(barePath.tokens, ['-color_trc', 'bt709']);
	console.log('PASS extra FFmpeg args safety sanitizer');
}

// 5. End-to-end proof: deliberately misconfigured user preset runs cleanly on real FFmpeg after auto-correction
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-autocorrect-'));
	try {
		const fixture = path.join(tempDir, 'input.mp4');
		const outFile = path.join(tempDir, 'fixed_output.webm');
		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=400x300:d=0.6:r=15',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=0.6',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Fixture failed: ${gen.stderr}`);

		// Deliberately broken combination: WebM + H.264 + AAC copy + loudnorm + 44100Hz + odd custom dims + subtitle copy + dangerous extra args
		const brokenPreset = {
			...defaultKomorebiVideoPreset,
			container: 'webm',
			codec: 'h264',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			resolution: 'custom',
			customWidth: 321,
			customHeight: 241,
			audioCodec: 'copy',
			audioLoudnorm: true,
			audioSampleRate: 44100,
			subtitleMode: 'copy',
			trimStart: '0.5',
			trimEnd: '0.1',
			extraFfmpegArgs: '-i hacked.mp4 -y -color_primaries bt709',
		};
		const params = buildKomorebiVideoParams([fixture], brokenPreset);
		const args = buildKomorebiFFmpegArgs(params, outFile, [], true, { hasVideo: true, hasAudio: true, videoWidth: 400, videoHeight: 300, videoFps: 15 });
		const enc = spawnSync(ffmpegPath, args, { encoding: 'utf8', windowsHide: true });
		assert.equal(enc.status, 0, `Auto-corrected broken preset must encode cleanly: ${enc.stderr}`);
		assert.ok(fs.existsSync(outFile) && fs.statSync(outFile).size > 0, 'Output WebM must be non-empty');
		console.log('PASS end-to-end real FFmpeg encode of deliberately broken preset after auto-correction');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL AUTO-CORRECTION TESTS PASSED');
process.exit(0);
