import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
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

const doctor = require(path.join(rootDir, 'src/common/komorebiDoctor.ts'));
const failDoctor = require(path.join(rootDir, 'src/common/komorebiFailureDoctor.ts'));
const presets = require(path.join(rootDir, 'src/common/komorebiPresets.ts'));
const validator = require(path.join(rootDir, 'src/common/komorebiValidator.ts'));

const { diagnoseKomorebiMedia, parseCropDetectOutput } = doctor;
const { diagnoseKomorebiFailure } = failDoctor;
const {
	defaultKomorebiVideoPreset,
	defaultKomorebiAudioPreset,
	defaultKomorebiRemuxPreset,
	buildKomorebiVideoParams,
	buildKomorebiFFmpegArgs,
	getKomorebiMediaHints,
} = presets;
const { validateAndFixKomorebiVideoPreset } = validator;

// 1. Source-aware Media Doctor checks (HDR, Interlaced, Upscale, Remux opportunity, Anime 10-bit)
{
	const hdrHints = getKomorebiMediaHints({
		demuxer: 'matroska',
		path: 'C:\\movie.mkv',
		duration: 120,
		bitrate: 18000,
		metadata: {},
		chapters: [],
		streams: [
			{
				type: 'video',
				codec: 'hevc',
				pixelFormat: 'yuv420p10le',
				resolution: '3840x2160',
				fps: 23.976,
				bitrate: 17000,
				infoText: 'Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160, 23.98 fps',
				metadata: {},
				sidedata: ['Mastering display metadata'],
			},
			{ type: 'audio', codec: 'aac', infoText: 'Audio: aac, 48000 Hz, stereo', metadata: {}, sidedata: [] },
		],
	});
	assert.equal(hdrHints.videoIsHdr, true, 'HDR stream must be flagged');
	const hdrDiags = diagnoseKomorebiMedia({
		workflow: 'video-compress',
		hints: hdrHints,
		videoPreset: { ...defaultKomorebiVideoPreset, codec: 'h264', pixelFormat: '8bit', hdrToSdr: false },
		audioPreset: defaultKomorebiAudioPreset,
		remuxPreset: defaultKomorebiRemuxPreset,
	});
	assert.ok(hdrDiags.some((d) => d.id === 'hdr-washout'), 'Must warn HDR washout when encoding to 8-bit H.264 without hdrToSdr');

	const interlacedAndUpscaleDiags = diagnoseKomorebiMedia({
		workflow: 'video-compress',
		inputInfo: {
			demuxer: 'mkv',
			path: 'C:\\clip.mkv',
			duration: 60,
			bitrate: 3500,
			metadata: {},
			chapters: [],
			streams: [
				{
					type: 'video',
					codec: 'h264',
					pixelFormat: 'yuv420p',
					resolution: '1280x720',
					fps: 25,
					bitrate: 3200,
					infoText: 'Video: h264, yuv420p(tv, bt709, top first), 1280x720, 25 fps',
					metadata: {},
					sidedata: [],
				},
				{ type: 'audio', codec: 'aac', infoText: 'Audio: aac, 48000 Hz, stereo', metadata: {}, sidedata: [] },
			],
		},
		videoPreset: { ...defaultKomorebiVideoPreset, container: 'mp4', resolution: '2160p', deinterlace: false },
		audioPreset: defaultKomorebiAudioPreset,
		remuxPreset: defaultKomorebiRemuxPreset,
	});
	assert.ok(interlacedAndUpscaleDiags.some((d) => d.id === 'interlaced-source'), 'Must warn on interlaced top-first footage');
	assert.ok(interlacedAndUpscaleDiags.some((d) => d.id === 'upscale-warning'), 'Must warn when upscaling 720p -> 2160p');

	// Smart remux opportunity
	const remuxOppDiags = diagnoseKomorebiMedia({
		workflow: 'video-compress',
		inputInfo: {
			demuxer: 'matroska',
			path: 'C:\\stream.mkv',
			duration: 60,
			bitrate: 4000,
			metadata: {},
			chapters: [],
			streams: [
				{ type: 'video', codec: 'h264', pixelFormat: 'yuv420p', resolution: '1920x1080', fps: 30, bitrate: 3800, infoText: 'Video: h264, yuv420p, 1920x1080', metadata: {}, sidedata: [] },
				{ type: 'audio', codec: 'aac', infoText: 'Audio: aac, 48000 Hz, stereo', metadata: {}, sidedata: [] },
			],
		},
		videoPreset: { ...defaultKomorebiVideoPreset, container: 'mp4', quality: 2 },
		audioPreset: defaultKomorebiAudioPreset,
		remuxPreset: defaultKomorebiRemuxPreset,
	});
	assert.ok(remuxOppDiags.some((d) => d.id === 'remux-opportunity'), 'Must surface 2-second lossless remux opportunity');
	console.log('PASS Media Doctor rules (HDR, interlaced, upscale, remux opportunity)');
}

// 2. Post-Failure Auto-Diagnosis checks
{
	assert.equal(diagnoseKomorebiFailure('av_interleaved_write_frame(): No space left on device')?.code, 'DISK_FULL');
	assert.equal(diagnoseKomorebiFailure('Error opening output file C:\\out.mp4: Permission denied')?.code, 'PERMISSION_DENIED');
	assert.equal(
		diagnoseKomorebiFailure("[Parsed_subtitles_0] Invalid UTF-8 in subtitle stream", { burnSubtitleMode: 'external', externalSubtitlePath: 'C:\\sub.srt' })?.code,
		'SUBTITLE_ENCODING',
	);
	assert.equal(diagnoseKomorebiFailure('[h264_nvenc] OpenEncodeSessionEx failed: incompatible client key')?.code, 'HARDWARE_ENCODER_FAILED');
	assert.equal(diagnoseKomorebiFailure('[libx264] height not divisible by 2 (1920x803)')?.code, 'PIXEL_OR_DIM_INCOMPATIBLE');
	assert.equal(diagnoseKomorebiFailure('[mp4] Could not find tag for codec pcm_s16le in stream #1')?.code, 'CONTAINER_CODEC_MISMATCH');
	assert.equal(diagnoseKomorebiFailure('Non-monotonous DTS in output stream 0:0')?.code, 'CORRUPT_TIMESTAMPS');
	console.log('PASS Failure Doctor pattern matching (7 failure modes)');
}

// 3. Real FFmpeg black-bar generation -> cropdetect -> crop filter encode verification
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-doctor-'));
	try {
		const letterboxed = path.join(tempDir, 'letterbox.mp4');
		const croppedOut = path.join(tempDir, 'cropped.mp4');
		// Create a 320x240 video with 40px top & 40px bottom pure black bars (active area 320x160 at y=40)
		const gen = spawnSync(ffmpegPath, [
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=s=320x160:d=1.5:r=24',
			'-vf', 'pad=320:240:0:40:color=black',
			'-c:v', 'libx264', '-pix_fmt', 'yuv420p',
			letterboxed,
		], { encoding: 'utf8', windowsHide: true });
		assert.equal(gen.status, 0, `Letterbox fixture failed: ${gen.stderr}`);

		const probe = spawnSync(ffmpegPath, [
			'-hide_banner', '-loglevel', 'info',
			'-i', letterboxed,
			'-frames:v', '12',
			'-vf', 'cropdetect=24:16:0',
			'-an', '-f', 'null', '-',
		], { encoding: 'utf8', windowsHide: true });
		const parsed = parseCropDetectOutput(probe.stderr, 320, 240);
		assert.equal(parsed.detected, true, `Expected black bars detected, stderr=${probe.stderr}`);
		assert.ok(parsed.cropRect, 'Must return cropRect');
		assert.equal(parsed.cropRect.width, 320, 'Active width should be 320');
		assert.ok(Math.abs(parsed.cropRect.height - 160) <= 16, `Active height should be ~160, got ${parsed.cropRect.height}`);
		assert.ok(parsed.savedPercent >= 25, `Saved percent should be >=25%, got ${parsed.savedPercent}`);

		// Now validate + encode with that cropRect & bwdif deinterlace
		const checked = validateAndFixKomorebiVideoPreset({
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			cropRect: parsed.cropRect,
			deinterlace: true,
		}, { sourceWidth: 320, sourceHeight: 240 });
		const params = buildKomorebiVideoParams([letterboxed], checked.preset);
		const args = buildKomorebiFFmpegArgs(params, croppedOut, [], true, { hasVideo: true, hasAudio: false, videoWidth: 320, videoHeight: 240 });
		const vfIdx = args.indexOf('-vf');
		assert.ok(vfIdx >= 0 && args[vfIdx + 1].includes('crop=') && args[vfIdx + 1].includes('bwdif=0:-1:1'), `Expected crop+bwdif in -vf, got ${args[vfIdx + 1]}`);
		const enc = spawnSync(ffmpegPath, args, { encoding: 'utf8', windowsHide: true });
		assert.equal(enc.status, 0, `Crop+bwdif real encode failed: ${enc.stderr}`);
		assert.ok(fs.existsSync(croppedOut) && fs.statSync(croppedOut).size > 0);
		console.log(`PASS real FFmpeg cropdetect (${parsed.cropRect.width}x${parsed.cropRect.height} +${parsed.cropRect.x},+${parsed.cropRect.y}) & crop+bwdif encode`);
	} finally {
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL M1 DOCTOR TESTS PASSED');
process.exit(0);
