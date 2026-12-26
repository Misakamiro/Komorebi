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
const ffmpegInvoke = require(path.join(rootDir, 'src', 'backend', 'FFmpegInvoke.ts'));

const allHardwareEncoders = [
	'h264_nvenc', 'h264_qsv', 'h264_amf',
	'hevc_nvenc', 'hevc_qsv', 'hevc_amf',
	'av1_nvenc', 'av1_qsv', 'av1_amf',
];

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

const videoArgs = (codec, hardwareEncoder, encoderNames = allHardwareEncoders) => {
	const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		codec,
		container: codec === 'vp9' ? 'webm' : 'mp4',
		audioSource: 'none',
		hardwareEncoder,
	});
	return {
		params,
		args: presets.buildKomorebiFFmpegArgs(
			params,
			`C:\\output-${codec}.mp4`,
			encoderNames,
			false,
			{ hasVideo: true, hasAudio: false, videoFps: 30 },
		),
	};
};

for (const [codec, encoder] of [
	['h264', 'h264_amf'],
	['hevc', 'hevc_amf'],
	['av1', 'av1_amf'],
]) {
	const { params, args } = videoArgs(codec, 'amd');
	assert.equal(params.extra.komorebiPreset.hardwareEncoder, 'amd');
	assert.ok(includesSequence(args, ['-c:v', encoder]), `${codec} with AMD selected should use ${encoder}`);
	assert.equal(args.some((arg) => arg.endsWith('_nvenc') || arg.endsWith('_qsv')), false, `${codec} with AMD selected should not use another hardware vendor`);
}

assert.ok(includesSequence(videoArgs('h264', 'nvidia').args, ['-c:v', 'h264_nvenc']));
assert.ok(includesSequence(videoArgs('h264', 'intel').args, ['-c:v', 'h264_qsv']));
assert.ok(includesSequence(videoArgs('h264', 'auto').args, ['-c:v', 'h264_nvenc']), 'Auto should keep the existing NVENC -> QSV -> AMF priority');

const cpuArgs = videoArgs('h264', 'cpu').args;
assert.ok(includesSequence(cpuArgs, ['-c:v', 'libx264']));
assert.equal(cpuArgs.some((arg) => /_(nvenc|qsv|amf)$/.test(arg)), false, 'CPU selection should not use hardware encoders');

const missingAmdArgs = videoArgs('hevc', 'amd', ['hevc_nvenc', 'hevc_qsv']).args;
assert.ok(includesSequence(missingAmdArgs, ['-c:v', 'libx265']), 'Missing requested AMF encoder should fall back to CPU, not another vendor');

assert.equal(presets.normalizeKomorebiVideoPreset({
	...presets.defaultKomorebiVideoPreset,
	hardwareEncoder: 'bogus',
}).hardwareEncoder, 'auto', 'Invalid persisted hardware encoder should normalize to auto');

assert.ok(includesSequence(videoArgs('vp9', 'amd').args, ['-c:v', 'libvpx-vp9']), 'VP9 should stay on its existing encoder path');
assert.ok(includesSequence(videoArgs('mpeg4', 'amd').args, ['-c:v', 'mpeg4']), 'MPEG-4 should stay on its existing encoder path');

for (const message of [
	'AMFQueryVersion failed with error 1',
	'Failed to create hardware device context (AMF)',
	'DLL amfrt64.dll failed to open',
	'CreateComponent(AMFVideoEncoderVCE_AVC) failed',
]) {
	assert.equal(ffmpegInvoke.isKomorebiAmfInitializationMessage(message), true, `AMF error should be recognized: ${message}`);
}

assert.equal(ffmpegInvoke.isKomorebiAmfInitializationMessage('No NVENC capable devices found'), false);

console.log('Komorebi hardware encoder checks passed');
