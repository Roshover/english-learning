/**
 * 内容层测试：用临时数据库验证「导入 → 接口」整条链路。
 *
 * 覆盖：
 *   1) 分类接口返回 3 个分类，sceneIds 正确
 *   2) 单个场景接口的返回对象与 data/scenes/<id>.js 深比对完全一致
 *   3) 不存在的场景 → 404 JSON
 *   4) 关键词搜索（中文）能筛出对应场景
 *   5) 连续导入两次，各表条数不变（幂等）
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { getContentCounts } from './repositories/contentRepo.js';
import { importContent } from './scripts/import-content.js';

/** 仓库根目录（data/ 所在层）。本文件在 server/src 下，往上一级是 server，再上一级是仓库根。 */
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

/**
 * 用 vm 沙箱加载源场景文件，拿到浏览器里 window.RTE_SCENES[id] 那个对象。
 * vm 里造出来的对象属于另一个 realm（原型和当前进程不同），
 * 所以先 JSON 序列化再解析一次，这样和「HTTP 返回的 JSON」是同一形态，可以深比对。
 */
function loadSourceScene(id: string): unknown {
  const sandbox = { window: {} as Record<string, unknown>, console };
  vm.createContext(sandbox);

  const file = path.join(REPO_ROOT, 'data', 'scenes', `${id}.js`);
  vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });

  const registry = sandbox.window['RTE_SCENES'] as Record<string, unknown> | undefined;
  return JSON.parse(JSON.stringify(registry?.[id]));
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

test('GET /api/v1/scenes/hotel-check-in 与源文件逐字段一致', async () => {
  const res = await fetch(`${baseUrl}/api/v1/scenes/hotel-check-in`);

  assert.equal(res.status, 200);

  const body = (await res.json()) as { ok: boolean; data: unknown };
  assert.deepEqual(body.data, loadSourceScene('hotel-check-in'));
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

test('连续导入两次，各表条数不变（幂等）', () => {
  const statsBefore = importContent(db);
  const countsBefore = getContentCounts(db);

  const statsAfter = importContent(db);
  const countsAfter = getContentCounts(db);

  assert.deepEqual(countsAfter, countsBefore);
  assert.deepEqual(statsAfter, statsBefore);
  assert.equal(countsAfter['scenes'], 2);
  assert.equal(countsAfter['scene_dialogue'], 57);
});
