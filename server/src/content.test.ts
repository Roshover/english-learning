/**
 * 内容层测试：用临时数据库验证「JSON 内容 → 导入 → 接口」整条链路。
 *
 * 覆盖：
 *   1) 分类接口返回 3 个分类，sceneIds 正确
 *   2) 场景接口的返回对象与 content/scenes/<id>.json 深比对完全一致
 *   3) 不存在的场景 → 404 JSON
 *   4) 关键词搜索（中文）能筛出对应场景
 *   5) 连续导入两次，各表条数不变（幂等），统计与内容基线一致
 *   6) /api/v1/lexicon 形状与计数正确，且公开可访问
 *   7) 原有 /api/v1/glossary/:word 仍然正常
 *   8) 迁移后 user_version=5 且 content_meta 记录了内容 hash
 *   9) 重新导入内容不会删除 / 修改用户表
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { loadContent } from './content/loader.js';
import { closeDb, openDb } from './db.js';
import { getContentCounts, getContentMeta } from './repositories/contentRepo.js';
import { importContent } from './scripts/import-content.js';

/** 仓库根目录（content/ 所在层）。本文件在 server/src 下，往上一级是 server，再上一级是仓库根。 */
const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

let tempDir = '';
let db: DatabaseSync;
let server: Server;
let baseUrl = '';

before(async () => {
  // 临时数据库：放系统临时目录，测试结束整个目录删掉。
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rte-content-test-'));
  db = openDb(path.join(tempDir, 'test.db'));

  importContent(db);

  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });

  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  closeDb(db);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** 直接读 JSON 源场景（与浏览器拿到的 JSON 同一形态），用于和接口返回深比对。 */
function loadSourceScene(id: string): unknown {
  const file = path.join(REPO_ROOT, 'content', 'scenes', `${id}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
}

test('GET /api/v1/categories 返回 3 个分类且 sceneIds 正确', async () => {
  const res = await fetch(`${baseUrl}/api/v1/categories`);

  assert.equal(res.status, 200);

  const body = (await res.json()) as {
    ok: boolean;
    data: { key: string; sceneIds: string[]; sceneCount: number }[];
  };

  assert.equal(body.ok, true);
  assert.deepEqual(
    body.data.map((category) => category.key),
    ['travel', 'it', 'daily']
  );
  assert.deepEqual(
    body.data.map((category) => category.sceneIds),
    [['hotel-check-in'], ['it-dialpad-search'], []]
  );
  assert.deepEqual(
    body.data.map((category) => category.sceneCount),
    [1, 1, 0]
  );
});

test('GET /api/v1/scenes/:id 与 content/scenes/<id>.json 逐字段一致', async () => {
  for (const id of ['hotel-check-in', 'it-dialpad-search']) {
    const res = await fetch(`${baseUrl}/api/v1/scenes/${id}`);

    assert.equal(res.status, 200);

    const body = (await res.json()) as { ok: boolean; data: unknown };
    assert.deepEqual(body.data, loadSourceScene(id), `场景 ${id} 与 JSON 源不一致`);
  }
});

test('GET /api/v1/scenes/不存在 返回 404 且 error.code 为 NOT_FOUND', async () => {
  const res = await fetch(`${baseUrl}/api/v1/scenes/nope`);

  assert.equal(res.status, 404);

  const body = (await res.json()) as { ok: boolean; error: { code: string } };
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'NOT_FOUND');
});

test('GET /api/v1/scenes?q=酒店 能筛出 hotel-check-in', async () => {
  const res = await fetch(`${baseUrl}/api/v1/scenes?q=${encodeURIComponent('酒店')}`);

  assert.equal(res.status, 200);

  const body = (await res.json()) as { ok: boolean; data: { id: string }[] };
  assert.deepEqual(
    body.data.map((scene) => scene.id),
    ['hotel-check-in']
  );
});

test('GET /api/v1/lexicon 返回完整词库（公开、glossary 24 / common 279）', async () => {
  const res = await fetch(`${baseUrl}/api/v1/lexicon`);

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);

  const body = (await res.json()) as {
    ok: boolean;
    data: {
      glossary: Record<
        string,
        {
          phonetic?: string;
          pos?: string;
          meaning: { zh: string; en: string };
          collocations?: { en: string; zh?: string }[];
        }
      >;
      common: Record<string, string>;
    };
  };

  assert.equal(body.ok, true);
  assert.equal(Object.keys(body.data.glossary).length, 24);
  assert.equal(Object.keys(body.data.common).length, 279);

  const reservation = body.data.glossary['reservation'];
  assert.ok(reservation, 'lexicon 里应有 reservation');
  assert.deepEqual(reservation.meaning, {
    zh: '预订（房间、座位等）',
    en: 'a booking made in advance',
  });
  assert.equal(reservation.phonetic, '/ˌrezərˈveɪʃn/');
  assert.equal(reservation.pos, 'n.');
  assert.equal(reservation.collocations?.length, 4);
  assert.equal(body.data.common['have'], '有；拥有；使');
});

test('GET /api/v1/glossary/:word 原有接口保持可用', async () => {
  const res = await fetch(`${baseUrl}/api/v1/glossary/reservation`);

  assert.equal(res.status, 200);

  const body = (await res.json()) as {
    ok: boolean;
    data: { word: string; phonetic?: string; pos?: string; meaning: { zh: string; en: string } };
  };
  assert.equal(body.ok, true);
  assert.equal(body.data.word, 'reservation');
  assert.equal(body.data.phonetic, '/ˌrezərˈveɪʃn/');
  assert.equal(body.data.pos, 'n.');
  assert.equal(body.data.meaning.zh, '预订（房间、座位等）');
});

test('连续导入两次，各表条数不变（幂等），统计与内容基线一致', () => {
  const statsBefore = importContent(db);
  const countsBefore = getContentCounts(db);

  const statsAfter = importContent(db);
  const countsAfter = getContentCounts(db);

  assert.deepEqual(statsAfter, statsBefore);
  assert.deepEqual(countsAfter, countsBefore);

  assert.deepEqual(statsAfter, {
    categories: 3,
    scenes: 2,
    vocabulary: 31,
    // 数据里带英文台词的对话行是 47 行；scene_dialogue 表共 57 行（含 10 个分节标题）
    dialogueLines: 47,
    patterns: 36,
    patternExamples: 72,
    glossaryWords: 24,
    commonWords: 279,
  });

  assert.deepEqual(countsAfter, {
    categories: 3,
    scenes: 2,
    scene_vocabulary: 31,
    scene_dialogue: 57,
    pattern_categories: 10,
    patterns: 36,
    pattern_examples: 72,
    glossary: 24,
    glossary_collocations: 65,
    common_words: 279,
  });
});

test('迁移后 user_version=5、content_meta 表存在且记录了当前内容 hash', () => {
  const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number };
  assert.equal(versionRow.user_version, 5);

  const tableRow = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'content_meta'")
    .get() as { name?: string } | undefined;
  assert.equal(tableRow?.name, 'content_meta');

  const meta = getContentMeta(db);
  assert.ok(meta, '导入后应写入 content_meta');
  assert.equal(meta.hash, loadContent().hash);
  assert.equal(Number.isNaN(Date.parse(meta.importedAt)), false);
});

test('重新导入内容不会删除或修改用户表', () => {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run('keep-me@example.com', 'scrypt$fake', 'Keep Me', now, now);
  const userId = Number(
    (
      db.prepare('SELECT id FROM users WHERE email = ?').get('keep-me@example.com') as {
        id: number;
      }
    ).id
  );
  db.prepare(
    `INSERT INTO user_notes (user_id, scene_id, line_index, text, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, 'hotel-check-in', 0, '我的学习笔记', now, now);

  try {
    importContent(db);

    const user = db.prepare('SELECT email, display_name FROM users WHERE id = ?').get(userId) as
      { email?: string; display_name?: string } | undefined;
    assert.ok(user, '重新导入后用户应仍然存在');
    assert.equal(user.email, 'keep-me@example.com');
    assert.equal(user.display_name, 'Keep Me');

    const note = db.prepare('SELECT text FROM user_notes WHERE user_id = ?').get(userId) as
      { text?: string } | undefined;
    assert.ok(note, '重新导入后用户笔记应仍然存在');
    assert.equal(note.text, '我的学习笔记');
  } finally {
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  }
});
