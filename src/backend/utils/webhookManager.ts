import crypto from 'crypto';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import {
	Webhook,
	WebhookEventType,
	WebhookPayload,
	WebhookEventDataMap,
	CreateWebhookRequest,
	UpdateWebhookRequest,
	TaskEventType,
	QueueEventType,
	TaskListEventType,
	NotificationEventType,
} from '@common/types';
import localConfig from '@common/localConfig';
import { log } from '../utils';

const WEBHOOK_CONFIG_KEY = 'webhooks';
const MAX_RETRIES = 3;
const BASE_DELAY = 5000;    // 基础延迟 5 秒
const MAX_DELAY = 60000;    // 最大延迟 60 秒
const TIMEOUT = 10000;      // 请求超时 10 秒

function isPrivateOrRestrictedIPv4(ip: string): boolean {
	const parts = ip.split('.').map((part) => Number(part));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return true;
	}
	const [a, b] = parts;
	if (a === 0 || a === 10 || a === 127) return true;
	if (a === 169 && b === 254) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
	if (a >= 224) return true; // Multicast / reserved
	return false;
}

export function isPrivateOrRestrictedIP(rawAddress: string): boolean {
	const addr = rawAddress.trim().toLowerCase().replace(/^\[|\]$/g, '');
	const ipVersion = net.isIP(addr);
	if (ipVersion === 4) {
		return isPrivateOrRestrictedIPv4(addr);
	}
	if (ipVersion === 6) {
		if (addr === '::' || addr === '::1') return true;
		if (/^fe[89ab][0-9a-f]:/.test(addr)) return true; // link-local fe80::/10
		if (addr.startsWith('fc') || addr.startsWith('fd')) return true; // ULA
		if (addr.startsWith('ff')) return true; // multicast
		if (addr.startsWith('::ffff:')) {
			const mapped = addr.slice(7);
			if (net.isIP(mapped) === 4) {
				return isPrivateOrRestrictedIPv4(mapped);
			}
			const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
			if (hexMatch) {
				const hi = parseInt(hexMatch[1], 16);
				const lo = parseInt(hexMatch[2], 16);
				return isPrivateOrRestrictedIPv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
			}
		}
		return false;
	}
	return true;
}

export function validateWebhookUrlSyntax(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(String(rawUrl || '').trim());
	} catch {
		throw new Error('无效的 Webhook URL');
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error('Webhook 仅支持 http 或 https 协议');
	}
	const host = parsed.hostname.toLowerCase();
	if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
		throw new Error('禁止将 Webhook 指向本机或局域网保留地址');
	}
	if (net.isIP(host.replace(/^\[|\]$/g, '')) && isPrivateOrRestrictedIP(host)) {
		throw new Error('禁止将 Webhook 指向回环、内网或链路本地 IP 地址');
	}
	return parsed;
}

export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
	const parsed = validateWebhookUrlSyntax(rawUrl);
	const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
	if (net.isIP(bareHost)) {
		if (isPrivateOrRestrictedIP(bareHost)) {
			throw new Error('禁止将 Webhook 指向回环、内网或链路本地 IP 地址');
		}
		return parsed;
	}
	const records = await dns.promises.lookup(bareHost, { all: true });
	if (!records.length || records.some((rec) => isPrivateOrRestrictedIP(rec.address))) {
		throw new Error('Webhook 目标域名解析到了受限的内网或回环地址');
	}
	return parsed;
}

function postJsonNoRedirect(parsedUrl: URL, body: string, headers: Record<string, string>, timeoutMs: number): Promise<number> {
	return new Promise((resolve, reject) => {
		const isHttps = parsedUrl.protocol === 'https:';
		const transport = isHttps ? https : http;
		const bodyBuffer = Buffer.from(body, 'utf8');
		const req = transport.request(
			{
				protocol: parsedUrl.protocol,
				hostname: parsedUrl.hostname.replace(/^\[|\]$/g, ''),
				port: parsedUrl.port ? Number(parsedUrl.port) : (isHttps ? 443 : 80),
				path: `${parsedUrl.pathname}${parsedUrl.search}`,
				method: 'POST',
				headers: {
					...headers,
					'Content-Length': String(bodyBuffer.length),
				},
				timeout: timeoutMs,
				lookup: (hostname, options, callback) => {
					const cb = typeof options === 'function' ? options : callback;
					const wantAll = typeof options === 'object' && options !== null && !!(options as dns.LookupAllOptions).all;
					dns.lookup(hostname, { all: true }, (err, records) => {
						if (err) {
							cb(err, '' as any, 0);
							return;
						}
						if (!records.length || records.some((rec) => isPrivateOrRestrictedIP(rec.address))) {
							cb(new Error('Webhook 目标域名解析到了受限的内网或回环地址'), '' as any, 0);
							return;
						}
						if (wantAll) {
							(cb as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(null, records);
						} else {
							cb(null, records[0].address, records[0].family);
						}
					});
				},
			},
			(res) => {
				let ended = false;
				res.on('error', (err) => {
					if (!ended) {
						ended = true;
						reject(err);
					}
				});
				res.on('end', () => {
					if (!ended) {
						ended = true;
						resolve(res.statusCode || 0);
					}
				});
				res.on('close', () => {
					if (!ended) {
						ended = true;
						reject(new Error('Webhook response closed prematurely'));
					}
				});
				res.resume();
			},
		);
		req.on('timeout', () => {
			req.destroy(new Error('Webhook request timed out'));
		});
		req.on('error', reject);
		req.write(bodyBuffer);
		req.end();
	});
}

function sleep(ms: number): Promise<void> {
	return new Promise(resolve => setTimeout(resolve, ms));
}

export class WebhookManager {
	private webhooks: Map<string, Webhook> = new Map();	// 所有 webhooks
	private saveTimer: ReturnType<typeof setTimeout> | null = null;

	// 索引（优化查找性能）
	private eventIndex: Map<WebhookEventType, Set<string>> = new Map();	// 按事件类型索引
	private taskIndex: Map<number, Set<string>> = new Map();	// 按 taskId 索引（仅用于任务相关事件）
	private globalWebhooks: Set<string> = new Set();	// 全局 webhook（无 filter 的）（仅通过重建索引的方式操作）

	constructor() {
		// 构造时不自动加载，需要显式调用 load()
	}

	// #region 本地存储

	async load(): Promise<void> {
		try {
			const webhooksArray = await localConfig.get(WEBHOOK_CONFIG_KEY) as Webhook[] | undefined;
			if (Array.isArray(webhooksArray)) {
				for (const webhook of webhooksArray) {
					this.webhooks.set(webhook.id, webhook);
					this.rebuildIndex(webhook.id, webhook);
				}
			}
		} catch (error) {
			log.error('[WebhookManager] 加载 webhooks 失败', error);
		}
	}

	private async save(): Promise<void> {
		if (this.saveTimer) {
			clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		try {
			const webhooksArray = Array.from(this.webhooks.values());
			await localConfig.set(WEBHOOK_CONFIG_KEY, webhooksArray);
		} catch (error) {
			log.error('[WebhookManager] 保存 webhooks 失败', error);
		}
	}

	private scheduleSave(): void {
		if (this.saveTimer) return;
		this.saveTimer = setTimeout(() => {
			this.saveTimer = null;
			void this.save();
		}, 2000);
		if (typeof this.saveTimer.unref === 'function') {
			this.saveTimer.unref();
		}
	}

	// #endregion

	// #region CRUD 操作

	private sanitizeFilter(rawFilter: Webhook['filter']): Webhook['filter'] {
		if (rawFilter === undefined || rawFilter === null) {
			return undefined;
		}
		if (typeof rawFilter !== 'object' || Array.isArray(rawFilter)) {
			throw new Error('Webhook filter must be an object');
		}
		if (rawFilter.task_id !== undefined) {
			if (!Array.isArray(rawFilter.task_id) || rawFilter.task_id.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
				throw new Error('Webhook filter.task_id must be an array of numbers');
			}
			return { ...rawFilter, task_id: [...rawFilter.task_id] };
		}
		return { ...rawFilter };
	}

	create(data: CreateWebhookRequest): Webhook {
		validateWebhookUrlSyntax(data.url);
		const safeFilter = this.sanitizeFilter(data.filter);
		const id = crypto.randomUUID();
		const webhook: Webhook = {
			id,
			name: String(data.name || ''),
			url: String(data.url).trim(),
			secret: data.secret,
			events: Array.isArray(data.events) ? data.events : [],
			filter: safeFilter,
			enabled: data.enabled ?? true,
			createdAt: Date.now(),
			failureCount: 0,
		};
		this.webhooks.set(id, webhook);
		this.rebuildIndex(id, webhook);
		this.save();
		return webhook;
	}

	get(id: string): Webhook | undefined {
		return this.webhooks.get(id);
	}

	getAll(): Webhook[] {
		return Array.from(this.webhooks.values());
	}

	update(id: string, data: UpdateWebhookRequest): Webhook | undefined {
		const webhook = this.webhooks.get(id);
		if (!webhook) return undefined;
		if (data.url !== undefined) {
			validateWebhookUrlSyntax(data.url);
		}
		const safeFilter = data.filter !== undefined ? this.sanitizeFilter(data.filter) : undefined;

		// 先从索引中移除
		this.removeFromIndex(id, webhook);

		// 更新字段
		if (data.name !== undefined) webhook.name = data.name;
		if (data.url !== undefined) {
			webhook.url = String(data.url).trim();
			webhook.failureCount = 0;
		}
		if (data.secret !== undefined) webhook.secret = data.secret;
		if (data.events !== undefined) webhook.events = Array.isArray(data.events) ? data.events : [];
		if (data.filter !== undefined) webhook.filter = safeFilter;
		if (data.enabled !== undefined) {
			webhook.enabled = data.enabled;
			if (data.enabled) {
				webhook.failureCount = 0;
			}
		}

		// 重新建立索引
		this.rebuildIndex(id, webhook);
		this.save();
		return webhook;
	}

	delete(id: string): boolean {
		const webhook = this.webhooks.get(id);
		if (!webhook) return false;

		this.webhooks.delete(id);
		this.removeFromIndex(id, webhook);
		this.save();
		return true;
	}

	// #endregion

	// #region 索引维护

	private rebuildIndex(id: string, webhook: Webhook): void {
		// 更新事件索引
		for (const event of Array.isArray(webhook.events) ? webhook.events : []) {
			if (!this.eventIndex.has(event)) {
				this.eventIndex.set(event, new Set());
			}
			this.eventIndex.get(event)!.add(id);
		}

		// 更新任务索引
		if (Array.isArray(webhook.filter?.task_id)) {
			for (const taskId of webhook.filter.task_id) {
				if (!this.taskIndex.has(taskId)) {
					this.taskIndex.set(taskId, new Set());
				}
				this.taskIndex.get(taskId)!.add(id);
			}
		} else {
			// 无 filter 的加入全局集合
			this.globalWebhooks.add(id);
		}
	}

	private removeFromIndex(id: string, webhook: Webhook): void {
		// 从事件索引移除
		for (const event of Array.isArray(webhook.events) ? webhook.events : []) {
			this.eventIndex.get(event)?.delete(id);
		}

		// 从任务索引移除
		if (Array.isArray(webhook.filter?.task_id)) {
			for (const taskId of webhook.filter.task_id) {
				this.taskIndex.get(taskId)?.delete(id);
			}
		} else {
			this.globalWebhooks.delete(id);
		}
	}

	// #endregion

	// #region 事件触发（分层优化）

	/**
	 * 触发任务相关事件 - 使用索引快速查找
	 */
	async triggerTaskEvent<E extends TaskEventType>(event: E, taskId: number, data: WebhookEventDataMap[E]): Promise<void> {
		const webhookIds = new Set<string>();

		// 1. 一次过滤，获取订阅了此事件的 webhook id 合集
		const eventWebhooks = this.eventIndex.get(event);	
		if (eventWebhooks) {
			for (const id of eventWebhooks) {
				webhookIds.add(id);
			}
		}

		// 2. 二次过滤：只保留匹配 taskId 的 webhook
		const toTrigger: Webhook[] = [];
		for (const id of webhookIds) {
			const webhook = this.webhooks.get(id);
			if (!webhook || !webhook.enabled) continue;

			const filterTaskIds = webhook.filter?.task_id;
			if (!Array.isArray(filterTaskIds) || filterTaskIds.includes(taskId)) {
				toTrigger.push(webhook);
			}
		}

		if (toTrigger.length === 0) return;

		// 3. 构建载荷
		const payload: WebhookPayload = {
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			event,
			data,
		};

		// 4. 异步发送（不阻塞主流程）
		Promise.allSettled(
			toTrigger.map((webhook) => this.sendWithRetry(webhook, payload))
		).catch(err => {
			log.error('[WebhookManager] triggerTaskEvent 异常', err);
		});
	}

	/**
	 * 触发全局事件（队列、通知等）- 只进行一次过滤
	 */
	async triggerGlobalEvent<E extends QueueEventType | TaskListEventType | NotificationEventType>(event: E, data: WebhookEventDataMap[E]): Promise<void> {
		const eventWebhooks = this.eventIndex.get(event);
		if (!eventWebhooks || eventWebhooks.size === 0) return;

		// 构建载荷
		const payload: WebhookPayload = {
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			event,
			data,
		};

		// 获取要触发的 webhook 列表
		const toTrigger = Array.from(eventWebhooks)
			.map(id => this.webhooks.get(id))
			.filter((w): w is Webhook => w?.enabled ?? false);

		if (toTrigger.length === 0) return;

		// 异步发送
		Promise.allSettled(
			toTrigger.map(webhook => this.sendWithRetry(webhook, payload))
		).catch(err => {
			log.error('[WebhookManager] triggerGlobalEvent 异常', err);
		});
	}

	// #endregion

	// region HTTP 发送

	/**
	 * 发送 webhook 请求
	 */
	private async send(webhook: Webhook, payload: WebhookPayload): Promise<boolean> {
		let parsedUrl: URL;
		try {
			parsedUrl = await assertSafeWebhookUrl(webhook.url);
		} catch (error) {
			log.warn('[WebhookManager] 拦截不安全的 Webhook 目标地址', webhook.id, error instanceof Error ? error.message : String(error));
			return false;
		}
		const body = JSON.stringify(payload);
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			'X-FFBox-Event': payload.event,
			'X-FFBox-Delivery': payload.id,
		};

		if (webhook.secret) {
			headers['X-FFBox-Signature'] = `sha256=${this.sign(body, webhook.secret)}`;
		}

		try {
			const statusCode = await postJsonNoRedirect(parsedUrl, body, headers, TIMEOUT);
			return statusCode >= 200 && statusCode < 300;
		} catch {
			return false;
		}
	}

	/**
	 * 带重试的发送
	 */
	private async sendWithRetry(webhook: Webhook, payload: WebhookPayload, attempt = 0): Promise<boolean> {
		const live = this.webhooks.get(webhook.id);
		if (!live || !live.enabled) {
			return false;
		}
		const success = await this.send(live, payload);

		if (success) {
			// 成功：重置失败计数，更新最后触发时间（防抖落盘）
			live.failureCount = 0;
			live.lastTriggeredAt = Date.now();
			this.scheduleSave();
			return true;
		}

		// 高频进度推送不进行重试，也不因偶发丢包自动禁用 Webhook
		if (payload.event === 'task.progress') {
			return false;
		}

		if (attempt >= MAX_RETRIES) {
			// 达到最大重试次数：标记为不可用
			live.failureCount++;
			if (live.failureCount >= MAX_RETRIES) {
				live.enabled = false;
				log.warn(`[WebhookManager]: Webhook ${live.id} 已被禁用（连续失败 ${live.failureCount} 次）`);
			}
			this.save();
			return false;
		}

		// 指数退避重试
		const delay = this.getRetryDelay(attempt);
		log.warn(`[WebhookManager] ${live.name} 发送到 ${live.url} 失败，等待 ${delay}ms 后重试 (attempt ${attempt + 1}/${MAX_RETRIES})`);
		await sleep(delay);
		const afterSleep = this.webhooks.get(webhook.id);
		if (!afterSleep || !afterSleep.enabled) {
			return false;
		}
		return this.sendWithRetry(afterSleep, payload, attempt + 1);
	}

	/**
	 * 计算重试延迟（指数退避 + 随机抖动）
	 */
	private getRetryDelay(attempt: number): number {
		const delay = Math.min(BASE_DELAY * Math.pow(2, attempt), MAX_DELAY);
		return delay + Math.random() * 1000; // 添加随机抖动避免惊群
	}

	/**
	 * 生成 HMAC-SHA256 签名
	 */
	private sign(payload: string, secret: string): string {
		return crypto.createHmac('sha256', secret).update(payload).digest('hex');
	}

	// #endregion

	// #region 测试功能

	/**
	 * 测试 Webhook 连通性
	 */
	async test(id: string): Promise<{ success: boolean; message: string }> {
		const webhook = this.webhooks.get(id);
		if (!webhook) {
			return { success: false, message: 'Webhook 不存在' };
		}

		const testPayload: WebhookPayload = {
			id: crypto.randomUUID(),
			timestamp: Date.now(),
			event: 'notification',
			data: {
				notificationId: 0,
				notification: {
					time: Date.now(),
					content: '这是一条测试消息',
					level: 0,
				},
			},
		};

		try {
			const success = await this.send(webhook, testPayload);
			return {
				success,
				message: success ? '测试成功' : '请求失败（非 2xx 响应）',
			};
		} catch (error) {
			return {
				success: false,
				message: `请求异常: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	/**
	 * 验证签名（供客户端使用）
	 */
	static verifySignature(payload: string, signature: string, secret: string): boolean {
		const expectedSignature = `sha256=${crypto
			.createHmac('sha256', secret)
			.update(payload)
			.digest('hex')}`;
		const expectedBuf = Buffer.from(expectedSignature, 'utf8');
		const actualBuf = Buffer.from(String(signature || ''), 'utf8');
		if (expectedBuf.length !== actualBuf.length) {
			return false;
		}
		return crypto.timingSafeEqual(expectedBuf, actualBuf);
	}

	// #endregion
}

export const webhookManager = new WebhookManager();
