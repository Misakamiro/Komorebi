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

const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiVideoPreset,
	container: 'avi',
	frameRate: 'auto',
	resolution: presets.defaultKomorebiAviResolution,
});

assert.equal(params.outputs[0].mux.format, 'avi');
assert.equal(params.outputs[0].video.vcodec, 'libx264');
assert.equal(params.extra.komorebiPreset.codec, 'h264');
assert.equal(params.extra.komorebiPreset.resolution, '240p');
assert.equal(params.extra.komorebiPreset.frameRate, 10);

const args = presets.buildKomorebiFFmpegArgs(
	params,
	'C:\\output.avi',
	[],
	true,
	{ hasVideo: true, hasAudio: false, videoFps: 23.976 },
);

assert.ok(includesSequence(args, ['-vf', 'fps=10,scale=-2:240:flags=bicubic']));
assert.ok(includesSequence(args, ['-c:v', 'libx264']));
assert.ok(args.includes('C:\\output.avi'));

const sourceResolutionParams = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
	...presets.defaultKomorebiVideoPreset,
	container: 'avi',
	frameRate: 30,
	resolution: 'source',
});
const sourceResolutionArgs = presets.buildKomorebiFFmpegArgs(
	sourceResolutionParams,
	'C:\\source-resolution.avi',
	[],
	true,
	{ hasVideo: true, hasAudio: false, videoFps: 30 },
);

assert.equal(sourceResolutionParams.extra.komorebiPreset.resolution, 'source');
assert.ok(includesSequence(sourceResolutionArgs, ['-vf', 'fps=30']));
assert.equal(sourceResolutionArgs.some((arg) => arg.includes('scale=')), false, 'AVI source resolution should not add a scale filter');

if (process.env.KOMOREBI_AVI_SMOKE === '1') {
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const ffprobePath = path.join(rootDir, 'tools', 'ffprobe.exe');
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-avi-'));
	try {
		const inputPath = path.join(tmpDir, 'input.mp4');
		const outputPath = path.join(tmpDir, 'output.avi');
		run(ffmpegPath, [
			'-hide_banner',
			'-f', 'lavfi',
			'-i', 'testsrc=size=640x480:rate=24:duration=1',
			'-c:v', 'libx265',
			'-pix_fmt', 'yuv420p',
			inputPath,
			'-y',
		]);
		const smokeParams = presets.buildKomorebiVideoParams([inputPath], {
			...presets.defaultKomorebiVideoPreset,
			container: 'avi',
			frameRate: 'auto',
			resolution: presets.defaultKomorebiAviResolution,
		});
		run(ffmpegPath, presets.buildKomorebiFFmpegArgs(
			smokeParams,
			outputPath,
			[],
			true,
			{ hasVideo: true, hasAudio: false, videoFps: 24 },
		));
		const probe = JSON.parse(run(ffprobePath, [
			'-hide_banner',
			'-v', 'error',
			'-show_entries', 'stream=codec_name,codec_type,width,height,r_frame_rate',
			'-of', 'json',
			outputPath,
		]).stdout);
		const video = probe.streams.find((stream) => stream.codec_type === 'video');
		assert.equal(video?.codec_name, 'h264');
		assert.equal(video?.height, 240);
		assert.equal(video?.r_frame_rate, '10/1');
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

console.log('Komorebi AVI checks passed');
