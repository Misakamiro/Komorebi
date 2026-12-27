import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import Module from 'node:module';
import net from 'node:net';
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

const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
globalThis.buildInfo = { isDev: false, version: pkgJson.version, buildNumber: 21 };

const {
	default: uiBridge,
	isAllowedHostHeader,
	isAllowedOrigin,
	resolveSafeUploadPath,
} = require(path.join(rootDir, 'src', 'backend', 'uiBridge.ts'));
const { sessionManager, constantTimeEqual } = require(path.join(rootDir, 'src', 'backend', 'utils', 'sessionManager.ts'));
const {
	isPrivateOrRestrictedIP,
	validateWebhookUrlSyntax,
	assertSafeWebhookUrl,
} = require(path.join(rootDir, 'src', 'backend', 'utils', 'webhookManager.ts'));

// 1. Static security invariants on Electron main, preload, renderer HTML
{
	const preloadSrc = fs.readFileSync(path.join(rootDir, 'src', 'preload', 'index.js'), 'utf8');
	assert.ok(preloadSrc.includes('SEND_CHANNELS') && preloadSrc.includes('INVOKE_CHANNELS') && preloadSrc.includes('RECEIVE_CHANNELS'),
		'Preload must define explicit IPC channel allowlists');
	assert.ok(!/spawn\s*:/.test(preloadSrc), 'Preload must not expose raw spawn');
	assert.ok(!/process\s*:\s*process\b/.test(preloadSrc), 'Preload must not expose raw process object');

	const htmlSrc = fs.readFileSync(path.join(rootDir, 'src', 'renderer', 'index.html'), 'utf8');
	assert.ok(/<meta\s+http-equiv=["']Content-Security-Policy["']/i.test(htmlSrc), 'Renderer HTML must enforce CSP');
	assert.ok(!htmlSrc.includes('unsafe-eval'), 'Renderer CSP must not allow unsafe-eval');

	assert.equal(fs.existsSync(path.join(rootDir, 'src', 'renderer', 'public', 'markdown-render')), false,
		'Vulnerable unused markdown-render directory must be removed');

	const mainSrc = fs.readFileSync(path.join(rootDir, 'src', 'main', 'index.ts'), 'utf8');
	assert.ok(mainSrc.includes('contextIsolation: true'), 'Main BrowserWindow must enforce contextIsolation: true');
	assert.ok(mainSrc.includes('nodeIntegration: false'), 'Main BrowserWindow must enforce nodeIntegration: false');
	assert.ok(mainSrc.includes('sandbox: true'), 'Main BrowserWindow must enforce sandbox: true');
	assert.ok(mainSrc.includes('will-navigate'), 'Main BrowserWindow must guard will-navigate');
	console.log('PASS Electron main/preload/renderer static security invariants');
}

// 2. Host, Origin & Windows reserved name upload path guards
{
	assert.equal(isAllowedHostHeader('127.0.0.1:33269', '127.0.0.1'), true);
	assert.equal(isAllowedHostHeader('localhost:33269', '127.0.0.1'), true);
	assert.equal(isAllowedHostHeader('[::1]:33269', '127.0.0.1'), true);
	assert.equal(isAllowedHostHeader('evil.example.com', '127.0.0.1'), false);
	assert.equal(isAllowedHostHeader('127.0.0.1.evil.com:33269', '127.0.0.1'), false);

	assert.equal(isAllowedOrigin(undefined, '127.0.0.1'), true);
	assert.equal(isAllowedOrigin('null', '127.0.0.1'), true);
	assert.equal(isAllowedOrigin('file://', '127.0.0.1'), true);
	assert.equal(isAllowedOrigin('http://127.0.0.1:5173', '127.0.0.1'), true);
	assert.equal(isAllowedOrigin('http://localhost:5173', '127.0.0.1'), true);
	assert.equal(isAllowedOrigin('https://evil.example.com', '127.0.0.1'), false);
	assert.equal(isAllowedOrigin('javascript:alert(1)', '127.0.0.1'), false);

	const baseDir = path.join(os.tmpdir(), 'KomorebiSecurityAuditUpload');
	for (const reserved of ['CON', 'con.txt', 'PRN', 'AUX', 'NUL', 'COM1', 'COM9.mp4', 'LPT1', 'LPT9.mkv', 'trailing.', 'trailing ']) {
		assert.equal(resolveSafeUploadPath(reserved, baseDir), null, `Reserved or trailing-dot/space upload name must be rejected: ${reserved}`);
	}
	assert.ok(resolveSafeUploadPath('normal_file.mp4', baseDir)?.startsWith(path.resolve(baseDir) + path.sep));
	console.log('PASS Host, Origin & Windows reserved filename guards');
}

// 3. SessionManager cryptographic entropy, constantTimeEqual & LRU cap
{
	assert.equal(constantTimeEqual('secret123', 'secret123'), true);
	assert.equal(constantTimeEqual('secret123', 'secret124'), false);
	assert.equal(constantTimeEqual('short', 'much-longer-string'), false);

	const s1 = sessionManager.createSession('alice', 100);
	const s2 = sessionManager.createSession('alice', 100);
	assert.match(s1, /^[0-9a-f]{64}$/, 'sessionId must be 256-bit hex');
	assert.notEqual(s1, s2, 'Each sessionId must be unique');
	assert.equal(sessionManager.verifySession(s1)?.username, 'alice');
	sessionManager.removeSession(s1);
	assert.equal(sessionManager.verifySession(s1), null);
	sessionManager.removeSession(s2);

	// Cap at 100 sessions
	const ids = [];
	for (let i = 0; i < 105; i++) {
		ids.push(sessionManager.createSession(`user-${i}`, 10));
	}
	assert.equal(sessionManager.verifySession(ids[0]), null, 'Oldest session should be evicted when exceeding cap');
	assert.ok(sessionManager.verifySession(ids[ids.length - 1]), 'Newest session should remain valid');
	for (const id of ids) {
		sessionManager.removeSession(id);
	}
	console.log('PASS sessionManager CSPRNG, constantTimeEqual & LRU eviction');
}

// 4. Webhook SSRF protection
{
	for (const privateIp of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.5', '169.254.169.254', '100.64.0.1', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
		assert.equal(isPrivateOrRestrictedIP(privateIp), true, `Expected private/restricted IP: ${privateIp}`);
	}
	assert.equal(isPrivateOrRestrictedIP('93.184.216.34'), false, 'Public IPv4 should be allowed');

	const blockedUrls = [
		'http://127.0.0.1:33269/api/v1/tasks',
		'http://localhost:8080/hook',
		'http://sub.localhost/hook',
		'http://169.254.169.254/latest/meta-data/',
		'http://10.0.0.1/internal',
		'http://192.168.1.1/admin',
		'http://[::1]/hook',
		'http://[::ffff:127.0.0.1]/hook',
		'file:///C:/Windows/win.ini',
		'ftp://example.com/hook',
	];
	for (const url of blockedUrls) {
		assert.throws(() => validateWebhookUrlSyntax(url), `Blocked webhook URL must throw: ${url}`);
		await assert.rejects(() => assertSafeWebhookUrl(url), `assertSafeWebhookUrl must reject: ${url}`);
	}
	const valid = validateWebhookUrlSyntax('https://example.com/webhook');
	assert.equal(valid.hostname, 'example.com');
	console.log('PASS webhook SSRF syntax & private IP checks');
}

// 5. Live loopback HTTP/WS auth, Host, Origin & webhook enforcement smoke test
function findFreePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			const port = typeof addr === 'object' && addr ? addr.port : 0;
			srv.close(() => resolve(port));
		});
		srv.on('error', reject);
	});
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = null }) {
	return new Promise((resolve, reject) => {
		const req = http.request({
			host: '127.0.0.1',
			port,
			method,
			path: reqPath,
			headers,
		}, (res) => {
			const chunks = [];
			res.on('data', (chunk) => chunks.push(chunk));
			res.on('end', () => {
				const text = Buffer.concat(chunks).toString('utf8');
				let json = null;
				try {
					json = JSON.parse(text);
				} catch {
					// non-JSON response
				}
				resolve({ status: res.statusCode, headers: res.headers, text, json });
			});
		});
		req.on('error', reject);
		if (body !== null) {
			req.write(typeof body === 'string' ? body : JSON.stringify(body));
		}
		req.end();
	});
}

{
	const testPort = await findFreePort();
	const testToken = 'komorebi-test-ipc-token-0123456789abcdef';
	process.env.KOMOREBI_IPC_TOKEN = testToken;
	process.argv.push('--port', String(testPort), '--host', '127.0.0.1');

	const mockService = {
		tasklist: {},
		notifications: [],
		emit() {},
		on() {},
		getHardwareAccelerationInfo: () => ({ encoders: [], detectedAt: Date.now() }),
	};
	uiBridge.init(mockService);
	uiBridge.listen();

	await new Promise((r) => setTimeout(r, 150));

	// Bad Host header -> 403
	const badHost = await rawHttpRequest({
		port: testPort,
		reqPath: '/api/v1/tasks',
		headers: { Host: 'evil.com', 'X-Komorebi-Token': testToken },
	});
	assert.equal(badHost.status, 403, `Expected 403 for DNS-rebinding Host header, got ${badHost.status}`);

	// Bad Origin header -> 403
	const badOrigin = await rawHttpRequest({
		port: testPort,
		reqPath: '/api/v1/tasks',
		headers: { Origin: 'https://evil.com', 'X-Komorebi-Token': testToken },
	});
	assert.equal(badOrigin.status, 403, `Expected 403 for cross-origin Origin header, got ${badOrigin.status}`);

	// Unauthenticated API & /download -> 401
	const unauthTasks = await rawHttpRequest({ port: testPort, reqPath: '/api/v1/tasks' });
	assert.equal(unauthTasks.status, 401, `Expected 401 for unauthenticated /api/v1/tasks, got ${unauthTasks.status}`);

	const unauthDownload = await rawHttpRequest({ port: testPort, reqPath: '/download/nonexistent.txt' });
	assert.equal(unauthDownload.status, 401, `Expected 401 for unauthenticated /download, got ${unauthDownload.status}`);

	// Valid local token -> 200
	const authTasks = await rawHttpRequest({
		port: testPort,
		reqPath: '/api/v1/tasks',
		headers: { 'X-Komorebi-Token': testToken },
	});
	assert.equal(authTasks.status, 200, `Expected 200 with valid X-Komorebi-Token, got ${authTasks.status}`);

	// Login without token -> 401
	const badLogin = await rawHttpRequest({
		port: testPort,
		method: 'POST',
		reqPath: '/api/v1/auth/login',
		headers: { 'Content-Type': 'application/json' },
		body: { username: '', password: '' },
	});
	assert.equal(badLogin.status, 401, `Expected 401 for login without localToken, got ${badLogin.status}`);

	// Login with valid localToken -> 200 + 64-hex sessionId
	const goodLogin = await rawHttpRequest({
		port: testPort,
		method: 'POST',
		reqPath: '/api/v1/auth/login',
		headers: { 'Content-Type': 'application/json' },
		body: { username: '', password: '', localToken: testToken },
	});
	assert.equal(goodLogin.status, 200, `Expected 200 for login with localToken, got ${goodLogin.status}`);
	assert.match(goodLogin.json?.sessionId || '', /^[0-9a-f]{64}$/, 'Login must return 64-hex sessionId');

	const sessionId = goodLogin.json.sessionId;
	const bearerTasks = await rawHttpRequest({
		port: testPort,
		reqPath: '/api/v1/tasks',
		headers: { Authorization: `Bearer ${sessionId}` },
	});
	assert.equal(bearerTasks.status, 200, 'Bearer session should authorize /api/v1/tasks');

	// Webhook SSRF blocked at HTTP API -> 400
	const ssrfWebhook = await rawHttpRequest({
		port: testPort,
		method: 'POST',
		reqPath: '/api/v1/webhooks',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionId}` },
		body: { name: 'evil', url: 'http://127.0.0.1:9999/hook', events: ['taskFinished'] },
	});
	assert.equal(ssrfWebhook.status, 400, `Expected 400 for SSRF webhook URL, got ${ssrfWebhook.status}`);

	// Logout invalidates session
	const logoutRes = await rawHttpRequest({
		port: testPort,
		method: 'POST',
		reqPath: '/api/v1/auth/logout',
		headers: { Authorization: `Bearer ${sessionId}` },
	});
	assert.equal(logoutRes.status, 200, 'Logout should return 200');
	const postLogout = await rawHttpRequest({
		port: testPort,
		reqPath: '/api/v1/tasks',
		headers: { Authorization: `Bearer ${sessionId}` },
	});
	assert.equal(postLogout.status, 401, 'Logged-out Bearer token must be rejected with 401');

	// WebSocket upgrade with bad Origin -> 403
	const wsBlocked = await new Promise((resolve, reject) => {
		const sock = net.connect(testPort, '127.0.0.1', () => {
			sock.write(
				`GET / HTTP/1.1\r\nHost: 127.0.0.1:${testPort}\r\nOrigin: https://evil.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`
			);
		});
		let resp = '';
		sock.on('data', (chunk) => { resp += chunk.toString('utf8'); });
		sock.on('end', () => resolve(resp));
		sock.on('close', () => resolve(resp));
		sock.on('error', reject);
	});
	assert.ok(wsBlocked.startsWith('HTTP/1.1 403'), `Expected WS upgrade 403 for evil origin, got ${JSON.stringify(wsBlocked.slice(0, 40))}`);

	console.log('PASS live loopback HTTP/WS auth, Host/Origin, logout & SSRF enforcement');
}

console.log('ALL SECURITY AUDIT TESTS PASSED');
process.exit(0);
