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
	buildKomorebiFFmpegArgs,
	buildKomorebiVideoParams,
	defaultKomorebiVideoPreset,
} = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const {
	buildAtempoFilterChain,
	computeTargetSizeVideoBitrateKbps,
	escapeFfmpegSubtitlePath,
	validateAndFixKomorebiVideoPreset,
} = require(path.join(rootDir, 'src', 'common', 'komorebiValidator.ts'));
const { estimateKomorebiVideoOutput } = require(path.join(rootDir, 'src', 'common', 'komorebiEstimator.ts'));

// 1. Target size bitrate math & tight-target auto-correction
{
	const normal = computeTargetSizeVideoBitrateKbps(25, 120, 128);
	assert.equal(normal.clampedToFloor, false);
	assert.ok(normal.videoKbps > 1400 && normal.videoKbps < 1600, `Expected ~1490 kbps, got ${normal.videoKbps}`);

	const tight = computeTargetSizeVideoBitrateKbps(1, 600, 128);
	assert.equal(tight.clampedToFloor, true);
	assert.equal(tight.videoKbps, 150);

	const checked = validateAndFixKomorebiVideoPreset(
		{ ...defaultKomorebiVideoPreset, rateControlMode: 'target-size', targetSizeMB: 1, audioBitrateKbps: 192 },
		{ sourceDurationSec: 600 },
	);
	assert.equal(checked.preset.audioBitrateKbps, 64, 'Tight target size should automatically lower audio bitrate to 64k');
	assert.ok(checked.corrections.some((c) => c.code === 'TARGET_SIZE_TOO_TIGHT'));

	const est = estimateKomorebiVideoOutput({
		durationSec: 120,
		sourceBytes: 200 * 1024 * 1024,
		sourceWidth: 1920,
		sourceHeight: 1080,
		sourceFps: 30,
		hasAudio: true,
		preset: { ...defaultKomorebiVideoPreset, rateControlMode: 'target-size', targetSizeMB: 25 },
	});
	const estMB = est.estimatedBytes / (1024 * 1024);
	assert.ok(estMB > 20 && estMB < 27, `Target size 25 MB estimate should be near 25 MB, got ${estMB.toFixed(2)} MB`);
	console.log('PASS target-size bitrate calculation, auto-correction & estimator');
}

// 2. Subtitle path escaping, atempo chain & validator rules
{
	const escaped = escapeFfmpegSubtitlePath("C:\\Users\\Alice's [Sub]\\ep,1;test.srt");
	assert.equal(escaped, "C\\\\:/Users/Alice\\\\\\'s \\[Sub\\]/ep\\,1\\;test.srt");

	assert.equal(buildAtempoFilterChain(1), '');
	assert.equal(buildAtempoFilterChain(1.5), 'atempo=1.5');
	assert.equal(buildAtempoFilterChain(0.25), 'atempo=0.5,atempo=0.5');
	assert.equal(buildAtempoFilterChain(4), 'atempo=2.0,atempo=2');

	const speedCopy = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		playbackSpeed: 2,
		audioCodec: 'copy',
		burnSubtitleMode: 'external',
		externalSubtitlePath: 'C:\\bad\\notes.txt',
	});
	assert.equal(speedCopy.preset.audioCodec, 'aac', 'Playback speed != 1 with audio copy must auto-switch to re-encode');
	assert.equal(speedCopy.preset.externalSubtitlePath, '', 'Invalid subtitle extension must be rejected');

	const embeddedHardsub = validateAndFixKomorebiVideoPreset({
		...defaultKomorebiVideoPreset,
		burnSubtitleMode: 'embedded',
		subtitleMode: 'copy',
		audioStreamIndex: 1,
	});
	assert.equal(embeddedHardsub.preset.subtitleMode, 'none', 'Hardsub burn-in must disable soft subtitle muxing');
	const params = buildKomorebiVideoParams(['C:\\video.mkv'], embeddedHardsub.preset);
	const args = buildKomorebiFFmpegArgs(params, 'C:\\out.mp4', [], true, { hasVideo: true, hasAudio: true, durationSec: 60 });
	assert.ok(args.includes('0:a:1?'), 'audioStreamIndex=1 should emit -map 0:a:1?');
	console.log('PASS subtitle escaping, chained atempo, audioStreamIndex & hardsub validator');
}

// 3. Real FFmpeg smoke encode: Target Size + External .srt Hardsub (path with spaces & brackets) + Rotate 90 + Flip + 2x Speed
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-phaseA-'));
	const trickyDir = path.join(tempRoot, 'sub [test] dir');
	fs.mkdirSync(trickyDir, { recursive: true });
	try {
		const fixture = path.join(trickyDir, 'sample.mp4');
		const srtPath = path.join(trickyDir, "Alice's [en],1;字幕.srt");
		const outFile = path.join(trickyDir, 'out_phaseA.mp4');

		fs.writeFileSync(srtPath, '1\n00:00:00,000 --> 00:00:02,000\nKomorebi Hardsub Smoke Test\n', 'utf8');

		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2.0:r=24',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.0',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Fixture failed: ${gen.stderr}`);

		const params = buildKomorebiVideoParams([fixture], {
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			rateControlMode: 'target-size',
			targetSizeMB: 2,
			rotate: '90',
			flip: 'hflip',
			playbackSpeed: 2,
			burnSubtitleMode: 'external',
			externalSubtitlePath: srtPath,
		});
		const args = buildKomorebiFFmpegArgs(params, outFile, [], true, {
			durationSec: 2.0,
			hasVideo: true,
			hasAudio: true,
			videoWidth: 320,
			videoHeight: 180,
			videoFps: 24,
		});
		assert.ok(args.includes('-b:v'), 'Target size mode must emit VBR -b:v');
		assert.ok(args.includes('-af') && args[args.indexOf('-af') + 1].includes('atempo=2'), '2x speed must emit atempo');
		assert.ok(args.includes('-vf') && args[args.indexOf('-vf') + 1].includes('transpose=1') && args[args.indexOf('-vf') + 1].includes('hflip') && args[args.indexOf('-vf') + 1].includes('subtitles=filename='),
			'Filter chain must combine rotate, flip, speed and escaped subtitles');

		const enc = spawnSync(ffmpegPath, args, { encoding: 'utf8', windowsHide: true });
		assert.equal(enc.status, 0, `Phase A combined real FFmpeg encode failed: ${enc.stderr}`);
		assert.ok(fs.existsSync(outFile) && fs.statSync(outFile).size > 0, 'Output file must be non-empty');
		console.log('PASS real FFmpeg encode: target-size + hardsub + rotate + flip + 2x speed');
	} finally {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	}
}

console.log('ALL TARGET-SIZE & FILTER TESTS PASSED');
process.exit(0);
