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
	if (request.startsWith('@renderer/')) {
		return path.join(rootDir, 'src', 'renderer', 'src', `${request.slice('@renderer/'.length)}.ts`);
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

const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
globalThis.buildInfo = { isDev: true, version: pkgJson.version, buildNumber: 21 };

const { getPathBaseName, getPathDirName, normalizeFilesystemPathForKomorebi } = require(path.join(rootDir, 'src', 'common', 'filePath.ts'));
const { getFileExtension, isKomorebiKnownInputPath, isKomorebiDroppablePath } = require(path.join(rootDir, 'src', 'common', 'mediaExtensions.ts'));
const { genTaskOutputFiles } = require(path.join(rootDir, 'src', 'common', 'getFFmpegParaArray.ts'));
const { defaultParams } = require(path.join(rootDir, 'src', 'common', 'defaultParams.ts'));
const {
	buildKomorebiFFmpegArgs,
	buildKomorebiVideoParams,
	buildKomorebiAudioParams,
	buildNcmDumpArgs,
	defaultKomorebiVideoPreset,
	defaultKomorebiAudioPreset,
	getKomorebiMediaHints,
	isKomorebiVideoCodecAvailable,
	normalizeKomorebiVideoPreset,
	shouldKomorebiRemuxTranscode,
} = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const { estimateKomorebiVideoOutput } = require(path.join(rootDir, 'src', 'common', 'komorebiEstimator.ts'));
const { formatSize, replaceString, scanf } = require(path.join(rootDir, 'src', 'common', 'utils.ts'));
const { version: constantsVersion } = require(path.join(rootDir, 'src', 'common', 'constants.ts'));

// 1. Local paths with `#` and URLs with `?`/`#`, plus `.gif` drop support
{
	assert.equal(getFileExtension('C:\\Videos\\Episode #01.mp4'), '.mp4');
	assert.equal(getFileExtension('C:\\C#\\demo #2.flac'), '.flac');
	assert.equal(getFileExtension('https://example.com/clip.mp4?token=1#frag'), '.mp4');
	assert.equal(getPathBaseName('C:\\Videos\\Episode #01.mp4'), 'Episode #01.mp4');
	assert.equal(getPathDirName('C:\\Videos\\Episode #01.mp4'), 'C:\\Videos');
	assert.equal(getPathDirName('\\\\server\\share\\clip.mkv'), '\\\\server\\share');
	assert.equal(normalizeFilesystemPathForKomorebi('C:\\\\Videos///clip.mp4'), 'C:\\Videos\\clip.mp4');
	assert.equal(isKomorebiKnownInputPath('C:\\Animations\\loop.gif'), true);
	assert.equal(isKomorebiDroppablePath('video-compress', 'C:\\Animations\\loop.gif'), true);
	console.log('PASS local `#` paths, UNC roots, slash collapsing & .gif drop');
}

// 2. Output filename `$&` / `$$` replacement safety, drive root & remote ext sanitization
{
	const params = JSON.parse(JSON.stringify(defaultParams));
	params.input.files = [{ filePath: 'C:\\Videos\\Clip$&$$Name.mp4', custom: '' }];
	params.outputs[0].mux.format = 'mp4';
	params.outputs[0].mux.filePath = '[filedir]/[filename]_out.[fileext]';
	const [outLocal] = genTaskOutputFiles(params);
	assert.equal(outLocal, 'C:\\Videos\\Clip$&$$Name_out.mp4', 'Must not expand $& or $$ in filename');

	params.input.files = [{ filePath: 'C:\\video.mp4', custom: '' }];
	const [outRoot] = genTaskOutputFiles(params);
	assert.equal(outRoot, 'C:\\video_out.mp4', 'Drive root output must not produce C:\\/');

	params.outputs[0].mux.format = 'mp4/../../evil';
	const [outRemote] = genTaskOutputFiles(params, 'downloads');
	assert.ok(!outRemote.includes('..'), `Remote output must never contain traversal: ${outRemote}`);
	assert.match(outRemote, /^downloads\/[A-Za-z0-9]+\.[A-Za-z0-9]{1,12}$/, `Remote output format unexpected: ${outRemote}`);
	console.log('PASS genTaskOutputFiles $&/$$ safety, drive root & remote ext sanitization');
}

// 3. Container/codec matrix: MOV forbids AV1/VP9, TS forbids VP9, remux audio checks
{
	assert.equal(isKomorebiVideoCodecAvailable('av1', 'mov'), false);
	assert.equal(isKomorebiVideoCodecAvailable('vp9', 'mov'), false);
	assert.equal(isKomorebiVideoCodecAvailable('vp9', 'ts'), false);

	const normMovAv1 = normalizeKomorebiVideoPreset({ ...defaultKomorebiVideoPreset, container: 'mov', codec: 'av1' });
	assert.notEqual(normMovAv1.codec, 'av1', 'MOV must normalize away from av1');
	const normTsVp9 = normalizeKomorebiVideoPreset({ ...defaultKomorebiVideoPreset, container: 'ts', codec: 'vp9' });
	assert.notEqual(normTsVp9.codec, 'vp9', 'TS must normalize away from vp9');

	assert.notEqual(shouldKomorebiRemuxTranscode('mov', { hasVideo: true, videoCodec: 'av1', hasAudio: true, audioCodec: 'aac' }), false);
	assert.notEqual(shouldKomorebiRemuxTranscode('ts', { hasVideo: true, videoCodec: 'vp9', hasAudio: true, audioCodec: 'aac' }), false);
	assert.notEqual(shouldKomorebiRemuxTranscode('mp4', { hasVideo: true, videoCodec: 'h264', hasAudio: true, audioCodec: 'pcm_s16le' }), false);
	assert.notEqual(shouldKomorebiRemuxTranscode('webm', { hasVideo: true, videoCodec: 'vp9', hasAudio: true, audioCodec: 'aac' }), false);
	assert.equal(shouldKomorebiRemuxTranscode('mp4', { hasVideo: true, videoCodec: 'h264', hasAudio: true, audioCodec: 'aac' }), false);
	console.log('PASS container/codec matrix & remux audio compatibility checks');
}

// 4. attached_pic exclusion, audio channels/sampleRate/rotation parsing & -map 0:V?
{
	const audioWithCover = {
		streams: [
			{ type: 'video', codec: 'mjpeg', infoText: 'Video: mjpeg (attached pic), yuvj444p, 500x500', resolution: '500x500' },
			{ type: 'audio', codec: 'flac', bitrate: 1411, infoText: 'Audio: flac, 96000 Hz, 5.1, s24' },
		],
	};
	const hints = getKomorebiMediaHints(audioWithCover);
	assert.equal(hints.hasVideo, false, 'Cover art attached_pic must not count as a video stream');
	assert.equal(hints.hasAudio, true);
	assert.equal(hints.audioChannels, 6);
	assert.equal(hints.audioSampleRate, 96000);

	const rotatedVideoHints = getKomorebiMediaHints({
		streams: [
			{ type: 'video', codec: 'h264', resolution: '1920x1080', sidedata: ['displaymatrix: rotation of -90.00 degrees'] },
		],
	});
	assert.equal(rotatedVideoHints.hasRotation, true, 'displaymatrix rotation must be detected');

	const outParams = buildKomorebiVideoParams(
		['C:\\Videos\\sample.mp4'],
		{ ...defaultKomorebiVideoPreset, container: 'mp4', codec: 'h264', hardwareEncoder: 'cpu' },
	);
	const args = buildKomorebiFFmpegArgs(
		outParams,
		'C:\\Videos\\sample_out.mp4',
		[],
		true,
		{ hasVideo: true, hasAudio: true, videoCodec: 'h264', videoWidth: 1920, videoHeight: 1080 },
	);
	const mapIdx = args.indexOf('-map');
	assert.ok(mapIdx >= 0 && args[mapIdx + 1] === '0:V?', `Expected -map 0:V? to skip attached_pic, got ${args[mapIdx + 1]}`);
	console.log('PASS attached_pic exclusion & -map 0:V?');
}

// 5. Hardware zero-copy guards (10-bit QSV/AMF, 4:2:2 HEVC, rotation, odd dims)
{
	const outQsv = buildKomorebiVideoParams(
		['C:\\Videos\\tenbit.mkv'],
		{ ...defaultKomorebiVideoPreset, container: 'mp4', codec: 'h264', hardwareEncoder: 'intel' },
	);
	const argsQsv10 = buildKomorebiFFmpegArgs(
		outQsv,
		'C:\\Videos\\tenbit_out.mp4',
		['h264_qsv'],
		false,
		{ hasVideo: true, videoCodec: 'hevc', videoPixelFormat: 'yuv420p10le', videoWidth: 1920, videoHeight: 1080 },
	);
	assert.equal(argsQsv10.includes('-hwaccel_output_format'), false, 'h264_qsv must disable zero-copy for 10-bit input');

	const outNvHevc = buildKomorebiVideoParams(
		['C:\\Videos\\rot.mp4'],
		{ ...defaultKomorebiVideoPreset, container: 'mp4', codec: 'hevc', hardwareEncoder: 'nvidia' },
	);
	const argsRotated = buildKomorebiFFmpegArgs(
		outNvHevc,
		'C:\\Videos\\rot_out.mp4',
		['hevc_nvenc'],
		false,
		{ hasVideo: true, videoCodec: 'h264', videoPixelFormat: 'yuv420p', videoWidth: 1920, videoHeight: 1080, hasRotation: true },
	);
	assert.equal(argsRotated.includes('-hwaccel_output_format'), false, 'Rotated video must disable zero-copy');

	const args422 = buildKomorebiFFmpegArgs(
		outNvHevc,
		'C:\\Videos\\prores_out.mp4',
		['hevc_nvenc'],
		false,
		{ hasVideo: true, videoCodec: 'hevc', videoPixelFormat: 'yuv422p10le', videoWidth: 1920, videoHeight: 1080 },
	);
	assert.equal(args422.includes('-hwaccel_output_format'), false, '4:2:2 10-bit video must disable zero-copy');
	console.log('PASS zero-copy guards for 10-bit QSV, rotation & 4:2:2');
}

// 6. Odd dimensions auto-even filter + real FFmpeg smoke encode
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-edge-'));
	try {
		const oddInput = path.join(tempDir, 'odd_641x481.mp4');
		const oddOutput = path.join(tempDir, 'odd_out.mp4');
		// Generate an actual odd-dimension input (libx264 yuv444p supports odd dims)
		const genOdd = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=641x481:d=0.4:r=15',
			'-c:v', 'libx264', '-pix_fmt', 'yuv444p', oddInput,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(genOdd.status, 0, `Failed to generate odd-dim fixture: ${genOdd.stderr}`);

		const oddParams = buildKomorebiVideoParams(
			[oddInput],
			{ ...defaultKomorebiVideoPreset, container: 'mp4', codec: 'h264', hardwareEncoder: 'cpu', audioSource: 'none' },
		);
		const oddArgs = buildKomorebiFFmpegArgs(
			oddParams,
			oddOutput,
			[],
			true,
			{ hasVideo: true, hasAudio: false, videoCodec: 'h264', videoWidth: 641, videoHeight: 481, videoPixelFormat: 'yuv444p' },
		);
		const vfIdx = oddArgs.indexOf('-vf');
		assert.ok(vfIdx >= 0 && oddArgs[vfIdx + 1].includes('trunc(iw/2)*2:trunc(ih/2)*2'),
			`Odd-dim H.264 encode must inject even-dimension scale filter, got: ${oddArgs.join(' ')}`);

		const encOdd = spawnSync(ffmpegPath, oddArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(encOdd.status, 0, `Odd-dim H.264 smoke encode failed: ${encOdd.stderr}`);
		assert.ok(fs.existsSync(oddOutput) && fs.statSync(oddOutput).size > 0, 'Odd-dim output file must be non-empty');

		// 7. WMA 5.1 / 96kHz protection + real FFmpeg smoke encode
		const hiResAudio = path.join(tempDir, 'hires_6ch_96k.flac');
		const wmaOutput = path.join(tempDir, 'out.wma');
		const genAudio = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=96000:duration=0.4',
			'-ac', '6', '-c:a', 'flac', hiResAudio,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(genAudio.status, 0, `Failed to generate 6ch 96kHz fixture: ${genAudio.stderr}`);

		const wmaParams = buildKomorebiAudioParams(
			[hiResAudio],
			{ ...defaultKomorebiAudioPreset, format: 'wma', quality: 2 },
		);
		const wmaArgs = buildKomorebiFFmpegArgs(
			wmaParams,
			wmaOutput,
			[],
			true,
			{ hasVideo: false, hasAudio: true, audioCodec: 'flac', audioChannels: 6, audioSampleRate: 96000 },
		);
		assert.ok(wmaArgs.includes('-ac') && wmaArgs[wmaArgs.indexOf('-ac') + 1] === '2', 'WMA must clamp channels > 2 to stereo');
		assert.ok(wmaArgs.includes('-ar') && wmaArgs[wmaArgs.indexOf('-ar') + 1] === '48000', 'WMA must clamp sample rate > 48000 to 48000');

		const encWma = spawnSync(ffmpegPath, wmaArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(encWma.status, 0, `WMA 5.1/96kHz smoke encode failed: ${encWma.stderr}`);
		assert.ok(fs.existsSync(wmaOutput) && fs.statSync(wmaOutput).size > 0, 'WMA output file must be non-empty');
		console.log('PASS odd-dim H.264 & WMA 5.1/96kHz real FFmpeg smoke encodes');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

// 8. NCM args option-injection & no -m flag
{
	const safeArgs = buildNcmDumpArgs({
		inputs: ['C:\\Music\\song.ncm', '-evil-flag.ncm'],
		outputDir: 'C:\\Out',
		recursive: true,
	});
	assert.equal(safeArgs.includes('-m'), false, 'buildNcmDumpArgs must not pass -m (source deletion is handled after verified move)');
	assert.equal(safeArgs.includes('-evil-flag.ncm'), false, 'Leading-dash input must not be passed raw as CLI option');
	console.log('PASS buildNcmDumpArgs safety checks');
}

// 9. utils.ts, estimator invalid quality & constants version sync
{
	assert.equal(formatSize(NaN), '-');
	assert.equal(formatSize(Infinity), '-');
	assert.equal(formatSize(-10), '-');
	assert.equal(formatSize(0), '0.00 MB');
	assert.equal(replaceString('aaa', 'a', 'aa'), 'aaaaaa', 'replaceString must not infinite-loop when replacement contains search');
	assert.deepEqual(scanf('foo 42', '%s %d'), ['foo', 42]);
	assert.deepEqual(scanf('bar -15', '%s %d'), ['bar', -15]);

	const est = estimateKomorebiVideoOutput({
		durationSec: 60,
		sourceBytes: 50 * 1024 * 1024,
		sourceWidth: 1920,
		sourceHeight: 1080,
		sourceFps: 30,
		hasAudio: true,
		preset: { ...defaultKomorebiVideoPreset, quality: 99 },
	});
	assert.ok(Number.isFinite(est?.estimatedBytes) && est.estimatedBytes > 0, 'Invalid quality tier must be normalized to finite estimate');

	assert.equal(constantsVersion, pkgJson.version, `constants.ts version (${constantsVersion}) must match package.json (${pkgJson.version})`);
	console.log('PASS utils.ts, estimator normalization & constants.ts version sync');
}

console.log('ALL EDGE-CASE AUDIT TESTS PASSED');
process.exit(0);
