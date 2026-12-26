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

const presets = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const estimator = require(path.join(rootDir, 'src', 'common', 'komorebiEstimator.ts'));
const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
const ffprobePath = path.join(rootDir, 'tools', 'ffprobe.exe');

assert.ok(fs.existsSync(ffmpegPath), 'ffmpeg.exe required');
assert.ok(fs.existsSync(ffprobePath), 'ffprobe.exe required');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-est-test-'));
try {
	const srcPath = path.join(tmpDir, 'source.mp4');
	// Generate a 4-second 1080p30 H.264 clip with audio
	const gen = spawnSync(ffmpegPath, [
		'-y', '-hide_banner', '-loglevel', 'error',
		'-f', 'lavfi', '-i', 'mandelbrot=size=1920x1080:rate=30:end_pts=120',
		'-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
		'-t', '4',
		'-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-b:a', '128k',
		srcPath,
	], { encoding: 'utf8', timeout: 30000 });
	assert.equal(gen.status, 0, `Source generation failed: ${gen.stderr}`);

	const probe = JSON.parse(spawnSync(ffprobePath, [
		'-v', 'error', '-show_format', '-show_streams', '-print_format', 'json', srcPath,
	], { encoding: 'utf8' }).stdout);
	const vStream = probe.streams.find((s) => s.codec_type === 'video');
	const aStream = probe.streams.find((s) => s.codec_type === 'audio');
	const sourceBytes = fs.statSync(srcPath).size;
	const durationSec = Number(probe.format.duration) || 4;
	const sourceVideoBitrateKbps = vStream?.bit_rate ? Number(vStream.bit_rate) / 1000 : undefined;
	const sourceAudioBitrateKbps = aStream?.bit_rate ? Number(aStream.bit_rate) / 1000 : 128;

	const baseInput = {
		durationSec,
		sourceBytes,
		sourceWidth: vStream.width,
		sourceHeight: vStream.height,
		sourceFps: 30,
		sourceVideoCodec: vStream.codec_name,
		sourceVideoBitrateKbps,
		sourceAudioBitrateKbps,
		hasAudio: true,
		availableHardwareEncoders: [],
		forceCpu: true,
	};

	const runCase = (label, presetPatch, forceCpu = true, availableHardwareEncoders = []) => {
		const preset = presets.normalizeKomorebiVideoPreset({
			...presets.defaultKomorebiVideoPreset,
			scene: 'live',
			outputDir: tmpDir,
			outputNameTemplate: label,
			...presetPatch,
		});
		const est = estimator.estimateKomorebiVideoOutput({
			...baseInput,
			preset,
			forceCpu,
			availableHardwareEncoders,
		});
		assert.ok(est && est.estimatedBytes > 0, `${label}: estimate must succeed`);
		const outFile = path.join(tmpDir, `${label}.${preset.container}`);
		const outParams = presets.buildKomorebiVideoParams([srcPath], preset);
		const args = presets.buildKomorebiFFmpegArgs(outParams, outFile, availableHardwareEncoders, forceCpu, {
			hasVideo: true,
			hasAudio: true,
			videoCodec: vStream.codec_name,
			videoFps: 30,
			audioBitrate: sourceAudioBitrateKbps,
		});
		const run = spawnSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { encoding: 'utf8', timeout: 60000 });
		assert.equal(run.status, 0, `${label} ffmpeg failed: ${run.stderr}`);
		const actualBytes = fs.statSync(outFile).size;
		const ratio = est.estimatedBytes / actualBytes;
		console.log(`${label.padEnd(20)} | src=${(sourceBytes / 1024).toFixed(0)}KB | est=${(est.estimatedBytes / 1024).toFixed(0)}KB | act=${(actualBytes / 1024).toFixed(0)}KB | est/act=${ratio.toFixed(2)}x | grow=${est.isLargeGrowth}`);
		return { est, actualBytes, ratio };
	};

	// 1. AVI MPEG-4 across Q1..Q4 must strictly decrease in both actual AND estimated size
	const mpeg4Results = [];
	for (const q of [1, 2, 3, 4]) {
		mpeg4Results.push(runCase(`avi_mpeg4_q${q}`, {
			container: 'avi',
			codec: 'mpeg4',
			quality: q,
			resolution: 'source',
			frameRate: 'auto',
		}));
	}
	for (let i = 0; i < 3; i++) {
		assert.ok(mpeg4Results[i].actualBytes > mpeg4Results[i + 1].actualBytes, `AVI MPEG-4 actual Q${i + 1} should be larger than Q${i + 2}`);
		assert.ok(mpeg4Results[i].est.estimatedBytes > mpeg4Results[i + 1].est.estimatedBytes, `AVI MPEG-4 estimated Q${i + 1} should be larger than Q${i + 2}`);
		assert.ok(mpeg4Results[i].ratio >= 0.5 && mpeg4Results[i].ratio <= 2.0, `AVI MPEG-4 Q${i + 1} estimate should stay within 2x of actual, got ${mpeg4Results[i].ratio.toFixed(2)}x`);
	}
	// Compact HEVC 2Mbps source -> AVI MPEG-4 Q1 must predict clear growth (no artificial 1.02x cap!)
	const compactHevcToMpeg4 = estimator.estimateKomorebiVideoOutput({
		...baseInput,
		sourceBytes: 1_000_000, // ~2000 kbps over 4s
		sourceVideoCodec: 'hevc',
		sourceVideoBitrateKbps: 1850,
		preset: presets.normalizeKomorebiVideoPreset({
			...presets.defaultKomorebiVideoPreset,
			container: 'avi',
			codec: 'mpeg4',
			quality: 1,
			resolution: 'source',
			frameRate: 'auto',
		}),
	});
	assert.ok(compactHevcToMpeg4.estimatedBytes > 1_000_000 * 1.8 && compactHevcToMpeg4.isLargeGrowth, 'Compact HEVC -> AVI MPEG-4 Q1 should predict >1.8x growth rather than artificial 1.02x cap');

	// 2. AMV across Q1 (240p15) -> Q4 (72p10) must strictly decrease in actual & estimated size
	const amvQ1 = runCase('amv_q1', { container: 'amv', codec: 'amv', quality: 1, resolution: '240p', frameRate: 15 });
	const amvQ2 = runCase('amv_q2', { container: 'amv', codec: 'amv', quality: 2, resolution: '120p', frameRate: 10 });
	const amvQ4 = runCase('amv_q4', { container: 'amv', codec: 'amv', quality: 4, resolution: '72p', frameRate: 10 });
	assert.ok(amvQ1.actualBytes > amvQ2.actualBytes && amvQ2.actualBytes > amvQ4.actualBytes, 'AMV actual sizes should decrease Q1 > Q2 > Q4');
	assert.ok(amvQ1.est.estimatedBytes > amvQ2.est.estimatedBytes && amvQ2.est.estimatedBytes > amvQ4.est.estimatedBytes, 'AMV estimated sizes should decrease Q1 > Q2 > Q4');

	// 3. AMV at 1080p on a typical 3Mbps 1080p source must predict large growth (isLargeGrowth = true), never bogus shrink!
	const amv1080Est = estimator.estimateKomorebiVideoOutput({
		...baseInput,
		sourceBytes: 1_500_000, // 3 Mbps over 4s
		sourceVideoBitrateKbps: 2872,
		preset: presets.normalizeKomorebiVideoPreset({
			...presets.defaultKomorebiVideoPreset,
			container: 'amv',
			codec: 'amv',
			quality: 1,
			resolution: 'source',
			frameRate: 15,
		}),
	});
	assert.ok(amv1080Est.estimatedBytes > 1_500_000 * 1.5 && amv1080Est.isLargeGrowth, '1080p AMV must predict large growth and trigger isLargeGrowth warning');

	// 4. H.264 / HEVC CPU vs HW estimator differentiation
	const hevcCpuEst = estimator.estimateKomorebiVideoOutput({
		...baseInput,
		preset: { ...presets.defaultKomorebiVideoPreset, codec: 'hevc', quality: 3, hardwareEncoder: 'cpu' },
		forceCpu: true,
		availableHardwareEncoders: ['hevc_nvenc'],
	});
	const hevcHwEst = estimator.estimateKomorebiVideoOutput({
		...baseInput,
		preset: { ...presets.defaultKomorebiVideoPreset, codec: 'hevc', quality: 3, hardwareEncoder: 'nvidia' },
		forceCpu: false,
		availableHardwareEncoders: ['hevc_nvenc'],
	});
	assert.ok(hevcHwEst.estimatedBytes > hevcCpuEst.estimatedBytes, 'Hardware HEVC estimate should be higher than CPU libx265 at same tier');

	// 5. GIF estimation sanity
	runCase('gif_q3', { container: 'gif', codec: 'gif', quality: 3, resolution: '480p', frameRate: 10 });
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('Komorebi estimator checks passed');
