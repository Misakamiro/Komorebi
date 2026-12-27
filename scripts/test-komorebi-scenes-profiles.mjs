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

const {
	buildKomorebiAudioParams,
	buildKomorebiFFmpegArgs,
	buildKomorebiVideoParams,
	defaultKomorebiVideoPreset,
	komorebiAudioSceneCatalog,
	komorebiVideoSceneCatalog,
} = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const { estimateKomorebiVideoOutput } = require(path.join(rootDir, 'src', 'common', 'komorebiEstimator.ts'));
const {
	buildProfileSummary,
	createCustomProfile,
	parseAndValidateImportedProfiles,
	serializeProfilesBundle,
	updateCustomProfile,
} = require(path.join(rootDir, 'src', 'common', 'komorebiProfiles.ts'));

// 1. Expanded scene catalog & scientific defaults
{
	assert.equal(defaultKomorebiVideoPreset.scene, 'general', 'Default video scene should be general');
	assert.equal(komorebiVideoSceneCatalog.length, 9, 'Should expose 9 scientific video scenes');
	assert.equal(komorebiAudioSceneCatalog.length, 4, 'Should expose 4 audio scenes');

	// Verify SVT-AV1 uses calibrated 0-63 CRF scale (Q2 -> 30) while x265 uses 23
	const av1Params = buildKomorebiVideoParams(['C:\\in.mp4'], {
		...defaultKomorebiVideoPreset,
		scene: 'general',
		codec: 'av1',
		container: 'mp4',
		quality: 2,
		hardwareEncoder: 'cpu',
	});
	const av1Args = buildKomorebiFFmpegArgs(av1Params, 'C:\\out.mp4', [], true);
	assert.equal(av1Args[av1Args.indexOf('-crf') + 1], '30', 'SVT-AV1 Q2 should use calibrated CRF 30');

	// Verify cinema applies -2 offset (Q1: 19 - 2 = 17), mastering applies -3 + short GOP 30
	const cinemaParams = buildKomorebiVideoParams(['C:\\in.mp4'], {
		...defaultKomorebiVideoPreset,
		scene: 'cinema',
		codec: 'hevc',
		container: 'mkv',
		quality: 1,
		hardwareEncoder: 'cpu',
	});
	const cinemaArgs = buildKomorebiFFmpegArgs(cinemaParams, 'C:\\out.mkv', [], true);
	assert.equal(cinemaArgs[cinemaArgs.indexOf('-crf') + 1], '17', 'Cinema Q1 should apply -2 CRF offset');

	const masterParams = buildKomorebiVideoParams(['C:\\in.mp4'], {
		...defaultKomorebiVideoPreset,
		scene: 'mastering',
		codec: 'h264',
		container: 'mov',
		quality: 1,
		hardwareEncoder: 'cpu',
	});
	const masterArgs = buildKomorebiFFmpegArgs(masterParams, 'C:\\out.mov', [], true);
	assert.equal(masterArgs[masterArgs.indexOf('-crf') + 1], '16', 'Mastering Q1 should apply -3 CRF offset');
	assert.equal(masterArgs[masterArgs.indexOf('-g') + 1], '30', 'Mastering scene should emit short GOP 30');

	// Verify social scene emits high profile 4.1 + 8-bit yuv420p + faststart
	const socialParams = buildKomorebiVideoParams(['C:\\in.mp4'], {
		...defaultKomorebiVideoPreset,
		scene: 'social',
		codec: 'h264',
		container: 'mp4',
		quality: 2,
		hardwareEncoder: 'cpu',
	});
	const socialArgs = buildKomorebiFFmpegArgs(socialParams, 'C:\\out.mp4', [], true);
	assert.ok(socialArgs.includes('-profile:v') && socialArgs[socialArgs.indexOf('-profile:v') + 1] === 'high');
	assert.ok(socialArgs.includes('-movflags') && socialArgs[socialArgs.indexOf('-movflags') + 1] === '+faststart');
	console.log('PASS 9 video scenes, 4 audio scenes & calibrated CRF/GOP defaults');
}

// 2. Estimator reflects scenes, custom VBR, custom CRF & trim duration
{
	const baseInput = {
		durationSec: 120,
		sourceBytes: 100 * 1024 * 1024,
		sourceWidth: 1920,
		sourceHeight: 1080,
		sourceFps: 30,
		hasAudio: true,
	};
	const estLecture = estimateKomorebiVideoOutput({ ...baseInput, preset: { ...defaultKomorebiVideoPreset, scene: 'lecture' } });
	const estCinema = estimateKomorebiVideoOutput({ ...baseInput, preset: { ...defaultKomorebiVideoPreset, scene: 'cinema' } });
	assert.ok(estLecture.estimatedBytes < estCinema.estimatedBytes, 'Lecture scene should estimate smaller than cinema');

	const estVbrLow = estimateKomorebiVideoOutput({
		...baseInput,
		preset: { ...defaultKomorebiVideoPreset, rateControlMode: 'vbr', targetVideoBitrateKbps: 1000 },
	});
	const estVbrHigh = estimateKomorebiVideoOutput({
		...baseInput,
		preset: { ...defaultKomorebiVideoPreset, rateControlMode: 'vbr', targetVideoBitrateKbps: 8000 },
	});
	assert.ok(estVbrHigh.estimatedBytes > estVbrLow.estimatedBytes * 4, 'VBR estimator should scale with targetVideoBitrateKbps');

	const estTrimmed = estimateKomorebiVideoOutput({
		...baseInput,
		preset: { ...defaultKomorebiVideoPreset, trimStart: '00:00:10', trimEnd: '00:00:40' },
	});
	const estFull = estimateKomorebiVideoOutput({ ...baseInput, preset: { ...defaultKomorebiVideoPreset } });
	assert.ok(estTrimmed.estimatedBytes < estFull.estimatedBytes * 0.4, 'Trimmed 30s estimate should be ~1/4 of 120s estimate');
	console.log('PASS estimator scene, VBR, CRF & trim duration sensitivity');
}

// 3. Custom profiles CRUD, serialization & import auto-sanitization
{
	const p1 = createCustomProfile('video-compress', 'My Bilibili 1080p', {
		...defaultKomorebiVideoPreset,
		scene: 'anime',
		codec: 'hevc',
		rateControlMode: 'crf',
		customCrf: 21,
		pixelFormat: '10bit',
		resolution: '1080p',
	}, 'Anime archival');
	assert.ok(p1.id.startsWith('kp_'));
	assert.ok(buildProfileSummary(p1).includes('CRF 21'));

	const p1Updated = updateCustomProfile(p1, { name: 'My Bilibili 1080p v2' });
	assert.equal(p1Updated.name, 'My Bilibili 1080p v2');

	const exported = serializeProfilesBundle([p1Updated]);
	const imported = parseAndValidateImportedProfiles(exported, []);
	assert.equal(imported.imported.length, 1);
	assert.equal(imported.imported[0].name, 'My Bilibili 1080p v2');

	// Import with conflicting parameters gets auto-sanitized on load
	const dirtyBundle = JSON.stringify({
		profiles: [
			{
				name: 'Broken WebM Profile',
				workflow: 'video-compress',
				preset: {
					scene: 'invalid-scene',
					container: 'webm',
					codec: 'h264',
					audioCodec: 'aac',
					quality: 99,
				},
			},
		],
	});
	const cleaned = parseAndValidateImportedProfiles(dirtyBundle, []);
	assert.equal(cleaned.imported.length, 1);
	const cleanPreset = cleaned.imported[0].preset;
	assert.equal(cleanPreset.codec, 'av1', 'Imported broken WebM codec should auto-fix to av1');
	assert.equal(cleanPreset.audioCodec, 'opus', 'Imported broken WebM audioCodec should auto-fix to opus');
	assert.equal(cleanPreset.scene, 'general');

	assert.equal(parseAndValidateImportedProfiles('{bad json', []).error, 'INVALID_JSON');
	console.log('PASS custom profiles CRUD, export/import & dirty JSON sanitization');
}

// 4. Real FFmpeg smoke encodes for new scenes, crop + custom dims + loudnorm + trim
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-scenes-'));
	try {
		const fixture = path.join(tempDir, 'src.mp4');
		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=2.0:r=24',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2.0',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Fixture generation failed: ${gen.stderr}`);

		// 4a. Social scene + crop + custom 320x180 + trim 0.3..1.3 + loudnorm
		const outSocial = path.join(tempDir, 'social_trimmed.mp4');
		const socialParams = buildKomorebiVideoParams([fixture], {
			...defaultKomorebiVideoPreset,
			scene: 'social',
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			resolution: 'custom',
			customWidth: 320,
			customHeight: 180,
			scaleMode: 'crop',
			audioCodec: 'aac',
			audioBitrateKbps: 128,
			audioLoudnorm: true,
			trimStart: '0.3',
			trimEnd: '1.3',
		});
		const socialArgs = buildKomorebiFFmpegArgs(socialParams, outSocial, [], true, { hasVideo: true, hasAudio: true, videoWidth: 640, videoHeight: 360, videoFps: 24 });
		const runSocial = spawnSync(ffmpegPath, socialArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(runSocial.status, 0, `Social crop+trim+loudnorm encode failed: ${runSocial.stderr}`);
		assert.ok(fs.existsSync(outSocial) && fs.statSync(outSocial).size > 0);

		// 4b. Audio voice scene (Opus 64k mono + loudnorm + volumeDb)
		const outVoice = path.join(tempDir, 'voice.opus');
		const voiceParams = buildKomorebiAudioParams([fixture], {
			scene: 'voice',
			format: 'opus',
			quality: 3,
			customBitrateKbps: 64,
			sampleRate: 48000,
			channels: 1,
			loudnorm: true,
			volumeDb: 1.5,
			trimStart: '0.2',
			trimEnd: '1.2',
		});
		const voiceArgs = buildKomorebiFFmpegArgs(voiceParams, outVoice, [], true);
		const runVoice = spawnSync(ffmpegPath, voiceArgs, { encoding: 'utf8', windowsHide: true });
		assert.equal(runVoice.status, 0, `Voice scene audio encode failed: ${runVoice.stderr}`);
		assert.ok(fs.existsSync(outVoice) && fs.statSync(outVoice).size > 0);

		console.log('PASS real FFmpeg smoke encodes for social/crop/trim/loudnorm/voice');
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL SCENES & PROFILES TESTS PASSED');
process.exit(0);
