import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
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

const presets = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const ffmpegInvoke = require(path.join(rootDir, 'src', 'backend', 'FFmpegInvoke.ts'));

const failures = [];
const test = (name, action) => {
	try {
		action();
		console.log(`PASS ${name}`);
	} catch (error) {
		failures.push({ name, error });
		console.error(`FAIL ${name}: ${error.message}`);
	}
};

const buildVideoArgs = ({ frameRate = 'auto', resolution = 'source', sourceFps = 29.97 } = {}) => {
	const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		container: 'mp4',
		codec: 'hevc',
		audioSource: 'none',
		frameRate,
		resolution,
	});
	return presets.buildKomorebiFFmpegArgs(
		params,
		'C:\\output.mp4',
		['hevc_amf'],
		false,
		{ hasVideo: true, hasAudio: false, videoFps: sourceFps },
	);
};

const getVideoFilter = (args) => {
	const index = args.indexOf('-vf');
	return index >= 0 ? args[index + 1] : undefined;
};

test('auto 29.97 FPS omits a redundant fps filter', () => {
	assert.equal(getVideoFilter(buildVideoArgs({ sourceFps: 29.97 })), undefined);
});

test('auto FPS treats 30000/1001 as equivalent to 29.97', () => {
	assert.equal(getVideoFilter(buildVideoArgs({ sourceFps: 30000 / 1001 })), undefined);
});

test('auto FPS treats 24000/1001 as equivalent to 23.976', () => {
	assert.equal(getVideoFilter(buildVideoArgs({ sourceFps: 24000 / 1001 })), undefined);
});

test('an explicit 24 FPS selection still generates fps=24', () => {
	assert.equal(getVideoFilter(buildVideoArgs({ frameRate: 24, sourceFps: 29.97 })), 'fps=24');
});

test('resolution-only changes retain scale without redundant fps', () => {
	assert.equal(getVideoFilter(buildVideoArgs({ resolution: '720p', sourceFps: 29.97 })), 'scale=-2:720:flags=bicubic');
});

const hardwareCases = [
	['AMD AMFQueryVersion', ['hevc_amf'], 'AMFQueryVersion failed with error 1'],
	['AMD device context', ['hevc_amf'], 'Failed to create hardware device context (AMF)'],
	['AMD runtime DLL', ['hevc_amf'], 'DLL amfrt64.dll failed to open'],
	['AMD component', ['h264_amf'], 'CreateComponent(AMFVideoEncoderVCE_AVC) failed'],
	['AMD initialise spelling', ['hevc_amf'], 'AMF failed to initialise'],
	['AMD initialize spelling', ['hevc_amf'], 'AMF failed to initialize'],
	['NVIDIA missing device', ['hevc_nvenc'], 'No NVENC capable devices found'],
	['NVIDIA session', ['h264_nvenc'], 'OpenEncodeSessionEx failed: unsupported device'],
	['NVIDIA encoder init', ['h264_nvenc'], 'InitializeEncoder failed: invalid param'],
	['Intel MFX init', ['hevc_qsv'], 'Error initializing an internal MFX session'],
	['Intel missing device', ['h264_qsv'], 'No usable QSV device found'],
	['Intel hardware device', ['hevc_qsv'], 'QSV hardware device initialization failure'],
];

for (const [name, args, message] of hardwareCases) {
	test(`${name} allows CPU fallback`, () => {
		assert.equal(typeof ffmpegInvoke.shouldKomorebiCpuFallback, 'function');
		assert.equal(ffmpegInvoke.shouldKomorebiCpuFallback([message], args, false), true);
	});
}

const nonHardwareCases = [
	'input.mp4: No such file or directory',
	'Permission denied',
	'No space left on device',
	'codec not currently supported in container',
	'Error opening output file C:\\missing\\output.mp4',
	'Error while opening encoder for output stream 0:1 (audio)',
	'Invalid data found when processing input',
];

for (const message of nonHardwareCases) {
	test(`non-hardware error does not fall back: ${message}`, () => {
		assert.equal(typeof ffmpegInvoke.shouldKomorebiCpuFallback, 'function');
		assert.equal(ffmpegInvoke.shouldKomorebiCpuFallback([message], ['hevc_amf'], false), false);
	});
}

test('user stopping a task prevents CPU fallback', () => {
	assert.equal(typeof ffmpegInvoke.shouldKomorebiCpuFallback, 'function');
	assert.equal(ffmpegInvoke.shouldKomorebiCpuFallback(['AMFQueryVersion failed'], ['hevc_amf'], true), false);
});

test('a hardware-looking message without a hardware encoder argument does not fall back', () => {
	assert.equal(ffmpegInvoke.shouldKomorebiCpuFallback(['AMFQueryVersion failed'], ['libx265'], false), false);
});

test('reset cleanup removes only the CPU fallback marker', () => {
	assert.equal(typeof presets.clearKomorebiCpuFallbackState, 'function');
	const params = {
		extra: {
			komorebiCpuFallbackTried: true,
			komorebiFallbackTried: true,
			komorebiRemuxFallback: true,
		},
	};
	presets.clearKomorebiCpuFallbackState(params);
	assert.equal('komorebiCpuFallbackTried' in params.extra, false);
	assert.equal(params.extra.komorebiFallbackTried, true);
	assert.equal(params.extra.komorebiRemuxFallback, true);
});

test('a newly applied preset contains no stale CPU fallback marker', () => {
	assert.equal(typeof presets.clearKomorebiCpuFallbackState, 'function');
	const params = presets.buildKomorebiVideoParams(['C:\\input.mp4'], {
		...presets.defaultKomorebiVideoPreset,
		hardwareEncoder: 'amd',
		codec: 'hevc',
	});
	params.extra.komorebiCpuFallbackTried = true;
	presets.clearKomorebiCpuFallbackState(params);
	assert.equal('komorebiCpuFallbackTried' in params.extra, false);
	assert.equal(params.extra.komorebiPreset.hardwareEncoder, 'amd');
});

const serviceSource = fs.readFileSync(path.join(rootDir, 'src', 'backend', 'FFBoxService.ts'), 'utf8');
const appStoreSource = fs.readFileSync(path.join(rootDir, 'src', 'renderer', 'src', 'stores', 'appStore.ts'), 'utf8');
const normalViewSource = fs.readFileSync(path.join(rootDir, 'src', 'renderer', 'src', 'App', 'MainFrame', 'MainArea', 'ParaBox', 'KomorebiNormalView.vue'), 'utf8');

test('taskReset clears the CPU fallback marker through the dedicated helper', () => {
	const taskResetSource = serviceSource.slice(serviceSource.indexOf('public taskReset'), serviceSource.indexOf('private storeUnfinishedTask'));
	assert.match(taskResetSource, /clearKomorebiCpuFallbackState\(task\.after\)/);
});

test('backend and renderer preset application clear stale CPU fallback state', () => {
	const setParametersSource = serviceSource.slice(serviceSource.indexOf('public async setParameters'));
	assert.match(setParametersSource, /clearKomorebiCpuFallbackState\(param\)/);
	const applyStart = appStoreSource.indexOf('async applyKomorebiNormalPreset');
	const applyEnd = appStoreSource.indexOf('getCurrentNcmParams(', applyStart);
	const applyPresetSource = appStoreSource.slice(applyStart, applyEnd);
	assert.match(applyPresetSource, /clearKomorebiCpuFallbackState\(taskParams\)/);
});

test('the selected task CPU fallback state is displayed next to hardware encoding', () => {
	assert.match(normalViewSource, /currentTaskCpuFallback/);
	assert.match(normalViewSource, /tr\.notes\.cpuFallback/);
	assert.match(fs.readFileSync(path.join(rootDir, 'src', 'common', 'i11n', 'zh-CN.ts'), 'utf8'), /当前任务已回退到 CPU 编码/);
	assert.match(fs.readFileSync(path.join(rootDir, 'src', 'common', 'i11n', 'en-US.ts'), 'utf8'), /The current task has fallen back to CPU encoding/);
	assert.match(fs.readFileSync(path.join(rootDir, 'src', 'common', 'i11n', 'ja-JP.ts'), 'utf8'), /現在のタスクは CPU エンコードにフォールバックしました/);
});

if (failures.length) {
	throw new assert.AssertionError({
		message: `${failures.length} Komorebi fallback/FPS checks failed`,
		actual: failures.length,
		expected: 0,
		operator: 'strictEqual',
	});
}

console.log('Komorebi fallback and FPS checks passed');
