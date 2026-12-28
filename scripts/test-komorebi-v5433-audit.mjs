import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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

const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
globalThis.buildInfo = { isDev: false, version: pkgJson.version, buildNumber: 28 };

const presets = require(path.join(rootDir, 'src', 'common', 'komorebiPresets.ts'));
const validator = require(path.join(rootDir, 'src', 'common', 'komorebiValidator.ts'));
const cliParser = require(path.join(rootDir, 'src', 'common', 'komorebiCliParser.ts'));
const utils = require(path.join(rootDir, 'src', 'common', 'utils.ts'));
const doctor = require(path.join(rootDir, 'src', 'common', 'komorebiDoctor.ts'));
const { WatchFolderManager, validateWatchFolderRule } = require(path.join(rootDir, 'src', 'backend', 'watchFolderManager.ts'));
const { isLoopbackRemoteAddress, isRemoteRequest } = require(path.join(rootDir, 'src', 'backend', 'uiBridge.ts'));
const { isPrivateOrRestrictedIP } = require(path.join(rootDir, 'src', 'backend', 'utils', 'webhookManager.ts'));
const updaterMod = require(path.join(rootDir, 'src', 'main', 'updater.ts'));

const ffmpegExe = path.join(rootDir, 'tools', 'ffmpeg.exe');
assert.ok(fs.existsSync(ffmpegExe), 'tools/ffmpeg.exe must exist for real FFmpeg verification');

const runFfmpeg = (args) => {
	const res = spawnSync(ffmpegExe, args, { encoding: 'utf8', timeout: 30000 });
	return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-v5433-audit-'));

try {
	// 1. Validator: audioStreamIndex='all', stream-specifier extraArgs blocking, proCodec encoder mismatch
	{
		const res = validator.validateAndFixKomorebiVideoPreset({
			...presets.defaultKomorebiVideoPreset,
			audioStreamIndex: 'all',
			extraFfmpegArgs: '-c:v libx264 -vf scale=100:100 -threads 4 rogue.mp4 -movflags +faststart',
		});
		assert.equal(res.preset.audioStreamIndex, 'all', 'audioStreamIndex="all" must be preserved');
		assert.ok(!res.preset.extraFfmpegArgs.includes('-c:v'), 'extraFfmpegArgs must block -c:v');
		assert.ok(!res.preset.extraFfmpegArgs.includes('-vf'), 'extraFfmpegArgs must block -vf');
		assert.ok(!res.preset.extraFfmpegArgs.includes('rogue.mp4'), 'extraFfmpegArgs must block stray positional output');

		// NVENC preset 'p7' must NOT be passed to libx264 on CPU fallback
		const params = presets.buildKomorebiVideoParams(['in.mp4'], {
			...presets.defaultKomorebiVideoPreset,
			codec: 'h264',
			hardwareEncoder: 'cpu',
			proCodec: { nativePreset: 'p7', tune: 'hq' },
		});
		const args = presets.buildKomorebiFFmpegArgs(params, 'out.mp4', [], true);
		const presetIdx = args.indexOf('-preset');
		assert.notEqual(args[presetIdx + 1], 'p7', 'NVENC preset p7 must not be passed to libx264');
		assert.equal(args.includes('-tune'), false, 'Invalid tune hq must not be passed to libx264');
		console.log('PASS 1: validator audioStreamIndex, extraArgs stream-specifier block & proCodec fallback guard');
	}

	// 2. CLI Parser & utils (trim -ss/-t, -preset -> nativePreset, getOutputDuration, replaceOutputParams)
	{
		const parsed = cliParser.parseFfmpegCliToPreset('ffmpeg -ss 10 -t 5 -i in.mp4 -c:v libx265 -preset slow -ac 8 -ar 96000 out.mp4');
		assert.equal(parsed.patch.trimStart, '10');
		assert.equal(parsed.patch.trimEnd, '00:00:15');
		assert.equal(parsed.patch.proCodec?.nativePreset, 'slow');
		assert.equal(parsed.patch.audioChannels, 8);
		assert.equal(parsed.patch.audioSampleRate, 96000);

		const fakeTask = {
			before: [{ duration: 100 }],
			after: {
				input: { files: [{ filePath: 'a.mp4' }] },
				outputs: [{ mux: {} }],
				extra: {
					komorebiWorkflow: 'video-compress',
					komorebiPreset: { trimStart: '00:00:10', trimEnd: '00:00:30', playbackSpeed: 2 },
				},
			},
		};
		assert.equal(utils.getOutputDuration(fakeTask), 10, 'getOutputDuration must respect Komorebi trim & playbackSpeed');

		const targetAfter = presets.buildKomorebiVideoParams(['b.mp4'], {
			...presets.defaultKomorebiVideoPreset,
			cropRect: { x: 10, y: 10, width: 100, height: 100 },
			privacyBoxes: [{ x: 20, y: 20, width: 40, height: 40, style: 'mosaic', strength: 5 }],
		});
		const incomingAfter = presets.buildKomorebiVideoParams(['a.mp4'], {
			...presets.defaultKomorebiVideoPreset,
			quality: 3,
			cropRect: { x: 0, y: 0, width: 200, height: 200 },
		});
		const merged = utils.replaceOutputParams(incomingAfter, targetAfter, false);
		assert.deepEqual(merged.extra.komorebiPreset.cropRect, { x: 10, y: 10, width: 100, height: 100 }, 'Partial replace must keep target cropRect');
		assert.equal(merged.extra.komorebiPreset.privacyBoxes?.length, 1, 'Partial replace must keep target privacyBoxes');
		console.log('PASS 2: CLI parser, getOutputDuration & partial replaceOutputParams isolation');
	}

	// 3. Real FFmpeg: drawtext with ':', '%', "'", '\' + loudnorm+opus 44.1kHz + odd-dim hdrToSdr + 10-bit overlay:format=auto + 10-bit cropdetect=0.094
	{
		const sampleOdd = path.join(tmpDir, 'odd_321x241.mp4');
		let r = runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=size=321x241:rate=24:duration=2',
			'-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=2',
			'-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-c:a', 'aac',
			sampleOdd,
		]);
		assert.equal(r.status, 0, `Failed creating odd sample: ${r.stderr}`);

		// 3a. drawtext with special chars + loudnorm + opus (from 44.1kHz input) + odd-dim hdrToSdr
		const outWebm = path.join(tmpDir, 'special_drawtext_opus_hdr.mkv');
		const preset3a = validator.validateAndFixKomorebiVideoPreset({
			...presets.defaultKomorebiVideoPreset,
			container: 'mkv',
			codec: 'h264',
			hardwareEncoder: 'cpu',
			hdrToSdr: true,
			audioCodec: 'opus',
			audioSampleRate: 44100,
			audioLoudnorm: true,
			watermark: { mode: 'text', text: "2026:12:28 100% Komorebi's \\test", position: 'bottom-right', fontSize: 18, opacity: 0.8 },
		}).preset;
		const params3a = presets.buildKomorebiVideoParams([sampleOdd], preset3a);
		const args3a = presets.buildKomorebiFFmpegArgs(params3a, outWebm, [], true);
		r = runFfmpeg(args3a);
		assert.equal(r.status, 0, `Real FFmpeg drawtext+loudnorm+opus+odd-hdrToSdr failed: ${r.stderr}`);
		assert.ok(fs.existsSync(outWebm) && fs.statSync(outWebm).size > 1000);

		// 3b. 10-bit video + privacyBox -> overlay:format=auto preserves 10-bit & succeeds
		const sample10 = path.join(tmpDir, 'sample_10bit_bars.mkv');
		r = runFfmpeg([
			'-y', '-hide_banner', '-loglevel', 'error',
			'-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=2,pad=320:240:0:30:black,format=yuv420p10le',
			'-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le',
			sample10,
		]);
		assert.equal(r.status, 0, `Failed creating 10-bit bar sample: ${r.stderr}`);

		// 10-bit cropdetect with normalized limit=0.094 must detect the 320x180 active area
		const cdRun = runFfmpeg([
			'-hide_banner', '-loglevel', 'info',
			'-i', sample10, '-frames:v', '10',
			'-vf', 'showinfo,cropdetect=limit=0.094:round=2:reset=0',
			'-an', '-f', 'null', '-',
		]);
		const cdParsed = doctor.parseCropDetectOutput(cdRun.stderr, 320, 240);
		assert.equal(cdParsed.detected, true, `10-bit cropdetect should detect black bars: ${cdRun.stderr.slice(-400)}`);
		assert.equal(cdParsed.cropRect?.height, 180, `Expected detected height 180, got ${cdParsed.cropRect?.height}`);

		const out10Mask = path.join(tmpDir, 'out_10bit_mask.mkv');
		const params10 = presets.buildKomorebiVideoParams([sample10], {
			...presets.defaultKomorebiVideoPreset,
			container: 'mkv',
			codec: 'hevc',
			hardwareEncoder: 'cpu',
			pixelFormat: '10bit',
			audioSource: 'none',
			privacyBoxes: [{ x: 40, y: 40, width: 80, height: 60, style: 'mosaic', strength: 5 }],
		});
		const args10 = presets.buildKomorebiFFmpegArgs(params10, out10Mask, [], true);
		assert.ok(args10.join(' ').includes('format=auto'), 'Overlay must use :format=auto to preserve 10-bit');
		r = runFfmpeg(args10);
		assert.equal(r.status, 0, `10-bit privacy mask encode failed: ${r.stderr}`);
		const probe10 = runFfmpeg(['-hide_banner', '-i', out10Mask]);
		assert.match(probe10.stderr, /yuv420p10le/i, '10-bit masked output must remain yuv420p10le');
		console.log('PASS 3: Real FFmpeg drawtext/opus-loudnorm/odd-hdrToSdr/10-bit-cropdetect/10-bit-overlay');
	}

	// 4. WatchFolderManager multi-rule isolation + UNC forward-slash guard
	{
		assert.equal(validateWatchFolderRule({ id: '1', enabled: true, watchDir: '//server/share', outputDir: 'C:\\out', workflow: 'video-compress' }).valid, false);
		assert.equal(validateWatchFolderRule({ id: '2', enabled: true, watchDir: '\\\\server\\share', outputDir: 'C:\\out', workflow: 'video-compress' }).valid, false);

		const wfDir = path.join(tmpDir, 'wf_in');
		const out1 = path.join(tmpDir, 'wf_out1');
		const out2 = path.join(tmpDir, 'wf_out2');
		fs.mkdirSync(wfDir, { recursive: true });
		fs.mkdirSync(out1, { recursive: true });
		fs.mkdirSync(out2, { recursive: true });
		fs.writeFileSync(path.join(wfDir, 'clip.mp4'), Buffer.alloc(1024, 1));

		const hits = [];
		const mgr = new WatchFolderManager(async (fp, rule) => {
			hits.push(`${rule.id}:${path.basename(fp)}`);
		});
		mgr.setRules([
			{ id: 'rule-a', enabled: true, watchDir: wfDir, outputDir: out1, workflow: 'video-compress', stableSeconds: 1 },
			{ id: 'rule-b', enabled: true, watchDir: wfDir, outputDir: out2, workflow: 'remux', stableSeconds: 1 },
		]);
		await mgr.scanOnce(1000);
		await mgr.scanOnce(3000);
		mgr.stop();
		assert.deepEqual(hits.sort(), ['rule-a:clip.mp4', 'rule-b:clip.mp4'], 'Two rules watching same dir must both trigger independently');
		console.log('PASS 4: WatchFolderManager multi-rule isolation & UNC guard');
	}

	// 5. uiBridge isRemoteRequest TCP peer check & webhook IPv6 fe80::/10 check
	{
		assert.equal(isLoopbackRemoteAddress('127.0.0.1'), true);
		assert.equal(isLoopbackRemoteAddress('::1'), true);
		assert.equal(isLoopbackRemoteAddress('::ffff:127.0.0.1'), true);
		assert.equal(isLoopbackRemoteAddress('192.168.1.55'), false);

		const spoofedCtx = {
			URL: new URL('http://localhost:33269/api/v1/media/cropdetect'),
			req: { socket: { remoteAddress: '192.168.1.55' } },
			socket: { remoteAddress: '192.168.1.55' },
		};
		assert.equal(isRemoteRequest(spoofedCtx), true, 'Spoofed Host: localhost from LAN peer IP MUST be treated as remote');

		const localCtx = {
			URL: new URL('http://127.0.0.1:33269/api/v1/media/cropdetect'),
			req: { socket: { remoteAddress: '::ffff:127.0.0.1' } },
			socket: { remoteAddress: '::ffff:127.0.0.1' },
		};
		assert.equal(isRemoteRequest(localCtx), false, 'Loopback peer IP must be local');

		assert.equal(isPrivateOrRestrictedIP('fe81::1'), true, 'IPv6 fe81::1 must be treated as link-local');
		assert.equal(isPrivateOrRestrictedIP('febf::1'), true, 'IPv6 febf::1 must be treated as link-local');
		assert.equal(isPrivateOrRestrictedIP('2606:4700:4700::1111'), false, 'Public IPv6 must be allowed');
		console.log('PASS 5: uiBridge TCP peer isRemoteRequest & webhook IPv6 link-local checks');
	}

	// 6. Updater: Base64 SHA-512 case-sensitivity, numeric prerelease SemVer, bracketed [::1] mirror, mirror check, installUpdate hook failure
	{
		assert.equal(updaterMod.compareSemver('5.43.3-beta.10', '5.43.3-beta.2'), 1, 'beta.10 must be > beta.2');
		assert.equal(updaterMod.normalizeMirrorPrefix('https://[::1]/proxy/', false), '', 'Bracketed IPv6 loopback mirror must be rejected');

		const sampleBin = path.join(tmpDir, 'update_sample.bin');
		fs.writeFileSync(sampleBin, Buffer.from('Komorebi-Update-Payload-Case-Sensitive-SHA512'));
		const b64 = crypto.createHash('sha512').update(fs.readFileSync(sampleBin)).digest('base64');
		assert.equal(await updaterMod.verifyFileDigest(sampleBin, { algorithm: 'sha512', encoding: 'base64', digest: b64 }), true);
		const flippedCase = b64.replace(/[A-Za-z]/, (ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()));
		assert.notEqual(flippedCase, b64);
		assert.equal(await updaterMod.verifyFileDigest(sampleBin, { algorithm: 'sha512', encoding: 'base64', digest: flippedCase }), false, 'Flipped-case Base64 digest MUST fail');

		// Official-first metadata + mirror asset download & installUpdate error handling
		const payloadBytes = Buffer.from('FAKE_EXE_5_43_3');
		const sha256 = crypto.createHash('sha256').update(payloadBytes).digest('hex');
		let officialHitCount = 0;
		let mirrorAssetHitCount = 0;
		const srv = http.createServer((req, res) => {
			if (req.url === '/official-update.json') {
				officialHitCount++;
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({
					tag_name: 'v5.99.9',
					assets: [{
						name: 'Komorebi_5.99.9.exe',
						browser_download_url: `http://127.0.0.1:${srv.address().port}/asset.exe`,
						size: payloadBytes.length,
						digest: `sha256:${sha256}`,
					}],
				}));
				return;
			}
			if (req.url?.startsWith('/mirror/')) {
				mirrorAssetHitCount++;
				res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payloadBytes.length) });
				res.end(payloadBytes);
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise((r) => srv.listen(0, '127.0.0.1', r));
		try {
			const port = srv.address().port;
			const upd = new updaterMod.KomorebiUpdater({
				manifestUrl: `http://127.0.0.1:${port}/official-update.json`,
				apiUrl: `http://127.0.0.1:${port}/api-404`,
				currentVersion: '5.43.3',
				installMode: 'installer',
				downloadDir: path.join(tmpDir, 'upd'),
				allowLoopbackForTest: true,
			});
			const badMirror = await upd.checkForUpdates('not-a-url');
			assert.equal(badMirror.status, 'error', 'Malformed mirror prefix must return error');

			const okCheck = await upd.checkForUpdates(`http://127.0.0.1:${port}/mirror/`);
			assert.equal(okCheck.status, 'available', `Official check failed: ${okCheck.errorMessage}`);
			assert.ok(officialHitCount >= 1, 'checkForUpdates must consult official manifest first');

			const dl = await upd.downloadUpdate(`http://127.0.0.1:${port}/mirror/`);
			assert.equal(dl.status, 'downloaded', `Expected downloaded, got ${dl.status}: ${dl.errorMessage}`);
			assert.ok(mirrorAssetHitCount >= 1, 'downloadUpdate should accelerate asset download via mirror while verifying official checksum');

			let exited = false;
			const failedInstall = await upd.installUpdate({
				onBeforeInstallerLaunch: async () => {},
				onLaunchInstaller: async () => 'UAC cancelled by user',
				onRevealPortableFile: () => {},
				onRequestAppExit: () => { exited = true; },
			});
			assert.equal(failedInstall.ok, false);
			assert.equal(exited, false, 'Must NOT exit app when installer launch fails');
		} finally {
			srv.close();
		}
		console.log('PASS 6: Updater Base64 SHA-512, numeric prerelease, mirror check & safe installUpdate');
	}

	console.log('ALL V5.43.3 DEEP AUDIT TESTS PASSED');
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}
process.exit(0);
