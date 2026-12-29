import EventEmitter from 'events';
import CryptoJS from 'crypto-js';
import { TypedEventEmitter } from '@common/utils';
import { FFBoxServiceEvent, FFBoxServiceEventApi, FFBoxServiceInterface, InputInfo, NcmTaskParams, Notification, OutputParams, Task } from '@common/types';
import nodeBridge from './nodeBridge';

const isLoopbackIp = (ip?: string) => {
	const normalized = String(ip || '').trim().toLowerCase();
	return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1' || normalized === '[::1]';
};

export interface ServeiceBridgeEvent {
	connected: () => void;
	disconnected: () => void;
	error: (reason: string) => void;
	message: (event: MessageEvent<any>) => void;
};

export enum ServiceBridgeStatus {
	Idle = 'Idle',
	Connecting = 'Connecting',
	Connected = 'Connected',
	Disconnected = 'Disconnected',
	Reconnecting = 'Reconnecting',
};

export class ServiceBridge extends (EventEmitter as new () => TypedEventEmitter<FFBoxServiceEvent & ServeiceBridgeEvent>) implements FFBoxServiceInterface {
	private ws: WebSocket | null = null;
	private readonly requestTimeoutMs = 8000;
	private readonly connectTimeoutMs = 2500;
	public ip: string;
	public port: number;
	public username: string;
	public password: string;
	private localToken = '';
	public status = ServiceBridgeStatus.Idle;
	public sessionId?: string;
	public functionLevel: number = NaN;

	constructor(ip?: string, port?: number) {
		super();
		setTimeout(() => {
			if (ip && port) {
				this.connect(ip, port);
			}
		}, 0);
	}

	// #region HTTP 请求封装

	/**
	 * 发送 HTTP 请求
	 */
	private async fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = this.requestTimeoutMs): Promise<Response> {
		const controller = new AbortController();
		const timer = window.setTimeout(() => controller.abort(), timeoutMs);
		try {
			return await fetch(url, {
				...options,
				signal: controller.signal,
			});
		} finally {
			window.clearTimeout(timer);
		}
	}

	private async httpRequest<T>(method: string, path: string, body?: any, timeoutMs?: number): Promise<T> {
		const headers: Record<string, string> = { 'Content-Type': 'application/json' };
		if (this.sessionId) {
			headers['Authorization'] = `Bearer ${this.sessionId}`;
		}
		if (this.localToken && isLoopbackIp(this.ip)) {
			headers['X-Komorebi-Token'] = this.localToken;
		}
		const response = await this.fetchWithTimeout(`http://${this.ip}:${this.port}${path}`, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
		}, timeoutMs ?? this.requestTimeoutMs);
		const text = await response.text();
		if (!response.ok) {
			let errorMessage = `HTTP ${response.status}`;
			try {
				const parsed = JSON.parse(text);
				if (parsed?.error) {
					errorMessage = String(parsed.error);
				}
			} catch {
				if (text) {
					errorMessage = text;
				}
			}
			throw new Error(errorMessage);
		}
		try {
			return JSON.parse(text);
		} catch {
			return text as T;
		}
	}

	// #endregion

	// #region 连接/断开/WebSocket 监听

	public async connect(ip?: string, port?: number, username?: string, password?: string) {
		if (ip && port) {
			this.ip = ip;
			this.port = port;
		}
		if (username !== undefined) {
			this.username = username;
		}
		if (password !== undefined) {
			this.password = password;
		}
		if (this.status === ServiceBridgeStatus.Idle) {
			this.status = ServiceBridgeStatus.Connecting;
		} else if (this.status === ServiceBridgeStatus.Disconnected) {
			this.status = ServiceBridgeStatus.Reconnecting;
		} else {
			return;
		}

		const loginUsername = this.username || '';
		const loginPassword = this.password || '';
		if (isLoopbackIp(this.ip)) {
			try {
				this.localToken = await nodeBridge.getLocalServiceToken();
			} catch {
				this.localToken = '';
			}
		} else {
			this.localToken = '';
		}

		const finalResult = await new Promise<boolean>(async (connectResult) => {
			let settled = false;
			let wsTimer: number | undefined;
			const finish = (result: boolean, reason?: string) => {
				if (settled) {
					return;
				}
				settled = true;
				if (wsTimer !== undefined) {
					window.clearTimeout(wsTimer);
				}
				if (!result && reason) {
					this.emit('error', reason);
				}
				connectResult(result);
			};

			// 4.4 版本后的服务器具有登录系统。不支持以前版本的服务器
			// 5.3 版本大量改用 HTTP request，并且版本接口新增 /api/v1 前缀

			// 1. 检查服务器版本
			console.log(`serviceBridge: 正在检查服务器版本 http://${this.ip}:${this.port}/api/v1/system/version 或 /version`);
			const requestOK1 = await new Promise<boolean>((resolve) => {
				// 并行发送两个请求，取其中一个成功结果
				const newVersionRequest = this.fetchWithTimeout(`http://${this.ip}:${this.port}/api/v1/system/version`, { method: 'get' }, this.connectTimeoutMs)
					.then((response) => response.ok)
					.catch(() => false);
				const oldVersionRequest = this.fetchWithTimeout(`http://${this.ip}:${this.port}/version`, { method: 'get' }, this.connectTimeoutMs)
					.then((response) => response.ok)
					.catch(() => false);
				
				Promise.all([newVersionRequest, oldVersionRequest]).then(([newResult, oldResult]) => {
					resolve(newResult || oldResult);
				});
			});
			if (!requestOK1) {
				finish(false, '连接失败：获取服务器版本失败（可能是本地服务未启动、端口被占用，或前后端版本不匹配）');
				return;
			}

			// 2. HTTP 登录获取 sessionId
			console.log(`serviceBridge: 正在登录 http://${this.ip}:${this.port}/api/v1/auth/login`);
			const loginHeaders = new Headers({
				'Content-Type': 'application/json',
			});
			if (this.localToken && isLoopbackIp(this.ip)) {
				loginHeaders.set('X-Komorebi-Token', this.localToken);
			}
			const [loginSuccess, loginResult] = await new Promise<[boolean, any]>((resolve) => {
				this.fetchWithTimeout(`http://${this.ip}:${this.port}/api/v1/auth/login`, {
					method: 'post',
					body: JSON.stringify({
						username: loginUsername,
						passkey: loginPassword ? CryptoJS.SHA256(loginPassword).toString() : '',
						...(this.localToken && isLoopbackIp(this.ip) ? { localToken: this.localToken } : {}),
					}),
					headers: loginHeaders,
				}).then((response) => {
					response.json().then((result) => {
						resolve([Boolean(result?.isSuccess), result]);
					}).catch(() => {
						resolve([false, null]);
					});
				}).catch(() => {
					resolve([false, null]);
				});
			});

			if (!loginSuccess) {
				if (loginResult?.isUserExist === false) {
					finish(false, '登录失败：用户名错误');
				} else {
					finish(false, '登录失败：密码错误');
				}
				return;
			}

			this.sessionId = loginResult.sessionId;
			this.functionLevel = loginResult.functionLevel;
			console.log(`serviceBridge: 登录成功，functionLevel: ${this.functionLevel}`);

			// 3. 建立 WebSocket 连接（携带 sessionId）
			console.log(`serviceBridge: 正在连接 WebSocket ws://${this.ip}:${this.port}/`);
			const ws = new WebSocket(`ws://${this.ip}:${this.port}/?sessionId=${encodeURIComponent(this.sessionId)}`);
			this.ws = ws;
			const 这 = this;
			wsTimer = window.setTimeout(() => {
				ws.onopen = null;
				ws.onclose = null;
				ws.onerror = null;
				ws.onmessage = null;
				try {
					ws.close();
				} catch {}
				if (这.ws === ws) {
					这.ws = null;
				}
				这.sessionId = undefined;
				这.functionLevel = NaN;
				finish(false, 'WebSocket 连接超时');
			}, this.connectTimeoutMs);

			ws.onopen = async function (event) {
				if (这.ws !== ws) return;
				console.log(`serviceBridge: WebSocket 连接成功`, event);
				这.status = ServiceBridgeStatus.Connected;
				这.emit('connected');
				finish(true);
			};

			ws.onclose = function (event) {
				if (这.ws !== ws) return;
				const wasConnected = 这.status === ServiceBridgeStatus.Connected;
				这.ws = null;
				if (wasConnected) {
					// 掉线
					这.status = ServiceBridgeStatus.Disconnected;
				} else {
					// 未连接成功，由 onerror 处理过或握手被远端关闭
					if (!settled) {
						finish(false, 'WebSocket 连接已关闭');
					}
				}
				这.sessionId = undefined;
				这.functionLevel = NaN;
				if (wasConnected) {
					这.emit('disconnected');
				}
			};

			ws.onerror = function (event) {
				if (这.ws !== ws) return;
				finish(false, 'WebSocket 连接失败');
			};

			ws.onmessage = function (event) {
				if (这.ws !== ws) return;
				这.handleWsEvents(event);
			};
		});

		if (!finalResult) {
			if (this.status === ServiceBridgeStatus.Connecting || this.status === ServiceBridgeStatus.Reconnecting) {
				this.status = ServiceBridgeStatus.Disconnected;
			}
		}
	}

	public disconnect() {
		console.log(`serviceBridge: 正在断开服务器 ws://${this.ip}:${this.port}/`);
		if (this.ws) {
			this.ws.onopen = null;
			this.ws.onclose = null;
			this.ws.onerror = null;
			this.ws.onmessage = null;
			try {
				this.ws.close();
			} catch {}
		}
		this.ws = null;
		this.sessionId = undefined;
		this.functionLevel = NaN;
		this.status = ServiceBridgeStatus.Idle;
	}

	/**
	 * 接受 service 事件入口（来自 ws.onmessage）
	 */
	private handleWsEvents(event: MessageEvent<any>) {
		try {
			const data: FFBoxServiceEventApi = JSON.parse(event.data);
			if (data.event === 'connected') {
				console.log(`serviceBridge: 收到 connected 事件`, data.payload);
			} else {
				this.emit(data.event, data.payload as any);
			}
		} catch (error) {
			console.warn('serviceBridge: 忽略无法解析的 WebSocket 消息', error);
		}
	}

	// #endregion

	// #region 流式请求

	/**
	 * 发送流式 HTTP 请求（用于视频预览等场景）
	 * 返回原始 Response 对象，可通过 response.body.getReader() 控制读取节奏
	 */
	public fetchStream(path: string): Promise<Response> {
		const headers: HeadersInit = {};
		if (this.sessionId) {
			headers['Authorization'] = `Bearer ${this.sessionId}`;
		}
		return fetch(`http://${this.ip}:${this.port}${path}`, { headers });
	}

	// #endregion

	// #region 任务管理

	public taskAdd(taskName: string, outputParams?: OutputParams): Promise<number> {
		return this.httpRequest<number>('POST', '/api/v1/tasks', { taskName, outputParams });
	}

	public taskAddNcm(params: NcmTaskParams): Promise<number> {
		return this.httpRequest<number>('POST', '/api/v1/tasks/ncm', params);
	}

	public setNcmParameters(ids: number[], params: NcmTaskParams): Promise<void> {
		return this.httpRequest<void>('PUT', '/api/v1/tasks/ncm/parameters', { ids, params });
	}

	public taskDelete(id: number): Promise<void> {
		return this.httpRequest<void>('DELETE', `/api/v1/tasks/${id}`);
	}

	public taskStart(id: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/start`);
	}

	public taskReady(id: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/ready`);
	}

	public taskPause(id: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/pause`);
	}

	public taskResume(id: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/resume`);
	}

	public taskReset(id: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/reset`);
	}

	public mergeUploaded(id: number, hashs: string[], fileBaseName: string, inputName?: string, fileTime?: { accessTime: number, createTime: number, modifyTime: number }): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/merge-upload`, { hashs, fileBaseName, inputName, fileTime }, 120_000);
	}

	public setUploadStatus(id: number, isUploading: boolean): Promise<void> {
		return this.httpRequest<void>('PUT', `/api/v1/tasks/${id}/upload-status`, { isUploading });
	}

	public async setParameters(
		ids: number[],
		params: OutputParams[],
	): Promise<{ appliedIds: number[]; skipped: Array<{ taskId: number; reason: 'missing' | 'ncm' | 'active' }> }> {
		const res = await this.httpRequest<any>('PUT', `/api/v1/tasks/parameters`, { ids, params });
		if (Array.isArray(res?.appliedIds)) {
			return {
				appliedIds: res.appliedIds,
				skipped: Array.isArray(res.skipped) ? res.skipped : [],
			};
		}
		return { appliedIds: [...ids], skipped: [] };
	}

	public trailLimit_stopTranscoding(id: number, reason: 'media' | 'working', byFrontend?: boolean): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/stop`, { reason });
	}

	public getMediaFrameInfo(id: number, fileIndex: number, videoStreamIndex: number): Promise<void> {
		return this.httpRequest<void>('POST', `/api/v1/tasks/${id}/frame-info`, { fileIndex, videoStreamIndex }, 130_000);
	}

	public refreshTaskMetadata(id: number): Promise<InputInfo[]> {
		return this.httpRequest<InputInfo[]>('POST', `/api/v1/tasks/${id}/metadata`);
	}

	// #endregion

	// #region 队列管理

	public queueStart(): Promise<void> {
		return this.httpRequest<void>('POST', '/api/v1/queue/start');
	}

	public queuePause(): Promise<void> {
		return this.httpRequest<void>('POST', '/api/v1/queue/pause');
	}

	// #endregion

	// #region 通知管理

	public deleteNotification(notificationId: number): Promise<void> {
		return this.httpRequest<void>('DELETE', `/api/v1/system/notifications/${notificationId}`);
	}

	// #endregion

	// #region 信息获取

	public getProperties(): Promise<any> {
		return this.httpRequest<any>('GET', '/api/v1/system/properties');
	}

	public getWorkingStatus(): Promise<string> {
		return this.httpRequest<string>('GET', '/api/v1/system/working-status');
	}

	public getTaskList(): Promise<number[]> {
		return this.httpRequest<number[]>('GET', '/api/v1/tasks');
	}

	public getTask(taskId: number): Promise<Task> {
		return this.httpRequest<Task>('GET', `/api/v1/tasks/${taskId}`);
	}

	public getNotifications(): Promise<Notification[]> {
		return this.httpRequest<Notification[]>('GET', '/api/v1/system/notifications');
	}

	public getAVOptions(): Promise<any> {
		return this.httpRequest<any>('GET', '/api/v1/system/codecs');
	}

	// #endregion

	// #region 激活与缓存

	public activate(activationCode: string): Promise<string | false> {
		return this.httpRequest<string | false>('POST', '/api/v1/activation', { userInput: activationCode });
	}

	public getCacheInfo(needDelete: boolean): Promise<{ uploadCount: number, uploadSize: number, downloadCount: number, downloadSize: number }> {
		return this.httpRequest<{ uploadCount: number, uploadSize: number, downloadCount: number, downloadSize: number }>(
			needDelete ? 'DELETE' : 'GET',
			'/api/v1/cache'
		);
	}

	// #endregion

	// #region 初始化方法（后端内部调用，前端无需调用）

	public initSettings(): Promise<void> {
		return this.httpRequest<void>('POST', '/api/v1/system/settings/reload');
	}

	public reprobeHardwareEncoders(): Promise<{ success: boolean; availableHardwareEncoders: string[] }> {
		return this.httpRequest<{ success: boolean; availableHardwareEncoders: string[] }>('POST', '/api/v1/system/hardware-reprobe', undefined, 30_000);
	}

	public detectCropBars(payload: {
		taskId?: number;
		filePath?: string;
		durationSec?: number;
		sourceWidth?: number;
		sourceHeight?: number;
	}): Promise<{
		detected: boolean;
		cropRect?: { width: number; height: number; x: number; y: number };
		sourceWidth?: number;
		sourceHeight?: number;
		savedPercent?: number;
		samplesChecked: number;
	}> {
		return this.httpRequest('POST', '/api/v1/media/cropdetect', payload, 45_000);
	}

	public convertSubtitleToUtf8(subtitlePath: string): Promise<{ success: boolean; utf8Path: string; detectedEncoding: string }> {
		return this.httpRequest('POST', '/api/v1/media/convert-subtitle-utf8', { subtitlePath }, 15_000);
	}

	public extractPreviewFrame(payload: {
		taskId?: number;
		filePath?: string;
		timestampSec?: number;
		hdrPreview?: 'auto' | 'tonemap' | 'raw';
		tonemapAlgorithm?: string;
		tonemapPeakNits?: number;
	}): Promise<{
		success: boolean;
		dataUrl: string;
		timestampSec: number;
		sourceWidth?: number;
		sourceHeight?: number;
		isHdr?: boolean;
		hdrToneMapped?: boolean;
	}> {
		return this.httpRequest('POST', '/api/v1/media/extract-frame', payload, 30_000);
	}

	public runPreviewEncode(payload: {
		taskId?: number;
		filePath?: string;
		preset: any;
		startSec?: number;
		durationSec?: number;
		computeVmaf?: boolean;
	}): Promise<{
		success: boolean;
		beforeDataUrl: string;
		afterDataUrl: string;
		startSec: number;
		durationSec: number;
		clipBytes: number;
		sourceBytes: number;
		projectedFullBytes: number;
		projectedRatio: number;
		ssim?: number;
		psnr?: number;
		vmaf?: number;
		encodeMs: number;
	}> {
		return this.httpRequest('POST', '/api/v1/media/preview-encode', payload, 180_000);
	}

	public concatMediaFiles(payload: {
		inputs: string[];
		outputPath?: string;
		reencodeFallback?: boolean;
	}): Promise<{ success: boolean; outputPath: string; mode: 'copy' | 'reencode'; outputBytes: number }> {
		return this.httpRequest('POST', '/api/v1/media/concat', payload, 420_000);
	}

	public extractEmbeddedSubtitles(payload: {
		taskId?: number;
		filePath?: string;
		outputDir?: string;
	}): Promise<{ success: boolean; extracted: Array<{ index: number; codec: string; outputPath: string }> }> {
		return this.httpRequest('POST', '/api/v1/media/extract-subtitles', payload, 90_000);
	}

	public generateContactSheet(payload: {
		taskId?: number;
		filePath?: string;
		cols?: number;
		rows?: number;
		outputPath?: string;
	}): Promise<{ success: boolean; outputPath: string; bytes: number; dataUrl: string }> {
		return this.httpRequest('POST', '/api/v1/media/contact-sheet', payload, 90_000);
	}

	public getWatchFolders(): Promise<{ rules: any[] }> {
		return this.httpRequest('GET', '/api/v1/watch-folders');
	}

	public setWatchFolders(rules: any[]): Promise<{ success: boolean; rules: any[] }> {
		return this.httpRequest('PUT', '/api/v1/watch-folders', { rules });
	}

	public initFFmpeg(): void {
		// 后端内部调用，前端无需实现
	}

	// #endregion
}
