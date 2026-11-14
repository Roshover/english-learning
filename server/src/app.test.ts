/**
 * 冒烟测试：验证 app 能被造出来、健康检查通、404 是 JSON 且 code 正确。
 * 用 Node 内置 node:test + node:assert，不引入任何测试框架依赖。
 * 数据库用内存库（':memory:'），不落任何文件。
 */

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';

let db: DatabaseSync;
let server: Server;
let baseUrl = '';

// 端口 0 = 让操作系统分配一个空闲端口，测试之间不会抢端口。
before(async () => {
  db = openDb(':memory:');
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
});

test('GET /healthz 返回 200 且 body 为 {"ok":true}', async () => {
  const res = await fetch(`${baseUrl}/healthz`);

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('GET /nope 返回 404 且 error.code 为 NOT_FOUND', async () => {
  const res = await fetch(`${baseUrl}/nope`);

  assert.equal(res.status, 404);

  const body = (await res.json()) as { ok: boolean; error: { code: string } };
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'NOT_FOUND');
});
