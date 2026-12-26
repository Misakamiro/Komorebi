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
	if (request.startsWith('@backend/')) {
		return path.join(rootDir, 'src', 'backend', `${request.slice('@backend/'.length)}.ts`);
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

const presets = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const ffmpegInvoke = require(path.join(rootDir, 'src', 'backend', 'FFmpegInvoke.ts'));

const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
assert.ok(fs.existsSync(ffmpegPath), `Expected bundled ffmpeg.exe at ${ffmpegPath}`);

const allHardwareEncoders = presets.komorebiHardwareEncoderCandidates;

const hasSeq = (args, seq) => {
	for (let i = 0; i <= args.length - seq.length; i++) {
		if (seq.every((val, j) => args[i + j] === val)) {
			return true;
		}
	}
	return false;
};

// 1. AMF must use -rc qvbr -qvbr_quality_level and never -qp_b
for (const codec of ['h264', 'hevc', 'av1']) {
	const params = presets.buildKomorebiVideoParams(['C:/input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		codec,
		container: codec === 'av1' ? 'mkv' : 'mp4',
		quality: 2,
		hardwareEncoder: 'amd',
		encodeSpeed: 'low',
	});
	const args = presets.buildKomorebiFFmpegArgs(params, 'C:/out.mp4', allHardwareEncoders, false, { hasVideo: true, hasAudio: true, videoPixelFormat: 'yuv420p' });
	assert.ok(hasSeq(args, ['-c:v', `${codec}_amf`]), `${codec} AMD should select ${codec}_amf`);
	assert.ok(hasSeq(args, ['-rc', 'qvbr']), `${codec}_amf should use -rc qvbr`);
	assert.ok(args.includes('-qvbr_quality_level'), `${codec}_amf should pass -qvbr_quality_level`);
	assert.ok(!args.includes('-qp_b'), `${codec}_amf must never pass -qp_b`);
	assert.ok(hasSeq(args, ['-quality', 'speed']), `${codec}_amf low-load mode should use speed (not quality)`);
}

// 2. QSV: only h264_qsv gets -look_ahead 1 (never hevc_qsv / av1_qsv)
for (const codec of ['h264', 'hevc', 'av1']) {
	const params = presets.buildKomorebiVideoParams(['C:/input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		codec,
		container: codec === 'av1' ? 'mkv' : 'mp4',
		quality: 2,
		hardwareEncoder: 'intel',
		encodeSpeed: 'balanced',
	});
	const args = presets.buildKomorebiFFmpegArgs(params, 'C:/out.mp4', allHardwareEncoders, false, { hasVideo: true, hasAudio: true, videoPixelFormat: 'yuv420p' });
	assert.ok(hasSeq(args, ['-c:v', `${codec}_qsv`]), `${codec} Intel should select ${codec}_qsv`);
	if (codec === 'h264') {
		assert.ok(hasSeq(args, ['-look_ahead', '1']), 'h264_qsv balanced should enable -look_ahead 1');
	} else {
		assert.ok(!args.includes('-look_ahead'), `${codec}_qsv must not pass -look_ahead`);
	}
}

// 3. NVENC zero-copy & 10-bit H.264 protection + fallback options
{
	const params8 = presets.buildKomorebiVideoParams(['C:/input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		codec: 'hevc',
		container: 'mp4',
		quality: 2,
		hardwareEncoder: 'nvidia',
		resolution: 'source',
		aspectRatio: 'source',
		frameRate: 'auto',
	});
	const zeroCopyArgs = presets.buildKomorebiFFmpegArgs(params8, 'C:/out.mp4', allHardwareEncoders, false, {
		hasVideo: true,
		hasAudio: true,
		videoPixelFormat: 'yuv420p',
		videoFps: 30,
	});
	assert.ok(hasSeq(zeroCopyArgs, ['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda']), 'NVENC without CPU filters should use CUDA zero-copy');
	assert.ok(hasSeq(zeroCopyArgs, ['-b:v', '0']), 'NVENC should include -b:v 0 for VBR CQ');

	const hwDecodeFallbackArgs = presets.buildKomorebiFFmpegArgs(params8, 'C:/out.mp4', allHardwareEncoders, false, {
		hasVideo: true,
		hasAudio: true,
		videoPixelFormat: 'yuv420p',
		videoFps: 30,
	}, undefined, { disableHwDecode: true });
	assert.ok(!hwDecodeFallbackArgs.includes('-hwaccel_output_format'), 'disableHwDecode should drop -hwaccel_output_format while keeping GPU encoder');
	assert.ok(hasSeq(hwDecodeFallbackArgs, ['-c:v', 'hevc_nvenc']), 'disableHwDecode should still keep GPU encoder');

	// 10-bit source -> h264_nvenc must NOT use zero-copy cuda and must pass -pix_fmt yuv420p
	const params10ToH264 = presets.buildKomorebiVideoParams(['C:/anime10bit.mkv'], {
		...presets.defaultKomorebiVideoPreset,
		codec: 'h264',
		container: 'mp4',
		quality: 2,
		hardwareEncoder: 'nvidia',
		resolution: 'source',
		aspectRatio: 'source',
		frameRate: 'auto',
	});
	const args10 = presets.buildKomorebiFFmpegArgs(params10ToH264, 'C:/out.mp4', allHardwareEncoders, false, {
		hasVideo: true,
		hasAudio: true,
		videoPixelFormat: 'yuv420p10le',
		videoFps: 24,
	});
	assert.ok(!args10.includes('-hwaccel_output_format'), '10-bit -> h264_nvenc should avoid raw 10-bit zero-copy');
	assert.ok(hasSeq(args10, ['-pix_fmt', 'yuv420p']), '10-bit -> h264_nvenc should force 8-bit yuv420p');

	// Excluded encoder list moves auto from nvenc -> qsv -> amf -> cpu
	const autoParams = presets.buildKomorebiVideoParams(['C:/input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		codec: 'hevc',
		hardwareEncoder: 'auto',
	});
	const step2 = presets.buildKomorebiFFmpegArgs(autoParams, 'C:/out.mp4', allHardwareEncoders, false, { hasVideo: true, hasAudio: true }, undefined, { excludeEncoders: ['hevc_nvenc'] });
	assert.ok(hasSeq(step2, ['-c:v', 'hevc_qsv']), 'Excluding hevc_nvenc in auto mode should try hevc_qsv next');
	const step3 = presets.buildKomorebiFFmpegArgs(autoParams, 'C:/out.mp4', allHardwareEncoders, false, { hasVideo: true, hasAudio: true }, undefined, { excludeEncoders: ['hevc_nvenc', 'hevc_qsv'] });
	assert.ok(hasSeq(step3, ['-c:v', 'hevc_amf']), 'Excluding nvenc+qsv should try hevc_amf next');
	const step4 = presets.buildKomorebiFFmpegArgs(autoParams, 'C:/out.mp4', allHardwareEncoders, false, { hasVideo: true, hasAudio: true }, undefined, { excludeEncoders: ['hevc_nvenc', 'hevc_qsv', 'hevc_amf'] });
	assert.ok(hasSeq(step4, ['-c:v', 'libx265']), 'Excluding all hardware encoders should fall back to libx265');
}

// 4. Error classifier checks (FFmpeg 8.x messages with double spaces, 10-bit, codec not supported)
assert.equal(ffmpegInvoke.isKomorebiAmfInitializationMessage('Failed to create  hardware device context (AMF)'), true);
assert.equal(ffmpegInvoke.isKomorebiAmfInitializationMessage('CreateComponent(AMFVideoEncoder_HEVC) failed'), true);
assert.equal(ffmpegInvoke.isKomorebiNvencInitializationMessage('No capable devices found'), true);
assert.equal(ffmpegInvoke.isKomorebiNvencInitializationMessage('Cannot load nvcuda.dll'), true);
assert.equal(ffmpegInvoke.isKomorebiNvencInitializationMessage('[h264_nvenc] 10 bit encode not supported'), true);
assert.equal(ffmpegInvoke.isKomorebiNvencInitializationMessage('[av1_nvenc] Codec not supported'), true);
assert.equal(
	ffmpegInvoke.isKomorebiHwDecodeFailureMessage(
		['Impossible to convert between the formats supported by the filter'],
		['-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', '-c:v', 'hevc_nvenc'],
	),
	true,
);

// 5. Remux params & fallback params must enable komorebiCpuFallback
{
	const remuxParams = presets.buildKomorebiRemuxParams(['C:/in.mkv'], presets.defaultKomorebiRemuxPreset);
	assert.equal(remuxParams.extra.komorebiCpuFallback, true, 'Remux params should enable komorebiCpuFallback');
	const fallbackParams = presets.buildKomorebiRemuxFallbackParams(remuxParams);
	assert.equal(fallbackParams.extra.komorebiCpuFallback, true, 'Remux fallback params should enable komorebiCpuFallback');
}

// 6. Real machine GPU probe + real transcode smoke test with bundled tools/ffmpeg.exe
const probed = [];
for (const enc of allHardwareEncoders) {
	const res = spawnSync(ffmpegPath, [
		'-hide_banner', '-loglevel', 'error',
		'-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.04',
		'-frames:v', '1', '-pix_fmt', 'nv12',
		'-c:v', enc, '-f', 'null', '-',
	], { encoding: 'utf8', timeout: 5000 });
	if (res.status === 0) {
		probed.push(enc);
	}
}
console.log('Probed local hardware encoders:', probed);

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-gpu-test-'));
try {
	const src8 = path.join(tmpDir, 'src8.mp4');
	const src10 = path.join(tmpDir, 'src10.mkv');
	// Generate 2s 720p 8-bit H.264 clip + 1s 720p 10-bit HEVC clip
	let gen = spawnSync(ffmpegPath, [
		'-y', '-hide_banner', '-loglevel', 'error',
		'-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=2',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
		'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src8,
	], { encoding: 'utf8', timeout: 15000 });
	assert.equal(gen.status, 0, `Failed to generate src8: ${gen.stderr}`);

	gen = spawnSync(ffmpegPath, [
		'-y', '-hide_banner', '-loglevel', 'error',
		'-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=1',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
		'-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-c:a', 'aac', src10,
	], { encoding: 'utf8', timeout: 20000 });
	assert.equal(gen.status, 0, `Failed to generate src10: ${gen.stderr}`);

	if (probed.includes('hevc_nvenc')) {
		const outHevc = path.join(tmpDir, 'out_hevc_nvenc.mp4');
		const p = presets.buildKomorebiVideoParams([src8], {
			...presets.defaultKomorebiVideoPreset,
			codec: 'hevc',
			container: 'mp4',
			quality: 2,
			hardwareEncoder: 'auto',
			outputDir: tmpDir,
			outputNameTemplate: 'out_hevc_nvenc',
		});
		const args = presets.buildKomorebiFFmpegArgs(p, outHevc, probed, false, {
			hasVideo: true, hasAudio: true, videoPixelFormat: 'yuv420p', videoFps: 30,
		});
		const run = spawnSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8', timeout: 20000 });
		assert.equal(run.status, 0, `hevc_nvenc zero-copy transcode failed: ${run.stderr}\nArgs: ${args.join(' ')}`);
		assert.ok(fs.existsSync(outHevc) && fs.statSync(outHevc).size > 1000, 'hevc_nvenc output should be non-empty');
		console.log('PASS real hevc_nvenc zero-copy transcode:', fs.statSync(outHevc).size, 'bytes');
	}

	if (probed.includes('h264_nvenc')) {
		const out10ToH264 = path.join(tmpDir, 'out_10bit_to_h264_nvenc.mp4');
		const p = presets.buildKomorebiVideoParams([src10], {
			...presets.defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			quality: 2,
			hardwareEncoder: 'auto',
			outputDir: tmpDir,
			outputNameTemplate: 'out_10bit_to_h264_nvenc',
		});
		const args = presets.buildKomorebiFFmpegArgs(p, out10ToH264, probed, false, {
			hasVideo: true, hasAudio: true, videoPixelFormat: 'yuv420p10le', videoFps: 24,
		});
		const run = spawnSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8', timeout: 20000 });
		assert.equal(run.status, 0, `10-bit -> h264_nvenc failed: ${run.stderr}\nArgs: ${args.join(' ')}`);
		assert.ok(fs.existsSync(out10ToH264) && fs.statSync(out10ToH264).size > 1000, '10-bit -> h264_nvenc output should be non-empty');
		console.log('PASS real 10-bit source -> h264_nvenc transcode:', fs.statSync(out10ToH264).size, 'bytes');
	}
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('Komorebi GPU pipeline checks passed');
