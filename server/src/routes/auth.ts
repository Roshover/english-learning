/**
 * 认证接口：注册 / 登录 / 登出 / 当前用户。
 *
 * 安全要点：
 *   - 密码只用 scrypt 派生值入库，明文不落库、不进日志；
 *   - 登录失败统一返回 INVALID_CREDENTIALS（不区分「邮箱不存在」和「密码错误」）；
 *   - 邮箱不存在时也跑一次 scrypt（拿固定假哈希），让两种失败的耗时接近；
 *   - 同一 email 15 分钟内失败 5 次后限流 429。
 */

import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { clearLoginFailures, isLoginBlocked, recordLoginFailure } from '../lib/rateLimit.js';
import { sendCreated, sendError, sendOk } from '../lib/response.js';
import { generateToken, hashToken, sessionExpiresAt } from '../lib/token.js';
import { isValidPassword, normalizeEmail, nowIso, optionalString } from '../lib/validation.js';
import { createRequireAuth, getAuth } from '../middleware/auth.js';
import {
  createSession,
  createUser,
  deleteExpiredSessions,
  deleteSessionByTokenHash,
  findUserByEmail,
  toPublicUser,
} from '../repositories/userRepo.js';

const DISPLAY_NAME_MAX_LENGTH = 60;

/** 邮箱不存在时用来「假装校验一次」的哈希，避免响应时间泄露邮箱是否存在。 */
let dummyHash: string | null = null;
function getDummyHash(): string {
  if (dummyHash === null) {
    dummyHash = hashPassword('dummy-password-for-timing-equalization');
  }
  return dummyHash;
}

function readBody(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function createAuthRouter(db: DatabaseSync): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  function issueSession(userId: number): string {
    const token = generateToken();
    createSession(db, {
      tokenHash: hashToken(token),
      userId,
      createdAt: nowIso(),
      expiresAt: sessionExpiresAt(),
    });
    return token;
  }

  // POST /api/v1/auth/register
  router.post('/auth/register', (req, res) => {
    const body = readBody(req.body);

    const email = normalizeEmail(body['email']);
    if (email === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'email 格式不正确或为空');
      return;
    }

    const password = body['password'];
    if (!isValidPassword(password)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'password 长度需为 8~200 个字符');
      return;
    }

    const displayName = optionalString(body['displayName'], DISPLAY_NAME_MAX_LENGTH);
    if (displayName === null) {
      sendError(res, 400, 'VALIDATION_ERROR', `displayName 最多 ${DISPLAY_NAME_MAX_LENGTH} 个字符`);
      return;
    }

    if (findUserByEmail(db, email) !== undefined) {
      sendError(res, 409, 'EMAIL_TAKEN', '该邮箱已注册');
      return;
    }

    const user = createUser(db, {
      email,
      passwordHash: hashPassword(password),
      displayName: displayName ?? null,
      now: nowIso(),
    });

    sendCreated(res, { user: toPublicUser(user), token: issueSession(user.id) });
  });

  // POST /api/v1/auth/login
  router.post('/auth/login', (req, res) => {
    const body = readBody(req.body);

    const email = normalizeEmail(body['email']);
    if (email === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'email 格式不正确或为空');
      return;
    }

    const password = body['password'];
    if (!isValidPassword(password)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'password 长度需为 8~200 个字符');
      return;
    }

    if (isLoginBlocked(email)) {
      sendError(res, 429, 'TOO_MANY_REQUESTS', '登录失败次数过多，请 15 分钟后再试');
      return;
    }

    const now = nowIso();
    deleteExpiredSessions(db, now);

    const user = findUserByEmail(db, email);
    // 邮箱不存在时也校验一次假哈希：两种失败的耗时保持一致，避免枚举邮箱。
    const passwordOk = verifyPassword(
      password,
      user === undefined ? getDummyHash() : user.password_hash
    );

    if (user === undefined || !passwordOk) {
      recordLoginFailure(email);
      sendError(res, 401, 'INVALID_CREDENTIALS', '邮箱或密码不正确');
      return;
    }

    clearLoginFailures(email);
    sendOk(res, { user: toPublicUser(user), token: issueSession(user.id) });
  });

  // POST /api/v1/auth/logout —— 删除当前会话（204，无响应体）
  router.post('/auth/logout', requireAuth, (_req, res) => {
    deleteSessionByTokenHash(db, getAuth(res).tokenHash);
    res.status(204).end();
  });

  // GET /api/v1/auth/me
  router.get('/auth/me', requireAuth, (_req, res) => {
    sendOk(res, { user: getAuth(res).user });
  });

  return router;
}
