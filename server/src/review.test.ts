/**
 * 复习调度接口测试：队列口径、answer、stats、越权、学习进度。
 */

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { resetLoginRateLimit } from './lib/rateLimit.js';
import { upsertSchedule } from './repositories/reviewRepo.js';

let db: DatabaseSync;
let server: Server;
let baseUrl = '';
let tokenA = '';
let tokenB = '';
let userIdA = 0;

interface ErrorBody {
  ok: false;
  error: { code: string; message: string };
}

interface QueueItem {
  word: string;
  phonetic?: string;
  meaning?: string;
  dueAt: string;
  reps: number;
  lapses: number;
  ease: number;
  intervalDays: number;
  isNew: boolean;
}

interface ReviewStatsBody {
  total: number;
  newWords: number;
  dueNow: number;
  learned: number;
  avgEase: number;
}

interface ProgressItem {
  sceneId: string;
  lastLineIndex: number;
  linesPlayed: number;
  secondsSpent: number;
  completed: boolean;
  updatedAt: string;
}

before(async () => {
  db = openDb(':memory:');
  resetLoginRateLimit();

  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function register(email: string): Promise<{ token: string; userId: number }> {
    const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'review-password-1' }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { data: { token: string; user: { id: number } } };
    return { token: body.data.token, userId: body.data.user.id };
  }

  const a = await register('srs-a@example.com');
  tokenA = a.token;
  userIdA = a.userId;
  tokenB = (await register('srs-b@example.com')).token;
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
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;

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

function asData<T>(body: unknown): T {
  return (body as { data: T }).data;
}

function asError(body: unknown): ErrorBody {
  return body as ErrorBody;
}

async function addWord(token: string, word: string, meaning: string): Promise<void> {
  const res = await api('POST', '/wordbook', { token, body: { word, meaning } });
  assert.equal(res.status, 201, `添加生词失败：${word}`);
}

async function queueOf(token: string, query = ''): Promise<QueueItem[]> {
  const res = await api('GET', `/review/queue${query}`, { token });
  assert.equal(res.status, 200);
  return asData<QueueItem[]>(res.body);
}

test('5 个接口无 token 都是 401', async () => {
  const cases: { method: string; path: string; body?: unknown }[] = [
    { method: 'GET', path: '/review/queue' },
    { method: 'POST', path: '/review/hello/answer', body: { rating: 5 } },
    { method: 'GET', path: '/review/stats' },
    { method: 'GET', path: '/progress' },
    { method: 'POST', path: '/progress/scene/hotel-check-in', body: { lastLineIndex: 1 } },
  ];

  for (const item of cases) {
    const res = await api(item.method, item.path, { body: item.body });
    assert.equal(res.status, 401, `${item.method} ${item.path} 期望 401`);
    assert.equal(asError(res.body).error.code, 'UNAUTHORIZED');
  }
});

test('新用户生词本为空 → 队列为空', async () => {
  assert.deepEqual(await queueOf(tokenB), []);
});

test('添加 3 个词 → 队列返回 3 个且都是新词', async () => {
  await addWord(tokenA, 'alpha', '第一个');
  await addWord(tokenA, 'beta', '第二个');
  await addWord(tokenA, 'gamma', '第三个');

  const queue = await queueOf(tokenA);
  assert.equal(queue.length, 3);
  assert.deepEqual(queue.map((item) => item.word).sort(), ['alpha', 'beta', 'gamma']);
  for (const item of queue) {
    assert.equal(item.isNew, true);
    assert.equal(item.reps, 0);
    assert.equal(item.lapses, 0);
    assert.equal(item.intervalDays, 0);
    assert.equal(item.ease, 2.5);
    assert.equal(item.dueAt, new Date(0).toISOString());
  }
});

test('answer rating=5 → 该词移出队列，状态与日志写入', async () => {
  const res = await api('POST', '/review/alpha/answer', { token: tokenA, body: { rating: 5 } });
  assert.equal(res.status, 200);

  const data = asData<{
    word: string;
    rating: number;
    ease: number;
    intervalDays: number;
    reps: number;
    lapses: number;
    dueAt: string;
  }>(res.body);

  assert.equal(data.word, 'alpha');
  assert.equal(data.rating, 5);
  assert.equal(data.intervalDays, 1);
  assert.equal(data.reps, 1);
  assert.equal(data.lapses, 0);
  assert.ok(Math.abs(data.ease - 2.6) < 1e-9);
  assert.equal(data.dueAt, new Date(Date.parse(data.dueAt)).toISOString());
  assert.ok(Date.parse(data.dueAt) > Date.now(), 'dueAt 应该在将来');

  const queue = await queueOf(tokenA);
  assert.deepEqual(queue.map((item) => item.word).sort(), ['beta', 'gamma']);
});

test('stats 口径：learned 增加、newWords 减少、dueNow 不含新词', async () => {
  const res = await api('GET', '/review/stats', { token: tokenA });
  assert.equal(res.status, 200);

  const stats = asData<ReviewStatsBody>(res.body);
  assert.equal(stats.total, 3);
  assert.equal(stats.learned, 1);
  assert.equal(stats.newWords, 2);
  assert.equal(stats.dueNow, 0);
  assert.ok(Math.abs(stats.avgEase - 2.6) < 1e-9);
});

test('队列排序：已到期的旧词排在前面（新词按字母序在后）', async () => {
  // 直接把 beta 的复习记录改成很久以前到期
  upsertSchedule(
    db,
    userIdA,
    'beta',
    { ease: 2.5, intervalDays: 1, reps: 1, lapses: 0, dueAt: '2020-01-01T00:00:00.000Z' },
    '2020-01-01T00:00:00.000Z'
  );

  await addWord(tokenA, 'delta', '第四个');

  const queue = await queueOf(tokenA, '?limit=100');
  assert.equal(queue.length, 3, 'beta（到期）+ delta/gamma（新词）');
  assert.equal(queue[0]?.word, 'beta');
  assert.equal(queue[0]?.isNew, false);
  assert.equal(queue[0]?.dueAt, '2020-01-01T00:00:00.000Z');
  assert.deepEqual(
    queue.slice(1).map((item) => item.word),
    ['delta', 'gamma']
  );
  for (const item of queue.slice(1)) {
    assert.equal(item.isNew, true);
  }

  const stats = asData<ReviewStatsBody>(
    (await api('GET', '/review/stats', { token: tokenA })).body
  );
  assert.equal(stats.total, 4);
  assert.equal(stats.learned, 2);
  assert.equal(stats.newWords, 2);
  assert.equal(stats.dueNow, 1);
});

test('answer 不存在的词返回 404', async () => {
  const res = await api('POST', '/review/nosuchword/answer', {
    token: tokenA,
    body: { rating: 5 },
  });
  assert.equal(res.status, 404);
  assert.equal(asError(res.body).error.code, 'NOT_FOUND');
});

test('rating 非法（9 / 2.5 / "x" / 缺失）返回 400', async () => {
  const badBodies: unknown[] = [{ rating: 9 }, { rating: 2.5 }, { rating: 'x' }, {}];

  for (const body of badBodies) {
    const res = await api('POST', '/review/alpha/answer', { token: tokenA, body });
    assert.equal(res.status, 400, `body=${JSON.stringify(body)} 期望 400`);
    assert.equal(asError(res.body).error.code, 'VALIDATION_ERROR');
  }
});

test('越权：B 不能给 A 的词打分，且 B 的队列为空', async () => {
  const res = await api('POST', '/review/alpha/answer', { token: tokenB, body: { rating: 5 } });
  assert.equal(res.status, 404);
  assert.equal(asError(res.body).error.code, 'NOT_FOUND');

  assert.deepEqual(await queueOf(tokenB), []);
});

test('学习进度：lastLineIndex 只增不减、secondsSpent 累加、completed 不可回退', async () => {
  const first = await api('POST', '/progress/scene/hotel-check-in', {
    token: tokenA,
    body: { lastLineIndex: 5, linesPlayed: 5, secondsSpent: 30 },
  });
  assert.equal(first.status, 200);
  const firstData = asData<ProgressItem>(first.body);
  assert.equal(firstData.lastLineIndex, 5);
  assert.equal(firstData.linesPlayed, 5);
  assert.equal(firstData.secondsSpent, 30);
  assert.equal(firstData.completed, false);

  const second = await api('POST', '/progress/scene/hotel-check-in', {
    token: tokenA,
    body: { lastLineIndex: 2, secondsSpent: 15, completed: true },
  });
  const secondData = asData<ProgressItem>(second.body);
  assert.equal(secondData.lastLineIndex, 5, 'lastLineIndex 不能回退');
  assert.equal(secondData.secondsSpent, 45, 'secondsSpent 要累加');
  assert.equal(secondData.completed, true);

  const third = await api('POST', '/progress/scene/hotel-check-in', {
    token: tokenA,
    body: { completed: false, secondsSpent: 5 },
  });
  const thirdData = asData<ProgressItem>(third.body);
  assert.equal(thirdData.completed, true, 'completed 一旦为 true 不可回退');
  assert.equal(thirdData.secondsSpent, 50);

  const list = await api('GET', '/progress', { token: tokenA });
  assert.equal(list.status, 200);
  const items = asData<ProgressItem[]>(list.body);
  assert.equal(items.length, 1);
  assert.equal(items[0]?.sceneId, 'hotel-check-in');
  assert.equal(items[0]?.lastLineIndex, 5);

  // 参数校验
  const negative = await api('POST', '/progress/scene/x', {
    token: tokenA,
    body: { secondsSpent: -1 },
  });
  assert.equal(negative.status, 400);
  assert.equal(asError(negative.body).error.code, 'VALIDATION_ERROR');
});

test('队列 limit 参数会夹取（1~100）', async () => {
  const zero = await queueOf(tokenA, '?limit=0');
  assert.equal(zero.length, 1, 'limit=0 夹到 1');

  const huge = await queueOf(tokenA, '?limit=999');
  assert.equal(huge.length, 3, 'limit=999 夹到 100，但只有 3 条到期');
});
