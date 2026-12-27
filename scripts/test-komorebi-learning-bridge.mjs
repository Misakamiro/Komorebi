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

const glossary = require(path.join(rootDir, 'src/common/komorebiGlossary.ts'));
const presets = require(path.join(rootDir, 'src/common/komorebiPresets.ts'));
const studioI18n = require(path.join(rootDir, 'src/common/komorebiStudioI18n.ts'));

const {
	getKomorebiGlossaryPack,
	getKomorebiParamGuide,
	parseCommandXRayTokens,
	computeVideoPresetDiff,
} = glossary;
const {
	defaultKomorebiVideoPreset,
	komorebiVideoSceneCatalog,
	buildKomorebiVideoParams,
	buildKomorebiFFmpegArgs,
} = presets;

// 1. Trilingual parity check for glossary, scene rationale & doctor packs
for (const lang of ['zh-CN', 'en-US', 'ja-JP']) {
	const pack = getKomorebiGlossaryPack(lang);
	assert.ok(pack.modes.simple && pack.modes.studio && pack.modes.pro, `Modes missing for ${lang}`);
	assert.ok(pack.wizard.goals.length === 5, `Wizard goals count mismatch for ${lang}`);
	assert.ok(pack.wizard.platforms.length === 4, `Wizard platforms count mismatch for ${lang}`);
	for (const scene of komorebiVideoSceneCatalog) {
		const why = pack.sceneWhy[scene.value];
		assert.ok(why && why.summary && why.techPoints.length >= 2, `Missing sceneWhy.${scene.value} in ${lang}`);
	}
	const crfGuide = getKomorebiParamGuide('customCrf', lang);
	assert.ok(crfGuide && crfGuide.impact.quality >= 1 && crfGuide.impact.quality <= 5);
	const st = studioI18n.getKomorebiStudioText(lang);
	assert.ok(st.doctor.badge && st.failureDoctor.header);
}
console.log('PASS trilingual glossary, scene rationales, wizard & studio i18n parity');

// 2. Command X-Ray token parser & reverse UI fieldKey mapping
{
	const params = buildKomorebiVideoParams(['C:\\video\\demo.mkv'], {
		...defaultKomorebiVideoPreset,
		codec: 'hevc',
		container: 'mp4',
		rateControlMode: 'crf',
		customCrf: 20,
		pixelFormat: '10bit',
		rotate: '90',
		playbackSpeed: 2,
		audioLoudnorm: true,
		faststart: true,
		trimStart: '00:00:05',
		trimEnd: '00:00:15',
	});
	const args = buildKomorebiFFmpegArgs(params, 'C:\\out\\demo.mp4', [], true, { durationSec: 60, hasVideo: true, hasAudio: true });
	const tokens = parseCommandXRayTokens(args, 'zh-CN');
	assert.ok(tokens.some((t) => t.category === 'video' && t.fieldKey === 'codec'), 'Must map -c:v to codec');
	assert.ok(tokens.some((t) => t.category === 'video' && t.fieldKey === 'customCrf'), 'Must map -crf to customCrf');
	assert.ok(tokens.some((t) => t.category === 'filter' && t.raw.includes('-vf')), 'Must classify -vf as filter');
	assert.ok(tokens.some((t) => t.category === 'audio' && t.raw.includes('-af')), 'Must classify -af as audio');
	assert.ok(tokens.some((t) => t.category === 'mux' && t.fieldKey === 'faststart'), 'Must map -movflags to faststart');
	assert.ok(tokens.some((t) => t.category === 'input' && t.fieldKey === 'trimStart'), 'Must map -ss to trimStart');
	console.log(`PASS Command X-Ray token parsing (${tokens.length} semantic pills)`);
}

// 3. Preset Diff summary calculation
{
	const diffs = computeVideoPresetDiff({
		...defaultKomorebiVideoPreset,
		scene: 'anime',
		codec: 'hevc',
		pixelFormat: '10bit',
		rateControlMode: 'crf',
		customCrf: 19,
		cropRect: { width: 1920, height: 804, x: 0, y: 138 },
	});
	assert.ok(diffs.some((d) => d.field === 'customCrf' && d.to === '19'), 'Diff must capture customCrf change');
	assert.ok(diffs.some((d) => d.field === 'cropRect' && d.to === '1920×804'), 'Diff must capture active cropRect');
	console.log(`PASS Preset Diff calculation (${diffs.length} deltas)`);
}

console.log('ALL M2 LEARNING BRIDGE TESTS PASSED');
process.exit(0);
