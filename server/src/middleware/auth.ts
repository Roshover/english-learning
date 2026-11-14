/**
 * 认证中间件：校验 `Authorization: Bearer <token>`。
 *
 * 流程：取令牌 → sha256 → 查 sessions → timingSafeEqual 复核 → 检查过期 → 取用户 → 续期 last_used_at。
 * 任何一步失败都返回 401（统一错误码 UNAUTHORIZED），不泄露具体原因给客户端细节。
 */

import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendError } from '../lib/response.js';
import { hashToken, safeEqualHex } from '../lib/token.js';
import type { PublicUser } from '../repositories/userRepo.js';
import {
  deleteSessionByTokenHash,
  findSessionByTokenHash,
  findUserById,
  toPublicUser,
  touchSession,
} from '../repositories/userRepo.js';

export interface AuthContext {
  user: PublicUser;
  /** 当前请求所用令牌的 sha256，logout 时用来精确删除这条会话。 */
  tokenHash: string;
}

const AUTH_KEY = 'authContext';
const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

function readBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return null;
  }
  const match = BEARER_PATTERN.exec(header.trim());
  const token = match?.[1];
  // base64url(32 字节) 固定 43 个字符；这里放宽一点做基本长度防护。
  if (token === undefined || token.length < 20 || token.length > 200) {
    return null;
  }
  return token;
}

/** 生成需要登录的路由中间件（每个 app 实例一个，绑定自己的 db）。 */
export function createRequireAuth(db: DatabaseSync) {
  return function requireAuth(req: Request, res: Response, next: NextFunction): void {
    const token = readBearerToken(req);
    if (token === null) {
      sendError(res, 401, 'UNAUTHORIZED', '请先登录');
      return;
    }

    const tokenHash = hashToken(token);
    const session = findSessionByTokenHash(db, tokenHash);

    // 先按 hash 查，再用定长比较复核一次（数据库里只存 hash，本身也拿不到原令牌）。
    if (session === undefined || !safeEqualHex(session.token_hash, tokenHash)) {
      sendError(res, 401, 'UNAUTHORIZED', '登录状态无效，请重新登录');
      return;
    }

    const now = new Date().toISOString();
    if (session.expires_at <= now) {
      deleteSessionByTokenHash(db, tokenHash);
      sendError(res, 401, 'UNAUTHORIZED', '登录已过期，请重新登录');
      return;
    }

    const user = findUserById(db, session.user_id);
    if (user === undefined) {
      deleteSessionByTokenHash(db, tokenHash);
      sendError(res, 401, 'UNAUTHORIZED', '登录状态无效，请重新登录');
      return;
    }

    touchSession(db, tokenHash, now);
    res.locals[AUTH_KEY] = { user: toPublicUser(user), tokenHash };
    next();
  };
}

/** 取当前登录上下文（只能在 requireAuth 之后调用）。 */
export function getAuth(res: Response): AuthContext {
  return res.locals[AUTH_KEY] as AuthContext;
}
