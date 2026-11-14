/**
 * 会话令牌工具。
 *
 * 设计：不透明随机令牌（32 字节 base64url）+ 数据库校验，不用 JWT。
 * 数据库只存 sha256(token) 的 hex —— 即使数据库泄露，攻击者也无法还原出可用令牌；
 * 并且删除会话记录即可立刻吊销令牌。
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 会话有效期：30 天。 */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** 生成新令牌（64 位随机数的 base64url 形式，43 个字符）。 */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** 令牌 → 存库用的 sha256 hex。 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * 定长比较两个 hex 字符串。
 * 会话校验时用它把「算出来的 hash」和「库里存的 hash」再比一次，避免任何时序差异。
 */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const bufferA = Buffer.from(a, 'hex');
  const bufferB = Buffer.from(b, 'hex');
  return bufferA.length === bufferB.length && timingSafeEqual(bufferA, bufferB);
}

/** 会话过期时间（ISO8601 UTC）。 */
export function sessionExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + SESSION_TTL_MS).toISOString();
}
