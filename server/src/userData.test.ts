/**
 * 用户数据测试：生词本 / 笔记 / 偏好 / 同步 / 越权隔离。
 */

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { resetLoginRateLimit } from './lib/rateLimit.js';

let db: DatabaseSync;
let server: Server;
let baseUrl = '';
let tokenA = '';
let tokenB = '';

interface ErrorBody {
  ok: false;
  error: { code: string; message: string };
}

interface WordbookItem {
  word: string;
  phonetic?: string;
  meaning?: string;
  sceneId?: string;
  source?: string;
  createdAt: string;
  updatedAt: string;
}

interface NoteItem {
  sceneId: string;
  lineIndex: number;
  text: string;
  updatedAt: string;
}

interface Prefs {
  lang?: string;
  ttsRate?: number;
  ttsVoice?: string;
  accent?: string;
  showTranslation?: boolean;
}

interface SyncResult {
  wordbook: WordbookItem[];
  notes: NoteItem[];
  prefs: Prefs;
  serverTime: string;
}

before(async () => {
  db = openDb(':memory:');
  resetLoginRateLimit();

  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function register(email: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'user-data-password-1' }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as { data: { token: string } };
    return body.data.token;
  }

  tokenA = await register('user-a@example.com');
  tokenB = await register('user-b@example.com');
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

function asError(body: unknown): ErrorBody {
  return body as ErrorBody;
}

/** 成功响应都是 { ok: true, data: ... }，这里统一取出 data。 */
function asData<T>(body: unknown): T {
  return (body as { data: T }).data;
}

async function wordbookOf(token: string): Promise<WordbookItem[]> {
  const res = await api('GET', '/wordbook', { token });
  assert.equal(res.status, 200);
  return asData<WordbookItem[]>(res.body);
}

async function notesOf(token: string): Promise<NoteItem[]> {
  const res = await api('GET', '/notes', { token });
  assert.equal(res.status, 200);
  return asData<NoteItem[]>(res.body);
}

test('未登录访问用户数据接口返回 401', async () => {
  const wordbook = await api('GET', '/wordbook');
  assert.equal(wordbook.status, 401);
  assert.equal(asError(wordbook.body).error.code, 'UNAUTHORIZED');

  const sync = await api('POST', '/sync', { body: {} });
  assert.equal(sync.status, 401);
});

test('生词本：新增、列表、按 word_lower upsert、跨用户隔离', async () => {
  const created = await api('POST', '/wordbook', {
    token: tokenA,
    body: {
      word: 'Resilient',
      phonetic: '/rɪˈzɪliənt/',
      meaning: '有弹性的',
      sceneId: 'hotel-check-in',
      source: 'vocab',
    },
  });
  assert.equal(created.status, 201);
  const createdItem = asData<WordbookItem>(created.body);
  assert.equal(createdItem.word, 'Resilient');
  assert.equal(createdItem.sceneId, 'hotel-check-in');

  assert.equal((await wordbookOf(tokenA)).length, 1);
  assert.equal((await wordbookOf(tokenB)).length, 0, 'B 不应看到 A 的单词');

  // 大小写不同但 word_lower 相同 → 更新同一条，不新增
  const updated = await api('POST', '/wordbook', {
    token: tokenA,
    body: { word: 'resilient', meaning: '更新后的释义' },
  });
  assert.equal(updated.status, 201);

  const listA = await wordbookOf(tokenA);
  assert.equal(listA.length, 1);
  assert.equal(listA[0]?.meaning, '更新后的释义');

  // B 删 A 的同名单词：A 的数据不受影响
  const deleteByB = await api('DELETE', '/wordbook/resilient', { token: tokenB });
  assert.equal(deleteByB.status, 204);
  assert.equal((await wordbookOf(tokenA)).length, 1, 'B 删除不应影响 A 的数据');
});

test('生词本删除幂等；不存在的词也返回 204', async () => {
  const first = await api('DELETE', '/wordbook/resilient', { token: tokenA });
  assert.equal(first.status, 204);
  assert.equal((await wordbookOf(tokenA)).length, 0);

  const again = await api('DELETE', '/wordbook/resilient', { token: tokenA });
  assert.equal(again.status, 204);
});

test('笔记：upsert、trim、空文本删除、删除幂等、跨用户隔离', async () => {
  const put = await api('PUT', '/notes/hotel-check-in/3', {
    token: tokenA,
    body: { text: '  这条要注意语气  ' },
  });
  assert.equal(put.status, 200);
  assert.equal(asData<NoteItem>(put.body).text, '这条要注意语气');
  assert.equal(asData<NoteItem>(put.body).lineIndex, 3);

  // 同一行再写一次 → 更新同一条
  const updated = await api('PUT', '/notes/hotel-check-in/3', {
    token: tokenA,
    body: { text: '改写后的笔记' },
  });
  assert.equal(updated.status, 200);

  let notesA = await notesOf(tokenA);
  assert.equal(notesA.length, 1);
  assert.equal(notesA[0]?.text, '改写后的笔记');

  assert.equal((await notesOf(tokenB)).length, 0, 'B 不应看到 A 的笔记');

  // 空文本 = 删除
  const cleared = await api('PUT', '/notes/hotel-check-in/3', {
    token: tokenA,
    body: { text: '   ' },
  });
  assert.equal(cleared.status, 204);
  notesA = await notesOf(tokenA);
  assert.equal(notesA.length, 0);

  // 删除幂等
  const deletedAgain = await api('DELETE', '/notes/hotel-check-in/3', { token: tokenA });
  assert.equal(deletedAgain.status, 204);
});

test('偏好：默认空对象、部分更新不清空其它字段', async () => {
  const empty = await api('GET', '/prefs', { token: tokenA });
  assert.equal(empty.status, 200);
  assert.deepEqual(asData<Prefs>(empty.body), {});

  const first = await api('PUT', '/prefs', {
    token: tokenA,
    body: { lang: 'zh', ttsRate: 1.2, showTranslation: true },
  });
  assert.equal(first.status, 200);
  assert.deepEqual(asData<Prefs>(first.body), { lang: 'zh', ttsRate: 1.2, showTranslation: true });

  const second = await api('PUT', '/prefs', { token: tokenA, body: { accent: 'us' } });
  assert.equal(second.status, 200);
  assert.deepEqual(asData<Prefs>(second.body), {
    lang: 'zh',
    ttsRate: 1.2,
    showTranslation: true,
    accent: 'us',
  });

  // B 的偏好不受影响
  const prefsB = await api('GET', '/prefs', { token: tokenB });
  assert.deepEqual(asData<Prefs>(prefsB.body), {});
});

test('sync：新值覆盖旧值、旧值不覆盖、ts 缺失服务端优先、空文本删除', async () => {
  // 准备：一条单词 + 一条笔记（服务端时间 = 现在）
  await api('POST', '/wordbook', {
    token: tokenA,
    body: { word: 'alpha', meaning: 'server-old' },
  });
  await api('PUT', '/notes/sync-scene/0', { token: tokenA, body: { text: 'server-old' } });

  const newer = Date.now() + 60_000;
  const older = Date.now() - 60_000;

  // 1) 传入更新的 ts → 覆盖
  const fresh = await api('POST', '/sync', {
    token: tokenA,
    body: {
      wordbook: [{ word: 'alpha', meaning: 'client-new', ts: newer }],
      notes: [{ sceneId: 'sync-scene', index: 0, text: 'client-new', ts: newer }],
      prefs: { lang: 'en' },
    },
  });
  assert.equal(fresh.status, 200);
  const freshData = asData<SyncResult>(fresh.body);
  assert.equal(freshData.wordbook.find((item) => item.word === 'alpha')?.meaning, 'client-new');
  assert.equal(freshData.notes.find((note) => note.sceneId === 'sync-scene')?.text, 'client-new');
  assert.equal(freshData.prefs.lang, 'en');
  assert.equal(typeof freshData.serverTime, 'string');
  assert.match(freshData.serverTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // 2) 传入更旧的 ts → 不覆盖
  const stale = await api('POST', '/sync', {
    token: tokenA,
    body: {
      wordbook: [{ word: 'alpha', meaning: 'client-stale', ts: older }],
      notes: [{ sceneId: 'sync-scene', index: 0, text: 'client-stale', ts: older }],
    },
  });
  assert.equal(stale.status, 200);
  const staleData = asData<SyncResult>(stale.body);
  assert.equal(staleData.wordbook.find((item) => item.word === 'alpha')?.meaning, 'client-new');
  assert.equal(staleData.notes.find((note) => note.sceneId === 'sync-scene')?.text, 'client-new');

  // 3) ts 缺失 → 不覆盖已有；但库里没有的条目要插入
  const noTs = await api('POST', '/sync', {
    token: tokenA,
    body: {
      wordbook: [
        { word: 'alpha', meaning: 'no-ts-overwrite' },
        { word: 'beta', meaning: 'inserted-without-ts' },
      ],
      notes: [{ sceneId: 'sync-scene', index: 0, text: 'no-ts-note' }],
    },
  });
  assert.equal(noTs.status, 200);
  const noTsData = asData<SyncResult>(noTs.body);
  assert.equal(noTsData.wordbook.find((item) => item.word === 'alpha')?.meaning, 'client-new');
  assert.equal(
    noTsData.wordbook.find((item) => item.word === 'beta')?.meaning,
    'inserted-without-ts'
  );
  assert.equal(noTsData.notes.find((note) => note.sceneId === 'sync-scene')?.text, 'client-new');

  // 4) 空文本 + 更新的 ts → 删除笔记
  const deleteIntent = await api('POST', '/sync', {
    token: tokenA,
    body: { notes: [{ sceneId: 'sync-scene', index: 0, text: '', ts: Date.now() + 120_000 }] },
  });
  assert.equal(deleteIntent.status, 200);
  assert.equal(
    asData<SyncResult>(deleteIntent.body).notes.find((note) => note.sceneId === 'sync-scene'),
    undefined
  );
});
