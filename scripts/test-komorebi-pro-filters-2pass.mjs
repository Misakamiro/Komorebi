import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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
	defaultKomorebiVideoPreset,
	buildKomorebiVideoParams,
	buildKomorebiFFmpegArgs,
} = require(path.join(rootDir, 'src/common/komorebiPresets.ts'));
const { validateAndFixKomorebiVideoPreset } = require(path.join(rootDir, 'src/common/komorebiValidator.ts'));

// 1. Validator rules for M4 Pro options
{
	const twoPassInCrf = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		rateControlMode: 'crf',
		twoPass: true,
	});
	assert.equal(twoPassInCrf.preset.twoPass, false, '2-Pass must auto-disable in CRF mode');
	assert.ok(twoPassInCrf.corrections.some((c) => c.code === 'TWO_PASS_UNSUPPORTED'));

	const multiAudioFlv = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		container: 'flv',
		codec: 'h264',
		audioStreamIndex: 'all',
		audioCodec: 'copy',
		audioDenoise: true,
		audioOffsetMs: 99999,
	});
	assert.equal(multiAudioFlv.preset.audioStreamIndex, 'auto', 'FLV must cap all-audio back to auto');
	assert.equal(multiAudioFlv.preset.audioCodec, 'aac', 'audioDenoise + copy must switch to re-encode');
	assert.equal(multiAudioFlv.preset.audioOffsetMs, 5000, 'audioOffsetMs must clamp to 5000');

	// NVENC 2-Pass maps cleanly to -multipass fullres
	const nvParams = buildKomorebiVideoParams(['C:\\in.mp4'], {
		...defaultKomorebiVideoPreset,
		codec: 'hevc',
		hardwareEncoder: 'nvidia',
		rateControlMode: 'vbr',
		targetVideoBitrateKbps: 3000,
		twoPass: true,
	});
	const nvArgs = buildKomorebiFFmpegArgs(nvParams, 'C:\\out.mp4', ['hevc_nvenc'], false, { hasVideo: true, hasAudio: true });
	assert.ok(nvArgs.includes('-multipass') && nvArgs[nvArgs.indexOf('-multipass') + 1] === 'fullres', 'NVENC 2-Pass must emit -multipass fullres');
	console.log('PASS M4 validator & NVENC multipass rules');
}

// 2. Real FFmpeg tests: True 2-Pass libx264 + Pro Enhancement Filters + Chinese drawtext + Privacy Blur + Audio Pro chain
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-m4-'));
	try {
		const fixture = path.join(tempDir, 'fixture.mp4');
		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1.5:r=24',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.5',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
			fixture,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Fixture failed: ${gen.stderr}`);

		// 2A. True 2-Pass libx264 Target Size
		const passPrefix = path.join(tempDir, 'passlog');
		const out2Pass = path.join(tempDir, 'out_2pass.mp4');
		const params2Pass = buildKomorebiVideoParams([fixture], {
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			rateControlMode: 'target-size',
			targetSizeMB: 1,
			twoPass: true,
		});
		const p1Args = buildKomorebiFFmpegArgs(params2Pass, out2Pass, [], true, { hasVideo: true, hasAudio: true, durationSec: 1.5 }, undefined, { twoPassStage: { pass: 1, logFilePrefix: passPrefix } });
		const p1 = spawnSync(ffmpegPath, p1Args, { encoding: 'utf8', windowsHide: true });
		assert.equal(p1.status, 0, `2-Pass Stage 1 failed: ${p1.stderr}`);
		const p2Args = buildKomorebiFFmpegArgs(params2Pass, out2Pass, [], true, { hasVideo: true, hasAudio: true, durationSec: 1.5 }, undefined, { twoPassStage: { pass: 2, logFilePrefix: passPrefix } });
		const p2 = spawnSync(ffmpegPath, p2Args, { encoding: 'utf8', windowsHide: true });
		assert.equal(p2.status, 0, `2-Pass Stage 2 failed: ${p2.stderr}`);
		assert.ok(fs.existsSync(out2Pass) && fs.statSync(out2Pass).size > 0);
		console.log('PASS real FFmpeg True 2-Pass (Pass 1 -> Pass 2 libx264)');

		// 2B. Combined Pro Enhancement Filters + Chinese Text Watermark + Audio Denoise/Sync/Fade
		const outPro = path.join(tempDir, 'out_pro.mp4');
		const paramsPro = buildKomorebiVideoParams([fixture], {
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			debandMode: 'light',
			denoiseMode: 'light',
			sharpenMode: 'light',
			watermark: { mode: 'text', text: 'Komorebi 光影 100%', position: 'bottom-right', opacity: 0.8, fontSize: 22 },
			audioStreamIndex: 'all',
			audioOffsetMs: 120,
			audioDenoise: true,
			audioFadeSec: 0.5,
		});
		const proArgs = buildKomorebiFFmpegArgs(paramsPro, outPro, [], true, { hasVideo: true, hasAudio: true, durationSec: 1.5 });
		const vf = proArgs[proArgs.indexOf('-vf') + 1];
		const af = proArgs[proArgs.indexOf('-af') + 1];
		assert.ok(vf.includes('deband=') && vf.includes('hqdn3d=') && vf.includes('cas=') && vf.includes('drawtext='), `Expected pro filters in -vf: ${vf}`);
		assert.ok(af.includes('adelay=120:all=1') && af.includes('afftdn=') && af.includes('afade='), `Expected pro audio filters in -af: ${af}`);
		const proRun = spawnSync(ffmpegPath, proArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(proRun.status, 0, `Pro filters + drawtext + audio encode failed: ${proRun.stderr}`);
		assert.ok(fs.existsSync(outPro) && fs.statSync(outPro).size > 0);
		console.log('PASS real FFmpeg deband + hqdn3d + cas + Chinese drawtext + afftdn/adelay/afade');

		// 2C. Privacy Blur Box (-filter_complex split+crop+boxblur+overlay)
		const outBlur = path.join(tempDir, 'out_blur.mp4');
		const paramsBlur = buildKomorebiVideoParams([fixture], {
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			watermark: { mode: 'blur', blurRect: { width: 100, height: 60, x: 20, y: 20 } },
		});
		const blurArgs = buildKomorebiFFmpegArgs(paramsBlur, outBlur, [], true, { hasVideo: true, hasAudio: true, durationSec: 1.5 });
		assert.ok(blurArgs.includes('-filter_complex') && blurArgs[blurArgs.indexOf('-filter_complex') + 1].includes('boxblur='), 'Privacy blur must emit filter_complex with boxblur');
		const blurRun = spawnSync(ffmpegPath, blurArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(blurRun.status, 0, `Privacy blur encode failed: ${blurRun.stderr}`);
		assert.ok(fs.existsSync(outBlur) && fs.statSync(outBlur).size > 0);
		console.log('PASS real FFmpeg privacy blur box (-filter_complex boxblur + overlay)');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL M4 PRO FILTERS & 2-PASS TESTS PASSED');
process.exit(0);
