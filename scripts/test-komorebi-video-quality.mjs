import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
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

const getVideoArgs = (container, quality) => {
	const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		container,
		quality,
		frameRate: 'auto',
		resolution: 'source',
	});
	return {
		params,
		args: presets.buildKomorebiFFmpegArgs(
			params,
			`C:\\output.${container}`,
			[],
			true,
			{ hasVideo: true, hasAudio: false, videoFps: 23.976 },
		),
	};
};

const assertQualityCrf = (container) => {
	for (const [quality, crf] of [[1, '19'], [2, '23'], [3, '27'], [4, '31']]) {
		const { args } = getVideoArgs(container, quality);
		assert.ok(includesSequence(args, ['-crf', crf]), `${container} quality ${quality} should use CRF ${crf}`);
	}
};

for (const container of ['mp4', 'mkv', 'mov', 'm4v', 'flv', 'ts', 'avi']) {
	assertQualityCrf(container);
}

assert.equal(getVideoArgs('m4v', 2).params.extra.komorebiPreset.codec, 'h264', 'M4V should default to H.264 for FFmpeg m4v/ipod muxer compatibility');

for (const [quality, resolution, frameRate] of [
	[1, '240p', 15],
	[2, '120p', 10],
	[3, '96p', 10],
	[4, '72p', 10],
]) {
	const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		container: 'amv',
		quality,
		frameRate: 'auto',
		resolution,
	});
	const args = presets.buildKomorebiFFmpegArgs(
		params,
		'C:\\output.amv',
		[],
		true,
		{ hasVideo: true, hasAudio: false, videoFps: 23.976 },
	);
	assert.equal(params.extra.komorebiPreset.resolution, resolution, `AMV quality ${quality} should default to ${resolution}`);
	assert.equal(params.extra.komorebiPreset.frameRate, frameRate, `AMV quality ${quality} should default to ${frameRate} FPS`);
	assert.ok(includesSequence(args, ['-vf', `fps=${frameRate},scale=-2:${resolution.replace('p', '')}:flags=bicubic`]));
}

for (const [quality, fps, width] of [
	[1, 15, 480],
	[2, 12, 360],
	[3, 8, 280],
	[4, 6, 200],
]) {
	const { args } = getVideoArgs('gif', quality);
	assert.ok(
		args.some((arg) => arg.includes(`fps=${fps}`) && arg.includes(`min(${width},iw)`)),
		`GIF quality ${quality} should use fps=${fps} and width=${width}`,
	);
}

console.log('Komorebi video quality checks passed');
