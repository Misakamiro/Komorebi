import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = Module.createRequire(import.meta.url);
const ts = require(path.join(root, 'node_modules', 'typescript'));

const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function resolveKomorebiAlias(request, parent, isMain, options) {
	if (request.startsWith('@common/')) {
		return path.join(root, 'src', 'common', `${request.slice('@common/'.length)}.ts`);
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
	});
	module._compile(output.outputText, filename);
};

const ffmpegPath = path.join(root, 'tools', 'ffmpeg.exe');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-v5435-audit-'));

try {
	const presetsMod = require(path.join(root, 'src', 'common', 'komorebiPresets.ts'));
	const typesMod = require(path.join(root, 'src', 'common', 'types.ts'));
	const ffmpegInvokeMod = require(path.join(root, 'src', 'backend', 'FFmpegInvoke.ts'));
	const ncmInvokeMod = require(path.join(root, 'src', 'backend', 'NcmDumpInvoke.ts'));
	const serviceMod = require(path.join(root, 'src', 'backend', 'FFBoxService.ts'));
	const watchMod = require(path.join(root, 'src', 'backend', 'watchFolderManager.ts'));
	const webhookMod = require(path.join(root, 'src', 'backend', 'utils', 'webhookManager.ts'));
	const updaterMod = require(path.join(root, 'src', 'main', 'updater.ts'));

	// 1. Signal-killed FFmpeg / NcmDump (code === null) MUST report non-zero exitCode & 'failed'
	{
		const killerScript = 'setTimeout(() => {}, 15000);';
		const ff = new ffmpegInvokeMod.FFmpeg(process.execPath, 0, ['-e', killerScript]);
		const res = await new Promise((resolve) => {
			ff.on('closed', (exitCode, runningResult) => resolve({ exitCode, runningResult }));
			setTimeout(() => {
				try { ff.process?.kill('SIGKILL'); } catch {}
			}, 120);
		});
		assert.notEqual(res.exitCode, 0, 'Signal-killed FFmpeg MUST NOT emit exitCode 0');
		assert.equal(res.runningResult, 'failed', 'Unrequested signal-kill MUST set runningResult="failed"');

		const ncm = new ncmInvokeMod.NcmDump(process.execPath, ['-e', killerScript]);
		const ncmRes = await new Promise((resolve) => {
			ncm.on('closed', (exitCode, runningResult) => resolve({ exitCode, runningResult }));
			setTimeout(() => {
				try { ncm.process?.kill('SIGKILL'); } catch {}
			}, 120);
		});
		assert.notEqual(ncmRes.exitCode, 0, 'Signal-killed NcmDump MUST NOT emit exitCode 0');
		assert.equal(ncmRes.runningResult, 'failed', 'Unrequested signal-kill on NcmDump MUST set runningResult="failed"');
		console.log('PASS 1: Signal-killed FFmpeg & NcmDump emit non-zero exitCode and failed status');
	}

	// 2. HDR transfer detection: BT.2020 SDR MUST NOT be misclassified as PQ; PQ and HLG detected accurately
	{
		const sdrBt2020 = presetsMod.detectKomorebiHdrTransfer('yuv420p10le(tv, bt2020nc/bt2020/bt709)');
		assert.equal(sdrBt2020.isHdr, false, 'BT.2020 SDR must NOT be flagged as HDR');
		assert.equal(sdrBt2020.transfer, undefined);

		const pq = presetsMod.detectKomorebiHdrTransfer('yuv420p10le(tv, bt2020nc/bt2020/smpte2084)');
		assert.equal(pq.isHdr, true);
		assert.equal(pq.transfer, 'smpte2084');

		const hlg = presetsMod.detectKomorebiHdrTransfer('yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67)');
		assert.equal(hlg.isHdr, true);
		assert.equal(hlg.transfer, 'arib-std-b67');

		const hintsSdr = presetsMod.getKomorebiMediaHints({
			streams: [{ type: 'Video', codec: 'hevc', infoText: 'hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/bt709), 1920x1080' }],
		});
		assert.equal(hintsSdr.videoIsHdr, false, 'getKomorebiMediaHints must not flag BT.2020 SDR as HDR');
		console.log('PASS 2: HDR transfer-only detection (BT.2020 SDR vs PQ vs HLG)');
	}

	// 3. setParameters returns per-task appliedIds & skipped (rejecting running/active tasks explicitly)
	{
		const svc = Object.create(serviceMod.FFBoxService.prototype);
		svc.tasklist = [];
		svc.progressOutputSizeProbe = new Map();
		svc.emitTaskUpdate = () => {};
		svc.cleanupTwoPassState = () => {};
		svc.buildTaskFFmpegArgs = () => [];
		svc.buildRemoteTaskFFmpegArgs = () => [];

		const baseParams = presetsMod.buildKomorebiVideoParams(['C:/tmp/a.mp4'], presetsMod.defaultKomorebiVideoPreset);
		svc.tasklist[0] = { taskName: 'idle_task', status: typesMod.TaskStatus.idle, kind: 'ffmpeg', after: JSON.parse(JSON.stringify(baseParams)), outputFiles: [], errorInfo: [], progressLog: { time: [], frame: [], size: [], lastStarted: 0, elapsed: 0, lastPaused: 0 } };
		svc.tasklist[1] = { taskName: 'running_task', status: typesMod.TaskStatus.running, kind: 'ffmpeg', after: JSON.parse(JSON.stringify(baseParams)), outputFiles: [], errorInfo: [], progressLog: { time: [], frame: [], size: [], lastStarted: 0, elapsed: 0, lastPaused: 0 } };

		const res = await svc.setParameters([0, 1, 99], [baseParams, baseParams, baseParams]);
		assert.deepEqual(res.appliedIds, [0], 'Only idle task 0 should be in appliedIds');
		assert.deepEqual(res.skipped, [
			{ taskId: 1, reason: 'active' },
			{ taskId: 99, reason: 'missing' },
		], 'Running task 1 and missing task 99 must be reported in skipped with exact reasons');
		console.log('PASS 3: setParameters returns exact appliedIds & skipped reasons');
	}

	// 4. Remote task sandbox sanitization & audio-only remux lossless -c:v copy preservation
	{
		const svc = Object.create(serviceMod.FFBoxService.prototype);
		svc.setNotification = () => {};
		svc.getPrimaryInputInfo = () => ({
			streams: [
				{ type: 'Video', codec: 'h264', infoText: 'h264, yuv420p, 1920x1080' },
				{ type: 'Audio', codec: 'pcm_s16le', infoText: 'pcm_s16le, 48000 Hz, stereo' },
			],
		});

		const dirtyRemote = presetsMod.buildKomorebiVideoParams(['uploaded.mp4'], {
			...presetsMod.defaultKomorebiVideoPreset,
			extraFfmpegArgs: '-threads 2',
			burnSubtitleMode: 'external',
			externalSubtitlePath: 'C:/Windows/secret.srt',
			watermark: { mode: 'image', imagePath: 'C:/secret/logo.png' },
		});
		dirtyRemote.input.files[0].custom = '-i C:/Windows/win.ini';
		dirtyRemote.outputs[0].mux.custom = 'C:/evil.mp4';
		const cleaned = svc.sanitizeRemoteOutputParams(dirtyRemote);
		assert.equal(cleaned.input.files[0].custom, '', 'Remote input.custom must be stripped');
		assert.equal(cleaned.outputs[0].mux.custom, '', 'Remote mux.custom must be stripped');
		assert.equal(cleaned.extra.komorebiPreset.extraFfmpegArgs, '', 'Remote extraFfmpegArgs must be stripped');
		assert.equal(cleaned.extra.komorebiPreset.burnSubtitleMode, 'none', 'Remote non-cache externalSubtitlePath must be disabled');
		assert.equal(cleaned.extra.komorebiPreset.watermark.mode, 'none', 'Remote non-cache watermark.imagePath must be disabled');

		// Audio-only remux incompatibility (H.264 + FLAC -> MP4) must NOT set komorebiFallbackTried = true
		const remuxParams = presetsMod.buildKomorebiRemuxParams(['C:/in.mkv'], {
			...presetsMod.defaultKomorebiRemuxPreset,
			container: 'mp4',
		});
		const remuxTask = { taskName: 'remux_audio', after: remuxParams };
		svc.normalizeKomorebiTaskBeforeStart(0, remuxTask);
		assert.equal(Boolean(remuxTask.after.extra.komorebiFallbackTried), false, 'Audio-only remux incompatibility must NOT disable lossless -c:v copy');
		const remuxHints = presetsMod.getKomorebiMediaHints(svc.getPrimaryInputInfo());
		const remuxArgs = presetsMod.buildKomorebiFFmpegArgs(remuxTask.after, 'C:/out.mp4', [], true, remuxHints);
		const cvIdx = remuxArgs.indexOf('-c:v');
		assert.equal(remuxArgs[cvIdx + 1], 'copy', 'Remux with H.264 + FLAC -> MP4 must use lossless -c:v copy');
		const caIdx = remuxArgs.indexOf('-c:a');
		assert.equal(remuxArgs[caIdx + 1], 'aac', 'Remux with H.264 + FLAC -> MP4 must transcode audio to aac');
		console.log('PASS 4: Remote task sandbox sanitization & audio-only remux lossless -c:v copy');
	}

	// 5. Real FFmpeg: concatMediaFiles silent-first + audio-second preserves audio track; runPreviewEncode target-size uses full export duration
	{
		assert.equal(fs.existsSync(ffmpegPath), true, 'tools/ffmpeg.exe must exist');
		const silentClip = path.join(tmpDir, 'part1_silent.mp4');
		const soundClip = path.join(tmpDir, 'part2_audio.mp4');
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=24:duration=1',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', silentClip,
		]);
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=24:duration=1',
			'-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', soundClip,
		]);
		const svc = Object.create(serviceMod.FFBoxService.prototype);
		svc.readyPromise = Promise.resolve();
		svc.ffmpegPath = ffmpegPath;
		svc.tasklist = [];
		svc.getAvailableEncoderNames = () => [];

		const mergedOut = path.join(tmpDir, 'merged_with_audio.mp4');
		const concatRes = await svc.concatMediaFiles({ inputs: [silentClip, soundClip], outputPath: mergedOut });
		assert.equal(concatRes.mode, 'reencode', 'Mismatched silent+audio clips MUST skip stream copy and use reencode');
		const probeMerged = await svc.runFfmpegCapture(['-hide_banner', '-i', mergedOut], 8000);
		assert.match(probeMerged.stderr, /Stream #\d+:\d+[^\r\n]*Audio:/i, 'Merged output MUST preserve audio stream when part 1 is silent and part 2 has audio');

		// 5b. runPreviewEncode target-size bitrate must scale by full export duration (e.g. 60s), NOT 5s sample length!
		const sixtySecClip = path.join(tmpDir, 'clip_60s.mp4');
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'color=c=blue:size=160x120:rate=10:duration=60',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-pix_fmt', 'yuv420p', sixtySecClip,
		]);
		const capturedArgs = [];
		const origRunFfmpeg = svc.runFfmpegCapture.bind(svc);
		svc.runFfmpegCapture = async (args, timeoutMs) => {
			if (Array.isArray(args) && args.includes('-b:v')) {
				capturedArgs.push([...args]);
			}
			return origRunFfmpeg(args, timeoutMs);
		};
		const prevRes = await svc.runPreviewEncode({
			filePath: sixtySecClip,
			preset: {
				...presetsMod.defaultKomorebiVideoPreset,
				container: 'mp4',
				codec: 'h264',
				hardwareEncoder: 'cpu',
				audioSource: 'none',
				rateControlMode: 'target-size',
				targetSizeMB: 20,
			},
			startSec: 5,
			durationSec: 5,
		});
		assert.ok(prevRes.clipBytes > 0 && capturedArgs.length >= 1, 'Preview encode must run with -b:v');
		const bvIdx = capturedArgs[0].indexOf('-b:v');
		const bvKbps = parseInt(capturedArgs[0][bvIdx + 1], 10);
		assert.ok(bvKbps >= 2000 && bvKbps <= 3200, `Expected ~2594 kbps for 60s/20MB target-size preview, got ${bvKbps} kbps`);
		console.log(`PASS 5: Real FFmpeg silent+audio concat & target-size 5s preview bitrate (${bvKbps} kbps)`);
	}

	// 6. WatchFolderManager: baseline >20,000 non-media files still marks trailing old MP4; in-place watchDir change prunes old pending
	{
		const dirA = path.join(tmpDir, 'wf_dir_a');
		const dirB = path.join(tmpDir, 'wf_dir_b');
		const outDir = path.join(tmpDir, 'wf_out');
		fs.mkdirSync(dirA, { recursive: true });
		fs.mkdirSync(dirB, { recursive: true });
		fs.mkdirSync(outDir, { recursive: true });

		// 6a. In-place watchDir change A -> B must prune pending files from A
		const pendingA = path.join(dirA, 'waiting.mp4');
		fs.writeFileSync(pendingA, Buffer.alloc(1024, 1));
		const triggered = [];
		const mgr = new watchMod.WatchFolderManager(async (fp) => { triggered.push(fp); });
		mgr.setRules([{ id: 'r1', enabled: true, watchDir: dirA, outputDir: outDir, workflow: 'video-compress', stableSeconds: 1 }]);
		await mgr.scanOnce(1000); // marks waiting.mp4 pending in dirA
		// Switch same rule id from dirA to dirB
		mgr.setRules([{ id: 'r1', enabled: true, watchDir: dirB, outputDir: outDir, workflow: 'video-compress', stableSeconds: 1 }]);
		await mgr.scanOnce(3000);
		assert.equal(triggered.length, 0, 'Changing watchDir from A to B MUST NOT trigger stale pending files from A');

		// 6b. markExistingFilesAsSeen skips non-media files when counting baseline cap (verify via source + 20,005 entries simulation)
		const bigDir = path.join(tmpDir, 'wf_big');
		fs.mkdirSync(bigDir, { recursive: true });
		for (let i = 0; i < 20005; i++) {
			fs.writeFileSync(path.join(bigDir, `${String(i).padStart(5, '0')}.txt`), '');
		}
		const oldTailMp4 = path.join(bigDir, 'zzz_old_tail.mp4');
		fs.writeFileSync(oldTailMp4, Buffer.alloc(1024, 7));
		mgr.setRules([{ id: 'r2', enabled: true, watchDir: bigDir, outputDir: outDir, workflow: 'video-compress', stableSeconds: 1 }]);
		mgr.markExistingFilesAsSeen(bigDir, false, 4, 'r2', 'video-compress');
		await mgr.scanOnce(1000);
		await mgr.scanOnce(3000);
		await mgr.scanOnce(5000);
		mgr.stop();
		assert.equal(triggered.includes(oldTailMp4), false, 'Old MP4 past 20,000 text files MUST be baselined and NOT triggered as new');
		console.log('PASS 6: WatchFolderManager in-place watchDir prune & >20,000 non-media baseline');
	}

	// 7. WebhookManager validation + failureCount reset, Updater html_url sanitization, setCmdText >512KB, & renderer invariants
	{
		const wm = new webhookMod.WebhookManager();
		assert.throws(() => wm.create({
			name: 'bad',
			url: 'https://example.com/hook',
			events: ['task.completed'],
			filter: { task_id: 123 },
		}), /array of numbers/i, 'Non-array filter.task_id must be rejected');

		const created = wm.create({
			name: 'ok',
			url: 'https://example.com/hook',
			events: ['task.completed'],
			filter: { task_id: [1, 2] },
		});
		created.failureCount = 3;
		created.enabled = false;
		const updated = wm.update(created.id, { enabled: true });
		assert.equal(updated.failureCount, 0, 'Re-enabling webhook must reset failureCount to 0');
		wm.delete(created.id);

		// Updater release.html_url sanitization
		assert.equal(
			updaterMod.sanitizeReleaseHtmlUrl('https://evil-phishing.example/Komorebi.exe'),
			'https://github.com/Misakamiro/Komorebi/releases',
			'Phishing html_url from untrusted mirror must fall back to official Releases URL',
		);
		assert.equal(
			updaterMod.sanitizeReleaseHtmlUrl('https://github.com/Misakamiro/Komorebi/releases/tag/v5.43.5'),
			'https://github.com/Misakamiro/Komorebi/releases/tag/v5.43.5',
		);

		// setCmdText >512KB dynamic entry.start check
		const svc = Object.create(serviceMod.FFBoxService.prototype);
		svc.tasklist = [{ cmdData: 'x'.repeat(512 * 1024 - 4) }];
		svc.cmdUpdateThrottleTimers = new Map();
		const emitted = [];
		svc.emit = (ev, payload) => { if (ev === 'cmdUpdate') emitted.push(payload.content); };
		svc.setCmdText(0, 'FIRST');
		svc.setCmdText(0, 'SECOND_LINE_AFTER_TRIM');
		await new Promise((r) => setTimeout(r, 180));
		assert.ok(emitted.some((c) => c.includes('SECOND_LINE_AFTER_TRIM')), 'Throttled log line past 512KB MUST still be emitted');

		// Static invariants for critical main/renderer fixes
		const mainIdx = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
		assert.match(mainIdx, /atimeMs:\s*stats\.atimeMs/, 'getLocalFileStats must return plain IPC-serializable ms timestamps');
		const msgboxCss = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'components', 'Msgbox', 'MsgboxComponent.module.less'), 'utf8');
		const zMatch = msgboxCss.match(/z-index:\s*(\d+)/);
		assert.ok(zMatch && Number(zMatch[1]) >= 1500, 'Msgbox z-index must be >= 1500 above modals');
		const veSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'App', 'MainFrame', 'MainArea', 'ParaBox', 'KomorebiVisualEditor.vue'), 'utf8');
		assert.match(veSrc, /props\.saveHandler/, 'VisualEditor must await saveHandler confirmation before closing');
		const labSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'App', 'MainFrame', 'MainArea', 'ParaBox', 'KomorebiPreviewLab.vue'), 'utf8');
		assert.match(labSrc, /workingPreset/, 'PreviewLab must use isolated workingPreset draft');
		console.log('PASS 7: WebhookManager, Updater html_url, setCmdText >512KB & renderer invariants');
	}

	console.log('ALL V5.43.5 AUDIT TESTS PASSED');
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}
