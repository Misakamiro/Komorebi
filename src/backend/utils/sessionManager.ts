import crypto from 'crypto';

interface SessionData {
	sessionId: string;
	username: string;
	loginTime: number;
	lastActiveTime: number;
	functionLevel: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 100;
const sessions = new Map<string, SessionData>();

export function constantTimeEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, 'utf8');
	const bufB = Buffer.from(b, 'utf8');
	if (bufA.length !== bufB.length) {
		return false;
	}
	return crypto.timingSafeEqual(bufA, bufB);
}

const pruneExpiredSessions = (now = Date.now()) => {
	for (const [id, data] of sessions.entries()) {
		if (now - data.lastActiveTime > SESSION_TTL_MS) {
			sessions.delete(id);
		}
	}
};

export const sessionManager = {
	/**
	 * 创建 Session
	 * @param username 用户名
	 * @param functionLevel 功能等级
	 * @returns sessionId
	 */
	createSession(username: string, functionLevel: number): string {
		const now = Date.now();
		pruneExpiredSessions(now);
		while (sessions.size >= MAX_SESSIONS) {
			const oldestKey = sessions.keys().next().value;
			if (!oldestKey) break;
			sessions.delete(oldestKey);
		}
		const sessionId = crypto.randomBytes(32).toString('hex');
		sessions.set(sessionId, {
			sessionId,
			username,
			loginTime: now,
			lastActiveTime: now,
			functionLevel,
		});
		return sessionId;
	},

	/**
	 * 验证 Session（刷新滑动过期时间）
	 * @param sessionId 会话 ID
	 * @returns Session 数据，如果不存在或已过期则返回 null
	 */
	verifySession(sessionId: string): SessionData | null {
		if (!sessionId || typeof sessionId !== 'string') {
			return null;
		}
		const session = sessions.get(sessionId);
		if (!session) {
			return null;
		}
		const now = Date.now();
		if (now - session.lastActiveTime > SESSION_TTL_MS) {
			sessions.delete(sessionId);
			return null;
		}
		session.lastActiveTime = now;
		return session;
	},

	/**
	 * 删除 Session（登出或掉线时调用）
	 * @param sessionId 会话 ID
	 */
	removeSession(sessionId: string): void {
		sessions.delete(sessionId);
	},

	/**
	 * 更新 Session 的功能等级
	 * @param sessionId 会话 ID
	 * @param functionLevel 新的功能等级
	 */
	updateFunctionLevel(sessionId: string, functionLevel: number): void {
		const session = sessions.get(sessionId);
		if (session) {
			session.functionLevel = functionLevel;
		}
	},

	/**
	 * 获取所有 Session（调试用）
	 */
	getAllSessions(): Map<string, SessionData> {
		pruneExpiredSessions();
		return new Map(sessions);
	},

	/**
	 * 获取 Session 数量
	 */
	getSessionCount(): number {
		pruneExpiredSessions();
		return sessions.size;
	},
};