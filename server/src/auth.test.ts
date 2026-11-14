/**
 * 认证测试：注册 / 登录 / me / 登出 / 错误码 / 限流 / 密码哈希 / token 校验。
 */

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { resetLoginRateLimit } from './lib/rateLimit.js';
import { hashToken } from './lib/token.js';
import { createSession, findUserByEmail } from './repositories/userRepo.js';

let db: DatabaseSync;
let server: Server;
let baseUrl = '';

interface ErrorBody {
  ok: false;
  error: { code: string; message: string };
}

interface AuthData {
  user: { id: number; email: string; displayName?: string; createdAt: string };
  token: string;
}

before(async () => {
  db = openDb(':memory:');
  resetLoginRateLimit();

  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  closeDb(db);
});

async function api(
  method: string,
  path: string,
  options: { body?: unknown; token?: string } = {}
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (options.token !== undefined) {
    headers['authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  const text = await res.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body };
}

async function register(
  email: string,
  password: string,
  displayName?: string
): Promise<{ status: number; body: unknown }> {
  return api('POST', '/auth/register', {
    body: displayName === undefined ? { email, password } : { email, password, displayName },
  });
}

function asData<T>(body: unknown): T {
  return (body as { data: T }).data;
}

function asError(body: unknown): ErrorBody {
  return body as ErrorBody;
}

test('注册 → 登录 → me 全链路', async () => {
  const registered = await register('alice@example.com', 'correct-horse-1', 'Alice');
  assert.equal(registered.status, 201);

  const auth = asData<AuthData>(registered.body);
  assert.equal(auth.user.email, 'alice@example.com');
  assert.equal(auth.user.displayName, 'Alice');
  assert.ok(typeof auth.token === 'string' && auth.token.length >= 40);
  assert.equal(
    Object.prototype.hasOwnProperty.call(auth.user, 'password'),
    false,
    '响应里不能出现密码字段'
  );

  const me = await api('GET', '/auth/me', { token: auth.token });
  assert.equal(me.status, 200);
  assert.equal(asData<AuthData>(me.body).user.email, 'alice@example.com');

  const login = await api('POST', '/auth/login', {
    body: { email: 'Alice@Example.com ', password: 'correct-horse-1' },
  });
  assert.equal(login.status, 200);
  assert.equal(asData<AuthData>(login.body).user.email, 'alice@example.com');
  assert.notEqual(asData<AuthData>(login.body).token, auth.token, '每次登录应生成新令牌');
});

test('重复邮箱返回 409 EMAIL_TAKEN', async () => {
  const again = await register('alice@example.com', 'another-password');
  assert.equal(again.status, 409);
  assert.equal(asError(again.body).error.code, 'EMAIL_TAKEN');
});

test('密码错误与邮箱不存在的响应完全一致（401 INVALID_CREDENTIALS）', async () => {
  const wrongPassword = await api('POST', '/auth/login', {
    body: { email: 'alice@example.com', password: 'wrong-password-1' },
  });
  const unknownEmail = await api('POST', '/auth/login', {
    body: { email: 'nobody@example.com', password: 'wrong-password-1' },
  });

  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownEmail.status, 401);
  assert.equal(asError(wrongPassword.body).error.code, 'INVALID_CREDENTIALS');
  assert.equal(asError(unknownEmail.body).error.code, 'INVALID_CREDENTIALS');
  assert.equal(
    asError(wrongPassword.body).error.message,
    asError(unknownEmail.body).error.message,
    '两种失败必须返回同一句提示'
  );
});

test('参数不合法返回 400 VALIDATION_ERROR', async () => {
  const badEmail = await register('not-an-email', 'correct-horse-1');
  assert.equal(badEmail.status, 400);
  assert.equal(asError(badEmail.body).error.code, 'VALIDATION_ERROR');

  const shortPassword = await register('bob@example.com', 'short');
  assert.equal(shortPassword.status, 400);
  assert.equal(asError(shortPassword.body).error.code, 'VALIDATION_ERROR');

  const longPassword = await register('bob@example.com', 'x'.repeat(201));
  assert.equal(longPassword.status, 400);
  assert.equal(asError(longPassword.body).error.code, 'VALIDATION_ERROR');
});

test('无 token / 伪造 token / 过期 token 都是 401', async () => {
  const noToken = await api('GET', '/auth/me');
  assert.equal(noToken.status, 401);
  assert.equal(asError(noToken.body).error.code, 'UNAUTHORIZED');

  const forged = await api('GET', '/auth/me', {
    token: 'Zm9yZ2VkLXRva2VuLXRoaXMtaXMtbm90LXJlYWwtMTIzNDU2',
  });
  assert.equal(forged.status, 401);

  const user = findUserByEmail(db, 'alice@example.com');
  assert.ok(user !== undefined);
  const expiredToken = 'expired-token-for-test-1234567890';
  createSession(db, {
    tokenHash: hashToken(expiredToken),
    userId: user.id,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() - 1_000).toISOString(),
  });

  const expired = await api('GET', '/auth/me', { token: expiredToken });
  assert.equal(expired.status, 401);
  assert.equal(asError(expired.body).error.code, 'UNAUTHORIZED');
});

test('数据库里存的是 scrypt 哈希，不是明文密码', async () => {
  const user = findUserByEmail(db, 'alice@example.com');
  assert.ok(user !== undefined);

  assert.match(user.password_hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  assert.notEqual(user.password_hash, 'correct-horse-1');
  assert.equal(user.password_hash.includes('correct-horse-1'), false);
});

test('logout 后原 token 立即失效', async () => {
  const registered = await register('logout@example.com', 'logout-password-1');
  assert.equal(registered.status, 201);
  const token = asData<AuthData>(registered.body).token;

  const logout = await api('POST', '/auth/logout', { token });
  assert.equal(logout.status, 204);

  const me = await api('GET', '/auth/me', { token });
  assert.equal(me.status, 401);
});

test('同一邮箱失败 5 次后限流 429；成功登录会清零计数', async () => {
  const email = 'rate@example.com';
  const password = 'rate-limit-password-1';
  const registered = await register(email, password);
  assert.equal(registered.status, 201);

  const wrong = { email, password: 'wrong-password-1' };

  // 4 次失败后成功登录 → 计数清零
  for (let i = 0; i < 4; i += 1) {
    const res = await api('POST', '/auth/login', { body: wrong });
    assert.equal(res.status, 401);
  }
  const success = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(success.status, 200);

  // 再来 4 次失败：仍未限流
  for (let i = 0; i < 4; i += 1) {
    const res = await api('POST', '/auth/login', { body: wrong });
    assert.equal(res.status, 401);
  }

  // 第 5 次失败后，下一次（即使密码正确）被限流
  const fifth = await api('POST', '/auth/login', { body: wrong });
  assert.equal(fifth.status, 401);

  const blocked = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(blocked.status, 429);
  assert.equal(asError(blocked.body).error.code, 'TOO_MANY_REQUESTS');
});
