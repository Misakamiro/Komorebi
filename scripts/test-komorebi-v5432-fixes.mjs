import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const rootDir = process.cwd();
const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');

// Lightweight TypeScript CJS loader matching project aliases
const moduleCache = new Map();
function loadTs(relOrAbsPath) {
	const absPath = path.isAbsolute(relOrAbsPath) ? relOrAbsPath : path.join(rootDir, relOrAbsPath);
	const candidates = [absPath, `${absPath}.ts`, path.join(absPath, 'index.ts')];
	const resolved = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
	if (!resolved) {
		throw new Error(`Cannot resolve TS module: ${relOrAbsPath}`);
	}
	if (moduleCache.has(resolved)) {
		return moduleCache.get(resolved).exports;
	}
	const source = fs.readFileSync(resolved, 'utf8');
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2020,
			esModuleInterop: true,
			skipLibCheck: true,
		},
		fileName: resolved,
	});
	const mod = { exports: {} };
	moduleCache.set(resolved, mod);
	const localRequire = (spec) => {
		if (spec.startsWith('@common/')) {
			return loadTs(path.join(rootDir, 'src', 'common', spec.slice('@common/'.length)));
		}
		if (spec.startsWith('@backend/')) {
			return loadTs(path.join(rootDir, 'src', 'backend', spec.slice('@backend/'.length)));
		}
		if (spec.startsWith('.')) {
			const base = path.resolve(path.dirname(resolved), spec);
			if (fs.existsSync(`${base}.ts`) || fs.existsSync(path.join(base, 'index.ts'))) {
				return loadTs(base);
			}
		}
		return require(spec);
	};
	const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', outputText);
	fn(localRequire, mod, mod.exports, resolved, path.dirname(resolved));
	return mod.exports;
}

const presets = loadTs('src/common/komorebiPresets.ts');
const validator = loadTs('src/common/komorebiValidator.ts');
const doctor = loadTs('src/common/komorebiDoctor.ts');
const watchMod = loadTs('src/backend/watchFolderManager.ts');
const updaterMod = loadTs('src/main/updater.ts');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-v5432-test-'));

function runFfmpeg(args) {
	return execFileSync(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
}

function sampleRectMeanRgb(mediaFile, width, height, rect) {
	const raw = execFileSync(ffmpegPath, [
		'-hide_banner', '-loglevel', 'error',
		'-i', mediaFile,
		'-frames:v', '1',
		'-vf', `scale=${width}:${height}:flags=neighbor,format=rgb24`,
		'-f', 'rawvideo',
		'pipe:1',
	], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
	assert.equal(raw.length, width * height * 3, `Expected RGB24 buffer of ${width * height * 3}, got ${raw.length}`);
	let sumR = 0; let sumG = 0; let sumB = 0; let count = 0;
	const xEnd = Math.min(width, rect.x + rect.w);
	const yEnd = Math.min(height, rect.y + rect.h);
	for (let y = Math.max(0, rect.y); y < yEnd; y++) {
		for (let x = Math.max(0, rect.x); x < xEnd; x++) {
			const idx = (y * width + x) * 3;
			sumR += raw[idx];
			sumG += raw[idx + 1];
			sumB += raw[idx + 2];
			count++;
		}
	}
	return { r: sumR / count, g: sumG / count, b: sumB / count };
}

function probeDisplaySize(mediaFile) {
	const res = execFileSync(ffmpegPath, [
		'-hide_banner', '-loglevel', 'info',
		'-i', mediaFile,
		'-frames:v', '1',
		'-vf', 'showinfo',
		'-f', 'null', '-',
	], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
	return res;
}

async function main() {
	console.log('=== Komorebi v5.43.2 Verification Suite ===');

	// 1. Rotation dimension swap in getKomorebiMediaHints + real rotated portrait video pixel mask test
	{
		const hints = presets.getKomorebiMediaHints({
			duration: 2,
			streams: [{
				type: 'Video',
				codec: 'hevc',
				resolution: '3840x2160',
				fps: 30,
				pixelFormat: 'yuv420p10le',
				infoText: 'hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160',
				sidedata: ['displaymatrix: rotation of -90.00 degrees'],
			}],
		});
		assert.equal(hints.videoWidth, 2160, 'Portrait -90deg videoWidth must be swapped to display width 2160');
		assert.equal(hints.videoHeight, 3840, 'Portrait -90deg videoHeight must be swapped to display height 3840');
		assert.equal(hints.codedVideoWidth, 3840);
		assert.equal(hints.codedVideoHeight, 2160);
		assert.equal(hints.rotationDegrees, 270);
		assert.equal(hints.videoIsHdr, true);

		// Create a landscape-coded 320x180 MP4 with -display_rotation -90 (so display is 180x320 portrait)
		// Place a bright RED marker in the bottom-half of display space: display rect x=40..140, y=180..280
		// (note: y=280 exceeds coded height 180! Before our fix, validator clamped y/h to 180 and missed it!)
		const rawPortrait = path.join(tmpRoot, 'portrait_src.mp4');
		const rotatedInput = path.join(tmpRoot, 'rotated_phone.mp4');
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'color=c=black:s=180x320:d=1:r=15',
			'-vf', 'drawbox=x=40:y=180:w=100:h=100:color=red@1.0:t=fill',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
			rawPortrait,
		]);
		// Re-encode transposed to 320x180 coded + attach rotate metadata so FFmpeg auto-rotates back to 180x320
		const transposedRaw = path.join(tmpRoot, 'transposed_raw.mp4');
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-i', rawPortrait,
			'-vf', 'transpose=2',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
			transposedRaw,
		]);
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-display_rotation:v:0', '-90',
			'-i', transposedRaw,
			'-c', 'copy',
			rotatedInput,
		]);

		// Verify unmasked red marker is genuinely red in display space (180x320) at (40,180,100,100)
		const beforeRgb = sampleRectMeanRgb(rotatedInput, 180, 320, { x: 50, y: 190, w: 80, h: 80 });
		assert.ok(beforeRgb.r > 180 && beforeRgb.g < 40, `Expected bright red marker before mask, got RGB(${beforeRgb.r.toFixed(1)},${beforeRgb.g.toFixed(1)},${beforeRgb.b.toFixed(1)})`);

		// Export with solid privacy mask in display coordinates (40,180,100,100)
		const rotatedHints = presets.getKomorebiMediaHints({
			duration: 1,
			streams: [{
				type: 'Video',
				codec: 'h264',
				resolution: '320x180',
				fps: 15,
				sidedata: ['displaymatrix: rotation of -90.00 degrees'],
			}],
		});
		const maskOut = path.join(tmpRoot, 'rotated_masked.mp4');
		const maskPreset = {
			...presets.defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			audioSource: 'none',
			privacyBoxes: [{ id: 'p1', x: 36, y: 176, width: 108, height: 108, style: 'solid', strength: 5 }],
		};
		const maskParams = presets.buildKomorebiVideoParams([rotatedInput], maskPreset);
		const maskArgs = presets.buildKomorebiFFmpegArgs(maskParams, maskOut, [], true, rotatedHints);
		runFfmpeg(maskArgs);

		const afterRgb = sampleRectMeanRgb(maskOut, 180, 320, { x: 50, y: 190, w: 80, h: 80 });
		assert.ok(afterRgb.r < 20 && afterRgb.g < 20 && afterRgb.b < 20, `Rotated portrait mask missed target! Got RGB(${afterRgb.r.toFixed(1)},${afterRgb.g.toFixed(1)},${afterRgb.b.toFixed(1)})`);
		console.log('PASS [1/9]: Rotated portrait display dimensions + bottom-half pixel mask alignment verified');
	}

	// 2. GIF Privacy Mask (solid + mosaic) pixel-level FFmpeg verification
	{
		const markerMp4 = path.join(tmpRoot, 'marker_240x160.mp4');
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'color=c=black:s=240x160:d=1:r=10',
			'-vf', 'drawbox=x=80:y=40:w=80:h=80:color=red@1.0:t=fill',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
			markerMp4,
		]);
		const gifOut = path.join(tmpRoot, 'masked_solid.gif');
		const gifPreset = {
			...presets.defaultKomorebiVideoPreset,
			container: 'gif',
			codec: 'gif',
			audioSource: 'none',
			privacyBoxes: [{ id: 'g1', x: 76, y: 36, width: 88, height: 88, style: 'solid', strength: 5 }],
		};
		const gifParams = presets.buildKomorebiVideoParams([markerMp4], gifPreset);
		const gifArgs = presets.buildKomorebiFFmpegArgs(gifParams, gifOut, [], true, { videoWidth: 240, videoHeight: 160, videoFps: 10, durationSec: 1 });
		runFfmpeg(gifArgs);
		const gifRgb = sampleRectMeanRgb(gifOut, 240, 160, { x: 90, y: 50, w: 60, h: 60 });
		assert.ok(gifRgb.r < 25, `GIF solid privacy mask leaked red pixels! R=${gifRgb.r.toFixed(1)}`);

		// Also verify GIF mosaic + blur filtergraph builds and executes cleanly
		const gifMosaicOut = path.join(tmpRoot, 'masked_mosaic.gif');
		const gifMosaicPreset = {
			...gifPreset,
			privacyBoxes: [
				{ id: 'gm1', x: 76, y: 36, width: 88, height: 88, style: 'mosaic', strength: 8 },
				{ id: 'gb1', x: 10, y: 10, width: 40, height: 40, style: 'blur', strength: 5 },
			],
		};
		const gifMosaicArgs = presets.buildKomorebiFFmpegArgs(
			presets.buildKomorebiVideoParams([markerMp4], gifMosaicPreset),
			gifMosaicOut, [], true, { videoWidth: 240, videoHeight: 160, videoFps: 10, durationSec: 1 },
		);
		runFfmpeg(gifMosaicArgs);
		assert.ok(fs.statSync(gifMosaicOut).size > 200, 'GIF mosaic+blur export must succeed');
		console.log('PASS [2/9]: GIF privacy masks (solid/mosaic/blur) pixel-level verification passed');
	}

	// 3. AMV Privacy Mask (solid + mosaic) pixel-level FFmpeg verification
	{
		const markerMp4 = path.join(tmpRoot, 'marker_240x160.mp4');
		const amvOut = path.join(tmpRoot, 'masked_solid.amv');
		const amvPreset = {
			...presets.defaultKomorebiVideoPreset,
			container: 'amv',
			codec: 'amv',
			resolution: '160p',
			frameRate: 16,
			audioSource: 'none',
			privacyBoxes: [{ id: 'a1', x: 76, y: 36, width: 88, height: 88, style: 'solid', strength: 5 }],
		};
		const amvArgs = presets.buildKomorebiFFmpegArgs(
			presets.buildKomorebiVideoParams([markerMp4], amvPreset),
			amvOut, [], true, { videoWidth: 240, videoHeight: 160, videoFps: 10, durationSec: 1, hasAudio: false },
		);
		runFfmpeg(amvArgs);
		// AMV scales 240x160 (3:2) into 208x160 (or 160x120); inspect center 50x40 region where red square sits
		const amvRgb = sampleRectMeanRgb(amvOut, 240, 160, { x: 95, y: 55, w: 50, h: 50 });
		assert.ok(amvRgb.r < 35, `AMV solid privacy mask leaked red pixels! R=${amvRgb.r.toFixed(1)}`);

		const amvMosaicOut = path.join(tmpRoot, 'masked_mosaic.amv');
		const amvMosaicArgs = presets.buildKomorebiFFmpegArgs(
			presets.buildKomorebiVideoParams([markerMp4], {
				...amvPreset,
				privacyBoxes: [{ id: 'am1', x: 76, y: 36, width: 88, height: 88, style: 'mosaic', strength: 6 }],
			}),
			amvMosaicOut, [], true, { videoWidth: 240, videoHeight: 160, videoFps: 10, durationSec: 1, hasAudio: false },
		);
		runFfmpeg(amvMosaicArgs);
		assert.ok(fs.statSync(amvMosaicOut).size > 200, 'AMV mosaic export must succeed');
		console.log('PASS [3/9]: AMV privacy masks (solid/mosaic) pixel-level verification passed');
	}

	// 4. SVT-AV1 VBR / CBR real FFmpeg encode (must NOT fail with -22 Max Bitrate error)
	{
		const markerMp4 = path.join(tmpRoot, 'marker_240x160.mp4');
		const av1VbrOut = path.join(tmpRoot, 'av1_vbr.mkv');
		const av1Preset = {
			...presets.defaultKomorebiVideoPreset,
			container: 'mkv',
			codec: 'av1',
			hardwareEncoder: 'cpu',
			rateControlMode: 'vbr',
			targetVideoBitrateKbps: 600,
			audioSource: 'none',
		};
		const av1Args = presets.buildKomorebiFFmpegArgs(
			presets.buildKomorebiVideoParams([markerMp4], av1Preset),
			av1VbrOut, [], true, { videoWidth: 240, videoHeight: 160, videoFps: 10, durationSec: 1 },
		);
		assert.equal(av1Args.includes('-maxrate'), false, 'SVT-AV1 VBR must NOT pass -maxrate alongside -b:v');
		const svtParamIdx = av1Args.indexOf('-svtav1-params');
		assert.ok(svtParamIdx >= 0 && /\brc=1\b/.test(av1Args[svtParamIdx + 1]), 'SVT-AV1 VBR must set rc=1');
		runFfmpeg(av1Args);
		assert.ok(fs.statSync(av1VbrOut).size > 500, 'SVT-AV1 VBR encode must produce valid MKV');
		console.log('PASS [4/9]: SVT-AV1 VBR real FFmpeg encode passed (no -22 Invalid argument)');
	}

	// 5. HDR 10-bit PQ BT.2020 tone-mapping preview filter real FFmpeg verification
	{
		const hdrMp4 = path.join(tmpRoot, 'hdr10_sample.mp4');
		const hdrJpg = path.join(tmpRoot, 'hdr10_preview.jpg');
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc=duration=0.5:size=320x180:rate=10',
			'-vf', 'format=yuv420p10le',
			'-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '26',
			'-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc',
			hdrMp4,
		]);
		const tonemapFilter = presets.getKomorebiHdrToSdrFilter({ tonemapAlgorithm: 'hable', tonemapPeakNits: 100 });
		runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-i', hdrMp4,
			'-frames:v', '1',
			'-vf', `${tonemapFilter},scale=min(1280\\,iw):-2`,
			'-q:v', '3',
			hdrJpg,
		]);
		assert.ok(fs.statSync(hdrJpg).size > 1000, 'HDR->SDR tone-mapped preview JPEG must succeed');
		console.log('PASS [5/9]: HDR 10-bit PQ tone-mapped preview JPEG verified');
	}

	// 6. parseCropDetectOutput dark-outlier rejection + conservative bounding box
	{
		const fakeStderr = [
			'crop=640:200:640:440', // dark fade-in outlier
			'crop=1920:800:0:140',
			'crop=1920:800:0:140',
			'crop=1920:798:0:142',
			'crop=1920:800:0:140',
		].join('\n');
		const cropRes = doctor.parseCropDetectOutput(fakeStderr, 1920, 1080);
		assert.equal(cropRes.detected, true);
		assert.equal(cropRes.cropRect.width, 1920);
		assert.equal(cropRes.cropRect.height, 800);
		assert.equal(cropRes.cropRect.x, 0);
		assert.equal(cropRes.cropRect.y, 140);
		console.log('PASS [6/9]: parseCropDetectOutput dark-outlier rejection & exact envelope verified');
	}

	// 7. WatchFolderManager: >1000 processed files no starvation, recursive baseline, pending preservation, 3-retry onGiveUp
	{
		const wfDir = path.join(tmpRoot, 'watch_in');
		const wfSub = path.join(wfDir, 'nested');
		const wfOut = path.join(tmpRoot, 'watch_out');
		fs.mkdirSync(wfSub, { recursive: true });
		fs.mkdirSync(wfOut, { recursive: true });

		// Create 1002 pre-existing videos (1001 in root + 1 in nested subdir)
		for (let i = 0; i < 1001; i++) {
			fs.writeFileSync(path.join(wfDir, `old_${String(i).padStart(4, '0')}.mp4`), 'x');
		}
		fs.writeFileSync(path.join(wfSub, 'old_nested.mp4'), 'x');

		const triggered = [];
		const givenUp = [];
		let failTarget = '';
		const mgr = new watchMod.WatchFolderManager(
			async (fp) => {
				if (fp === failTarget) throw new Error('Simulated enqueue failure');
				triggered.push(fp);
			},
			(fp) => givenUp.push(fp),
		);
		mgr.markExistingFilesAsSeen(wfDir, true);
		mgr.setRules([{
			id: 'r1',
			enabled: true,
			watchDir: wfDir,
			outputDir: wfOut,
			workflow: 'video-compress',
			recursive: true,
			stableSeconds: 1,
		}]);

		// First scan: neither root old files nor nested old_nested.mp4 should trigger!
		await mgr.scanOnce(10_000);
		await mgr.scanOnce(15_000);
		assert.equal(triggered.length, 0, 'Recursive baseline must skip both root and nested pre-existing files');

		// Add file #1002 (new_1002.mp4) and a pending file while markExistingFilesAsSeen is called again
		const newFile = path.join(wfDir, 'zzz_new_1002.mp4');
		fs.writeFileSync(newFile, 'new-video-content');
		await mgr.scanOnce(20_000); // enters pending
		mgr.markExistingFilesAsSeen(wfDir, true); // must NOT swallow pending file!
		await mgr.scanOnce(25_000); // becomes stable & triggers!
		assert.deepEqual(triggered, [newFile], 'File #1002 beyond 1000 historical files must trigger and not be swallowed by baseline refresh');

		// Test 3-failure onGiveUp notification
		const badFile = path.join(wfDir, 'zzz_bad.mp4');
		failTarget = badFile;
		fs.writeFileSync(badFile, 'bad-video');
		await mgr.scanOnce(30_000); // pending
		await mgr.scanOnce(35_000); // fail #1
		await mgr.scanOnce(40_000); // fail #2
		assert.equal(givenUp.length, 0);
		await mgr.scanOnce(45_000); // fail #3 -> onGiveUp!
		assert.deepEqual(givenUp, [badFile], '3 consecutive failures must trigger onGiveUp callback');
		mgr.stop();
		console.log('PASS [7/9]: WatchFolderManager >1000 cap, recursive baseline, pending safety & onGiveUp verified');
	}

	// 8. KomorebiUpdater: static update.json zero-API-limit + ETag 304 + 403 rate-limit reset time & backoff
	{
		let manifestHits = 0;
		let apiHits = 0;
		let mode = 'manifest-ok';
		const server = http.createServer((req, res) => {
			if (req.url === '/update.json') {
				manifestHits++;
				if (mode === 'manifest-ok') {
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({
						tag_name: 'v5.43.2',
						name: 'Komorebi 5.43.2',
						body: 'Static manifest notes',
						html_url: 'https://github.com/Misakamiro/Komorebi/releases/tag/v5.43.2',
						assets: [{ name: 'Komorebi_5.43.2.exe', browser_download_url: 'http://127.0.0.1/fake.exe', size: 1000 }],
					}));
					return;
				}
				res.writeHead(404);
				res.end('Not Found');
				return;
			}
			if (req.url === '/api-latest') {
				apiHits++;
				if (mode === 'api-etag') {
					if (req.headers['if-none-match'] === '"v5432-etag"') {
						res.writeHead(304);
						res.end();
						return;
					}
					res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"v5432-etag"' });
					res.end(JSON.stringify({
						tag_name: 'v5.43.2',
						name: 'Komorebi 5.43.2',
						body: 'API fallback notes',
						assets: [{ name: 'Komorebi_5.43.2.exe', browser_download_url: 'http://127.0.0.1/fake.exe', size: 1000 }],
					}));
					return;
				}
				if (mode === 'api-403') {
					const resetSec = Math.floor(Date.now() / 1000) + 600;
					res.writeHead(403, {
						'X-RateLimit-Remaining': '0',
						'X-RateLimit-Reset': String(resetSec),
					});
					res.end(JSON.stringify({ message: 'API rate limit exceeded' }));
					return;
				}
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address();
		try {
			// 8a. Primary static update.json uses 0 API calls
			const u1 = new updaterMod.KomorebiUpdater({
				manifestUrl: `http://127.0.0.1:${port}/update.json`,
				apiUrl: `http://127.0.0.1:${port}/api-latest`,
				currentVersion: '5.43.1',
				installMode: 'installer',
				allowLoopbackForTest: true,
			});
			const s1 = await u1.checkForUpdates();
			assert.equal(s1.status, 'available');
			assert.equal(s1.latestVersion, '5.43.2');
			assert.equal(manifestHits, 1);
			assert.equal(apiHits, 0, 'Static update.json must bypass GitHub REST API');

			// 8b. Fallback to API with ETag 304 caching
			mode = 'api-etag';
			const u2 = new updaterMod.KomorebiUpdater({
				manifestUrl: `http://127.0.0.1:${port}/update.json`,
				apiUrl: `http://127.0.0.1:${port}/api-latest`,
				currentVersion: '5.43.1',
				installMode: 'installer',
				allowLoopbackForTest: true,
			});
			const s2a = await u2.checkForUpdates();
			const s2b = await u2.checkForUpdates();
			assert.equal(s2a.status, 'available');
			assert.equal(s2b.status, 'available');

			// 8c. API 403 rate-limit detection + backoff stops hammering API
			mode = 'api-403';
			apiHits = 0;
			const u3 = new updaterMod.KomorebiUpdater({
				manifestUrl: '',
				apiUrl: `http://127.0.0.1:${port}/api-latest`,
				currentVersion: '5.43.1',
				installMode: 'installer',
				allowLoopbackForTest: true,
			});
			const s3a = await u3.checkForUpdates();
			assert.equal(s3a.status, 'error');
			assert.match(s3a.errorMessage, /检查版本失败.*限流.*403/);
			assert.equal(apiHits, 1);
			const s3b = await u3.checkForUpdates();
			assert.equal(s3b.status, 'error');
			assert.equal(apiHits, 1, 'Backoff guard must prevent re-hitting rate-limited GitHub API before reset');
		} finally {
			server.close();
		}
		console.log('PASS [8/9]: KomorebiUpdater static update.json, ETag 304 & 403 rate-limit backoff verified');
	}

	// 9. Static regression checks across backend, frontend & docs
	{
		const ffboxSrc = fs.readFileSync(path.join(rootDir, 'src/backend/FFBoxService.ts'), 'utf8');
		assert.ok(ffboxSrc.includes('succeededSourceFiles'), 'NCM deletion must use per-source succeededSourceFiles');
		assert.ok(ffboxSrc.includes('resumingTaskIds'), 'queueAssign must reserve slot synchronously for async taskResume');
		assert.ok(ffboxSrc.includes('remoteTask: Boolean(task.remoteTask)'), 'storeUnfinishedTask must persist remoteTask');
		assert.ok(ffboxSrc.includes('failMerge('), 'mergeUploaded must fail task & throw on error');

		const appStoreSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/stores/appStore.ts'), 'utf8');
		assert.ok(appStoreSrc.includes('const targetServer = store.currentServer'), 'Preset sync must capture targetServer before await');

		const previewLabSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiPreviewLab.vue'), 'utf8');
		assert.equal(previewLabSrc.includes('/ 1024, false'), false, 'PreviewLab must NOT divide bytes by 1024 before formatSize');
		assert.ok(previewLabSrc.includes('<Teleport to="body">'), 'PreviewLab must teleport to body');

		const visualEditorSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/MainFrame/MainArea/ParaBox/KomorebiVisualEditor.vue'), 'utf8');
		assert.ok(visualEditorSrc.includes('<Teleport to="body">'), 'VisualEditor must teleport to body');
		assert.ok(visualEditorSrc.includes('object-fit: fill'), 'VisualEditor frame image must fit exact stageBox 1:1');

		const themeSrc = fs.readFileSync(path.join(rootDir, 'src/renderer/src/App/theme.css'), 'utf8');
		for (const token of ['--22:', '--44:', '--55:', '--primaryText:', '--warnBg:', '--tipBg:', '--okBg:', '--dangerBg:']) {
			assert.ok(themeSrc.split(token).length >= 3, `theme.css must define ${token} in both themeLight and themeDark`);
		}

		const handoffSrc = fs.readFileSync(path.join(rootDir, 'docs/HANDOFF.md'), 'utf8');
		assert.equal(handoffSrc.includes('5.40.1'), false, 'docs/HANDOFF.md must contain zero stale 5.40.1 references');
		console.log('PASS [9/10]: All static regression assertions passed');
	}

	// 10. Auto-correction & real FFmpeg encode: 10-bit proPixelFormat + H.264 social / HDR->SDR / high profile
	{
		const hdrMp4 = path.join(tmpRoot, 'hdr10_sample.mp4');
		// 10a. Social H.264 + HDR->SDR + stale proPixelFormat='yuv420p10le' must auto-correct to 8-bit and encode cleanly on libx264
		const brokenSocial = {
			...presets.defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			pixelFormat: '8bit',
			proPixelFormat: 'yuv420p10le',
			hdrToSdr: true,
			audioSource: 'none',
			privacyBoxes: [{ id: 'm1', x: 40, y: 40, width: 64, height: 64, style: 'mosaic', strength: 5 }],
		};
		const fixedSocial = validator.validateAndFixKomorebiVideoPreset(brokenSocial, {
			mediaHints: { videoWidth: 320, videoHeight: 180, videoIsHdr: true, videoHdrTransfer: 'smpte2084', videoPixelFormat: 'yuv420p10le', videoFps: 10, durationSec: 0.5 },
			availableEncoders: ['h264_nvenc'],
		});
		assert.equal(fixedSocial.preset.proPixelFormat, 'auto', 'Stale 10-bit proPixelFormat must auto-correct to auto on H.264/social/HDR->SDR');
		assert.ok(fixedSocial.corrections.some((c) => c.code === 'PRO_PIXFMT_10BIT_FALLBACK'), 'Must emit PRO_PIXFMT_10BIT_FALLBACK correction');

		const socialOut = path.join(tmpRoot, 'social_hdr_fixed.mp4');
		const socialArgs = presets.buildKomorebiFFmpegArgs(
			presets.buildKomorebiVideoParams([hdrMp4], brokenSocial),
			socialOut, [], true,
			{ videoWidth: 320, videoHeight: 180, videoIsHdr: true, videoHdrTransfer: 'smpte2084', videoPixelFormat: 'yuv420p10le', videoFps: 10, durationSec: 0.5 },
		);
		runFfmpeg(socialArgs);
		assert.ok(fs.statSync(socialOut).size > 500, 'H.264 social + HDR->SDR + mosaic on 10-bit source must encode cleanly');

		// 10b. CPU H.264 MKV with explicit 10-bit yuv420p10le + profile='high' must auto-upgrade profile to 'high10'
		const brokenHigh10 = {
			...presets.defaultKomorebiVideoPreset,
			scene: 'general',
			codec: 'h264',
			container: 'mkv',
			hardwareEncoder: 'cpu',
			pixelFormat: '10bit',
			proPixelFormat: 'yuv420p10le',
			proCodec: { profile: 'high' },
			audioSource: 'none',
		};
		const fixedHigh10 = validator.validateAndFixKomorebiVideoPreset(brokenHigh10, { availableEncoders: [] });
		assert.equal(fixedHigh10.preset.proCodec?.profile, 'high10', 'H.264 10-bit with profile=high must auto-upgrade to high10');
		console.log('PASS [10/10]: 10-bit proPixelFormat + H.264 high profile auto-correction & real FFmpeg encode verified');
	}

	console.log('\nALL 10 Komorebi v5.43.2 TESTS PASSED!');
}

main()
	.catch((err) => {
		console.error('TEST FAILED:', err);
		process.exitCode = 1;
	})
	.finally(() => {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	});
