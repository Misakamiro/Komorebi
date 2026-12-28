import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-v5434-hardening-'));

try {
	const presetsMod = require(path.join(root, 'src', 'common', 'komorebiPresets.ts'));
	const updaterMod = require(path.join(root, 'src', 'main', 'updater.ts'));
	const watchMod = require(path.join(root, 'src', 'backend', 'watchFolderManager.ts'));
	const serviceMod = require(path.join(root, 'src', 'backend', 'FFBoxService.ts'));

	// 1. NSIS installer.nsh must NEVER globally kill external ffmpeg/ncmdump or kill in customInit
	{
		const nsh = fs.readFileSync(path.join(root, 'config', 'installer.nsh'), 'utf8');
		assert.equal(/!macro\s+customInit\b/i.test(nsh), false, 'installer.nsh must NOT define customInit');
		assert.equal(/taskkill\s+\/F\s+\/IM\s+ffmpeg\.exe/i.test(nsh), false, 'installer.nsh must NOT globally taskkill ffmpeg.exe');
		assert.equal(/taskkill\s+\/F\s+\/IM\s+ncmdump\.exe/i.test(nsh), false, 'installer.nsh must NOT globally taskkill ncmdump.exe');
		assert.match(nsh, /!macro\s+customCheckAppRunning\b/, 'installer.nsh must hook customCheckAppRunning');
		assert.match(nsh, /!macro\s+customUnInstall\b/, 'installer.nsh must hook customUnInstall');
		assert.match(nsh, /StartsWith/, 'installer.nsh process stop must scope to $INSTDIR path prefix');
		console.log('PASS 1: NSIS installer.nsh $INSTDIR-scoped process cleanup');
	}

	// 2. Updater: official-first check beats stale mirror; mirror-only refuses unverified exe; truncation rejected; install failure rollback hook
	{
		const officialExe = Buffer.from('OFFICIAL_KOMOREBI_5_99_9_BINARY_BYTES');
		const officialSha256 = crypto.createHash('sha256').update(officialExe).digest('hex');
		const mirrorForgedExe = Buffer.from('MIRROR_FORGED_EXE_BYTES');
		const mirrorForgedSha256 = crypto.createHash('sha256').update(mirrorForgedExe).digest('hex');
		let officialHits = 0;
		let mirrorManifestHits = 0;
		let serveOfficial = true;
		let truncateAsset = false;

		const srv = http.createServer((req, res) => {
			const port = srv.address().port;
			if (req.url === '/official/update.json') {
				officialHits++;
				if (!serveOfficial) {
					res.writeHead(503);
					res.end('unavailable');
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({
					tag_name: 'v5.99.9',
					assets: [{
						name: 'Komorebi_5.99.9.exe',
						browser_download_url: `http://127.0.0.1:${port}/official/Komorebi_5.99.9.exe`,
						size: officialExe.length,
						digest: `sha256:${officialSha256}`,
					}],
				}));
				return;
			}
			if (req.url?.startsWith('/mirror/')) {
				if (req.url.includes('update.json')) {
					mirrorManifestHits++;
					res.writeHead(200, { 'Content-Type': 'application/json' });
					// Mirror returns stale version when official is up, or forged newer version when official is down
					res.end(JSON.stringify({
						tag_name: serveOfficial ? 'v5.43.2' : 'v5.99.8',
						assets: [{
							name: serveOfficial ? 'Komorebi_5.43.2.exe' : 'Komorebi_5.99.8.exe',
							browser_download_url: `http://127.0.0.1:${port}/official/forged.exe`,
							size: mirrorForgedExe.length,
							digest: `sha256:${mirrorForgedSha256}`,
						}],
					}));
					return;
				}
				if (truncateAsset) {
					res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(officialExe.length + 50) });
					res.end(officialExe.subarray(0, 10));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(officialExe.length) });
				res.end(officialExe);
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise((r) => srv.listen(0, '127.0.0.1', r));
		try {
			const port = srv.address().port;
			const mirrorPrefix = `http://127.0.0.1:${port}/mirror/`;

			// 2a. Official-first: stale mirror v5.43.2 MUST NOT mask official v5.99.9
			const upd1 = new updaterMod.KomorebiUpdater({
				manifestUrl: `http://127.0.0.1:${port}/official/update.json`,
				apiUrl: `http://127.0.0.1:${port}/api-404`,
				currentVersion: '5.43.4',
				installMode: 'installer',
				downloadDir: path.join(tmpDir, 'upd1'),
				allowLoopbackForTest: true,
			});
			const st1 = await upd1.checkForUpdates(mirrorPrefix);
			assert.equal(st1.status, 'available');
			assert.equal(st1.latestVersion, '5.99.9', 'Official manifest v5.99.9 must beat stale mirror v5.43.2');
			assert.equal(officialHits, 1);
			assert.equal(mirrorManifestHits, 0, 'Mirror manifest should not even be queried when official succeeds');

			// 2b. Truncated download rejected
			truncateAsset = true;
			const truncRes = await upd1.downloadUpdate(mirrorPrefix);
			assert.equal(truncRes.status, 'error', 'Truncated download with Content-Length mismatch must fail');
			truncateAsset = false;

			// 2c. Full download + install failure rollback hook
			const okDl = await upd1.downloadUpdate(mirrorPrefix);
			assert.equal(okDl.status, 'downloaded', `Expected downloaded, got ${okDl.status}: ${okDl.errorMessage}`);
			let rollbackCalled = false;
			const badInstall = await upd1.installUpdate({
				onBeforeInstallerLaunch: async () => {},
				onLaunchInstaller: async () => 'Simulated launch failure',
				onInstallerLaunchFailed: async () => { rollbackCalled = true; },
			});
			assert.equal(badInstall.ok, false);
			assert.equal(rollbackCalled, true, 'onInstallerLaunchFailed rollback hook must run when installer launch fails');

			// 2d. Mirror-only fallback discovers update, but downloadUpdate refuses unverified .exe digest
			serveOfficial = false;
			const upd2 = new updaterMod.KomorebiUpdater({
				manifestUrl: `http://127.0.0.1:${port}/official/update.json`,
				apiUrl: `http://127.0.0.1:${port}/api-404`,
				currentVersion: '5.43.4',
				installMode: 'installer',
				downloadDir: path.join(tmpDir, 'upd2'),
				allowLoopbackForTest: true,
			});
			const st2 = await upd2.checkForUpdates(mirrorPrefix);
			assert.equal(st2.status, 'available');
			assert.equal(st2.latestVersion, '5.99.8');
			const dl2 = await upd2.downloadUpdate();
			assert.equal(dl2.status, 'error', 'Mirror-only .exe download without official checksum MUST fail closed');
		} finally {
			srv.close();
		}
		console.log('PASS 2: Updater official-first, mirror-digest fail-closed, truncation & install rollback');
	}

	// 3. NCM atomic exclusive output path claim + sibling rename commit (no overwrite under concurrency)
	{
		const svc = Object.create(serviceMod.FFBoxService.prototype);
		svc.reservedNcmOutputs = new Set();
		const ncmOutDir = path.join(tmpDir, 'ncm_atomic');
		const ncmStageDir = path.join(tmpDir, 'ncm_stage');
		fs.mkdirSync(ncmOutDir, { recursive: true });
		fs.mkdirSync(ncmStageDir, { recursive: true });

		const stageA = path.join(ncmStageDir, 'a.flac');
		const stageB = path.join(ncmStageDir, 'b.flac');
		fs.writeFileSync(stageA, Buffer.from('TRACK_A_CONTENT_111111'));
		fs.writeFileSync(stageB, Buffer.from('TRACK_B_CONTENT_222222'));
		const desired = path.join(ncmOutDir, 'song.flac');

		const [pathA, pathB] = await Promise.all([
			(async () => {
				const claimed = await svc.claimUniqueOutputPath(desired);
				await new Promise((r) => setTimeout(r, 25));
				await svc.commitStagedFileToClaimedTarget(stageA, claimed);
				return claimed;
			})(),
			(async () => {
				const claimed = await svc.claimUniqueOutputPath(desired);
				await new Promise((r) => setTimeout(r, 10));
				await svc.commitStagedFileToClaimedTarget(stageB, claimed);
				return claimed;
			})(),
		]);

		assert.notEqual(pathA.toLowerCase(), pathB.toLowerCase(), 'Concurrent NCM outputs MUST claim distinct files');
		const contents = [fs.readFileSync(pathA, 'utf8'), fs.readFileSync(pathB, 'utf8')].sort();
		assert.deepEqual(contents, ['TRACK_A_CONTENT_111111', 'TRACK_B_CONTENT_222222'], 'Both concurrent NCM outputs must preserve distinct payloads');
		assert.equal(svc.reservedNcmOutputs.size, 0, 'Reservation set must be empty after commit');
		console.log('PASS 3: Concurrent NCM atomic output claim & zero-overwrite commit');
	}

	// 4. WatchFolderManager paginated sweep reaches files past maxEntriesPerTick without starving early pending files
	{
		const wfDir = path.join(tmpDir, 'wf_paginated');
		const wfOut = path.join(tmpDir, 'wf_paginated_out');
		fs.mkdirSync(wfDir, { recursive: true });
		fs.mkdirSync(wfOut, { recursive: true });

		fs.writeFileSync(path.join(wfDir, '000_first.mp4'), Buffer.alloc(1024, 1));
		for (let i = 1; i <= 55; i++) {
			fs.writeFileSync(path.join(wfDir, `${String(i).padStart(3, '0')}_decoy.txt`), 'decoy');
		}
		fs.writeFileSync(path.join(wfDir, '999_tail.mp4'), Buffer.alloc(1024, 2));

		const triggered = [];
		const mgr = new watchMod.WatchFolderManager(
			async (fp) => { triggered.push(path.basename(fp)); },
			undefined,
			{ maxEntriesPerTick: 20, maxCandidatesPerTick: 10 },
		);
		mgr.setRules([{
			id: 'paged-rule',
			enabled: true,
			watchDir: wfDir,
			outputDir: wfOut,
			workflow: 'video-compress',
			stableSeconds: 1,
		}]);

		await mgr.scanOnce(1000);
		await mgr.scanOnce(2500); // 000_first.mp4 becomes stable while cursor sweeps middle decoys
		await mgr.scanOnce(4000); // cursor reaches 999_tail.mp4 and marks it pending
		await mgr.scanOnce(5500); // 999_tail.mp4 becomes stable and triggers
		mgr.stop();

		assert.deepEqual(triggered.sort(), ['000_first.mp4', '999_tail.mp4'], 'Paginated WatchFolderManager must discover and trigger both leading and trailing media files');
		console.log('PASS 4: WatchFolderManager paginated cursor sweep beyond per-tick entry budget');
	}

	// 5. Real FFmpeg checks: edge-clamped blur + mosaic, hardsub with 2x playbackSpeed + trimStart, and container-aware concat (.webm & .mp3)
	{
		assert.equal(fs.existsSync(ffmpegPath), true, 'tools/ffmpeg.exe must exist');
		const sampleMp4 = path.join(tmpDir, 'sample_320x240.mp4');
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=24:duration=2',
			'-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
			'-c:a', 'aac', '-shortest', sampleMp4,
		]);

		// 5a. Edge-clamped blur & mosaic boxes whose declared bw/bh exceed remaining width/height near bottom-right corner
		const maskPreset = {
			...presetsMod.defaultKomorebiVideoPreset,
			container: 'mp4',
			codec: 'h264',
			hardwareEncoder: 'cpu',
			privacyBoxes: [
				{ id: 'b1', x: 296, y: 216, width: 120, height: 120, style: 'blur', strength: 10 },
				{ id: 'b2', x: 280, y: 200, width: 120, height: 120, style: 'mosaic', strength: 8 },
			],
		};
		const maskOut = path.join(tmpDir, 'masked_edge.mp4');
		const maskParams = presetsMod.buildKomorebiVideoParams([sampleMp4], maskPreset);
		// Intentionally omit sourceWidth/sourceHeight in mediaHints to test runtime iw/ih dynamic clamping!
		const maskArgs = presetsMod.buildKomorebiFFmpegArgs(maskParams, maskOut, [], true, undefined);
		execFileSync(ffmpegPath, ['-y', ...maskArgs]);
		assert.ok(fs.statSync(maskOut).size > 0, 'Edge-clamped blur+mosaic FFmpeg output must succeed with non-zero size');

		// 5b. Hardsub with playbackSpeed=2 + trimStart=00:00:01
		const srtPath = path.join(tmpDir, 'test.srt');
		fs.writeFileSync(srtPath, '1\n00:00:00,000 --> 00:00:02,000\nKomorebi Sync Test\n', 'utf8');
		const subPreset = {
			...presetsMod.defaultKomorebiVideoPreset,
			container: 'mp4',
			codec: 'h264',
			hardwareEncoder: 'cpu',
			playbackSpeed: 2,
			trimStart: '00:00:01',
			burnSubtitleMode: 'external',
			externalSubtitlePath: srtPath,
		};
		const vfStr = presetsMod.getKomorebiVideoFilter(subPreset, 24, 'video', sampleMp4, undefined, 1);
		assert.match(vfStr, /setpts=PTS\*2\+1\/TB,subtitles=/, 'Hardsub filter must remap PTS back to source timeline when speed != 1');
		assert.match(vfStr, /,setpts=\(PTS-1\/TB\)\/2/, 'Hardsub filter must restore sped-up PTS after subtitle burn');
		const subOut = path.join(tmpDir, 'hardsub_2x.mp4');
		const subParams = presetsMod.buildKomorebiVideoParams([sampleMp4], subPreset);
		const subArgs = presetsMod.buildKomorebiFFmpegArgs(subParams, subOut, [], true, { videoFps: 24, videoWidth: 320, videoHeight: 240, hasVideo: true, hasAudio: true });
		execFileSync(ffmpegPath, ['-y', ...subArgs]);
		assert.ok(fs.statSync(subOut).size > 0, 'Hardsub at 2x speed with trimStart must render cleanly');

		// 5c. Container-aware concatMediaFiles re-encode fallback (.webm & .mp3)
		const clipA = path.join(tmpDir, 'clipA.mp4');
		const clipB = path.join(tmpDir, 'clipB.mp4');
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=24:duration=1',
			'-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipA,
		]);
		execFileSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30:duration=1',
			'-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
			'-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clipB,
		]);
		const concatSvc = Object.create(serviceMod.FFBoxService.prototype);
		concatSvc.readyPromise = Promise.resolve();
		concatSvc.ffmpegPath = ffmpegPath;

		const webmOut = path.join(tmpDir, 'merged.webm');
		const webmRes = await concatSvc.concatMediaFiles({ inputs: [clipA, clipB], outputPath: webmOut });
		assert.equal(webmRes.mode, 'reencode');
		assert.ok(webmRes.outputBytes > 0, 'Concat fallback to .webm must encode with VP9+Opus');

		const mp3Out = path.join(tmpDir, 'merged.mp3');
		const mp3Res = await concatSvc.concatMediaFiles({ inputs: [clipA, clipB], outputPath: mp3Out });
		assert.equal(mp3Res.mode, 'reencode');
		assert.ok(mp3Res.outputBytes > 0, 'Concat fallback to .mp3 must encode audio-only with libmp3lame');
		console.log('PASS 5: Real FFmpeg edge-clamped blur/mosaic, 2x hardsub PTS remap, & .webm/.mp3 concat');
	}

	// 6. Static invariants for main IPC chunk size & renderer fixes
	{
		const mainIdx = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
		const chunkMatch = mainIdx.match(/MAX_LOCAL_CHUNK_BYTES\s*=\s*(\d+)\s*\*\s*1024\s*\*\s*1024/);
		assert.ok(chunkMatch && Number(chunkMatch[1]) >= 20, 'MAX_LOCAL_CHUNK_BYTES must be >= 20 MB for >=1 GB uploads');
		assert.match(mainIdx, /onInstallerLaunchFailed/, 'main/index.ts must wire onInstallerLaunchFailed recovery');

		const tm2 = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'logic', 'transferManager2.ts'), 'utf8');
		assert.equal(tm2.includes('taskUpdateHandler'), false, 'transferManager2 must not use racy taskUpdateHandler');
		assert.match(tm2, /toExactArrayBuffer/, 'transferManager2 must slice localChunk exact byte range');
		assert.match(tm2, /!response\.ok/, 'transferManager2 must validate HTTP status on /upload/check/');

		const appStoreSrc = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'stores', 'appStore.ts'), 'utf8');
		assert.match(appStoreSrc, /applyKomorebiPerFileEditsToTask/, 'appStore must provide single-task per-file edit writer');
		assert.match(appStoreSrc, /hasStillActiveOrPaused/, 'handleQueueCompleted must abort when paused/active tasks exist');

		const normalView = fs.readFileSync(path.join(root, 'src', 'renderer', 'src', 'App', 'MainFrame', 'MainArea', 'ParaBox', 'KomorebiNormalView.vue'), 'utf8');
		assert.match(normalView, /handleVisualEditorApplied/, 'KomorebiNormalView must route visual editor @applied to per-task writer');
		assert.equal(/if\s*\(hydratingFromTask\s*\|\|\s*applyingAutoFix\s*\|\|\s*appStore\.suppressLiveSync\)/.test(normalView), false, 'liveSync watcher must not be suppressed by applyingAutoFix');
		console.log('PASS 6: Main IPC, transferManager2, appStore & NormalView hardening invariants');
	}

	console.log('ALL V5.43.4 HARDENING TESTS PASSED');
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}
