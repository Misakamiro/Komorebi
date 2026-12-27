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

const { parseFfmpegCliToPreset } = require(path.join(rootDir, 'src/common/komorebiCliParser.ts'));
const { WatchFolderManager, validateWatchFolderRule } = require(path.join(rootDir, 'src/backend/watchFolderManager.ts'));
const { FFBoxService } = require(path.join(rootDir, 'src/backend/FFBoxService.ts'));

// 1. FFmpeg CLI Reverse Parser
{
	const cmd = `ffmpeg -y -ss 00:00:05 -i "C:\\clips\\in.mkv" -c:v libx265 -crf 19 -pix_fmt yuv420p10le -r 60 -g 30 -vf "transpose=1,deband,hqdn3d,cas=strength=0.3,crop=1280:720:0:0,setpts=PTS/1.5" -c:a libopus -b:a 128k -af "loudnorm,afftdn,adelay=150:all=1" -movflags +faststart -pass 2 -t 00:00:30 output.mp4`;
	const parsed = parseFfmpegCliToPreset(cmd);
	assert.equal(parsed.patch.codec, 'hevc');
	assert.equal(parsed.patch.hardwareEncoder, 'cpu');
	assert.equal(parsed.patch.rateControlMode, 'crf');
	assert.equal(parsed.patch.customCrf, 19);
	assert.equal(parsed.patch.pixelFormat, '10bit');
	assert.equal(parsed.patch.frameRate, 60);
	assert.equal(parsed.patch.keyintMode, 'short');
	assert.equal(parsed.patch.rotate, '90');
	assert.equal(parsed.patch.debandMode, 'light');
	assert.equal(parsed.patch.denoiseMode, 'light');
	assert.equal(parsed.patch.sharpenMode, 'light');
	assert.deepEqual(parsed.patch.cropRect, { width: 1280, height: 720, x: 0, y: 0 });
	assert.equal(parsed.patch.playbackSpeed, 1.5);
	assert.equal(parsed.patch.audioCodec, 'opus');
	assert.equal(parsed.patch.audioBitrateKbps, 128);
	assert.equal(parsed.patch.audioLoudnorm, true);
	assert.equal(parsed.patch.audioDenoise, true);
	assert.equal(parsed.patch.audioOffsetMs, 150);
	assert.equal(parsed.patch.container, 'mp4');
	assert.equal(parsed.patch.faststart, true);
	assert.equal(parsed.patch.twoPass, true);
	console.log(`PASS FFmpeg CLI reverse parser (${parsed.recognizedFields.length} mapped fields)`);
}

// 2. WatchFolderManager safety (anti-loop, UNC rejection, write-stability & dedupe)
{
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-watch-'));
	try {
		const watchDir = path.join(tempRoot, 'in');
		const nestedOut = path.join(watchDir, 'sub_out');
		const safeOut = path.join(tempRoot, 'out');
		fs.mkdirSync(watchDir, { recursive: true });
		fs.mkdirSync(safeOut, { recursive: true });

		assert.equal(validateWatchFolderRule({ id: '1', enabled: true, watchDir, outputDir: watchDir, workflow: 'video-compress' }).valid, false, 'Same dir must fail');
		assert.equal(validateWatchFolderRule({ id: '2', enabled: true, watchDir, outputDir: nestedOut, workflow: 'video-compress' }).valid, false, 'Child outputDir must fail');
		assert.equal(validateWatchFolderRule({ id: '3', enabled: true, watchDir: nestedOut, outputDir: watchDir, workflow: 'video-compress' }).valid, false, 'Parent outputDir must fail');
		assert.equal(validateWatchFolderRule({ id: '4', enabled: true, watchDir: '\\\\server\\share\\in', outputDir: safeOut, workflow: 'video-compress' }).valid, false, 'UNC path must fail');
		assert.equal(validateWatchFolderRule({ id: '5', enabled: true, watchDir, outputDir: safeOut, workflow: 'video-compress' }).valid, true, 'Sibling dirs must pass');

		const triggered = [];
		const mgr = new WatchFolderManager(async (fp) => { triggered.push(fp); });
		mgr.setRules([{ id: 'r1', enabled: true, watchDir, outputDir: safeOut, workflow: 'video-compress', stableSeconds: 3 }]);
		const dropFile = path.join(watchDir, 'recording.mp4');
		fs.writeFileSync(dropFile, Buffer.alloc(1024, 1));

		// First scan sees file (unstable)
		assert.deepEqual(await mgr.scanOnce(1000), []);
		// File still growing at t=2500 -> resets stability timer
		fs.appendFileSync(dropFile, Buffer.alloc(512, 2));
		assert.deepEqual(await mgr.scanOnce(2500), []);
		// Not yet 3s since t=2500
		assert.deepEqual(await mgr.scanOnce(4500), []);
		// Now >= 3s stable -> triggers once!
		const fired = await mgr.scanOnce(6000);
		assert.equal(fired.length, 1);
		assert.equal(triggered.length, 1);
		// Subsequent scan must NOT re-trigger
		assert.deepEqual(await mgr.scanOnce(10000), []);
		mgr.stop();
		console.log('PASS WatchFolderManager anti-loop, write-stability & dedupe');
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
}

// 3. Real FFmpeg Concat (copy + reencode fallback), Subtitle Extraction & Contact Sheet
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-m5-'));
	try {
		const service = new FFBoxService(true);
		service.ffmpegPath = ffmpegPath;

		const clipA = path.join(tempDir, 'clipA.mp4');
		const clipB = path.join(tempDir, 'clipB.mp4');
		const subSrt = path.join(tempDir, 'track.srt');
		const mkvWithSub = path.join(tempDir, 'movie_sub.mkv');

		fs.writeFileSync(subSrt, '1\n00:00:00,000 --> 00:00:01,500\nHello Komorebi Sub\n', 'utf8');

		for (const out of [clipA, clipB]) {
			const g = spawnSync(ffmpegPath, [
				'-y', '-hide_banner', '-loglevel', 'error',
				'-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1.5:r=24',
				'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1.5',
				'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
			], { encoding: 'utf8', windowsHide: true });
			assert.equal(g.status, 0, `Clip fixture failed: ${g.stderr}`);
		}

		// Mux subtitle into MKV
		const muxSub = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-i', clipA, '-i', subSrt,
			'-map', '0:v', '-map', '0:a', '-map', '1:0',
			'-c', 'copy', mkvWithSub,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(muxSub.status, 0, `MKV sub mux failed: ${muxSub.stderr}`);

		// 3A. Lossless concat
		const concatOut = path.join(tempDir, 'merged.mp4');
		const concatRes = await service.concatMediaFiles({ inputs: [clipA, clipB], outputPath: concatOut });
		assert.equal(concatRes.mode, 'copy');
		assert.ok(concatRes.outputBytes > 0 && fs.existsSync(concatOut));
		console.log(`PASS real FFmpeg lossless concat (${concatRes.outputBytes} bytes)`);

		// 3B. Subtitle extraction
		const subDir = path.join(tempDir, 'subs_out');
		const subRes = await service.extractEmbeddedSubtitles({ filePath: mkvWithSub, outputDir: subDir });
		assert.equal(subRes.extracted.length, 1);
		assert.ok(fs.readFileSync(subRes.extracted[0].outputPath, 'utf8').includes('Hello Komorebi Sub'));
		console.log('PASS real FFmpeg embedded subtitle extraction');

		// 3C. Contact sheet (2x2)
		const sheetOut = path.join(tempDir, 'sheet.jpg');
		const sheetRes = await service.generateContactSheet({ filePath: clipA, cols: 2, rows: 2, outputPath: sheetOut });
		assert.ok(sheetRes.bytes > 500 && sheetRes.dataUrl.startsWith('data:image/jpeg;base64,'));
		console.log(`PASS real FFmpeg 2x2 contact sheet (${sheetRes.bytes} bytes)`);
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL M5 POWER WORKFLOW TESTS PASSED');
process.exit(0);
