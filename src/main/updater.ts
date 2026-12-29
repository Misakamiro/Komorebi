import crypto from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import tls from 'tls';
import { spawn } from 'child_process';
import { version as currentAppVersion } from '@common/constants';
import type { UpdaterInstallMode, UpdaterState } from '@common/updaterTypes';

export const GITHUB_RELEASE_API_URL = 'https://api.github.com/repos/Misakamiro/Komorebi/releases/latest';
export const STATIC_UPDATE_MANIFEST_URL = 'https://github.com/Misakamiro/Komorebi/releases/latest/download/update.json';
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024; // 500 MiB safety cap

const ALLOWED_UPDATE_HOSTS = new Set([
	'api.github.com',
	'github.com',
	'objects.githubusercontent.com',
	'release-assets.githubusercontent.com',
	'github-releases.githubusercontent.com',
]);

export interface ParsedSemver {
	major: number;
	minor: number;
	patch: number;
	prerelease: string;
}

export function parseSemver(raw: string): ParsedSemver | null {
	const cleaned = String(raw || '').trim().replace(/^v/i, '').split(/\s+/)[0];
	const match = cleaned.match(/^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
	if (!match) {
		return null;
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: match[3] ? Number(match[3]) : 0,
		prerelease: match[4] || '',
	};
}

export function compareSemver(left: string, right: string): number {
	const a = parseSemver(left);
	const b = parseSemver(right);
	if (!a || !b) {
		return 0;
	}
	if (a.major !== b.major) return a.major > b.major ? 1 : -1;
	if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
	if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
	// Release > prerelease
	if (!a.prerelease && b.prerelease) return 1;
	if (a.prerelease && !b.prerelease) return -1;
	if (a.prerelease === b.prerelease) return 0;
	const partsA = a.prerelease.split('.');
	const partsB = b.prerelease.split('.');
	const len = Math.max(partsA.length, partsB.length);
	for (let i = 0; i < len; i++) {
		const idA = partsA[i];
		const idB = partsB[i];
		if (idA === undefined) return -1;
		if (idB === undefined) return 1;
		if (idA === idB) continue;
		const numA = /^\d+$/.test(idA);
		const numB = /^\d+$/.test(idB);
		if (numA && numB) {
			const nA = Number(idA);
			const nB = Number(idB);
			if (nA !== nB) return nA > nB ? 1 : -1;
		} else if (numA && !numB) {
			return -1;
		} else if (!numA && numB) {
			return 1;
		} else {
			return idA > idB ? 1 : -1;
		}
	}
	return 0;
}

export function normalizeMirrorPrefix(rawPrefix?: string, allowLoopbackForTest = false): string {
	const cleaned = String(rawPrefix || '').trim();
	if (!cleaned) {
		return '';
	}
	try {
		const parsed = new URL(cleaned);
		if (parsed.username || parsed.password) {
			return '';
		}
		const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
		const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
		if (isLoopback) {
			if (!allowLoopbackForTest || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
				return '';
			}
		} else if (parsed.protocol !== 'https:') {
			return '';
		}
		return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
	} catch {
		return '';
	}
}

export function isAllowedUpdateUrl(rawUrl: string, allowLoopbackForTest = false, extraAllowedHosts?: Set<string>): boolean {
	try {
		const parsed = new URL(rawUrl);
		const host = parsed.hostname.toLowerCase();
		if (allowLoopbackForTest && (parsed.protocol === 'http:' || parsed.protocol === 'https:') && (host === '127.0.0.1' || host === 'localhost')) {
			return true;
		}
		if (parsed.protocol !== 'https:') {
			return false;
		}
		if (ALLOWED_UPDATE_HOSTS.has(host)) {
			return true;
		}
		return !!extraAllowedHosts?.has(host);
	} catch {
		return false;
	}
}

export function parseLatestYmlSha512(ymlContent: string, expectedFileName?: string): string | null {
	const text = String(ymlContent || '');
	if (!text) {
		return null;
	}
	if (expectedFileName) {
		const escaped = expectedFileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const blockMatch = text.match(new RegExp(`url:\\s*${escaped}[\\s\\S]{0,200}?sha512:\\s*([A-Za-z0-9+/=]{64,})`, 'i'));
		if (blockMatch?.[1]) {
			return blockMatch[1].trim();
		}
	}
	const topMatch = text.match(/^sha512:\s*([A-Za-z0-9+/=]{64,})/m);
	return topMatch?.[1]?.trim() || null;
}

export interface GitHubReleaseAsset {
	name: string;
	browser_download_url: string;
	size: number;
	digest?: string;
}

export interface GitHubReleasePayload {
	tag_name: string;
	name?: string;
	body?: string;
	html_url?: string;
	published_at?: string;
	draft?: boolean;
	prerelease?: boolean;
	assets?: GitHubReleaseAsset[];
}

export function selectReleaseAsset(
	assets: GitHubReleaseAsset[],
	installMode: UpdaterInstallMode,
): { primary?: GitHubReleaseAsset; latestYml?: GitHubReleaseAsset } {
	const list = Array.isArray(assets) ? assets : [];
	const latestYml = list.find((a) => a.name.toLowerCase() === 'latest.yml');
	const installerExe = list.find((a) => /^komorebi_.*\.exe$/i.test(a.name) && !a.name.toLowerCase().endsWith('.blockmap'));
	const portableZip = list.find((a) => /^komorebi_.*portable.*\.zip$/i.test(a.name));
	const primary = installMode === 'portable' ? (portableZip || installerExe) : (installerExe || portableZip);
	return { primary, latestYml };
}

export async function verifyFileDigest(
	filePath: string,
	expected: { algorithm: 'sha256' | 'sha512'; encoding: 'hex' | 'base64'; digest: string },
): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const hash = crypto.createHash(expected.algorithm);
		const stream = fs.createReadStream(filePath);
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('error', reject);
		stream.on('end', () => {
			if (expected.encoding === 'base64') {
				const actualBuf = hash.digest();
				const expectedRaw = expected.digest.trim();
				if (!/^[A-Za-z0-9+/]+={0,2}$/.test(expectedRaw)) {
					resolve(false);
					return;
				}
				const expectedBuf = Buffer.from(expectedRaw, 'base64');
				resolve(actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf));
				return;
			}
			const actual = hash.digest('hex').toLowerCase();
			const expectedHex = expected.digest.trim().toLowerCase();
			const bufA = Buffer.from(actual, 'utf8');
			const bufB = Buffer.from(expectedHex, 'utf8');
			resolve(bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB));
		});
	});
}

function sanitizeUpdateFileName(name: string): string {
	const cleaned = path.basename(String(name || 'Komorebi_update.exe'))
		.replace(/[^a-zA-Z0-9._-]/g, '_')
		.replace(/^\.+/, '');
	return cleaned || 'Komorebi_update.exe';
}

interface UpdateResponseStream {
	statusCode: number;
	headers: Record<string, string | string[] | undefined>;
	onData: (cb: (chunk: Buffer) => void) => void;
	onEnd: (cb: () => void) => void;
	onError: (cb: (err: Error) => void) => void;
	pause?: () => void;
	resume?: () => void;
	destroy: () => void;
}

export class UpdateHttpError extends Error {
	public readonly status: number;
	public readonly host: string;
	public readonly rateLimitRemaining?: string;
	public readonly rateLimitReset?: number;

	constructor(status: number, host: string, headers?: Record<string, string | string[] | undefined>) {
		const readHeader = (name: string): string | undefined => {
			if (!headers) return undefined;
			const raw = headers[name] ?? headers[name.toLowerCase()];
			if (Array.isArray(raw)) return raw[0];
			return raw !== undefined ? String(raw) : undefined;
		};
		const remaining = readHeader('x-ratelimit-remaining');
		const resetRaw = readHeader('x-ratelimit-reset');
		const resetSec = resetRaw && /^\d+$/.test(resetRaw.trim()) ? Number(resetRaw.trim()) : undefined;
		super(`HTTP ${status} (${host})`);
		this.name = 'UpdateHttpError';
		this.status = status;
		this.host = host;
		this.rateLimitRemaining = remaining;
		this.rateLimitReset = resetSec;
	}
}

function formatResetLocalTime(epochSec?: number): string {
	if (!epochSec || !Number.isFinite(epochSec)) return '';
	const d = new Date(epochSec * 1000);
	const hh = String(d.getHours()).padStart(2, '0');
	const mm = String(d.getMinutes()).padStart(2, '0');
	const ss = String(d.getSeconds()).padStart(2, '0');
	return `${hh}:${mm}:${ss}`;
}

function getElectronNet(): any | null {
	if (!process.versions?.electron) {
		return null;
	}
	try {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const electron = require('electron');
		if (electron?.net && typeof electron.net.request === 'function' && (!electron.app || electron.app.isReady())) {
			return electron.net;
		}
	} catch {}
	return null;
}

function isLoopbackHost(hostname: string): boolean {
	const h = hostname.toLowerCase();
	return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function resolveEnvProxyUrl(targetUrl: URL): URL | null {
	if (isLoopbackHost(targetUrl.hostname)) {
		return null;
	}
	const noProxyRaw = process.env.NO_PROXY || process.env.no_proxy || '';
	if (noProxyRaw) {
		const host = targetUrl.hostname.toLowerCase();
		const entries = noProxyRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
		for (const entry of entries) {
			if (entry === '*' || host === entry || (entry.startsWith('.') && host.endsWith(entry)) || host.endsWith(`.${entry}`)) {
				return null;
			}
		}
	}
	const raw = targetUrl.protocol === 'https:'
		? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || process.env.HTTP_PROXY || process.env.http_proxy || '')
		: (process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy || '');
	if (!raw.trim()) {
		return null;
	}
	try {
		const parsed = new URL(raw.includes('://') ? raw.trim() : `http://${raw.trim()}`);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed;
		}
	} catch {}
	return null;
}

function openHttpProxyTunnel(proxyUrl: URL, targetHost: string, targetPort: number, timeoutMs: number, signal?: AbortSignal): Promise<tls.TLSSocket> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error('ABORTED'));
			return;
		}
		const proxyHeaders: Record<string, string> = {
			Host: `${targetHost}:${targetPort}`,
		};
		if (proxyUrl.username || proxyUrl.password) {
			const auth = Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64');
			proxyHeaders['Proxy-Authorization'] = `Basic ${auth}`;
		}
		const proxyTransport = proxyUrl.protocol === 'https:' ? https : http;
		const connectReq = proxyTransport.request({
			hostname: proxyUrl.hostname,
			port: proxyUrl.port ? Number(proxyUrl.port) : (proxyUrl.protocol === 'https:' ? 443 : 80),
			method: 'CONNECT',
			path: `${targetHost}:${targetPort}`,
			headers: proxyHeaders,
			timeout: timeoutMs,
		});
		const onAbort = () => connectReq.destroy(new Error('ABORTED'));
		signal?.addEventListener('abort', onAbort, { once: true });
		connectReq.on('close', () => signal?.removeEventListener('abort', onAbort));
		connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connection timed out')));
		connectReq.on('error', reject);
		connectReq.on('connect', (res, socket) => {
			signal?.removeEventListener('abort', onAbort);
			if (res.statusCode !== 200) {
				socket.destroy();
				reject(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode || 0}`));
				return;
			}
			const tlsSocket = tls.connect({
				socket,
				servername: targetHost,
			});
			let tlsSettled = false;
			const tlsTimer = setTimeout(() => {
				if (!tlsSettled) {
					tlsSettled = true;
					tlsSocket.destroy();
					reject(new Error('Proxy TLS handshake timed out'));
				}
			}, timeoutMs);
			const onTlsAbort = () => {
				if (!tlsSettled) {
					tlsSettled = true;
					clearTimeout(tlsTimer);
					tlsSocket.destroy();
					reject(new Error('ABORTED'));
				}
			};
			signal?.addEventListener('abort', onTlsAbort, { once: true });
			tlsSocket.once('error', (err) => {
				if (!tlsSettled) {
					tlsSettled = true;
					clearTimeout(tlsTimer);
					signal?.removeEventListener('abort', onTlsAbort);
					reject(err);
				}
			});
			tlsSocket.once('secureConnect', () => {
				if (!tlsSettled) {
					tlsSettled = true;
					clearTimeout(tlsTimer);
					signal?.removeEventListener('abort', onTlsAbort);
					resolve(tlsSocket);
				}
			});
		});
		connectReq.end();
	});
}

function requestWithElectronNet(
	electronNet: any,
	rawUrl: string,
	options: { headers?: Record<string, string>; timeoutMs?: number; allowLoopbackForTest?: boolean; extraAllowedHosts?: Set<string>; signal?: AbortSignal; allowNotModified?: boolean },
	maxRedirects = MAX_REDIRECTS,
): Promise<UpdateResponseStream> {
	return new Promise((resolve, reject) => {
		if (!isAllowedUpdateUrl(rawUrl, options.allowLoopbackForTest, options.extraAllowedHosts)) {
			reject(new Error(`Blocked untrusted update URL: ${rawUrl}`));
			return;
		}
		if (options.signal?.aborted) {
			reject(new Error('ABORTED'));
			return;
		}
		let redirectsLeft = maxRedirects;
		let currentUrl = rawUrl;
		let settled = false;
		const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;

		const req = electronNet.request({
			url: rawUrl,
			method: 'GET',
			redirect: 'manual',
		});
		req.setHeader('User-Agent', `Komorebi/${currentAppVersion}`);
		for (const [k, v] of Object.entries(options.headers || {})) {
			req.setHeader(k, v);
		}

		let activeEmitErr: ((err: Error) => void) | null = null;
		let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
		const resetTimer = () => {
			if (inactivityTimer) clearTimeout(inactivityTimer);
			inactivityTimer = setTimeout(() => {
				try { req.abort(); } catch {}
				fail(new Error('Request timed out'));
			}, timeoutMs);
		};
		const clearTimer = () => {
			if (inactivityTimer) {
				clearTimeout(inactivityTimer);
				inactivityTimer = null;
			}
		};
		const fail = (err: Error) => {
			clearTimer();
			if (!settled) {
				settled = true;
				reject(err);
			} else if (activeEmitErr) {
				activeEmitErr(err);
			}
		};

		const onAbort = () => {
			try { req.abort(); } catch {}
			fail(new Error('ABORTED'));
		};
		options.signal?.addEventListener('abort', onAbort, { once: true });

		req.on('redirect', (_statusCode: number, _method: string, redirectUrl: string) => {
			resetTimer();
			let nextUrl = '';
			try {
				nextUrl = new URL(redirectUrl, currentUrl).href;
			} catch {
				try { req.abort(); } catch {}
				fail(new Error(`Invalid redirect URL: ${redirectUrl}`));
				return;
			}
			if (redirectsLeft <= 0) {
				try { req.abort(); } catch {}
				fail(new Error('Too many redirects while fetching update'));
				return;
			}
			if (!isAllowedUpdateUrl(nextUrl, options.allowLoopbackForTest, options.extraAllowedHosts)) {
				try { req.abort(); } catch {}
				fail(new Error(`Blocked untrusted update URL: ${nextUrl}`));
				return;
			}
			redirectsLeft -= 1;
			currentUrl = nextUrl;
			req.followRedirect();
		});

		req.on('error', (err: Error) => {
			options.signal?.removeEventListener('abort', onAbort);
			fail(err);
		});

		req.on('response', (res: any) => {
			resetTimer();
			const status = res.statusCode || 0;
			if (status === 304 && options.allowNotModified) {
				try { req.abort(); } catch {}
				clearTimer();
				options.signal?.removeEventListener('abort', onAbort);
				if (!settled) {
					settled = true;
					resolve({
						statusCode: 304,
						headers: res.headers || {},
						onData: () => {},
						onEnd: (cb) => queueMicrotask(cb),
						onError: () => {},
						destroy: () => {},
					});
				}
				return;
			}
			if (status < 200 || status >= 300) {
				const host = (() => { try { return new URL(currentUrl).hostname; } catch { return 'unknown'; } })();
				try { req.abort(); } catch {}
				options.signal?.removeEventListener('abort', onAbort);
				fail(new UpdateHttpError(status, host, res.headers || {}));
				return;
			}
			if (settled) return;
			settled = true;

			const dataListeners: Array<(chunk: Buffer) => void> = [];
			const endListeners: Array<() => void> = [];
			const errListeners: Array<(err: Error) => void> = [];
			const bufferedChunks: Buffer[] = [];
			let ended = false;
			let lastError: Error | null = null;

			const emitErr = (err: Error) => {
				if (lastError || ended) return;
				lastError = err;
				clearTimer();
				options.signal?.removeEventListener('abort', onAbort);
				for (const cb of errListeners) cb(err);
			};
			activeEmitErr = emitErr;

			// Attach end/aborted/error BEFORE data to prevent dropping early chunks or end events
			res.on('end', () => {
				if (ended || lastError) return;
				ended = true;
				clearTimer();
				options.signal?.removeEventListener('abort', onAbort);
				for (const cb of endListeners) cb();
			});
			res.on('aborted', () => emitErr(new Error(options.signal?.aborted ? 'ABORTED' : 'Connection aborted unexpectedly')));
			res.on('error', (err: Error) => emitErr(err));
			res.on('data', (chunk: Buffer) => {
				resetTimer();
				if (dataListeners.length === 0) {
					bufferedChunks.push(chunk);
					return;
				}
				for (const cb of dataListeners) cb(chunk);
			});

			resolve({
				statusCode: status,
				headers: res.headers || {},
				onData: (cb) => {
					dataListeners.push(cb);
					if (bufferedChunks.length > 0) {
						const pending = bufferedChunks.splice(0, bufferedChunks.length);
						for (const chunk of pending) {
							cb(chunk);
						}
					}
				},
				onEnd: (cb) => {
					if (ended) {
						queueMicrotask(cb);
					} else {
						endListeners.push(cb);
					}
				},
				onError: (cb) => {
					if (lastError) {
						const err = lastError;
						queueMicrotask(() => cb(err));
					} else {
						errListeners.push(cb);
					}
				},
				pause: () => {
					try { res.pause?.(); } catch {}
				},
				resume: () => {
					try { res.resume?.(); } catch {}
				},
				destroy: () => {
					clearTimer();
					options.signal?.removeEventListener('abort', onAbort);
					try { req.abort(); } catch {}
				},
			});
		});

		resetTimer();
		req.end();
	});
}

async function requestWithNodeHttp(
	rawUrl: string,
	options: { headers?: Record<string, string>; timeoutMs?: number; allowLoopbackForTest?: boolean; extraAllowedHosts?: Set<string>; signal?: AbortSignal; allowNotModified?: boolean },
	redirectsLeft = MAX_REDIRECTS,
): Promise<UpdateResponseStream> {
	if (!isAllowedUpdateUrl(rawUrl, options.allowLoopbackForTest, options.extraAllowedHosts)) {
		throw new Error(`Blocked untrusted update URL: ${rawUrl}`);
	}
	if (options.signal?.aborted) {
		throw new Error('ABORTED');
	}
	const parsed = new URL(rawUrl);
	const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
	const proxyUrl = resolveEnvProxyUrl(parsed);

	let tunnelSocket: tls.TLSSocket | undefined;
	if (proxyUrl && parsed.protocol === 'https:') {
		const targetPort = parsed.port ? Number(parsed.port) : 443;
		tunnelSocket = await openHttpProxyTunnel(proxyUrl, parsed.hostname, targetPort, timeoutMs, options.signal);
	}

	return new Promise((resolve, reject) => {
		const transport = parsed.protocol === 'http:' ? http : https;
		const reqOptions: https.RequestOptions = tunnelSocket
			? {
				hostname: parsed.hostname,
				port: parsed.port ? Number(parsed.port) : 443,
				path: `${parsed.pathname}${parsed.search}`,
				method: 'GET',
				createConnection: () => tunnelSocket!,
				headers: {
					Host: parsed.host,
					'User-Agent': `Komorebi/${currentAppVersion}`,
					...(options.headers || {}),
				},
				timeout: timeoutMs,
			}
			: {
				protocol: parsed.protocol,
				hostname: parsed.hostname,
				port: parsed.port ? Number(parsed.port) : undefined,
				path: `${parsed.pathname}${parsed.search}`,
				method: 'GET',
				headers: {
					'User-Agent': `Komorebi/${currentAppVersion}`,
					...(options.headers || {}),
				},
				timeout: timeoutMs,
			};

		let activeEmitErr: ((err: Error) => void) | null = null;
		const req = transport.request(reqOptions, (res) => {
			const status = res.statusCode || 0;
			if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
				res.resume();
				if (redirectsLeft <= 0) {
					reject(new Error('Too many redirects while fetching update'));
					return;
				}
				let nextUrl = '';
				try {
					nextUrl = new URL(res.headers.location, rawUrl).href;
				} catch {
					reject(new Error(`Invalid redirect URL: ${res.headers.location}`));
					return;
				}
				requestWithNodeHttp(nextUrl, options, redirectsLeft - 1).then(resolve, reject);
				return;
			}
			if (status === 304 && options.allowNotModified) {
				res.resume();
				resolve({
					statusCode: 304,
					headers: res.headers,
					onData: () => {},
					onEnd: (cb) => queueMicrotask(cb),
					onError: () => {},
					destroy: () => {},
				});
				return;
			}
			if (status < 200 || status >= 300) {
				res.resume();
				reject(new UpdateHttpError(status, parsed.hostname, res.headers));
				return;
			}
			let ended = false;
			let lastError: Error | null = null;
			const errListeners: Array<(err: Error) => void> = [];
			const emitErr = (err: Error) => {
				if (lastError || ended) return;
				lastError = err;
				for (const cb of errListeners) cb(err);
			};
			activeEmitErr = emitErr;
			res.on('end', () => { ended = true; });
			res.on('aborted', () => emitErr(new Error(options.signal?.aborted ? 'ABORTED' : 'Connection aborted unexpectedly')));
			res.on('close', () => {
				if (!ended) emitErr(new Error(options.signal?.aborted ? 'ABORTED' : 'Connection closed before download finished'));
			});
			res.on('error', emitErr);

			resolve({
				statusCode: status,
				headers: res.headers,
				onData: (cb) => res.on('data', cb),
				onEnd: (cb) => {
					if (ended) {
						queueMicrotask(cb);
					} else {
						res.on('end', cb);
					}
				},
				onError: (cb) => {
					if (lastError) {
						const err = lastError;
						queueMicrotask(() => cb(err));
					} else {
						errListeners.push(cb);
					}
				},
				pause: () => res.pause(),
				resume: () => res.resume(),
				destroy: () => res.destroy(),
			});
		});

		const onAbort = () => {
			const err = new Error('ABORTED');
			activeEmitErr?.(err);
			req.destroy(err);
		};
		options.signal?.addEventListener('abort', onAbort, { once: true });
		req.on('close', () => {
			options.signal?.removeEventListener('abort', onAbort);
		});
		req.on('timeout', () => {
			const err = new Error('Request timed out');
			activeEmitErr?.(err);
			req.destroy(err);
		});
		req.on('error', (err) => {
			activeEmitErr?.(err);
			reject(err);
		});
		req.end();
	});
}

function requestWithSafeRedirects(
	rawUrl: string,
	options: { headers?: Record<string, string>; timeoutMs?: number; allowLoopbackForTest?: boolean; extraAllowedHosts?: Set<string>; signal?: AbortSignal; allowNotModified?: boolean },
	redirectsLeft = MAX_REDIRECTS,
): Promise<UpdateResponseStream> {
	const electronNet = !options.allowLoopbackForTest ? getElectronNet() : null;
	if (electronNet) {
		return requestWithElectronNet(electronNet, rawUrl, options, redirectsLeft);
	}
	return requestWithNodeHttp(rawUrl, options, redirectsLeft);
}

export function formatFriendlyUpdateError(rawError: unknown, phase: 'check' | 'download' = 'download'): string {
	const phasePrefix = phase === 'check' ? '检查版本失败：' : '下载更新包失败：';
	if (rawError instanceof UpdateHttpError) {
		if (rawError.status === 403 && rawError.rateLimitRemaining === '0') {
			const resetTime = formatResetLocalTime(rawError.rateLimitReset);
			const resetHint = resetTime ? `，预计 ${resetTime} 恢复` : '';
			return `${phasePrefix}GitHub 接口匿名限流（HTTP 403，${rawError.host}${resetHint}）。已暂缓自动重试，可直接点击下方「查看 Release 页面」手动获取更新。`;
		}
		return `${phasePrefix}HTTP ${rawError.status}（${rawError.host}）`;
	}
	const msg = String(rawError instanceof Error ? rawError.message : rawError || '').trim();
	if (/ECONNREFUSED\s+127\.0\.0\.1:443|ERR_CONNECTION_REFUSED/i.test(msg)) {
		return `${phasePrefix}${msg} — GitHub 域名（release-assets.githubusercontent.com）被本地 DNS 解析到了 127.0.0.1。请开启系统代理，或在下方填入 HTTPS 镜像加速地址后重试。`;
	}
	if (msg.startsWith('检查版本失败：') || msg.startsWith('下载更新包失败：')) {
		return msg;
	}
	return `${phasePrefix}${msg}`;
}

async function fetchTextWithMeta(
	rawUrl: string,
	headers: Record<string, string>,
	options?: { allowLoopbackForTest?: boolean; allowNotModified?: boolean; extraAllowedHosts?: Set<string>; signal?: AbortSignal },
): Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; text: string }> {
	const res = await requestWithSafeRedirects(rawUrl, {
		headers,
		timeoutMs: REQUEST_TIMEOUT_MS,
		allowLoopbackForTest: options?.allowLoopbackForTest,
		allowNotModified: options?.allowNotModified,
		extraAllowedHosts: options?.extraAllowedHosts,
		signal: options?.signal,
	});
	if (res.statusCode === 304) {
		return { statusCode: 304, headers: res.headers, text: '' };
	}
	const text = await new Promise<string>((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		res.onData((chunk: Buffer) => {
			total += chunk.length;
			if (total > 2 * 1024 * 1024) {
				res.destroy();
				reject(new Error('Response too large'));
				return;
			}
			chunks.push(chunk);
		});
		res.onError(reject);
		res.onEnd(() => resolve(Buffer.concat(chunks).toString('utf8')));
	});
	return { statusCode: res.statusCode, headers: res.headers, text };
}

async function fetchText(rawUrl: string, headers: Record<string, string>, allowLoopbackForTest = false, signal?: AbortSignal): Promise<string> {
	const res = await fetchTextWithMeta(rawUrl, headers, { allowLoopbackForTest, signal });
	return res.text;
}

const DEFAULT_RELEASES_PAGE_URL = 'https://github.com/Misakamiro/Komorebi/releases';

export function sanitizeReleaseHtmlUrl(rawUrl?: string): string {
	const cleaned = String(rawUrl || '').trim();
	if (!cleaned) return DEFAULT_RELEASES_PAGE_URL;
	try {
		const parsed = new URL(cleaned);
		if (
			parsed.protocol === 'https:'
			&& parsed.hostname.toLowerCase() === 'github.com'
			&& /^\/Misakamiro\/Komorebi(?:\/|$)/i.test(parsed.pathname)
		) {
			return parsed.href;
		}
	} catch {}
	return DEFAULT_RELEASES_PAGE_URL;
}

export function detectWindowsInstallMode(execPath = process.execPath): UpdaterInstallMode {
	if (process.platform !== 'win32') {
		return 'portable';
	}
	try {
		const dir = path.dirname(execPath);
		const candidates = [
			path.join(dir, 'Uninstall Komorebi.exe'),
			path.join(dir, 'uninstallerIcon.ico'),
		];
		return candidates.some((file) => fs.existsSync(file)) ? 'installer' : 'portable';
	} catch {
		return 'portable';
	}
}

export interface KomorebiUpdaterOptions {
	apiUrl?: string;
	manifestUrl?: string;
	currentVersion?: string;
	installMode?: UpdaterInstallMode;
	downloadDir?: string;
	allowLoopbackForTest?: boolean;
	onStateChange?: (state: UpdaterState) => void;
}

export class KomorebiUpdater {
	private apiUrl: string;
	private manifestUrl: string;
	private allowLoopbackForTest: boolean;
	private downloadDir: string;
	private onStateChange?: (state: UpdaterState) => void;
	private state: UpdaterState;
	private selectedAssetUrl = '';
	private latestYmlUrl = '';
	private expectedSha256 = '';
	private metadataFromOfficialSource = false;
	private abortController: AbortController | null = null;
	private verifiedDownloadedPath = '';
	private installing = false;
	private cachedApiEtag = '';
	private cachedReleasePayload: GitHubReleasePayload | null = null;
	private rateLimitedUntilMs = 0;

	constructor(options?: KomorebiUpdaterOptions) {
		this.apiUrl = options?.apiUrl || GITHUB_RELEASE_API_URL;
		// Default to static update.json (zero GitHub API rate-limit) unless caller explicitly injected a custom test apiUrl without manifestUrl
		this.manifestUrl = options?.manifestUrl !== undefined
			? options.manifestUrl
			: (options?.apiUrl ? '' : STATIC_UPDATE_MANIFEST_URL);
		this.allowLoopbackForTest = !!options?.allowLoopbackForTest;
		this.downloadDir = options?.downloadDir || path.join(os.tmpdir(), 'KomorebiUpdates');
		this.onStateChange = options?.onStateChange;
		const initialVersion = (options?.currentVersion || currentAppVersion).replace(/\s+\*$/, '');
		this.state = {
			status: 'idle',
			currentVersion: initialVersion,
			latestVersion: '',
			releaseName: '',
			releaseNotes: '',
			releaseUrl: 'https://github.com/Misakamiro/Komorebi/releases',
			publishedAt: '',
			installMode: options?.installMode || detectWindowsInstallMode(),
			assetName: '',
			assetSize: 0,
			downloadedBytes: 0,
			totalBytes: 0,
			downloadPercent: 0,
			bytesPerSecond: 0,
			downloadedFilePath: '',
			errorMessage: '',
			checkedAt: 0,
		};
	}

	getState(): UpdaterState {
		return { ...this.state };
	}

	private setState(patch: Partial<UpdaterState>): UpdaterState {
		this.state = { ...this.state, ...patch };
		this.onStateChange?.(this.getState());
		return this.getState();
	}

	private async fetchReleasePayload(mirrorPrefix = ''): Promise<{ payload: GitHubReleasePayload; fromOfficialSource: boolean }> {
		// 1. Primary: official static update.json (zero GitHub API rate limit, always authoritative over mirror caches)
		let lastOfficialError: unknown = null;
		if (this.manifestUrl) {
			try {
				const manifestRes = await fetchTextWithMeta(
					this.manifestUrl,
					{ Accept: 'application/json' },
					{ allowLoopbackForTest: this.allowLoopbackForTest },
				);
				const parsed = JSON.parse(manifestRes.text) as GitHubReleasePayload;
				if (parsed && parsed.tag_name) {
					return { payload: parsed, fromOfficialSource: true };
				}
			} catch (err) {
				lastOfficialError = err;
			}
		}

		// 2. Secondary: official GitHub REST API with ETag caching & explicit rate-limit backoff guard
		if (this.rateLimitedUntilMs > Date.now()) {
			const resetEpochSec = Math.ceil(this.rateLimitedUntilMs / 1000);
			lastOfficialError = new UpdateHttpError(403, (() => { try { return new URL(this.apiUrl).hostname; } catch { return 'api.github.com'; } })(), {
				'x-ratelimit-remaining': '0',
				'x-ratelimit-reset': String(resetEpochSec),
			});
		} else {
			const headers: Record<string, string> = { Accept: 'application/vnd.github+json' };
			if (this.cachedApiEtag && this.cachedReleasePayload) {
				headers['If-None-Match'] = this.cachedApiEtag;
			}
			try {
				const apiRes = await fetchTextWithMeta(this.apiUrl, headers, {
					allowLoopbackForTest: this.allowLoopbackForTest,
					allowNotModified: Boolean(this.cachedReleasePayload),
				});
				if (apiRes.statusCode === 304 && this.cachedReleasePayload) {
					return { payload: this.cachedReleasePayload, fromOfficialSource: true };
				}
				const parsed = JSON.parse(apiRes.text) as GitHubReleasePayload;
				if (!parsed || !parsed.tag_name) {
					throw new Error('Invalid GitHub Release response');
				}
				const etagRaw = apiRes.headers.etag ?? apiRes.headers.ETag;
				const etag = Array.isArray(etagRaw) ? etagRaw[0] : etagRaw;
				if (etag) {
					this.cachedApiEtag = etag;
					this.cachedReleasePayload = parsed;
				}
				return { payload: parsed, fromOfficialSource: true };
			} catch (err) {
				if (err instanceof UpdateHttpError && err.status === 403 && err.rateLimitRemaining === '0') {
					const resetMs = err.rateLimitReset ? err.rateLimitReset * 1000 : (Date.now() + 15 * 60 * 1000);
					this.rateLimitedUntilMs = Math.max(Date.now() + 60_000, Math.min(resetMs, Date.now() + 2 * 60 * 60 * 1000));
				}
				lastOfficialError = err;
			}
		}

		// 3. Last-resort fallback (discovery only): mirror update.json when all official channels are unreachable
		if (mirrorPrefix && this.manifestUrl) {
			try {
				const mirrorHost = new URL(mirrorPrefix).hostname.toLowerCase();
				const mirrorRes = await fetchTextWithMeta(
					`${mirrorPrefix}${this.manifestUrl}`,
					{ Accept: 'application/json' },
					{
						allowLoopbackForTest: this.allowLoopbackForTest,
						extraAllowedHosts: new Set([mirrorHost]),
					},
				);
				const parsed = JSON.parse(mirrorRes.text) as GitHubReleasePayload;
				if (parsed && parsed.tag_name) {
					return { payload: parsed, fromOfficialSource: false };
				}
			} catch {
				// Surface the official error below
			}
		}

		throw lastOfficialError || new Error('Failed to fetch release metadata');
	}

	async checkForUpdates(rawMirrorPrefix?: string): Promise<UpdaterState> {
		if (this.state.status === 'checking' || this.state.status === 'downloading') {
			return this.getState();
		}
		const trimmedMirror = String(rawMirrorPrefix || '').trim();
		const mirrorPrefix = trimmedMirror ? normalizeMirrorPrefix(trimmedMirror, this.allowLoopbackForTest) : '';
		if (trimmedMirror && !mirrorPrefix) {
			return this.setState({
				status: 'error',
				errorMessage: '检查版本失败：无效的镜像加速地址（必须为有效的 HTTPS 地址）',
				checkedAt: Date.now(),
			});
		}
		const prevDownloadedVersion = this.state.status === 'downloaded' ? this.state.latestVersion : '';
		const prevDownloadedPath = this.state.status === 'downloaded' ? this.state.downloadedFilePath : '';
		const prevAssetName = this.state.status === 'downloaded' ? this.state.assetName : '';
		const prevVerifiedPath = this.verifiedDownloadedPath;
		this.setState({ status: 'checking', errorMessage: '' });
		try {
			const { payload: release, fromOfficialSource } = await this.fetchReleasePayload(mirrorPrefix);
			if (!release || !release.tag_name) {
				throw new Error('Invalid GitHub Release response');
			}
			const latestVersion = release.tag_name.replace(/^v/i, '').trim();
			const { primary, latestYml } = selectReleaseAsset(release.assets || [], this.state.installMode);
			const hasUpdate = !release.draft && !release.prerelease && compareSemver(latestVersion, this.state.currentVersion) > 0;

			this.metadataFromOfficialSource = fromOfficialSource;
			const rawPrimaryUrl = primary?.browser_download_url || '';
			const rawLatestYmlUrl = latestYml?.browser_download_url || '';
			this.selectedAssetUrl = rawPrimaryUrl && isAllowedUpdateUrl(rawPrimaryUrl, this.allowLoopbackForTest) ? rawPrimaryUrl : '';
			this.latestYmlUrl = rawLatestYmlUrl && isAllowedUpdateUrl(rawLatestYmlUrl, this.allowLoopbackForTest) ? rawLatestYmlUrl : '';
			// Never trust a digest returned by an unverified third-party mirror as an official checksum
			this.expectedSha256 = fromOfficialSource && primary?.digest?.startsWith('sha256:')
				? primary.digest.slice(7).trim()
				: '';

			const safeReleaseUrl = sanitizeReleaseHtmlUrl(release.html_url);

			if (!hasUpdate) {
				this.verifiedDownloadedPath = '';
				return this.setState({
					status: 'up-to-date',
					latestVersion,
					releaseName: release.name || `Komorebi ${latestVersion}`,
					releaseNotes: String(release.body || '').slice(0, 8000),
					releaseUrl: safeReleaseUrl,
					publishedAt: release.published_at || '',
					assetName: primary?.name || '',
					assetSize: primary?.size || 0,
					downloadedFilePath: '',
					checkedAt: Date.now(),
					errorMessage: '',
				});
			}

			// Preserve already-downloaded & verified installer when re-checking the exact same version
			const stillDownloaded = Boolean(
				prevDownloadedVersion
				&& prevDownloadedVersion === latestVersion
				&& prevAssetName === (primary?.name || '')
				&& prevDownloadedPath
				&& prevVerifiedPath === prevDownloadedPath
				&& fs.existsSync(prevDownloadedPath),
			);
			if (stillDownloaded) {
				const st = fs.statSync(prevDownloadedPath);
				return this.setState({
					status: 'downloaded',
					latestVersion,
					releaseName: release.name || `Komorebi ${latestVersion}`,
					releaseNotes: String(release.body || '').slice(0, 8000),
					releaseUrl: safeReleaseUrl,
					publishedAt: release.published_at || '',
					assetName: primary?.name || '',
					assetSize: primary?.size || st.size,
					downloadedBytes: st.size,
					totalBytes: st.size,
					downloadPercent: 100,
					bytesPerSecond: 0,
					downloadedFilePath: prevDownloadedPath,
					checkedAt: Date.now(),
					errorMessage: '',
				});
			}

			this.verifiedDownloadedPath = '';
			return this.setState({
				status: 'available',
				latestVersion,
				releaseName: release.name || `Komorebi ${latestVersion}`,
				releaseNotes: String(release.body || '').slice(0, 8000),
				releaseUrl: safeReleaseUrl,
				publishedAt: release.published_at || '',
				assetName: primary?.name || '',
				assetSize: primary?.size || 0,
				downloadedBytes: 0,
				totalBytes: primary?.size || 0,
				downloadPercent: 0,
				bytesPerSecond: 0,
				downloadedFilePath: '',
				checkedAt: Date.now(),
				errorMessage: '',
			});
		} catch (error) {
			return this.setState({
				status: 'error',
				errorMessage: formatFriendlyUpdateError(error, 'check'),
				checkedAt: Date.now(),
			});
		}
	}

	async downloadUpdate(rawMirrorPrefix?: string): Promise<UpdaterState> {
		if (this.state.status === 'downloading' || this.state.status === 'checking') {
			return this.getState();
		}
		if (!this.selectedAssetUrl || !this.state.assetName) {
			return this.setState({ status: 'error', errorMessage: 'No downloadable release asset found' });
		}
		const trimmedMirror = String(rawMirrorPrefix || '').trim();
		const mirrorPrefix = trimmedMirror ? normalizeMirrorPrefix(trimmedMirror, this.allowLoopbackForTest) : '';
		if (trimmedMirror && !mirrorPrefix) {
			return this.setState({
				status: 'error',
				errorMessage: '下载更新包失败：无效的镜像加速地址（必须为有效的 HTTPS 地址）',
			});
		}
		this.verifiedDownloadedPath = '';
		this.abortController = new AbortController();
		const signal = this.abortController.signal;
		const safeName = sanitizeUpdateFileName(this.state.assetName);
		const finalPath = path.join(this.downloadDir, safeName);
		const partPath = `${finalPath}.part`;

		this.setState({
			status: 'downloading',
			downloadedBytes: 0,
			totalBytes: this.state.assetSize || 0,
			downloadPercent: 0,
			bytesPerSecond: 0,
			downloadedFilePath: '',
			errorMessage: '',
		});

		let writeStream: fs.WriteStream | null = null;
		const closeWriteStream = async (ws: fs.WriteStream | null) => {
			if (!ws || ws.closed) return;
			await new Promise<void>((resolve) => {
				ws.once('close', () => resolve());
				ws.destroy();
			});
		};

		try {
			await fsPromises.mkdir(this.downloadDir, { recursive: true });
			let expectedCheck: { algorithm: 'sha256' | 'sha512'; encoding: 'hex' | 'base64'; digest: string } | null = null;
			if (this.metadataFromOfficialSource && this.expectedSha256) {
				expectedCheck = { algorithm: 'sha256', encoding: 'hex', digest: this.expectedSha256 };
			} else if (this.latestYmlUrl && this.state.assetName.toLowerCase().endsWith('.exe')) {
				try {
					// Fetch latest.yml directly from official GitHub host only
					const ymlText = await fetchText(this.latestYmlUrl, {}, this.allowLoopbackForTest, signal);
					const sha512 = parseLatestYmlSha512(ymlText, this.state.assetName);
					if (sha512) {
						expectedCheck = { algorithm: 'sha512', encoding: 'base64', digest: sha512 };
					}
				} catch {
					// Fallback if latest.yml unavailable
				}
			}

			if (this.state.assetName.toLowerCase().endsWith('.exe') && !expectedCheck) {
				throw new Error(
					this.metadataFromOfficialSource
						? 'Installer download requires a verified official SHA-256/SHA-512 checksum'
						: '当前版本清单来自非官方镜像，无法获取官方 SHA-256 校验和；为防止篡改已禁止自动下载，请开启系统代理后重试或点击「查看 Release 页面」手动下载。',
				);
			}

			let targetDownloadUrl = this.selectedAssetUrl;
			let extraAllowedHosts: Set<string> | undefined;
			if (mirrorPrefix) {
				if (!expectedCheck) {
					throw new Error('Mirror download requires a verified official SHA-256/SHA-512 checksum');
				}
				const mirrorHost = new URL(mirrorPrefix).hostname.toLowerCase();
				extraAllowedHosts = new Set([mirrorHost]);
				targetDownloadUrl = `${mirrorPrefix}${this.selectedAssetUrl}`;
			}

			const res = await requestWithSafeRedirects(targetDownloadUrl, {
				timeoutMs: DOWNLOAD_TIMEOUT_MS,
				allowLoopbackForTest: this.allowLoopbackForTest,
				extraAllowedHosts,
				signal,
			});
			const headerTotal = Number(res.headers['content-length'] || 0);
			const totalBytes = headerTotal > 0 ? headerTotal : this.state.assetSize;
			if (totalBytes > MAX_DOWNLOAD_BYTES) {
				res.destroy();
				throw new Error('Update package exceeds maximum allowed size');
			}

			writeStream = fs.createWriteStream(partPath);
			const activeStream = writeStream;
			let downloadedBytes = 0;
			let lastEmitAt = 0;
			const startedAt = Date.now();

			await new Promise<void>((resolve, reject) => {
				let failed = false;
				const cleanupOnError = (err: Error) => {
					if (failed) return;
					failed = true;
					res.destroy();
					activeStream.destroy();
					reject(err);
				};
				res.onData((chunk: Buffer) => {
					if (failed) return;
					downloadedBytes += chunk.length;
					if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
						cleanupOnError(new Error('Update package exceeds maximum allowed size'));
						return;
					}
					const canContinue = activeStream.write(chunk);
					if (!canContinue && res.pause && res.resume) {
						res.pause();
						activeStream.once('drain', () => {
							if (!failed) res.resume?.();
						});
					}
					const now = Date.now();
					if (now - lastEmitAt >= 150) {
						lastEmitAt = now;
						const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
						const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 1000) / 10) : 0;
						this.setState({
							downloadedBytes,
							totalBytes,
							downloadPercent: pct,
							bytesPerSecond: Math.round(downloadedBytes / elapsedSec),
						});
					}
				});
				res.onError(cleanupOnError);
				res.onEnd(() => {
					if (!failed) {
						activeStream.end();
					}
				});
				activeStream.on('error', cleanupOnError);
				activeStream.on('finish', () => {
					if (!failed) resolve();
				});
			});
			await closeWriteStream(writeStream);
			writeStream = null;

			if (headerTotal > 0 && downloadedBytes !== headerTotal) {
				await fsPromises.unlink(partPath).catch(() => {});
				throw new Error(`Incomplete download (${downloadedBytes}/${headerTotal} bytes)`);
			}

			if (expectedCheck) {
				const valid = await verifyFileDigest(partPath, expectedCheck);
				if (!valid) {
					await fsPromises.unlink(partPath).catch(() => {});
					throw new Error(`Checksum verification failed (${expectedCheck.algorithm})`);
				}
			}

			await fsPromises.rm(finalPath, { force: true }).catch(() => {});
			await fsPromises.rename(partPath, finalPath);
			this.verifiedDownloadedPath = finalPath;

			return this.setState({
				status: 'downloaded',
				downloadedBytes,
				totalBytes: totalBytes || downloadedBytes,
				downloadPercent: 100,
				bytesPerSecond: 0,
				downloadedFilePath: finalPath,
				errorMessage: '',
			});
		} catch (error) {
			await closeWriteStream(writeStream);
			await fsPromises.unlink(partPath).catch(() => {});
			const aborted = signal.aborted || (error instanceof Error && error.message === 'ABORTED');
			if (aborted) {
				return this.setState({
					status: 'available',
					downloadedBytes: 0,
					downloadPercent: 0,
					bytesPerSecond: 0,
					errorMessage: '',
				});
			}
			return this.setState({
				status: 'error',
				errorMessage: formatFriendlyUpdateError(error, 'download'),
			});
		} finally {
			this.abortController = null;
		}
	}

	cancelDownload(): UpdaterState {
		if (this.abortController) {
			this.abortController.abort();
		}
		return this.getState();
	}

	async installUpdate(hooks: {
		onBeforeInstallerLaunch: () => Promise<void>;
		onLaunchInstaller?: (filePath: string) => Promise<string | void>;
		onInstallerLaunchFailed?: () => Promise<void> | void;
		onRevealPortableFile: (filePath: string) => void;
		onRequestAppExit: () => void;
	}): Promise<{ ok: boolean; action?: 'installer' | 'revealed'; error?: string }> {
		if (this.installing) {
			return { ok: false, error: 'Installer launch already in progress' };
		}
		const targetPath = this.verifiedDownloadedPath;
		if (this.state.status !== 'downloaded' || !targetPath || !fs.existsSync(targetPath)) {
			return { ok: false, error: 'Verified update package is not available' };
		}
		if (this.state.installMode === 'portable' || targetPath.toLowerCase().endsWith('.zip')) {
			hooks.onRevealPortableFile(targetPath);
			return { ok: true, action: 'revealed' };
		}
		this.installing = true;
		let beforeCalled = false;
		try {
			await hooks.onBeforeInstallerLaunch();
			beforeCalled = true;
			if (hooks.onLaunchInstaller) {
				const openErr = await hooks.onLaunchInstaller(targetPath);
				if (typeof openErr === 'string' && openErr.trim()) {
					this.installing = false;
					await hooks.onInstallerLaunchFailed?.();
					return { ok: false, error: openErr.trim() };
				}
			} else {
				await new Promise<void>((resolve, reject) => {
					const child = spawn(targetPath, [], {
						detached: true,
						stdio: 'ignore',
						windowsHide: false,
					});
					child.once('error', reject);
					child.once('spawn', () => {
						child.unref();
						resolve();
					});
				});
			}
			hooks.onRequestAppExit();
			return { ok: true, action: 'installer' };
		} catch (err) {
			this.installing = false;
			if (beforeCalled) {
				try {
					await hooks.onInstallerLaunchFailed?.();
				} catch {}
			}
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}
}
