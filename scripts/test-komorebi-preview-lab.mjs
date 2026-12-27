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

const { FFBoxService } = require(path.join(rootDir, 'src/backend/FFBoxService.ts'));
const { defaultKomorebiVideoPreset } = require(path.join(rootDir, 'src/common/komorebiPresets.ts'));

const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-preview-lab-test-'));

try {
	const sampleMp4 = path.join(tempDir, 'sample.mp4');
	const gen = spawnSync(ffmpegPath, [
		'-y', '-hide_banner', '-loglevel', 'error',
		'-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=4.0:r=24',
		'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=4.0',
		'-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
		sampleMp4,
	], { encoding: 'utf8', windowsHide: true });
	assert.equal(gen.status, 0, `Fixture failed: ${gen.stderr}`);

	const service = new FFBoxService(true);
	service.ffmpegPath = ffmpegPath;

	const frame = await service.extractPreviewFrame({ filePath: sampleMp4, timestampSec: 1.5 });
	assert.ok(frame.dataUrl.startsWith('data:image/jpeg;base64,') && frame.dataUrl.length > 500, 'Must extract valid JPEG data URL');
	console.log('PASS extractPreviewFrame JPEG data URL');

	const preview = await service.runPreviewEncode({
		filePath: sampleMp4,
		preset: {
			...defaultKomorebiVideoPreset,
			codec: 'h264',
			container: 'mp4',
			hardwareEncoder: 'cpu',
			encodeSpeed: 'fast',
			rateControlMode: 'crf',
			customCrf: 24,
		},
		startSec: 0.5,
		durationSec: 2,
		computeVmaf: false,
	});
	assert.ok(preview.beforeDataUrl.startsWith('data:image/jpeg;base64,'), 'Must return beforeDataUrl');
	assert.ok(preview.afterDataUrl.startsWith('data:image/jpeg;base64,'), 'Must return afterDataUrl');
	assert.ok(preview.clipBytes > 0 && preview.projectedFullBytes >= preview.clipBytes, 'Must compute clipBytes & projectedFullBytes');
	assert.ok(typeof preview.ssim === 'number' && preview.ssim > 0.7 && preview.ssim <= 1, `Expected valid SSIM in (0.7, 1], got ${preview.ssim}`);
	assert.ok(typeof preview.psnr === 'number' && preview.psnr > 20, `Expected valid PSNR > 20 dB, got ${preview.psnr}`);
	console.log(`PASS runPreviewEncode: SSIM=${preview.ssim.toFixed(4)}, PSNR=${preview.psnr.toFixed(2)} dB, clip=${preview.clipBytes}B, projected=${preview.projectedFullBytes}B`);
} finally {
	fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log('ALL M3 PREVIEW LAB TESTS PASSED');
process.exit(0);
