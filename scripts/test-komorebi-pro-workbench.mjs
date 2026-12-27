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

// 1. Static regression check for Screenshot 2 bug (PopupComponent.vue)
{
	const popupSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/components/Popup/PopupComponent.vue'), 'utf8');
	assert.equal(/\bh\(\s*Fragment/.test(popupSrc), false, 'PopupComponent must not call unimported h(Fragment)');
	assert.ok(popupSrc.includes('position: fixed;'), 'PopupComponent must use fixed positioning');
	assert.ok(popupSrc.includes('white-space: pre-line;'), 'PopupComponent must preserve newlines with CSS');
	assert.ok(popupSrc.includes('{{ displayMessage }}'), 'PopupComponent must directly render displayMessage text');

	// Simple mode must handle NCM workflow cleanly via applyKomorebiNcmPreset
	const simpleSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiSimpleWizard.vue'), 'utf8');
	assert.ok(simpleSrc.includes("applyKomorebiNcmPreset"), 'Simple mode must support NCM workflow via applyKomorebiNcmPreset');
	assert.ok(simpleSrc.includes("safeSwitchWorkflow"), 'Simple mode must guard cross-workflow switching');
	console.log('PASS PopupComponent empty-toast fix & Simple Mode NCM workflow guard');
}

// 2. Pro Workbench auto-correction rules
{
	const baselineFix = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		codec: 'h264',
		proCodec: { profile: 'baseline', bframes: 4, maxrateKbps: 1000, privateEncoderParams: 'psy-rd=1.5; rm -rf /' },
		rateControlMode: 'cbr',
		targetVideoBitrateKbps: 0,
	});
	assert.equal(baselineFix.preset.proCodec?.bframes, 0, 'Baseline profile must zero out B-frames');
	assert.equal(baselineFix.preset.targetVideoBitrateKbps, 4000, 'CBR without bitrate must populate default 4000k');
	assert.equal(baselineFix.preset.proCodec?.maxrateKbps, 4000, 'VBV maxrate must not be lower than target bitrate');
	assert.equal(baselineFix.preset.proCodec?.privateEncoderParams?.includes(';'), false, 'Private params must be sanitized');

	const pixFmtHw = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		codec: 'hevc',
		hardwareEncoder: 'nvidia',
		proPixelFormat: 'yuv444p10le',
		hdrToSdr: true,
		color: { primaries: 'bt2020', transfer: 'smpte2084', matrix: 'bt2020nc', range: 'tv' },
	});
	assert.equal(pixFmtHw.preset.hardwareEncoder, 'cpu', '4:4:4 10-bit must auto-fallback to CPU');
	assert.equal(pixFmtHw.preset.color?.primaries, 'bt709', 'HDR->SDR must sync color primaries to bt709');
	assert.equal(pixFmtHw.preset.color?.transfer, 'bt709', 'HDR->SDR must sync color transfer to bt709');
	console.log('PASS Pro Workbench auto-correction rules (Baseline/VBV/CBR/4:4:4/HDR-SDR)');
}

// 3. Real FFmpeg smoke tests: Multi-box Blur+Mosaic+Solid + Free Watermark + Pro CQP/CBR/eq/lanczos/LUFS
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-pro-wb-'));
	try {
		const fixture = path.join(tempDir, 'src.mp4');
		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2.0:r=24',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.0',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
			fixture,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Fixture failed: ${gen.stderr}`);

		// 3A. Multi-region Privacy Mask (Gaussian Blur + Pixel Mosaic + Solid Bar) + Free Percentage Chinese Watermark
		const outMask = path.join(tempDir, 'out_masks.mp4');
		const maskPreset = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			privacyBoxes: [
				{ x: 10, y: 10, width: 80, height: 48, style: 'blur', strength: 6 },
				{ x: 110, y: 20, width: 90, height: 50, style: 'mosaic', strength: 5 },
				{ x: 210, y: 120, width: 96, height: 32, style: 'solid', strength: 5 },
			],
			watermark: {
				mode: 'text',
				text: 'Komorebi 自由水印',
				xPercent: 50,
				yPercent: 85,
				color: '#ffff00',
				opacity: 0.85,
				fontSize: 20,
			},
		}, { sourceWidth: 320, sourceHeight: 180 }).preset;
		const maskParams = buildKomorebiVideoParams([fixture], maskPreset);
		const maskArgs = buildKomorebiFFmpegArgs(maskParams, outMask, [], true, { hasVideo: true, hasAudio: true, durationSec: 2.0, videoWidth: 320, videoHeight: 180 });
		const fc = maskArgs[maskArgs.indexOf('-filter_complex') + 1] || '';
		assert.ok(fc.includes('boxblur=') && fc.includes('flags=neighbor') && fc.includes('drawbox=') && fc.includes('drawtext='), `Expected blur+mosaic+solid+drawtext in filtergraph: ${fc}`);
		const rMask = spawnSync(ffmpegPath, maskArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(rMask.status, 0, `Multi-box privacy + free watermark encode failed: ${rMask.stderr}`);
		assert.ok(fs.existsSync(outMask) && fs.statSync(outMask).size > 0);
		console.log('PASS real FFmpeg multi-box Blur + Mosaic + Solid Bar + free-drag Chinese watermark');

		// 3B. Pro CQP + Profile/Level/GOP/B-Frames/Refs + Lanczos + eq Color + BT.709 Tags + Custom -14 LUFS + Fade-Out
		const outPro = path.join(tempDir, 'out_pro_cqp.mp4');
		const proPreset = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			rateControlMode: 'cqp',
			resolution: '240p',
			scaleAlgorithm: 'lanczos',
			proCodec: { nativePreset: 'veryfast', profile: 'high', level: '4.1', tune: 'film', cqpValue: 22, gopFrames: 48, keyintMin: 24, bframes: 2, refs: 3 },
			color: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', range: 'tv', brightness: 0.04, contrast: 1.1, saturation: 1.15, gamma: 1.0 },
			audioLoudnorm: true,
			loudnormTargetI: -14,
			loudnormTruePeak: -1.0,
			audioFadeOutSec: 0.5,
			keepChapters: false,
			maxMuxingQueueSize: 4096,
		}, { sourceWidth: 320, sourceHeight: 180, sourceDurationSec: 2.0 }).preset;
		const proParams = buildKomorebiVideoParams([fixture], proPreset);
		const proArgs = buildKomorebiFFmpegArgs(proParams, outPro, [], true, { hasVideo: true, hasAudio: true, durationSec: 2.0, videoWidth: 320, videoHeight: 180 });
		assert.ok(proArgs.includes('-qp') && proArgs.includes('-profile:v') && proArgs.includes('-color_primaries') && proArgs.includes('-max_muxing_queue_size'));
		assert.ok((proArgs[proArgs.indexOf('-vf') + 1] || '').includes('flags=lanczos') && (proArgs[proArgs.indexOf('-vf') + 1] || '').includes('eq='));
		assert.ok((proArgs[proArgs.indexOf('-af') + 1] || '').includes('loudnorm=I=-14') && (proArgs[proArgs.indexOf('-af') + 1] || '').includes('afade=t=out'));
		const rPro = spawnSync(ffmpegPath, proArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(rPro.status, 0, `Pro CQP+Lanczos+eq+BT.709+LUFS encode failed: ${rPro.stderr}`);
		assert.ok(fs.existsSync(outPro) && fs.statSync(outPro).size > 0);
		console.log('PASS real FFmpeg Pro CQP + Profile/Level/GOP/B-frames + Lanczos + eq + BT.709 + -14 LUFS + Fade-Out');

		// 3C. Pro CBR + VBV + yuv422p10le libx265 (aq-mode=3, no-sao=1)
		const outCbr = path.join(tempDir, 'out_cbr_hevc.mkv');
		const cbrPreset = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			codec: 'hevc',
			container: 'mkv',
			hardwareEncoder: 'cpu',
			rateControlMode: 'cbr',
			targetVideoBitrateKbps: 1500,
			proPixelFormat: 'yuv422p10le',
			proCodec: { nativePreset: 'ultrafast', maxrateKbps: 1500, bufsizeKbps: 3000, x265AqMode: 3, x265NoSao: true },
		}, { sourceWidth: 320, sourceHeight: 180 }).preset;
		const cbrParams = buildKomorebiVideoParams([fixture], cbrPreset);
		const cbrArgs = buildKomorebiFFmpegArgs(cbrParams, outCbr, [], true, { hasVideo: true, hasAudio: true, durationSec: 2.0, videoWidth: 320, videoHeight: 180 });
		assert.ok(cbrArgs.includes('yuv422p10le') && cbrArgs.includes('-minrate') && (cbrArgs[cbrArgs.indexOf('-x265-params') + 1] || '').includes('no-sao=1'));
		const rCbr = spawnSync(ffmpegPath, cbrArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(rCbr.status, 0, `Pro CBR+yuv422p10le+x265 encode failed: ${rCbr.stderr}`);
		assert.ok(fs.existsSync(outCbr) && fs.statSync(outCbr).size > 0);
		console.log('PASS real FFmpeg Pro CBR + VBV + yuv422p10le libx265 (aq-mode=3, no-sao=1)');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL PRO WORKBENCH & VISUAL EDITOR TESTS PASSED');
process.exit(0);
