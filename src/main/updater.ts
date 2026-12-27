import crypto from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import http from 'http';
import https from 'https';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { version as currentAppVersion } from '@common/constants';
import type { UpdaterInstallMode, UpdaterState } from '@common/updaterTypes';

export const GITHUB_RELEASE_API_URL = 'https://api.github.com/repos/Misakamiro/Komorebi/releases/latest';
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
	return a.prerelease > b.prerelease ? 1 : -1;
}

export function normalizeMirrorPrefix(rawPrefix?: string, allowLoopbackForTest = false): string {
	const cleaned = String(rawPrefix || '').trim();
	if (!cleaned) {
		return '';
	}
	try {
		const parsed = new URL(cleaned);
		const host = parsed.hostname.toLowerCase();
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
			const actual = hash.digest(expected.encoding);
			const bufA = Buffer.from(actual.toLowerCase(), 'utf8');
			const bufB = Buffer.from(expected.digest.trim().toLowerCase(), 'utf8');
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

function requestWithSafeRedirects(
	rawUrl: string,
	options: { headers?: Record<string, string>; timeoutMs?: number; allowLoopbackForTest?: boolean; extraAllowedHosts?: Set<string>; signal?: AbortSignal },
	redirectsLeft = MAX_REDIRECTS,
): Promise<http.IncomingMessage> {
	return new Promise((resolve, reject) => {
		if (!isAllowedUpdateUrl(rawUrl, options.allowLoopbackForTest, options.extraAllowedHosts)) {
			reject(new Error(`Blocked untrusted update URL: ${rawUrl}`));
			return;
		}
		if (options.signal?.aborted) {
			reject(new Error('ABORTED'));
			return;
		}
		const parsed = new URL(rawUrl);
		const transport = parsed.protocol === 'http:' ? http : https;
		const req = transport.request(
			{
				protocol: parsed.protocol,
				hostname: parsed.hostname,
				port: parsed.port ? Number(parsed.port) : undefined,
				path: `${parsed.pathname}${parsed.search}`,
				method: 'GET',
				headers: {
					'User-Agent': `Komorebi/${currentAppVersion}`,
					...(options.headers || {}),
				},
				timeout: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
			},
			(res) => {
				const status = res.statusCode || 0;
				if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
					res.resume();
					if (redirectsLeft <= 0) {
						reject(new Error('Too many redirects while fetching update'));
						return;
					}
					const nextUrl = new URL(res.headers.location, rawUrl).href;
					requestWithSafeRedirects(nextUrl, options, redirectsLeft - 1).then(resolve, reject);
					return;
				}
				if (status < 200 || status >= 300) {
					res.resume();
					reject(new Error(`HTTP ${status}`));
					return;
				}
				resolve(res);
			},
		);
		const onAbort = () => {
			req.destroy(new Error('ABORTED'));
		};
		options.signal?.addEventListener('abort', onAbort, { once: true });
		req.on('close', () => {
			options.signal?.removeEventListener('abort', onAbort);
		});
		req.on('timeout', () => {
			req.destroy(new Error('Request timed out'));
		});
		req.on('error', reject);
		req.end();
	});
}

async function fetchText(rawUrl: string, headers: Record<string, string>, allowLoopbackForTest = false): Promise<string> {
	const res = await requestWithSafeRedirects(rawUrl, { headers, timeoutMs: REQUEST_TIMEOUT_MS, allowLoopbackForTest });
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		res.on('data', (chunk: Buffer) => {
			total += chunk.length;
			if (total > 2 * 1024 * 1024) {
				res.destroy(new Error('Response too large'));
				return;
			}
			chunks.push(chunk);
		});
		res.on('error', reject);
		res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
	});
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
	currentVersion?: string;
	installMode?: UpdaterInstallMode;
	downloadDir?: string;
	allowLoopbackForTest?: boolean;
	onStateChange?: (state: UpdaterState) => void;
}

export class KomorebiUpdater {
	private apiUrl: string;
	private allowLoopbackForTest: boolean;
	private downloadDir: string;
	private onStateChange?: (state: UpdaterState) => void;
	private state: UpdaterState;
	private selectedAssetUrl = '';
	private latestYmlUrl = '';
	private expectedSha256 = '';
	private abortController: AbortController | null = null;
	private verifiedDownloadedPath = '';

	constructor(options?: KomorebiUpdaterOptions) {
		this.apiUrl = options?.apiUrl || GITHUB_RELEASE_API_URL;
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

	async checkForUpdates(): Promise<UpdaterState> {
		if (this.state.status === 'checking' || this.state.status === 'downloading') {
			return this.getState();
		}
		this.setState({ status: 'checking', errorMessage: '' });
		try {
			const rawJson = await fetchText(
				this.apiUrl,
				{ Accept: 'application/vnd.github+json' },
				this.allowLoopbackForTest,
			);
			const release = JSON.parse(rawJson) as GitHubReleasePayload;
			if (!release || !release.tag_name) {
				throw new Error('Invalid GitHub Release response');
			}
			const latestVersion = release.tag_name.replace(/^v/i, '').trim();
			const { primary, latestYml } = selectReleaseAsset(release.assets || [], this.state.installMode);
			const hasUpdate = !release.draft && !release.prerelease && compareSemver(latestVersion, this.state.currentVersion) > 0;

			this.selectedAssetUrl = primary?.browser_download_url || '';
			this.latestYmlUrl = latestYml?.browser_download_url || '';
			this.expectedSha256 = primary?.digest?.startsWith('sha256:') ? primary.digest.slice(7).trim() : '';

			if (!hasUpdate) {
				return this.setState({
					status: 'up-to-date',
					latestVersion,
					releaseName: release.name || `Komorebi ${latestVersion}`,
					releaseNotes: String(release.body || '').slice(0, 8000),
					releaseUrl: release.html_url || 'https://github.com/Misakamiro/Komorebi/releases',
					publishedAt: release.published_at || '',
					assetName: primary?.name || '',
					assetSize: primary?.size || 0,
					checkedAt: Date.now(),
					errorMessage: '',
				});
			}

			return this.setState({
				status: 'available',
				latestVersion,
				releaseName: release.name || `Komorebi ${latestVersion}`,
				releaseNotes: String(release.body || '').slice(0, 8000),
				releaseUrl: release.html_url || 'https://github.com/Misakamiro/Komorebi/releases',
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
				errorMessage: error instanceof Error ? error.message : String(error),
				checkedAt: Date.now(),
			});
		}
	}

	async downloadUpdate(rawMirrorPrefix?: string): Promise<UpdaterState> {
		if (this.state.status === 'downloading') {
			return this.getState();
		}
		if (!this.selectedAssetUrl || !this.state.assetName) {
			return this.setState({ status: 'error', errorMessage: 'No downloadable release asset found' });
		}
		this.verifiedDownloadedPath = '';
		this.abortController = new AbortController();
		const signal = this.abortController.signal;
		const safeName = sanitizeUpdateFileName(this.state.assetName);
		await fsPromises.mkdir(this.downloadDir, { recursive: true });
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

		try {
			let expectedCheck: { algorithm: 'sha256' | 'sha512'; encoding: 'hex' | 'base64'; digest: string } | null = null;
			if (this.expectedSha256) {
				expectedCheck = { algorithm: 'sha256', encoding: 'hex', digest: this.expectedSha256 };
			} else if (this.latestYmlUrl && this.state.assetName.toLowerCase().endsWith('.exe')) {
				try {
					const ymlText = await fetchText(this.latestYmlUrl, {}, this.allowLoopbackForTest);
					const sha512 = parseLatestYmlSha512(ymlText, this.state.assetName);
					if (sha512) {
						expectedCheck = { algorithm: 'sha512', encoding: 'base64', digest: sha512 };
					}
				} catch {
					// Fallback if latest.yml unavailable
				}
			}

			const mirrorPrefix = normalizeMirrorPrefix(rawMirrorPrefix, this.allowLoopbackForTest);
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

			const writeStream = fs.createWriteStream(partPath);
			let downloadedBytes = 0;
			let lastEmitAt = 0;
			const startedAt = Date.now();

			await new Promise<void>((resolve, reject) => {
				const cleanupOnError = (err: Error) => {
					res.destroy();
					writeStream.destroy();
					reject(err);
				};
				res.on('data', (chunk: Buffer) => {
					downloadedBytes += chunk.length;
					if (downloadedBytes > MAX_DOWNLOAD_BYTES) {
						cleanupOnError(new Error('Update package exceeds maximum allowed size'));
						return;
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
				res.on('error', cleanupOnError);
				writeStream.on('error', cleanupOnError);
				writeStream.on('finish', () => resolve());
				res.pipe(writeStream);
			});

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
				errorMessage: error instanceof Error ? error.message : String(error),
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
		onRevealPortableFile: (filePath: string) => void;
		onRequestAppExit: () => void;
	}): Promise<{ ok: boolean; action?: 'installer' | 'revealed'; error?: string }> {
		const targetPath = this.verifiedDownloadedPath;
		if (!targetPath || !fs.existsSync(targetPath)) {
			return { ok: false, error: 'Verified update package is not available' };
		}
		if (this.state.installMode === 'portable' || targetPath.toLowerCase().endsWith('.zip')) {
			hooks.onRevealPortableFile(targetPath);
			return { ok: true, action: 'revealed' };
		}
		await hooks.onBeforeInstallerLaunch();
		const child = spawn(targetPath, [], {
			detached: true,
			stdio: 'ignore',
			windowsHide: false,
		});
		child.unref();
		hooks.onRequestAppExit();
		return { ok: true, action: 'installer' };
	}
}
