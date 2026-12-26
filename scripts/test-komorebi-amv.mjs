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

const hasValue = (items, value) => items.some((item) => item.value === value);
const includesSequence = (args, sequence) => {
	let cursor = 0;
	for (const arg of args) {
		if (arg === sequence[cursor]) {
			cursor += 1;
			if (cursor === sequence.length) {
				return true;
			}
		}
	}
	return false;
};

const run = (command, args) => {
	const result = spawnSync(command, args, { encoding: 'utf8' });
	if (result.status !== 0) {
		throw new Error([
			`Command failed: ${command} ${args.join(' ')}`,
			result.stdout,
			result.stderr,
		].filter(Boolean).join('\n'));
	}
	return result;
};

const assertAmvOutput = (ffprobePath, filePath) => {
	const result = run(ffprobePath, [
		'-hide_banner',
		'-v', 'error',
		'-show_entries', 'stream=codec_name,codec_type,sample_rate,channels',
		'-of', 'json',
		filePath,
	]);
	const probe = JSON.parse(result.stdout);
	const video = probe.streams.find((stream) => stream.codec_type === 'video');
	const audio = probe.streams.find((stream) => stream.codec_type === 'audio');
	assert.equal(video?.codec_name, 'amv');
	assert.equal(audio?.codec_name, 'adpcm_ima_amv');
	assert.equal(audio?.sample_rate, '22050');
	assert.equal(audio?.channels, 1);
};

assert.equal(hasValue(presets.komorebiVideoContainers, 'amv'), true, 'video compression container list should include AMV');
assert.equal(hasValue(presets.komorebiRemuxContainers, 'amv'), true, 'remux container list should include AMV');
for (const resolution of ['72p', '96p', '120p', '240p']) {
	assert.equal(hasValue(presets.komorebiVideoResolutions, resolution), true, `resolution list should include AMV-friendly ${resolution}`);
}

const videoParams = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiVideoPreset,
	codec: 'h264',
	container: 'amv',
	frameRate: 'auto',
	resolution: presets.defaultKomorebiAmvResolution,
});

assert.equal(videoParams.outputs[0].mux.format, 'amv');
assert.equal(videoParams.outputs[0].video.vcodec, 'amv');
assert.equal(videoParams.outputs[0].video.framerate, '10');
assert.equal(videoParams.outputs[0].audio.acodec, 'adpcm_ima_amv');
assert.equal(videoParams.extra.komorebiPreset.resolution, '120p');
assert.equal(videoParams.extra.komorebiPreset.frameRate, 10);

const videoArgs = presets.buildKomorebiFFmpegArgs(
	videoParams,
	'C:\\output.amv',
	[],
	true,
	{ hasVideo: true, hasAudio: true, videoFps: 12 },
);

assert.ok(includesSequence(videoArgs, ['-vf', 'fps=10,scale=-2:120:flags=bicubic']));
assert.ok(includesSequence(videoArgs, ['-c:v', 'amv']));
assert.ok(includesSequence(videoArgs, ['-pix_fmt', 'yuvj420p']));
assert.ok(includesSequence(videoArgs, ['-c:a', 'adpcm_ima_amv']));
assert.ok(includesSequence(videoArgs, ['-ar', '22050', '-ac', '1', '-block_size', '2205']));
assert.ok(includesSequence(videoArgs, ['-f', 'amv', 'C:\\output.amv']));
assert.equal(videoArgs.includes('-c:s'), false, 'AMV should not copy subtitle streams');

const sourceResolutionVideoParams = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiVideoPreset,
	container: 'amv',
	quality: 3,
	resolution: 'source',
	frameRate: 30,
});
const sourceResolutionVideoArgs = presets.buildKomorebiFFmpegArgs(
	sourceResolutionVideoParams,
	'C:\\source-resolution.amv',
	[],
	true,
	{ hasVideo: true, hasAudio: true, videoFps: 30 },
);

assert.equal(sourceResolutionVideoParams.extra.komorebiPreset.resolution, 'source');
assert.ok(includesSequence(sourceResolutionVideoArgs, ['-vf', 'fps=30']));
assert.equal(sourceResolutionVideoArgs.some((arg) => arg.includes('scale=')), false, 'AMV source resolution should not add a scale filter');

const silentAudioArgs = presets.buildKomorebiFFmpegArgs(
	videoParams,
	'C:\\silent-output.amv',
	[],
	true,
	{ hasVideo: true, hasAudio: false, videoFps: 12 },
);

assert.ok(silentAudioArgs.includes('anullsrc=channel_layout=mono:sample_rate=22050'));
assert.ok(includesSequence(silentAudioArgs, ['-map', '1:a:0']));
assert.ok(silentAudioArgs.includes('-shortest'));

const remuxParams = presets.buildKomorebiRemuxParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiRemuxPreset,
	container: 'amv',
	frameRate: 'auto',
	resolution: presets.defaultKomorebiAmvResolution,
});
const remuxArgs = presets.buildKomorebiFFmpegArgs(
	remuxParams,
	'C:\\remux-output.amv',
	[],
	true,
	{ hasVideo: true, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', videoFps: 12 },
);

assert.equal(remuxParams.outputs[0].mux.format, 'amv');
assert.equal(remuxParams.extra.komorebiPreset.resolution, '120p');
assert.equal(remuxParams.extra.komorebiPreset.frameRate, 10);
assert.ok(includesSequence(remuxArgs, ['-vf', 'fps=10,scale=-2:120:flags=bicubic']));
assert.ok(includesSequence(remuxArgs, ['-c:v', 'amv']));
assert.ok(includesSequence(remuxArgs, ['-c:a', 'adpcm_ima_amv']));
assert.ok(includesSequence(remuxArgs, ['-f', 'amv', 'C:\\remux-output.amv']));

const sourceResolutionRemuxParams = presets.buildKomorebiRemuxParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiRemuxPreset,
	container: 'amv',
	resolution: 'source',
	frameRate: 30,
});
const sourceResolutionRemuxArgs = presets.buildKomorebiFFmpegArgs(
	sourceResolutionRemuxParams,
	'C:\\source-remux-output.amv',
	[],
	true,
	{ hasVideo: true, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', videoFps: 30 },
);

assert.equal(sourceResolutionRemuxParams.extra.komorebiPreset.resolution, 'source');
assert.ok(includesSequence(sourceResolutionRemuxArgs, ['-vf', 'fps=30']));
assert.equal(sourceResolutionRemuxArgs.some((arg) => arg.includes('scale=')), false, 'AMV remux source resolution should not add a scale filter');

if (process.env.KOMOREBI_AMV_SMOKE === '1') {
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const ffprobePath = path.join(rootDir, 'tools', 'ffprobe.exe');
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-amv-'));
	try {
		const inputPath = path.join(tmpDir, 'input.mp4');
		const noAudioInputPath = path.join(tmpDir, 'input-no-audio.mp4');
		const videoOutputPath = path.join(tmpDir, 'video-compress.amv');
		const silentVideoOutputPath = path.join(tmpDir, 'video-compress-silent.amv');
		const remuxOutputPath = path.join(tmpDir, 'remux.amv');
		run(ffmpegPath, [
			'-hide_banner',
			'-f', 'lavfi',
			'-i', 'testsrc=size=160x120:rate=12:duration=1',
			'-f', 'lavfi',
			'-i', 'sine=frequency=1000:duration=1',
			'-shortest',
			'-c:v', 'libx264',
			'-pix_fmt', 'yuv420p',
			'-c:a', 'aac',
			inputPath,
			'-y',
		]);
		run(ffmpegPath, [
			'-hide_banner',
			'-f', 'lavfi',
			'-i', 'testsrc=size=160x120:rate=12:duration=1',
			'-c:v', 'libx264',
			'-pix_fmt', 'yuv420p',
			noAudioInputPath,
			'-y',
		]);

		const smokeVideoParams = presets.buildKomorebiVideoParams([inputPath], {
			...presets.defaultKomorebiVideoPreset,
			container: 'amv',
			frameRate: 'auto',
			resolution: presets.defaultKomorebiAmvResolution,
		});
		run(ffmpegPath, presets.buildKomorebiFFmpegArgs(
			smokeVideoParams,
			videoOutputPath,
			[],
			true,
			{ hasVideo: true, hasAudio: true, videoFps: 12 },
		));
		assertAmvOutput(ffprobePath, videoOutputPath);

		const smokeSilentVideoParams = presets.buildKomorebiVideoParams([noAudioInputPath], {
			...presets.defaultKomorebiVideoPreset,
			container: 'amv',
			frameRate: 'auto',
			resolution: presets.defaultKomorebiAmvResolution,
		});
		run(ffmpegPath, presets.buildKomorebiFFmpegArgs(
			smokeSilentVideoParams,
			silentVideoOutputPath,
			[],
			true,
			{ hasVideo: true, hasAudio: false, videoFps: 12 },
		));
		assertAmvOutput(ffprobePath, silentVideoOutputPath);

		const smokeRemuxParams = presets.buildKomorebiRemuxParams([inputPath], {
			...presets.defaultKomorebiRemuxPreset,
			container: 'amv',
			frameRate: 'auto',
			resolution: presets.defaultKomorebiAmvResolution,
		});
		run(ffmpegPath, presets.buildKomorebiFFmpegArgs(
			smokeRemuxParams,
			remuxOutputPath,
			[],
			true,
			{ hasVideo: true, hasAudio: true, videoCodec: 'h264', audioCodec: 'aac', videoFps: 12 },
		));
		assertAmvOutput(ffprobePath, remuxOutputPath);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

console.log('Komorebi AMV checks passed');
