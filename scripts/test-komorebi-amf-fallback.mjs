import assert from 'node:assert/strict';
import fs from 'node:fs';
import Module from 'node:module';
import path from 'node:path';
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

const {
	buildKomorebiFFmpegArgs,
	buildKomorebiVideoParams,
	clearKomorebiCpuFallbackState,
	computeAdaptiveAmfVbrKbps,
	defaultKomorebiVideoPreset,
} = require(path.join(root, 'src', 'common', 'komorebiPresets.ts'));

const {
	getKomorebiArgsRateControlMode,
	isKomorebiAmfInitializationMessage,
	isKomorebiAmfRateControlFailure,
	shouldKomorebiCpuFallback,
} = require(path.join(root, 'src', 'backend', 'FFmpegInvoke.ts'));

const amfEncoders = ['h264_amf', 'hevc_amf', 'av1_amf', 'libx264', 'libx265', 'libsvtav1'];
const hints1080p = {
	hasVideo: true,
	hasAudio: true,
	videoWidth: 1920,
	videoHeight: 1080,
	videoFps: 30,
	videoBitrate: 12000,
	durationSec: 60,
};

// 1. Default HEVC AMF uses QVBR
const hevcParams = buildKomorebiVideoParams(['C:/tmp/in.mp4'], {
	...defaultKomorebiVideoPreset,
	codec: 'hevc',
	quality: 2,
	hardwareEncoder: 'amd',
});
const qvbrArgs = buildKomorebiFFmpegArgs(hevcParams, 'C:/tmp/out.mp4', amfEncoders, false, hints1080p);
assert.equal(getKomorebiArgsRateControlMode(qvbrArgs), 'qvbr');
assert.ok(qvbrArgs.includes('-qvbr_quality_level'), 'Default AMF should pass -qvbr_quality_level');

// 2. Fallback Stage 1 (CQP): HEVC AMF switches to -rc cqp with qp_i = qp_p - 2, no -qvbr_quality_level
const hevcCqpArgs = buildKomorebiFFmpegArgs(hevcParams, 'C:/tmp/out.mp4', amfEncoders, false, hints1080p, undefined, {
	amfRateControlFallback: 'cqp',
});
assert.equal(getKomorebiArgsRateControlMode(hevcCqpArgs), 'cqp');
assert.ok(!hevcCqpArgs.includes('-qvbr_quality_level'), 'CQP fallback must not pass -qvbr_quality_level');
const hevcQpI = Number(hevcCqpArgs[hevcCqpArgs.indexOf('-qp_i') + 1]);
const hevcQpP = Number(hevcCqpArgs[hevcCqpArgs.indexOf('-qp_p') + 1]);
assert.equal(hevcQpP, 23, 'HEVC quality=2 default QP_P should be 23');
assert.equal(hevcQpI, 21, 'HEVC CQP fallback QP_I should be QP_P - 2');

// 3. Fallback Stage 1 (CQP): AV1 AMF scales QP to 0..255 cleanly
const av1Params = buildKomorebiVideoParams(['C:/tmp/in.mp4'], {
	...defaultKomorebiVideoPreset,
	codec: 'av1',
	quality: 2,
	hardwareEncoder: 'amd',
});
const av1CqpArgs = buildKomorebiFFmpegArgs(av1Params, 'C:/tmp/out.mkv', amfEncoders, false, hints1080p, undefined, {
	amfRateControlFallback: 'cqp',
});
assert.equal(getKomorebiArgsRateControlMode(av1CqpArgs), 'cqp');
const av1QpI = Number(av1CqpArgs[av1CqpArgs.indexOf('-qp_i') + 1]);
const av1QpP = Number(av1CqpArgs[av1CqpArgs.indexOf('-qp_p') + 1]);
assert.ok(av1QpP >= 80 && av1QpP <= 140, `AV1 AMF QP_P should be in 0..255 scale, got ${av1QpP}`);
assert.equal(av1QpI, av1QpP - 8, 'AV1 AMF CQP fallback QP_I should be QP_P - 8');

// 4. Fallback Stage 2 (VBR): adaptive vbr_peak scales with resolution/fps and respects low-bitrate source cap
const hevcVbrArgs = buildKomorebiFFmpegArgs(hevcParams, 'C:/tmp/out.mp4', amfEncoders, false, hints1080p, undefined, {
	amfRateControlFallback: 'vbr',
});
assert.equal(getKomorebiArgsRateControlMode(hevcVbrArgs), 'vbr_peak');
const vbrBitrateToken = hevcVbrArgs[hevcVbrArgs.indexOf('-b:v') + 1];
assert.match(vbrBitrateToken, /^\d+k$/);
const kbps4k60 = computeAdaptiveAmfVbrKbps(defaultKomorebiVideoPreset, 'hevc_amf', 23, {
	videoWidth: 3840,
	videoHeight: 2160,
	videoFps: 60,
	videoBitrate: 45000,
});
const kbpsLowScreen = computeAdaptiveAmfVbrKbps(defaultKomorebiVideoPreset, 'hevc_amf', 23, {
	videoWidth: 1280,
	videoHeight: 720,
	videoFps: 30,
	videoBitrate: 800,
});
assert.ok(kbps4k60 >= 10000 && kbps4k60 <= 30000, `4K60 adaptive VBR should be high, got ${kbps4k60}`);
assert.ok(kbpsLowScreen <= 920 && kbpsLowScreen >= 350, `Low-bitrate 720p source should be capped, got ${kbpsLowScreen}`);

// 5. clearKomorebiCpuFallbackState clears komorebiAmfRateControlFallback
hevcParams.extra.komorebiAmfRateControlFallback = 'cqp';
clearKomorebiCpuFallbackState(hevcParams);
assert.equal(hevcParams.extra.komorebiAmfRateControlFallback, undefined);

// 6. AMF error detection covers Adrenalin driver 32.0.32031.5009 QVBR init failures without matching blockers
const driverErrors = [
	'[hevc_amf @ 000001] encoder->Init() failed with error 1',
	'[av1_amf @ 000001] AMF_INVALID_ARG: invalid qvbr_quality_level',
	'[hevc_amf @ 000001] AMF_NOT_SUPPORTED',
	'Error initializing output stream 0:0 -- Error while opening encoder for output stream #0:0 - hevc_amf',
];
for (const errText of driverErrors) {
	assert.equal(isKomorebiAmfInitializationMessage(errText), true, `Should detect AMF init message: ${errText}`);
	assert.equal(isKomorebiAmfRateControlFailure([errText], qvbrArgs, false), true, `Should trigger AMF RC fallback: ${errText}`);
	assert.equal(shouldKomorebiCpuFallback([errText], hevcVbrArgs, false), true, `Should allow CPU fallback after VBR fails: ${errText}`);
}
assert.equal(
	isKomorebiAmfRateControlFailure(['[vost#0:0/hevc_amf] Error while opening encoder - Invalid argument'], qvbrArgs, false),
	true,
	'Generic Error while opening encoder on AMF QVBR should trigger fallback',
);
assert.equal(
	isKomorebiAmfRateControlFailure(['C:/tmp/in.mp4: No such file or directory'], qvbrArgs, false),
	false,
	'Input file missing blocker must NOT trigger AMF fallback',
);
assert.equal(
	isKomorebiAmfRateControlFailure(['Error while opening encoder for output stream #0:1 audio'], qvbrArgs, false),
	false,
	'Audio encoder failure blocker must NOT trigger AMF video fallback',
);
assert.equal(
	isKomorebiAmfRateControlFailure(['[hevc_amf] encoder->Init() failed'], hevcVbrArgs, false),
	false,
	'VBR mode failure must NOT re-enter AMF RC fallback (should proceed to CPU fallback)',
);

// 7. FFBoxService session memory & per-encoder isolation (HEVC fallback does NOT downgrade H.264)
const { FFBoxService } = require(path.join(root, 'src', 'backend', 'FFBoxService.ts'));
const fakeSvc = Object.create(FFBoxService.prototype);
fakeSvc.amfFallbackModeByEncoder = new Map([['hevc_amf', 'cqp']]);
fakeSvc.getAvailableEncoderNames = () => amfEncoders;

const h264Params = buildKomorebiVideoParams(['C:/tmp/in.mp4'], {
	...defaultKomorebiVideoPreset,
	codec: 'h264',
	quality: 2,
	hardwareEncoder: 'amd',
});
assert.equal(fakeSvc.resolveSessionAmfFallback(hevcParams, false), 'cqp', 'Session memory must apply CQP to subsequent hevc_amf tasks');
assert.equal(fakeSvc.resolveSessionAmfFallback(h264Params, false), undefined, 'hevc_amf fallback must NOT downgrade h264_amf');
assert.equal(fakeSvc.resolveSessionAmfFallback(hevcParams, true), undefined, 'forceCpu must skip AMF session fallback');

console.log('ALL AMF QVBR -> CQP -> VBR FALLBACK TESTS PASSED');
