import { app, dialog, BrowserWindow, ipcMain, Menu, Notification, session, shell } from 'electron';
import { execFile } from 'child_process';
import crypto from 'crypto';
import net from 'net';
import path from 'path';
import parsePath from 'parse-path';
import { utimes } from 'utimes';
import fs from 'fs/promises';
import { fileURLToPath, pathToFileURL } from 'url';
import { getMachineId } from './utils';
import ProcessInstance from '@common/processInstance';
import localConfig from '@common/localConfig';
import i11n from '@common/i11n/i11n';
import { getFileExtension } from '@common/mediaExtensions';
import { convertFFBoxMenuToElectronMenuTemplate, getOs } from './utils';
import osBridge from './osBridge';
import * as mica from './mica';
import { KomorebiUpdater } from './updater';

const APP_NAME = 'Komorebi';
const MAX_LOCAL_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_LIST_DEPTH = 32;
const MAX_LIST_ENTRIES = 20000;
const ALLOWED_LOCAL_CONFIG_KEYS = new Set(['service', 'service.users']);
const DANGEROUS_OPEN_EXTENSIONS = new Set([
	'.exe', '.bat', '.cmd', '.com', '.msi', '.msp', '.scr',
	'.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.ps1',
	'.lnk', '.reg', '.hta', '.pif', '.cpl', '.dll', '.jar',
	'.py', '.pyw', '.rb', '.sh', '.appref-ms', '.inf', '.scf',
	'.url', '.ade', '.adp', '.chm', '.msc', '.mst', '.gadget',
	'.jnlp', '.wsc', '.vb',
]);
const cleanPathInput = (value: string) => value.trim().replace(/^["']|["']$/g, '');
const resolveSafeLocalFilePath = (rawValue: unknown): string | null => {
	if (typeof rawValue !== 'string') return null;
	let candidate = cleanPathInput(rawValue);
	if (!candidate) return null;
	if (candidate.toLowerCase().startsWith('file:')) {
		try {
			candidate = fileURLToPath(candidate);
		} catch {
			return null;
		}
	}
	// Reject UNC paths and Windows device prefixes in all slash combinations (\\, //, /\, \/)
	if (/^[\\/]{2}/.test(candidate)) {
		return null;
	}
	const resolved = path.resolve(candidate);
	if (/^\\\\/.test(resolved)) {
		return null;
	}
	return resolved;
};
const isHttpUrl = (value: string) => {
	try {
		const parsed = new URL(value);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:';
	} catch {
		return false;
	}
};
const sanitizeDownloadFilename = (value?: string): string => {
	const base = path.basename(String(value ?? '').replace(/\\/g, '/'))
		.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
		.replace(/[. ]+$/, '');
	if (!base || base === '.' || base === '..' || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) {
		return 'download';
	}
	return base;
};
const isLikelyLocalFilesystemPath = (value: string) =>
	/^\\\\[^\\]+\\[^\\]+/.test(value) ||
	/^[a-zA-Z]:[\\/]/.test(value) ||
	/^\/(?!\/)/.test(value) ||
	value.toLowerCase().startsWith('file:');

interface DownloadMap {
	item?: Electron.DownloadItem;
	finalFileBaseName?: string;
	dir?: string;	// 批量下载前指定文件夹，这样每个文件下载时就不弹窗
	fileTime?: { accessTime: number, createTime: number, modifyTime: number };
	sessionId?: string;
	lastState?: string;
	lastSavePath?: string;
	cleanupTimer?: ReturnType<typeof setTimeout>;
}

class ElectronApp {
	mainWindow: BrowserWindow | null = null;
	// electronStore: ElectronStore;
	service: ProcessInstance | null = null;
	servicePort = 33269;
	serviceStartPromise: Promise<number> | null = null;
	localServiceToken: string = crypto.randomBytes(32).toString('hex');
	shutdownPromise: Promise<void> | null = null;
	blockWindowClose = false;
	isQuitting = false;
	downloadMap: Map<string, DownloadMap[]> = new Map();
	updater: KomorebiUpdater;

	constructor() {
		this.updater = new KomorebiUpdater({
			onStateChange: (state) => {
				const win = this.getActiveWindow();
				if (win) {
					win.webContents.send('updaterStateChange', state);
				}
			},
		});
		this.mountAppEvents();
	}

	mountAppEvents(): void {
		// 本程序是启动的第二个实例时，将因获不到锁而退出
		if (!app.requestSingleInstanceLock()) {
			console.log(`${APP_NAME} 已启动，暂不支持启动第二个实例`);
			app.quit();
			process.exit(0);
		}
		app.whenReady().then(async () => {
			app.setName(APP_NAME);
			if (process.platform === 'win32') {
				app.setAppUserModelId('com.komorebi.desktop');
			}
			// if (!app.isPackaged) {
			// 	await session.defaultSession.loadExtension(`${app.getAppPath()}/vue-devtools`);
			// }
			await osBridge.initPipe();
			this.createMainWindow();
			this.mountIpcEvents();
		});

		// 发现本程序启动了第二个实例的时候，弹出主窗口
		app.on('second-instance', () => {
			const win = this.getActiveWindow();
			if (win) {
				if (win.isMinimized()) {
					win.restore();
				}
				win.show();
				win.focus();
			}
		});
		// macOS dock 操作相关适配，未验证
		app.on('activate', () => {
			const win = this.getActiveWindow();
			if (win) {
				if (win.isMinimized()) {
					win.restore();
				}
				win.show();
				win.focus();
			} else if (BrowserWindow.getAllWindows().length === 0) {
				this.createMainWindow();
			}
		});
		app.on('window-all-closed', () => {
			// FFBoxService 进程尽管没有指定 detached
			// 但在 macOS 上，主进程退出不会导致 service 退出；在 linux 上，主进程调用了 app.exit() 之后依然会等待 service 退出
			// 故保险起见主动关闭
			this.isQuitting = true;
			void this.shutdownService().finally(() => app.exit(0));
		});
		app.on('before-quit', (event) => {
			this.isQuitting = true;
			if (this.service || this.shutdownPromise) {
				event.preventDefault();
				void this.shutdownService().finally(() => app.exit(0));
			}
		});

		// Set app user model id for windows
		// electronApp.setAppUserModelId('com.electron');

		// Default open or close DevTools by F12 in development
		// and ignore CommandOrControl + R in production.
		// see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
		// app.on('browser-window-created', (_, window) => {
		// 	optimizer.watchWindowShortcuts(window);
		// });
	}

	private getActiveWindow(): BrowserWindow | null {
		if (!this.mainWindow || this.mainWindow.isDestroyed()) {
			return null;
		}
		return this.mainWindow;
	}

	private isAllowedAppNavigation(targetUrl: string): boolean {
		try {
			const parsed = new URL(targetUrl);
			const rendererDirUrl = pathToFileURL(path.resolve(__dirname, '../renderer') + path.sep).href;
			if (parsed.protocol === 'file:') {
				return parsed.href.toLowerCase().startsWith(rendererDirUrl.toLowerCase());
			}
			const devPort = process.env['VITE_DEV_SERVER_PORT'];
			if (!app.isPackaged && devPort && parsed.protocol === 'http:') {
				return (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') && parsed.port === String(devPort);
			}
			return false;
		} catch {
			return false;
		}
	}

	private isTrustedIpcEvent(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
		const senderUrl = event.senderFrame?.url || event.sender?.getURL?.() || '';
		return this.isAllowedAppNavigation(senderUrl);
	}

	createMainWindow(): void {
		this.blockWindowClose = false;
		const isDevBuild = typeof buildInfo !== 'undefined' && Boolean(buildInfo.isDev);
		const mainWindow = new BrowserWindow({
			title: APP_NAME,
			width: isDevBuild ? 1440 : 1080,
			height: isDevBuild ? 900 : 720,
			minWidth: 600,
			minHeight: 300,
			show: false,
			resizable: true,
			maximizable: true,
			center: true,
			backgroundColor: '#00ffffff',
			frame: false,
			hasShadow: true,
			webPreferences: {
				preload: path.join(__dirname, '../preload/index.cjs'),
				backgroundThrottling: false,
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				webSecurity: true,
			},
		});
		this.mainWindow = mainWindow;

		// 设置默认使用外部应用（浏览器）打开链接
		mainWindow.webContents.setWindowOpenHandler(({ url }) => {
			if (isHttpUrl(url)) {
				void shell.openExternal(url).catch(() => {});
			}
			return { action: 'deny' };
		});

		const guardNavigation = (event: Electron.Event, navUrl: string) => {
			if (this.isAllowedAppNavigation(navUrl)) {
				return;
			}
			event.preventDefault();
			if (isHttpUrl(navUrl)) {
				void shell.openExternal(navUrl).catch(() => {});
			}
		};
		mainWindow.webContents.on('will-navigate', guardNavigation);
		mainWindow.webContents.on('will-redirect', guardNavigation);
		mainWindow.webContents.on('render-process-gone', () => {
			this.blockWindowClose = false;
		});
		mainWindow.webContents.on('did-fail-load', () => {
			this.blockWindowClose = false;
		});

		mainWindow.once('ready-to-show', () => {
			if (!mainWindow.isDestroyed()) {
				mainWindow.show();
				osBridge.sendLoadStatus('show');
			}
		});

		const devPort = process.env['VITE_DEV_SERVER_PORT'];
		if (app.isPackaged || !devPort) {
			mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
		} else {
			const url = `http://localhost:${devPort}`;
			mainWindow.loadURL(url);
			mainWindow.webContents.openDevTools();
		}

		mainWindow.on('close', (e) => {
			if (!this.isQuitting && this.blockWindowClose && !mainWindow.isDestroyed()) {
				e.preventDefault();
				mainWindow.webContents.send('exitConfirm');
			}
		});

		mainWindow.on('closed', () => {
			mica.destroy(mainWindow);
			if (this.mainWindow === mainWindow) {
				this.mainWindow = null;
			}
		});

		// 应用菜单
		const initialMenuTemplate = [
			{ label: 'Komorebi' },
			{ label: '加载中' }
		];

		const menu = Menu.buildFromTemplate(initialMenuTemplate as any);
		Menu.setApplicationMenu(menu);
	}

	private async firstExecutable(candidates: string[]): Promise<string> {
		for (const candidate of [...new Set(candidates.filter(Boolean))]) {
			try {
				await fs.access(candidate, fs.constants.X_OK);
				const stat = await fs.stat(candidate);
				if (stat.isFile()) {
					return candidate;
				}
			} catch {}
		}
		return '';
	}

	private async firstReadable(candidates: string[]): Promise<string> {
		for (const candidate of [...new Set(candidates.filter(Boolean))]) {
			try {
				await fs.access(candidate, fs.constants.R_OK);
				const stat = await fs.stat(candidate);
				if (stat.isFile()) {
					return candidate;
				}
			} catch {}
		}
		return '';
	}

	private async isPortAvailable(port: number): Promise<boolean> {
		return new Promise((resolve) => {
			const tester = net.createServer()
				.once('error', () => resolve(false))
				.once('listening', () => {
					tester.close(() => resolve(true));
				})
				.listen(port, '127.0.0.1');
		});
	}

	private async canConnectPort(port: number, timeoutMs = 250): Promise<boolean> {
		return new Promise((resolve) => {
			let settled = false;
			const finish = (ok: boolean) => {
				if (settled) return;
				settled = true;
				socket.destroy();
				resolve(ok);
			};
			const socket = net.connect({ host: '127.0.0.1', port });
			socket.setTimeout(timeoutMs);
			socket.once('connect', () => finish(true));
			socket.once('timeout', () => finish(false));
			socket.once('error', () => finish(false));
		});
	}

	private async getAvailableServicePort(startPort = 33269): Promise<number> {
		for (let offset = 0; offset < 30; offset++) {
			const port = startPort + offset;
			if (await this.isPortAvailable(port)) {
				return port;
			}
		}
		throw new Error(`No available local service port found from ${startPort}.`);
	}

	async createService(): Promise<number> {
		if (this.service) {
			return this.servicePort;
		}
		if (this.serviceStartPromise) {
			return this.serviceStartPromise;
		}
		this.serviceStartPromise = (async () => {
			if (this.isQuitting) {
				throw new Error('Application is quitting.');
			}
			let servicePath = '';
			if (getOs() === 'Windows') {
				servicePath = await this.firstExecutable([
					path.join(path.dirname(process.execPath), 'KomorebiService.exe'),
					process.resourcesPath ? path.join(process.resourcesPath, '..', 'KomorebiService.exe') : '',
					process.resourcesPath ? path.join(process.resourcesPath, 'KomorebiService.exe') : '',
					path.join(process.cwd(), 'KomorebiService.exe'),
					path.join(process.cwd(), 'app', 'backend', 'index.exe'),
					path.join(__dirname, '..', 'backend', 'index.exe'),
				]);
			} else if (getOs() === 'MacOS') {
				servicePath = await this.firstExecutable([
					path.join(process.resourcesPath, 'KomorebiService'),
					path.join(path.dirname(process.execPath), 'KomorebiService'),
					path.join(process.cwd(), 'KomorebiService'),
				]);
			} else if (getOs() === 'Linux') {
				servicePath = await this.firstExecutable([
					path.join(process.cwd(), 'KomorebiService'),
					path.join(path.dirname(process.execPath), 'KomorebiService'),
					path.join(process.cwd(), 'app', 'backend', 'index'),
					path.join(__dirname, '..', 'backend', 'index'),
				]);
			}
			if (this.isQuitting) {
				throw new Error('Application is quitting.');
			}
			if (!servicePath) {
				throw new Error('KomorebiService executable was not found.');
			}
			const port = await this.getAvailableServicePort();
			if (this.isQuitting) {
				throw new Error('Application is quitting.');
			}
			const service = new ProcessInstance();
			this.service = service;
			this.servicePort = port;
			return new Promise<number>((resolve, reject) => {
				let settled = false;
				let pollTimer: ReturnType<typeof setTimeout> | null = null;
				const clearPoll = () => {
					if (pollTimer) {
						clearTimeout(pollTimer);
						pollTimer = null;
					}
				};
				const finish = (error?: Error) => {
					if (settled) {
						return;
					}
					settled = true;
					clearPoll();
					if (error) {
						if (this.service === service) {
							this.service = null;
						}
						reject(error);
					} else {
						osBridge.sendLoadStatus('service');
						resolve(port);
					}
				};
				service.start(servicePath, ['--port', String(port)], {
					cwd: path.dirname(servicePath),
					windowsHide: true,
					env: {
						...process.env,
						KOMOREBI_IPC_TOKEN: this.localServiceToken,
					},
				}).then(() => {
					if (this.isQuitting) {
						void service.killTree().catch(() => {});
						finish(new Error('Application is quitting.'));
						return;
					}
					service.once('escaped', ({ code }) => {
						finish(new Error(`KomorebiService exited with code ${code}.`));
					});
					service.once('closed', () => {
						if (this.service === service) {
							this.service = null;
						}
						finish(new Error('KomorebiService closed before becoming ready.'));
					});
					service.on('stderr', ({ content }) => {
						console.warn(`KomorebiService stderr: ${content}`);
					});
					const deadline = Date.now() + 8000;
					const probeReady = async () => {
						if (settled) return;
						if (this.isQuitting) {
							void service.killTree().catch(() => {});
							finish(new Error('Application is quitting.'));
							return;
						}
						const ready = await this.canConnectPort(port);
						if (ready) {
							finish();
							return;
						}
						if (Date.now() >= deadline) {
							void service.killTree().catch(() => {});
							finish(new Error(`KomorebiService failed to start listening on port ${port} within timeout.`));
							return;
						}
						pollTimer = setTimeout(() => {
							void probeReady();
						}, 80);
					};
					pollTimer = setTimeout(() => {
						void probeReady();
					}, 60);
				}).catch((error) => {
					finish(error instanceof Error ? error : new Error(String(error)));
				});
			});
		})().finally(() => {
			this.serviceStartPromise = null;
		});
		return this.serviceStartPromise;
	}

	private shutdownService(): Promise<void> {
		if (this.shutdownPromise) {
			return this.shutdownPromise;
		}
		this.shutdownPromise = (async () => {
			if (this.serviceStartPromise) {
				await this.serviceStartPromise.catch(() => {});
			}
			const service = this.service;
			if (!service) {
				return;
			}
			this.service = null;
			try {
				await service.killTree();
			} catch (error) {
				console.warn(`Failed to terminate KomorebiService process tree: ${error}`);
				try {
					service.sendSig(9);
				} catch {}
			}
		})().finally(() => {
			this.shutdownPromise = null;
		});
		return this.shutdownPromise;
	}

	private registerDownloadEntry(url: string, entry: DownloadMap) {
		const queue = this.downloadMap.get(url) || [];
		entry.cleanupTimer = setTimeout(() => {
			const list = this.downloadMap.get(url);
			if (!list) return;
			const idx = list.indexOf(entry);
			if (idx >= 0 && !entry.item) {
				list.splice(idx, 1);
				if (list.length === 0) {
					this.downloadMap.delete(url);
				}
			}
		}, 30000);
		queue.push(entry);
		this.downloadMap.set(url, queue);
	}

	private removeDownloadEntry(url: string, entry: DownloadMap) {
		const list = this.downloadMap.get(url);
		if (!list) return;
		const idx = list.indexOf(entry);
		if (idx >= 0) {
			list.splice(idx, 1);
		}
		if (list.length === 0) {
			this.downloadMap.delete(url);
		}
	}

	private sendToMainWindow(channel: string, ...args: any[]) {
		const win = this.getActiveWindow();
		if (win && !win.webContents.isDestroyed()) {
			win.webContents.send(channel, ...args);
		}
	}

	mountIpcEvents(): void {
		session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
			const queue = this.downloadMap.get(details.url);
			const download = queue?.find((entry) => !entry.item && entry.sessionId);
			if (download?.sessionId) {
				details.requestHeaders['Authorization'] = `Bearer ${download.sessionId}`;
			}
			callback({ requestHeaders: details.requestHeaders });
		});

		session.defaultSession.on('will-download', (_event, item) => {
			const chain = item.getURLChain();
			const matchedUrl = chain.find((candidate) => (this.downloadMap.get(candidate)?.length || 0) > 0) || item.getURL();
			const queue = this.downloadMap.get(matchedUrl);
			const map = queue?.find((entry) => !entry.item);
			if (!map) return;
			if (map.cleanupTimer) {
				clearTimeout(map.cleanupTimer);
				map.cleanupTimer = undefined;
			}
			map.item = item;
			map.sessionId = undefined;
			const finalFileBaseName = sanitizeDownloadFilename(map.finalFileBaseName || item.getFilename() || 'download');

			if (map.dir) {
				const resolvedDir = path.resolve(map.dir);
				const resolvedTarget = path.resolve(resolvedDir, finalFileBaseName);
				const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`;
				if (resolvedTarget.toLowerCase().startsWith(dirPrefix.toLowerCase())) {
					item.setSavePath(resolvedTarget);
				} else {
					item.cancel();
					this.removeDownloadEntry(matchedUrl, map);
					return;
				}
			} else {
				item.setSaveDialogOptions({ defaultPath: finalFileBaseName });
			}
			this.sendToMainWindow('downloadStatusChange', { url: matchedUrl, status: 'started' });
			item.on('updated', (_ev, state) => {
				if (state === 'progressing' && !item.isPaused()) {
					this.sendToMainWindow('downloadProgress', { url: matchedUrl, loaded: item.getReceivedBytes(), total: item.getTotalBytes() });
				}
				const savePath = item.getSavePath();
				if (savePath && (state !== map.lastState || savePath !== map.lastSavePath)) {
					map.lastState = state;
					map.lastSavePath = savePath;
					this.sendToMainWindow('downloadStatusChange', { url: matchedUrl, status: state, finalFilePath: savePath });
				}
			});
			item.once('done', async (_ev, state) => {
				const finalPath = item.getSavePath();
				this.sendToMainWindow('downloadStatusChange', { url: matchedUrl, status: state, finalFilePath: finalPath });
				if (state === 'completed' && finalPath && map.fileTime) {
					const { accessTime, createTime, modifyTime } = map.fileTime;
					await utimes(finalPath, {
						atime: accessTime || undefined,
						btime: createTime || undefined,
						mtime: modifyTime || undefined,
					}).catch((err) => {
						console.warn(`Failed to apply file timestamps to ${finalPath}:`, err);
					});
				}
				this.removeDownloadEntry(matchedUrl, map);
			});
		});

		// 最小化按钮
		ipcMain.on('minimize', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.getActiveWindow()?.minimize();
		});

		// 窗口模式按钮
		ipcMain.on('windowmode', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			const win = this.getActiveWindow();
			if (!win) return;
			if (win.isMaximized()) {
				win.unmaximize();
			} else {
				win.maximize();
			}
		});

		// 窗口主动发送的确认关闭通知
		ipcMain.on('exitConfirm', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.blockWindowClose = false;
		});

		// 窗口主动发送的关闭通知
		ipcMain.on('close', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.getActiveWindow()?.close();
		});

		// 打开 url
		ipcMain.on('jumpToUrl', (event, url: string) => {
			if (!this.isTrustedIpcEvent(event)) return;
			if (isHttpUrl(url)) {
				void shell.openExternal(new URL(url).toString()).catch(() => {});
			}
		});

		// 打开文件（拦截 UNC / file:// UNC / 设备路径与可执行脚本文件）
		ipcMain.on('openFile', async (event, url: string) => {
			if (!this.isTrustedIpcEvent(event)) return;
			const resolved = resolveSafeLocalFilePath(url);
			if (!resolved) {
				return;
			}
			try {
				const stat = await fs.stat(resolved);
				if (stat.isDirectory()) {
					await shell.openPath(resolved);
					return;
				}
				const ext = path.extname(resolved).toLowerCase();
				if (DANGEROUS_OPEN_EXTENSIONS.has(ext)) {
					shell.showItemInFolder(resolved);
					return;
				}
				await shell.openPath(resolved);
			} catch {
				// Ignore missing/inaccessible paths
			}
		});

		// 将包含多行路径的字符串归类为本地文件、本地目录、远程文件的数量统计，及每行的类型
		ipcMain.handle('getPathsCategorized', async (event, value: string) => {
			if (!this.isTrustedIpcEvent(event) || typeof value !== 'string') {
				return { localFilesCount: 0, localDirsCount: 0, remotesCount: 0, unknownsCount: 0, lineResults: [] };
			}
			const paths = value.split('\n').map(cleanPathInput).filter((line) => line !== '');
			// const [localFiles, localDirs, remotes, unknowns] = [[], [], [], []] as string[][];
			let [localFilesCount, localDirsCount, remotesCount, unknownsCount] = [0, 0, 0, 0];
			const lineResults: ('lf' | 'ld' | 'r' | 'u')[] = [];
			for (const inputPath of paths) {
				const localPathCandidates = [inputPath];
				if (inputPath.toLowerCase().startsWith('file:')) {
					try {
						localPathCandidates.push(fileURLToPath(inputPath));
					} catch {}
				}
				let localPathHandled = false;
				for (const localPath of [...new Set(localPathCandidates)]) {
					try {
						const stats = await fs.lstat(localPath);
						if (stats.isDirectory()) {
							// localDirs.push(localPath);
							localDirsCount++;
							lineResults.push('ld');
						} else {
							// localFiles.push(localPath);
							localFilesCount++;
							lineResults.push('lf');
						}
						localPathHandled = true;
						break;
					} catch (e) {
						// Not a directly readable local path; continue below as a remote URL candidate.
					}
				}
				if (localPathHandled) {
					continue;
				}
				if (isLikelyLocalFilesystemPath(inputPath) && getFileExtension(inputPath)) {
					localFilesCount++;
					lineResults.push('lf');
					continue;
				}
				const result = parsePath(inputPath);
				if (result.parse_failed) {
					// unknowns.push(inputPath);
					unknownsCount++;
					lineResults.push('u');
				} else if (result.host) {
					// remotes.push(inputPath);
					remotesCount++;
					lineResults.push('r');
				} else {
					// unknowns.push(inputPath);
					unknownsCount++;
					lineResults.push('u');
				}
			}
			return { localFilesCount, localDirsCount, remotesCount, unknownsCount, lineResults };
		});

		/**
		 * 列出文件夹内的所有内容
		 * @params path 指定文件夹
		 * @params mode 'getFiles' | 'getDirectories'
		 * @params recursive 是否递归查找子文件夹
		 * @params fullPath 是否返回完整的绝对路径
		 */
		ipcMain.handle('listItemsInDirectory', async (event, options) => {
			if (!this.isTrustedIpcEvent(event) || !options?.path) {
				return [];
			}
			const visited = new Set<string>();
			let collectedCount = 0;
			async function dfs(basePath: string, recursive = false, fullPath = false, depth = 0): Promise<string[]> {
				if (depth > MAX_LIST_DEPTH || collectedCount >= MAX_LIST_ENTRIES) {
					return [];
				}
				let canonical = '';
				try {
					canonical = (await fs.realpath(basePath)).toLowerCase();
				} catch {
					return [];
				}
				if (visited.has(canonical)) {
					return [];
				}
				visited.add(canonical);

				const resultArr: Array<string> = [];
				const directoriesArr: Array<string> = [];
				const filesArr: Array<string> = [];
				let fnd: string[] = [];
				try {
					fnd = await fs.readdir(basePath);
				} catch {
					return resultArr;
				}
				for (const fileName of fnd) {
					if (collectedCount >= MAX_LIST_ENTRIES) {
						break;
					}
					if (options.mode === 'getFiles' && collectedCount + filesArr.length >= MAX_LIST_ENTRIES && !recursive) {
						break;
					}
					if (options.mode === 'getDirectories' && collectedCount + directoriesArr.length >= MAX_LIST_ENTRIES && !recursive) {
						break;
					}
					const filePath = path.join(basePath, fileName);
					try {
						const lstat = await fs.lstat(filePath);
						if (lstat.isSymbolicLink()) {
							continue;
						}
						if (lstat.isFile()) {
							filesArr.push(fullPath ? filePath : fileName);
						} else if (lstat.isDirectory()) {
							directoriesArr.push(fullPath ? filePath : fileName);
						}
					} catch {
						// Ignore broken symlinks or inaccessible entries.
					}
				}
				if (options.mode === 'getFiles') {
					const remaining = MAX_LIST_ENTRIES - collectedCount;
					const slice = filesArr.slice(0, remaining);
					resultArr.push(...slice);
					collectedCount += slice.length;
				}
				if (options.mode === 'getDirectories') {
					const remaining = MAX_LIST_ENTRIES - collectedCount;
					const slice = directoriesArr.slice(0, remaining);
					resultArr.push(...slice);
					collectedCount += slice.length;
				}
				if (recursive && collectedCount < MAX_LIST_ENTRIES) {
					for (const directory of directoriesArr) {
						if (collectedCount >= MAX_LIST_ENTRIES) break;
						const childPath = fullPath ? directory : path.join(basePath, directory);
						const sub = await dfs(childPath, recursive, fullPath, depth + 1);
						resultArr.push(...sub);
					}
				}
				return resultArr;
			}

			try {
				const cleanedDir = cleanPathInput(String(options.path));
				if (!cleanedDir) return [];
				const stats = await fs.stat(cleanedDir);
				if (!stats.isDirectory()) {
					return [];
				}
				return await dfs(cleanedDir, options.recursive, options.fullPath, 0);
			} catch {
				return [];
			}
		});

		// 获取本地文件属性（返回可安全跨 Electron IPC 序列化的纯对象，避免 fs.Stats Date getter 丢失）
		ipcMain.handle('getLocalFileStats', async (event, url: string) => {
			if (!this.isTrustedIpcEvent(event) || typeof url !== 'string') return undefined;
			const resolved = resolveSafeLocalFilePath(cleanPathInput(url));
			if (!resolved) return undefined;
			try {
				const stats = await fs.stat(resolved);
				if (!stats.isFile()) {
					return undefined;
				}
				return {
					size: stats.size,
					atimeMs: stats.atimeMs,
					birthtimeMs: stats.birthtimeMs,
					mtimeMs: stats.mtimeMs,
				};
			} catch {
				return undefined;
			}
		});

		// 获取本地文件块
		ipcMain.handle('getLocalFileChunk', async (event, url: string, start: number, length: number) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			const resolved = resolveSafeLocalFilePath(url);
			if (!resolved) return undefined;
			if (!Number.isInteger(start) || start < 0 || !Number.isInteger(length) || length <= 0 || length > MAX_LOCAL_CHUNK_BYTES) {
				return undefined;
			}
			let fd: Awaited<ReturnType<typeof fs.open>> | undefined;
			try {
				fd = await fs.open(resolved, 'r');
				const fdStat = await fd.stat();
				if (!fdStat.isFile()) {
					return undefined;
				}
				const buffer = new Uint8Array(length);
				const { bytesRead } = await fd.read(buffer, 0, length, start);
				return bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
			} catch {
				return undefined;
			} finally {
				await fd?.close().catch(() => {});
			}
		});

		// 闪烁任务栏图标
		ipcMain.on('flashFrame', (event, value) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.getActiveWindow()?.flashFrame(Boolean(value));
		});

		// 设置任务栏 / dock 进度状态
		ipcMain.on('setProgressBar', (event, progress: number, options: Electron.ProgressBarOptions | undefined) => {
			if (!this.isTrustedIpcEvent(event)) return;
			const win = this.getActiveWindow();
			if (!win) {
				return;
			}
			const mode = options?.mode || 'normal';
			if (mode === 'none' || (Number.isFinite(progress) && progress < 0)) {
				win.setProgressBar(-1, { mode: 'none' });
				win.setTitle(APP_NAME);
				return;
			}
			const safeProgress = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0;
			win.setProgressBar(safeProgress * 0.99 + 0.01, options);
			win.setTitle(`${APP_NAME}${['normal', 'paused'].includes(mode) ? ` - ${(safeProgress * 100).toFixed(0)}%` : ''}`);
		});

		// 打开开发者工具
		ipcMain.on('openDevTools', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.getActiveWindow()?.webContents.openDevTools();
		});

		ipcMain.on('downloadFile', (event, params: { url: string; sessionId: string; finalFileBaseName?: string; fileTime?: any }) => {
			if (!this.isTrustedIpcEvent(event) || !params?.url || !isHttpUrl(params.url)) return;
			const win = this.getActiveWindow();
			if (!win) return;
			const { finalFileBaseName, fileTime } = params;
			this.registerDownloadEntry(params.url, { finalFileBaseName, fileTime, sessionId: params.sessionId });
			win.webContents.downloadURL(params.url);
		});

		ipcMain.on('downloadFiles', async (event, params: { sessionId: string; files: { url: string; finalFileBaseName?: string; fileTime?: any }[] }) => {
			if (!this.isTrustedIpcEvent(event) || !Array.isArray(params?.files) || params.files.length === 0) return;
			const win = this.getActiveWindow();
			if (!win) return;
			const result = await dialog.showOpenDialog(win, {
				title: `指定 ${params.files.length} 个下载文件的保存文件夹`,
				properties: ['openDirectory', 'createDirectory']
			});
			if (!result.canceled && result.filePaths[0]) {
				const activeWin = this.getActiveWindow();
				if (!activeWin) return;
				const usedBatchNames = new Set<string>();
				for (const file of params.files) {
					if (!file?.url || !isHttpUrl(file.url)) continue;
					const base = sanitizeDownloadFilename(file.finalFileBaseName || 'download');
					let uniqueName = base;
					if (usedBatchNames.has(uniqueName.toLowerCase())) {
						const parsed = path.parse(base);
						let idx = 2;
						do {
							uniqueName = `${parsed.name} (${idx})${parsed.ext}`;
							idx++;
						} while (usedBatchNames.has(uniqueName.toLowerCase()));
					}
					usedBatchNames.add(uniqueName.toLowerCase());
					this.registerDownloadEntry(file.url, {
						finalFileBaseName: uniqueName,
						fileTime: file.fileTime,
						dir: result.filePaths[0],
						sessionId: params.sessionId,
					});
					activeWin.webContents.downloadURL(file.url);
				}
			}
		});

		// 启动本地 KomorebiService
		ipcMain.handle('startService', (event) => {
			if (!this.isTrustedIpcEvent(event)) {
				throw new Error('Untrusted IPC sender');
			}
			return this.createService();
		});

		ipcMain.handle('getLocalServiceToken', (event) => {
			if (!this.isTrustedIpcEvent(event)) {
				return '';
			}
			return this.localServiceToken;
		});

		// osBridge 系列
		ipcMain.on('triggerSystemMenu', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			osBridge.triggerSystemMenu();
		});
		ipcMain.on('triggerSnapLayout', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			osBridge.triggerSnapLayout();
		});
		ipcMain.on('appReady', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			this.blockWindowClose = true;
			osBridge.sendLoadStatus('app');
		});
		ipcMain.on('rendererReady', (event) => {
			if (!this.isTrustedIpcEvent(event)) return;
			osBridge.sendLoadStatus('renderer');
		});

		// 应用菜单更新
		ipcMain.on('setApplicationMenu', (event, menuStr: string) => {
			if (!this.isTrustedIpcEvent(event)) return;
			const win = this.getActiveWindow();
			if (!win) return;
			const menuTemplate = convertFFBoxMenuToElectronMenuTemplate(menuStr, win.webContents);
			if (!menuTemplate.length) return;
			if (process.platform === 'darwin') {
				menuTemplate.splice(1, 0, {
					label: i11n.frontend.applicationMenu.编辑,
					submenu: [
						{ role: 'undo', label: i11n.frontend.applicationMenu.撤销 },
						{ role: 'redo', label: i11n.frontend.applicationMenu.重做 },
						{ type: 'separator' },
						{ role: 'cut', label: i11n.frontend.applicationMenu.剪切 },
						{ role: 'copy', label: i11n.frontend.applicationMenu.复制 },
						{ role: 'paste', label: i11n.frontend.applicationMenu.粘贴 },
						{ role: 'delete', label: i11n.frontend.applicationMenu.删除 },
						{ role: 'selectall', label: i11n.frontend.applicationMenu.全选 },
					] as any
				});
			}
			const menu = Menu.buildFromTemplate(menuTemplate as any);
			Menu.setApplicationMenu(menu);
		});

		// 打开“打开文件”对话框
		ipcMain.handle('showOpenDialog', async (event, options?: Electron.OpenDialogOptions) => {
			if (!this.isTrustedIpcEvent(event)) return [];
			const win = this.getActiveWindow();
			if (!win) return [];
			const result = await dialog.showOpenDialog(win, options || {});
			return result.canceled ? [] : result.filePaths;
		});

		// 读取 LICENSE 文件
		ipcMain.handle('readLicense', async (event) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			const candidates = getOs() === 'Windows'
				? [
					path.join(path.dirname(process.execPath), 'LICENSE'),
					process.resourcesPath ? path.join(process.resourcesPath, '..', 'LICENSE') : '',
					path.join(process.cwd(), 'LICENSE'),
					path.join(app.getAppPath(), 'LICENSE'),
				]
				: getOs() === 'MacOS'
					? [
						process.resourcesPath ? path.join(process.resourcesPath, '../LICENSE') : '',
						path.join(app.getAppPath(), 'LICENSE'),
					]
					: [
						'./LICENSE',
						path.join(process.cwd(), 'LICENSE'),
						path.join(path.dirname(process.execPath), 'LICENSE'),
						path.join(app.getAppPath(), 'LICENSE'),
					];
			const licensePath = await this.firstReadable(candidates);
			if (!licensePath) return undefined;
			try {
				return await fs.readFile(licensePath, { encoding: 'utf-8' });
			} catch {
				return undefined;
			}
		});

		// 获取机器码
		ipcMain.handle('getMachineId', async (event) => {
			if (!this.isTrustedIpcEvent(event)) return '';
			return getMachineId();
		});

		// GitHub Releases 自动更新
		ipcMain.handle('updaterGetState', (event) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			return this.updater.getState();
		});
		ipcMain.handle('updaterCheck', async (event, mirrorPrefix?: string) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			return this.updater.checkForUpdates(typeof mirrorPrefix === 'string' ? mirrorPrefix : undefined);
		});
		ipcMain.handle('updaterDownload', async (event, mirrorPrefix?: string) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			return this.updater.downloadUpdate(typeof mirrorPrefix === 'string' ? mirrorPrefix : undefined);
		});
		ipcMain.handle('updaterCancel', (event) => {
			if (!this.isTrustedIpcEvent(event)) return undefined;
			return this.updater.cancelDownload();
		});
		ipcMain.handle('updaterInstall', async (event) => {
			if (!this.isTrustedIpcEvent(event)) return { ok: false, error: 'Untrusted caller' };
			return this.updater.installUpdate({
				onBeforeInstallerLaunch: async () => {
					this.isQuitting = true;
					this.blockWindowClose = false;
					await this.shutdownService();
				},
				onLaunchInstaller: async (filePath) => shell.openPath(filePath),
				onInstallerLaunchFailed: async () => {
					this.isQuitting = false;
					this.blockWindowClose = true;
					await this.createService().catch(() => {});
				},
				onRevealPortableFile: (filePath) => {
					shell.showItemInFolder(filePath);
				},
				onRequestAppExit: () => {
					setTimeout(() => {
						app.exit(0);
					}, 200);
				},
			});
		});

		// 半透明窗体
		ipcMain.on('setBlurBehindWindow', (event, on: boolean) => {
			if (!this.isTrustedIpcEvent(event)) return;
			const win = this.getActiveWindow();
			if (!win) return;
			switch (getOs()) {
				case 'MacOS':
					win.setVibrancy(on ? 'window' : null);
					break;
				case 'Windows':
					mica.setBlur(win, on);
					break;
			}
		});

		// 在资源管理器中高亮定位本地文件（禁止 UNC 网络路径与设备路径）
		ipcMain.on('revealInFolder', async (event, rawPath: string) => {
			if (!this.isTrustedIpcEvent(event) || typeof rawPath !== 'string') return;
			const target = resolveSafeLocalFilePath(rawPath);
			if (!target) return;
			try {
				await fs.stat(target);
				shell.showItemInFolder(target);
			} catch {
				const parentDir = path.dirname(target);
				const stat = await fs.stat(parentDir).catch(() => null);
				if (stat?.isDirectory()) {
					await shell.openPath(parentDir);
				}
			}
		});

		// 原生桌面系统通知（点击激活主窗口）
		ipcMain.on('showSystemNotification', (event, payload: { title?: string; body?: string }) => {
			if (!this.isTrustedIpcEvent(event) || !payload || !Notification.isSupported()) return;
			const title = String(payload.title || APP_NAME).slice(0, 120);
			const body = String(payload.body || '').slice(0, 400);
			const n = new Notification({ title, body });
			n.on('click', () => {
				const win = this.getActiveWindow();
				if (win) {
					if (win.isMinimized()) win.restore();
					win.show();
					win.focus();
				}
			});
			n.show();
		});

		// 队列完成后电源动作（仅允许 sleep / shutdown，使用 System32 绝对路径且先安全清理服务）
		ipcMain.handle('performPowerAction', async (event, action: 'sleep' | 'shutdown') => {
			if (!this.isTrustedIpcEvent(event) || (action !== 'sleep' && action !== 'shutdown')) {
				return { ok: false, error: 'Unsupported power action' };
			}
			if (process.platform !== 'win32') {
				return { ok: false, error: 'Power actions are only supported on Windows' };
			}
			const systemRoot = process.env.SystemRoot || 'C:\\Windows';
			if (action === 'shutdown') {
				this.isQuitting = true;
				this.blockWindowClose = false;
				await this.shutdownService();
				const shutdownExe = path.join(systemRoot, 'System32', 'shutdown.exe');
				execFile(shutdownExe, ['/s', '/t', '5'], { windowsHide: true }, () => {});
				setTimeout(() => app.exit(0), 200);
				return { ok: true };
			}
			const powershellExe = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
			execFile(
				powershellExe,
				[
					'-NoProfile',
					'-NonInteractive',
					'-WindowStyle', 'Hidden',
					'-Command',
					'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)',
				],
				{ windowsHide: true },
				() => {},
			);
			return { ok: true };
		});

		// 限制白名单键位的本地配置读写
		ipcMain.handle('localConfig', async (event, type: 'get' | 'set' | 'delete', key: string, value?: any) => {
			if (!this.isTrustedIpcEvent(event) || typeof key !== 'string' || !ALLOWED_LOCAL_CONFIG_KEYS.has(key)) {
				return undefined;
			}
			if (type === 'get') {
				return localConfig.get(key);
			}
			if (type === 'set') {
				if (key === 'service' && value && typeof value === 'object') {
					const sanitized = { ...value };
					if (typeof sanitized.customFFmpegPath === 'string') {
						const cleaned = cleanPathInput(sanitized.customFFmpegPath);
						if (!cleaned) {
							sanitized.customFFmpegPath = '';
						} else {
							const resolved = resolveSafeLocalFilePath(cleaned);
							if (!resolved) {
								throw new Error('Custom FFmpeg path cannot be a network UNC or device path.');
							}
							const stat = await fs.stat(resolved).catch(() => null);
							if (!stat?.isFile()) {
								throw new Error('Custom FFmpeg path must point to an existing file.');
							}
							sanitized.customFFmpegPath = resolved;
						}
					}
					return localConfig.set(key, sanitized);
				}
				return localConfig.set(key, value);
			}
			if (type === 'delete') {
				return localConfig.delete(key);
			}
			return undefined;
		});
	}
}

new ElectronApp();
