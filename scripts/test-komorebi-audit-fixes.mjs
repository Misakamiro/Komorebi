import assert from 'node:assert/strict';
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
	if (request.startsWith('@renderer/')) {
		return path.join(rootDir, 'src', 'renderer', 'src', `${request.slice('@renderer/'.length)}.ts`);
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

globalThis.buildInfo = { isDev: true, version: 'test', buildNumber: 0 };

const { resolveSafeUploadPath } = require(path.join(rootDir, 'src', 'backend', 'uiBridge.ts'));
const { dashboardTimer, overallProgressTimer } = require(path.join(rootDir, 'src', 'renderer', 'src', 'common', 'dashboardCalc.ts'));
const { parseTimeString } = require(path.join(rootDir, 'src', 'common', 'utils.ts'));
const { TaskStatus } = require(path.join(rootDir, 'src', 'common', 'types.ts'));
const { FFmpeg } = require(path.join(rootDir, 'src', 'backend', 'FFmpegInvoke.ts'));

// 1. Path traversal blocking in uiBridge.resolveSafeUploadPath
{
	const baseDir = path.join(os.tmpdir(), 'KomorebiSafeUploadTest');
	assert.ok(resolveSafeUploadPath('abc123def456', baseDir)?.startsWith(path.resolve(baseDir) + path.sep), 'Valid hash should resolve inside uploadDir');
	assert.ok(resolveSafeUploadPath('video.mp4⬝deadbeef', baseDir)?.startsWith(path.resolve(baseDir) + path.sep), 'Valid merged cache name should resolve');
	for (const evil of ['', ' ', '.', '..', '../evil.txt', '..\\evil.txt', 'a/b', 'a\\b', '/etc/passwd', 'C:\\Windows\\win.ini', 'foo\0bar']) {
		assert.equal(resolveSafeUploadPath(evil, baseDir), null, `Evil upload path should be rejected: ${JSON.stringify(evil)}`);
	}
	console.log('PASS uiBridge resolveSafeUploadPath path traversal checks');
}

// 2. storeUnfinishedTask must use continue (not break) so later unfinished tasks are persisted
{
	const serviceSrc = fs.readFileSync(path.join(rootDir, 'src', 'backend', 'FFBoxService.ts'), 'utf8');
	const match = serviceSrc.match(/private storeUnfinishedTask\([^)]*\)[^{]*\{([\s\S]*?)\n\t\}/);
	assert.ok(match, 'Should find storeUnfinishedTask method in FFBoxService.ts');
	assert.ok(!/\bbreak\s*;/.test(match[1]), 'storeUnfinishedTask must not use break when skipping finished tasks');
	assert.ok(/\bcontinue\s*;/.test(match[1]), 'storeUnfinishedTask should use continue when skipping non-unfinished tasks');
	console.log('PASS FFBoxService storeUnfinishedTask continue check');
}

// 3. dashboardCalc must handle missing task.before[0] (e.g. NCM or slow metadata) without throwing
{
	const fakeNcmTask = {
		kind: 'ncm',
		status: TaskStatus.running,
		before: [],
		after: { input: { files: [] }, outputs: [] },
		ncm: { inputs: ['a.ncm', 'b.ncm'] },
		progressLog: {
			time: [[0, 0], [1, 1], [2, 2]],
			frame: [[0, 0], [1, 0], [2, 0]],
			size: [[0, 0], [1, 100], [2, 200]],
			lastStarted: Date.now() / 1000 - 2,
			elapsed: 0,
			lastPaused: 0,
		},
		dashboard: { progress: 0.5, bitrate: 0, speed: 0, time: 0, frame: 0, size: 0 },
		dashboard_smooth: { progress: 0.5, bitrate: 0, speed: 0, time: 0, frame: 0, size: 0 },
	};
	assert.doesNotThrow(() => dashboardTimer(fakeNcmTask, 50), 'dashboardTimer must not crash when before[0] is missing');
	fakeNcmTask.dashboard_smooth.progress = 0.5;

	const serverData = {
		progress: 0,
		tasks: {
			0: { status: TaskStatus.finished, before: [{ duration: 100 }], after: { input: { files: [] }, outputs: [] }, dashboard_smooth: { progress: 1 } },
			1: fakeNcmTask,
		},
	};
	overallProgressTimer(serverData);
	assert.ok(Math.abs(serverData.progress - 0.5) < 0.01, `overallProgressTimer should track active NCM task (~0.5) without historical finished task skew, got ${serverData.progress}`);
	console.log('PASS dashboardCalc missing metadata & NCM overall progress checks');
}

// 4. parseTimeString boundary values (returns -1 on invalid input)
{
	assert.equal(parseTimeString('00:01:30.5'), 90.5);
	assert.equal(parseTimeString('1:02:03'), 3723);
	assert.equal(parseTimeString('12.5'), 12.5);
	assert.equal(parseTimeString('invalid'), -1);
	assert.equal(parseTimeString(''), -1);
	assert.equal(parseTimeString('N/A'), -1);
	assert.equal(parseTimeString('00:65:00'), -1);
	assert.equal(parseTimeString('00:00:75'), -1);
	console.log('PASS parseTimeString boundary checks');
}

// 5. FFmpegInvoke fast-fail hardware error log flush before closed event
{
	const ffmpegPath = path.join(rootDir, 'tools', 'ffmpeg.exe');
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('FFmpegInvoke fast-fail test timed out')), 8000);
		let capturedStderr = '';
		const proc = new FFmpeg(ffmpegPath, 0, [
			'-hide_banner',
			'-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.04',
			'-frames:v', '1', '-pix_fmt', 'nv12',
			'-c:v', 'av1_nvenc',
			'-f', 'null', '-',
		]);
		proc.on('data', ({ content }) => {
			capturedStderr += content;
		});
		proc.on('closed', (code) => {
			clearTimeout(timer);
			try {
				assert.ok(capturedStderr.length > 0, 'Fast-fail stderr output must already be emitted via data before closed event fires');
				if (code !== 0) {
					assert.ok(proc.messages.length > 0, `Fast-fail hardware error must be flushed into proc.messages before closed (stderr=${capturedStderr.slice(0, 200)})`);
				}
				console.log('PASS FFmpegInvoke fast-fail log flush:', proc.messages.length, 'messages,', capturedStderr.length, 'stderr chars before closed');
				resolve();
			} catch (err) {
				reject(err);
			}
		});
	});
}

console.log('Komorebi audit fixes checks passed');
