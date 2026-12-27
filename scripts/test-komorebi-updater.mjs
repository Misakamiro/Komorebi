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
globalThis.buildInfo = { isDev: false, version: pkgJson.version, buildNumber: 22 };

const {
	compareSemver,
	formatFriendlyUpdateError,
	isAllowedUpdateUrl,
	KomorebiUpdater,
	parseLatestYmlSha512,
	resolveEnvProxyUrl,
	selectReleaseAsset,
} = require(path.join(rootDir, 'src', 'main', 'updater.ts'));

// 1. SemVer comparison
{
	assert.equal(compareSemver('5.40.4', '5.40.3'), 1);
	assert.equal(compareSemver('v5.41.0', '5.40.9'), 1);
	assert.equal(compareSemver('5.40.3', 'v5.40.3'), 0);
	assert.equal(compareSemver('5.40.2', '5.40.3'), -1);
	assert.equal(compareSemver('5.41.0', '5.41.0-beta.1'), 1, 'Stable release must be newer than prerelease');
	console.log('PASS SemVer comparison checks');
}

// 2. GitHub update URL allowlist
{
	assert.equal(isAllowedUpdateUrl('https://api.github.com/repos/Misakamiro/Komorebi/releases/latest'), true);
	assert.equal(isAllowedUpdateUrl('https://github.com/Misakamiro/Komorebi/releases/download/v5.41.0/Komorebi_5.41.0.exe'), true);
	assert.equal(isAllowedUpdateUrl('https://objects.githubusercontent.com/github-production-release-asset-123'), true);
	assert.equal(isAllowedUpdateUrl('http://github.com/Misakamiro/Komorebi'), false, 'Non-HTTPS must be blocked');
	assert.equal(isAllowedUpdateUrl('https://github.com.evil.com/fake.exe'), false, 'Lookalike host must be blocked');
	assert.equal(isAllowedUpdateUrl('https://evil.example.com/payload.exe'), false, 'Untrusted host must be blocked');
	assert.equal(isAllowedUpdateUrl('file:///C:/Windows/win.ini'), false, 'file:// must be blocked');
	console.log('PASS GitHub update URL allowlist checks');
}

// 3. Asset selection & latest.yml SHA-512 parsing
{
	const assets = [
		{ name: 'Komorebi_5.41.0.exe', browser_download_url: 'https://github.com/a.exe', size: 150000000 },
		{ name: 'Komorebi_5.41.0.exe.blockmap', browser_download_url: 'https://github.com/a.blockmap', size: 150000 },
		{ name: 'Komorebi_5.41.0_win-x64_portable.zip', browser_download_url: 'https://github.com/a.zip', size: 210000000 },
		{ name: 'latest.yml', browser_download_url: 'https://github.com/latest.yml', size: 336 },
	];
	assert.equal(selectReleaseAsset(assets, 'installer').primary?.name, 'Komorebi_5.41.0.exe');
	assert.equal(selectReleaseAsset(assets, 'portable').primary?.name, 'Komorebi_5.41.0_win-x64_portable.zip');

	const sampleYml = `version: 5.41.0\nfiles:\n  - url: Komorebi_5.41.0.exe\n    sha512: ${'A'.repeat(86)}==\n    size: 150000000\n`;
	assert.equal(parseLatestYmlSha512(sampleYml, 'Komorebi_5.41.0.exe'), `${'A'.repeat(86)}==`);
	console.log('PASS asset selection & latest.yml SHA-512 parsing');
}

// 4. Full local HTTP mock release check, SHA-256 download verification & tamper rejection
{
	const payloadBytes = Buffer.from('KOMOREBI_FAKE_UPDATER_BINARY_PAYLOAD_'.repeat(500));
	const goodSha256 = crypto.createHash('sha256').update(payloadBytes).digest('hex');
	const badSha256 = '0'.repeat(64);
	let serveTamperedDigest = false;

	const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'komorebi-updater-test-'));
	let serverPort = 0;
	const srv = http.createServer((req, res) => {
		if (req.url === '/releases/latest') {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({
				tag_name: 'v5.99.0',
				name: 'Komorebi 5.99.0',
				body: 'Test release notes',
				html_url: 'https://github.com/Misakamiro/Komorebi/releases/tag/v5.99.0',
				published_at: '2026-12-27T00:00:00Z',
				assets: [
					{
						name: 'Komorebi_5.99.0.exe',
						browser_download_url: `http://127.0.0.1:${serverPort}/download/Komorebi_5.99.0.exe`,
						size: payloadBytes.length,
						digest: `sha256:${serveTamperedDigest ? badSha256 : goodSha256}`,
					},
				],
			}));
			return;
		}
		if (req.url === '/download/Komorebi_5.99.0.exe') {
			res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payloadBytes.length) });
			res.end(payloadBytes);
			return;
		}
		res.writeHead(404);
		res.end();
	});

	await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
	serverPort = srv.address().port;

	try {
		// 4a. Valid release check + download + SHA-256 pass
		const updater = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${serverPort}/releases/latest`,
			currentVersion: '5.40.3',
			installMode: 'installer',
			downloadDir: tempDir,
			allowLoopbackForTest: true,
		});
		const checked = await updater.checkForUpdates();
		assert.equal(checked.status, 'available');
		assert.equal(checked.latestVersion, '5.99.0');

		const downloaded = await updater.downloadUpdate();
		assert.equal(downloaded.status, 'downloaded', `Expected downloaded, got ${downloaded.status}: ${downloaded.errorMessage}`);
		assert.ok(fs.existsSync(downloaded.downloadedFilePath), 'Verified update binary should exist');

		// 4b. Tampered digest must reject and clean up .part
		serveTamperedDigest = true;
		const updaterBad = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${serverPort}/releases/latest`,
			currentVersion: '5.40.3',
			installMode: 'installer',
			downloadDir: path.join(tempDir, 'bad'),
			allowLoopbackForTest: true,
		});
		await updaterBad.checkForUpdates();
		const failed = await updaterBad.downloadUpdate();
		assert.equal(failed.status, 'error');
		assert.match(failed.errorMessage, /Checksum verification failed/i);
		assert.equal(fs.existsSync(path.join(tempDir, 'bad', 'Komorebi_5.99.0.exe')), false, 'Tampered update must not be kept');

		// 4c. Already up-to-date version
		const updaterCurrent = new KomorebiUpdater({
			apiUrl: `http://127.0.0.1:${serverPort}/releases/latest`,
			currentVersion: '5.99.0',
			installMode: 'portable',
			downloadDir: tempDir,
			allowLoopbackForTest: true,
		});
		const upToDate = await updaterCurrent.checkForUpdates();
		assert.equal(upToDate.status, 'up-to-date');

		console.log('PASS end-to-end updater check, SHA-256 verification & tamper rejection');
	} finally {
		srv.close();
		fs.rmSync(tempDir, { recursive: true, force: true });
	}
}

// 5. Proxy resolution & DNS loopback error guidance
{
	const prevHttps = process.env.HTTPS_PROXY;
	const prevNo = process.env.NO_PROXY;
	try {
		process.env.HTTPS_PROXY = 'http://127.0.0.1:7897';
		process.env.NO_PROXY = 'localhost,127.0.0.1';
		assert.equal(resolveEnvProxyUrl(new URL('https://release-assets.githubusercontent.com/file.exe'))?.href, 'http://127.0.0.1:7897/');
		assert.equal(resolveEnvProxyUrl(new URL('http://127.0.0.1:8888/file.exe')), null, 'Loopback must bypass proxy');
		assert.match(formatFriendlyUpdateError('connect ECONNREFUSED 127.0.0.1:443'), /release-assets\.githubusercontent\.com/i);
		console.log('PASS proxy resolution & DNS sinkhole error guidance');
	} finally {
		if (prevHttps === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = prevHttps;
		if (prevNo === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = prevNo;
	}
}

console.log('ALL UPDATER TESTS PASSED');
process.exit(0);
