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
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	buildKomorebiVideoParams,
	buildKomorebiFFmpegArgs,
} = require(path.join(rootDir, 'src/common/komorebiPresets.ts'));
const { validateAndFixKomorebiVideoPreset } = require(path.join(rootDir, 'src/common/komorebiValidator.ts'));
const { diagnoseKomorebiMedia } = require(path.join(rootDir, 'src/common/komorebiDoctor.ts'));
const { WatchFolderManager } = require(path.join(rootDir, 'src/backend/watchFolderManager.ts'));
const { FFBoxService } = require(path.join(rootDir, 'src/backend/FFBoxService.ts'));
const { TaskStatus } = require(path.join(rootDir, 'src/common/types.ts'));

const walkFiles = (dir, exts, out = []) => {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, exts, out);
		else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
	}
	return out;
};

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

	// Full-repo static guard: ZERO server.bridge / currentServer.bridge references & ZERO nonexistent nodeBridge.openFileDialog calls
	const vueAndTsFiles = walkFiles(path.join(rootDir, 'src/renderer/src'), ['.vue', '.ts', '.tsx']);
	for (const f of vueAndTsFiles) {
		const src = fs.readFileSync(f, 'utf8');
		assert.equal(/(?:currentServer|server)\??\.bridge\./.test(src), false, `Found forbidden .bridge. call in ${f} — must use .entity.`);
		assert.equal(/nodeBridge\.openFileDialog\b/.test(src), false, `Found nonexistent nodeBridge.openFileDialog in ${f} — must use showOpenDialog`);
	}

	// Single Start button guard & experienceMode persistence guard
	const listAreaSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ListArea/ListArea.vue'), 'utf8');
	assert.equal(listAreaSrc.includes('handleToolbarToggleQueue'), false, 'Duplicate start queue button must be removed from ListArea.vue');
	const paraBoxSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ParaBox/ParaBox.vue'), 'utf8');
	assert.ok(paraBoxSrc.includes('applyFrontendSettings(true)'), 'ParaBox must persist experienceMode changes');
	const eventsSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/logic/eventsHandler.tsx'), 'utf8');
	assert.ok(eventsSrc.includes('cancelPowerCountdown()'), 'New queue start must immediately cancel pending power countdown');
	const updaterSrc = fs.readFileSync(path.join(rootDir, 'src/main/updater.ts'), 'utf8');
	assert.ok(updaterSrc.includes('stillDownloaded'), 'Updater re-check must preserve already-downloaded verified installer');
	const proWbSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiProWorkbench.vue'), 'utf8');
	const recipeBlock = proWbSrc.slice(proWbSrc.indexOf('const applyProRecipe'), proWbSrc.indexOf('const applyColorStandard'));
	assert.ok(!recipeBlock.includes('Object.assign(appStore.komorebi.video'), 'Pro recipes must replace video preset cleanly without leaving stale crop/fade fields');
	console.log('PASS static guards (.entity, showOpenDialog, PopupComponent, single Start, experienceMode, power cancel, updater preserve, clean Pro recipes)');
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

	// Codec <-> Profile guard + Audio copy + fade-out guard
	const badProfile = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		codec: 'hevc',
		proCodec: { profile: 'baseline' },
		audioCodec: 'copy',
		audioFadeOutSec: 1.5,
	});
	assert.equal(badProfile.preset.proCodec?.profile, 'auto', 'HEVC must clear invalid H.264 baseline profile');
	assert.notEqual(badProfile.preset.audioCodec, 'copy', 'audioFadeOutSec must auto-switch audioCodec away from copy');

	// Media Doctor HDR-active confirmation card
	const hdrActiveDiag = diagnoseKomorebiMedia({
		workflow: 'video-compress',
		hints: { hasVideo: true, hasAudio: true, videoIsHdr: true, videoCodec: 'hevc', videoWidth: 1920, videoHeight: 1080 },
		videoPreset: { ...defaultKomorebiVideoPreset, codec: 'h264', hdrToSdr: true },
		audioPreset: defaultKomorebiAudioPreset,
		remuxPreset: defaultKomorebiRemuxPreset,
	});
	assert.ok(hdrActiveDiag.some((d) => d.id === 'hdr-tonemap-active'), 'Doctor must show confirmation card when HDR video is loaded and hdrToSdr is already enabled');
	console.log('PASS Pro Workbench auto-correction rules (Baseline/VBV/CBR/4:4:4/HDR-SDR/Profile/Copy+FadeOut) & HDR-active Doctor card');
}

// 2B. WatchFolderManager retry-on-failure + >200 non-media file crowding guard
{
	const wfRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-wf-fix-'));
	const watchDir = path.join(wfRoot, 'in');
	const outDir = path.join(wfRoot, 'out');
	fs.mkdirSync(watchDir, { recursive: true });
	fs.mkdirSync(outDir, { recursive: true });
	try {
		for (let i = 0; i < 210; i++) {
			fs.writeFileSync(path.join(watchDir, `aaa_junk_${String(i).padStart(3, '0')}.txt`), 'noise');
		}
		const videoFile = path.join(watchDir, 'zzz_clip.mp4');
		fs.writeFileSync(videoFile, 'fake-mp4-data');
		let callCount = 0;
		const mgr = new WatchFolderManager(async () => {
			callCount++;
			if (callCount === 1) throw new Error('transient enqueue error');
		});
		mgr.setRules([{ id: 'r1', enabled: true, watchDir, outputDir: outDir, workflow: 'video-compress', stableSeconds: 1 }]);
		const t0 = Date.now();
		await mgr.scanOnce(t0); // register pending
		const firstTry = await mgr.scanOnce(t0 + 2000); // fails transiently
		assert.equal(firstTry.length, 0, 'Failed trigger must not report as triggered');
		const retryTry = await mgr.scanOnce(t0 + 4000); // retries & succeeds!
		assert.equal(retryTry.length, 1, 'Transient failure must be retried and video past 210 junk files must be discovered');
		assert.equal(path.basename(retryTry[0]), 'zzz_clip.mp4');
		mgr.stop();
		console.log('PASS WatchFolderManager retry-on-failure & non-media crowding fix');
	} finally {
		fs.rmSync(wfRoot, { recursive: true, force: true });
	}
}

// 2C. FFBoxService setParameters auto-resets finished/error tasks to idle
{
	const svc = new FFBoxService();
	const dummyParams = buildKomorebiVideoParams(['C:/nonexistent/demo.mp4'], defaultKomorebiVideoPreset);
	const taskId = await svc.taskAdd('demo', dummyParams);
	svc.tasklist[taskId].status = TaskStatus.finished;
	await svc.setParameters([taskId], [buildKomorebiVideoParams(['C:/nonexistent/demo.mp4'], { ...defaultKomorebiVideoPreset, quality: 3 })]);
	assert.equal(svc.tasklist[taskId].status, TaskStatus.idle, 'Modifying parameters on a finished task must auto-reset it to idle');
	svc.stopWatchFolders();
	console.log('PASS FFBoxService setParameters auto-reset finished -> idle');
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

		// 3D. Douyin 9:16 + Tiny quality (quality=4) + audioLoudnorm must keep AAC <= 48000 Hz & non-silent!
		const ffprobePath = path.join(rootDir, 'tools', 'ffprobe.exe');
		const outDouyin = path.join(tempDir, 'out_douyin_tiny.mp4');
		const douyinPreset = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			quality: 4,
			pixelFormat: '8bit',
			aspectRatio: '9:16',
			resolution: 'source',
			scaleMode: 'crop',
			audioLoudnorm: true,
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
		}, { sourceWidth: 320, sourceHeight: 180, sourceDurationSec: 2.0 }).preset;
		const douyinParams = buildKomorebiVideoParams([fixture], douyinPreset);
		const douyinArgs = buildKomorebiFFmpegArgs(douyinParams, outDouyin, [], true, { hasVideo: true, hasAudio: true, durationSec: 2.0, videoWidth: 320, videoHeight: 180, audioSampleRate: 44100 });
		assert.ok(douyinArgs.includes('-ar'), 'loudnorm must explicitly emit -ar to avoid 96kHz AAC silent playback');
		const rDouyin = spawnSync(ffmpegPath, douyinArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(rDouyin.status, 0, `Douyin tiny + loudnorm encode failed: ${rDouyin.stderr}`);
		const probeAudio = spawnSync(ffprobePath, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate', '-of', 'default=nw=1', outDouyin], { encoding: 'utf8', windowsHide: true });
		assert.equal(probeAudio.status, 0);
		assert.ok(probeAudio.stdout.includes('codec_name=aac'), `Expected AAC audio, got: ${probeAudio.stdout}`);
		const srMatch = probeAudio.stdout.match(/sample_rate=(\d+)/);
		assert.ok(srMatch && Number(srMatch[1]) <= 48000, `AAC sample_rate must be <= 48000 Hz (got ${srMatch?.[1]})`);
		console.log(`PASS real FFmpeg Douyin 9:16 + Tiny + loudnorm preserves AAC @ ${srMatch[1]} Hz (no 96kHz silent bug)`);

		// 3E. Source-space privacy masks + Crop + Rotate 90 + Scale (bot-caught offset/crash regression)
		const outMaskTransform = path.join(tempDir, 'out_mask_crop_rotate_scale.mp4');
		const maskTransformPreset = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			// Box at x=200,y=100,w=100,h=60 fits 320x180 source, would crash if applied AFTER crop 240x160 / rotate 90 / scale 120p!
			privacyBoxes: [
				{ x: 200, y: 100, width: 100, height: 60, style: 'mosaic', strength: 6 },
				{ x: 20, y: 20, width: 80, height: 48, style: 'blur', strength: 5 },
				{ x: 120, y: 80, width: 60, height: 40, style: 'solid', strength: 5 },
			],
			cropRect: { x: 40, y: 10, width: 240, height: 160 },
			rotate: '90',
			resolution: '120p',
		}, { sourceWidth: 320, sourceHeight: 180 }).preset;
		const mtParams = buildKomorebiVideoParams([fixture], maskTransformPreset);
		const mtArgs = buildKomorebiFFmpegArgs(mtParams, outMaskTransform, [], true, { hasVideo: true, hasAudio: true, durationSec: 2.0, videoWidth: 320, videoHeight: 180 });
		const fcStr = mtArgs[mtArgs.indexOf('-filter_complex') + 1] || '';
		assert.ok(fcStr.indexOf('overlay=200:100') < fcStr.indexOf('transpose=1'), 'Privacy masks must run in source coordinates BEFORE crop/rotate/scale');
		const rMt = spawnSync(ffmpegPath, mtArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(rMt.status, 0, `Privacy mask + crop + rotate + scale encode failed: ${rMt.stderr}`);
		assert.ok(fs.existsSync(outMaskTransform) && fs.statSync(outMaskTransform).size > 0);
		console.log('PASS real FFmpeg source-space Privacy Masks + Crop + Rotate 90° + Scale');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL PRO WORKBENCH & VISUAL EDITOR TESTS PASSED');
process.exit(0);
