import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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

const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
globalThis.buildInfo = { isDev: false, version: pkgJson.version, buildNumber: 23 };

const {
	KomorebiUpdater,
	normalizeMirrorPrefix,
} = require(path.join(rootDir, 'src', 'main', 'updater.ts'));

// 1. Static IPC safety invariants for Phase B desktop automation
{
	const preloadSrc = fs.readFileSync(path.join(rootDir, 'src', 'preload', 'index.js'), 'utf8');
	assert.ok(preloadSrc.includes("'revealInFolder'"), 'Preload must allowlist revealInFolder');
	assert.ok(preloadSrc.includes("'showSystemNotification'"), 'Preload must allowlist showSystemNotification');
	assert.ok(preloadSrc.includes("'performPowerAction'"), 'Preload must allowlist performPowerAction');

	const mainSrc = fs.readFileSync(path.join(rootDir, 'src', 'main', 'index.ts'), 'utf8');
	assert.ok(mainSrc.includes("ipcMain.on('revealInFolder'"), 'Main must handle revealInFolder');
	assert.ok(mainSrc.includes("ipcMain.handle('performPowerAction'"), 'Main must handle performPowerAction');
	assert.ok(mainSrc.includes("action !== 'sleep' && action !== 'shutdown'"), 'Power action must strictly allowlist sleep/shutdown');
	console.log('PASS desktop automation IPC allowlist & safety invariants');
}

// 2. Mirror prefix normalization
{
	assert.equal(normalizeMirrorPrefix('https://ghfast.top'), 'https://ghfast.top/');
	assert.equal(normalizeMirrorPrefix('https://ghfast.top/'), 'https://ghfast.top/');
	assert.equal(normalizeMirrorPrefix('http://ghfast.top/'), '', 'Non-HTTPS mirror must be rejected');
	assert.equal(normalizeMirrorPrefix('https://127.0.0.1:8080/'), '', 'Loopback mirror must be rejected in production');
	assert.equal(normalizeMirrorPrefix('not-a-url'), '');
	console.log('PASS mirror prefix strict HTTPS normalization');
}

// 3. Live loopback mirror test: verified SHA-256 passes, missing official digest blocked, tampered mirror byte rejected
{
	const goodBytes = Buffer.from('KOMOREBI_MIRROR_TEST_PAYLOAD_'.repeat(300));
	const tamperedBytes = Buffer.from(goodBytes);
	tamperedBytes[42] ^= 0xff;
	const goodSha256 = crypto.createHash('sha256').update(goodBytes).digest('hex');

	let includeDigest = true;
	let mirrorTamper = false;
	let mirrorHitCount = 0;

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-mirror-test-'));
	let port = 0;
	const srv = http.createServer((req, res) => {
		if (req.url === '/api/latest') {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				tag_name: 'v5.99.9',
				name: 'Komorebi 5.99.9',
				assets: [
					{
						name: 'Komorebi_5.99.9.exe',
						browser_download_url: `http://127.0.0.1:${port}/official/Komorebi_5.99.9.exe`,
						size: goodBytes.length,
						...(includeDigest ? { digest: `sha256:${goodSha256}` } : {}),
					},
				],
			}));
			return;
		}
		if (req.url?.startsWith('/mirror/')) {
			mirrorHitCount += 1;
			const payload = mirrorTamper ? tamperedBytes : goodBytes;
			res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length) });
			res.end(payload);
			return;
		}
		res.writeHead(404);
		res.end();
	});

	await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
	port = srv.address().port;
	const mirrorPrefix = `http://127.0.0.1:${port}/mirror/`;

	try {
		// 3a. Valid mirror download with official SHA-256 passes
		const updaterOk = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${port}/api/latest`,
			currentVersion: '5.41.0',
			installMode: 'installer',
			downloadDir: path.join(tempDir, 'ok'),
			allowLoopbackForTest: true,
		});
		await updaterOk.checkForUpdates();
		const resOk = await updaterOk.downloadUpdate(mirrorPrefix);
		assert.equal(resOk.status, 'downloaded', `Expected mirror download to pass: ${resOk.errorMessage}`);
		assert.equal(mirrorHitCount, 1, 'Download must have gone through configured mirror');

		// 3b. Mirror download when official API omits checksum must be blocked BEFORE touching mirror
		includeDigest = false;
		const updaterNoDigest = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${port}/api/latest`,
			currentVersion: '5.41.0',
			installMode: 'installer',
			downloadDir: path.join(tempDir, 'nodigest'),
			allowLoopbackForTest: true,
		});
		await updaterNoDigest.checkForUpdates();
		const resNoDigest = await updaterNoDigest.downloadUpdate(mirrorPrefix);
		assert.equal(resNoDigest.status, 'error');
		assert.match(resNoDigest.errorMessage, /requires a verified official/i);
		assert.equal(mirrorHitCount, 1, 'Mirror must not be contacted without official checksum');

		// 3c. Tampered byte from mirror must fail SHA-256 verification and delete temp file
		includeDigest = true;
		mirrorTamper = true;
		const updaterTamper = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${port}/api/latest`,
			currentVersion: '5.41.0',
			installMode: 'installer',
			downloadDir: path.join(tempDir, 'tamper'),
			allowLoopbackForTest: true,
		});
		await updaterTamper.checkForUpdates();
		const resTamper = await updaterTamper.downloadUpdate(mirrorPrefix);
		assert.equal(resTamper.status, 'error');
		assert.match(resTamper.errorMessage, /Checksum verification failed/i);
		assert.equal(fs.existsSync(path.join(tempDir, 'tamper', 'Komorebi_5.99.9.exe')), false);

		console.log('PASS mirror download: valid SHA-256 passes, no-checksum blocked, tampered byte rejected');
	} finally {
		srv.close();
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

console.log('ALL DESKTOP AUTOMATION & MIRROR TESTS PASSED');
process.exit(0);
