/**
 * 静态托管的安全回归测试。
 *
 * 背景：express.static 内部用 path.join 拼路径，而 Windows 上 '\' 与 '/' 等价，
 * 所以 `/server%5cpackage.json` 这类请求会被解析成 server\package.json 并返回文件内容。
 * 这里用 node:http 原样发送路径（fetch 会规范化 ../ 和反斜杠，测不出真实攻击面），
 * 逐个验证私有路径全部 404、且响应里没有任何文件内容。
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';

let db: DatabaseSync;
let server: Server;
let port = 0;

before(async () => {
  db = openDb(':memory:');
  server = createApp(db).listen(0);
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });

  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  closeDb(db);
});

interface RawResponse {
  status: number;
  body: string;
  contentType: string;
}

/** 按原始字节发请求，不做任何 URL 规范化。 */
function rawGet(rawPath: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => {
        const header = res.headers['content-type'];
        resolve({
          status: res.statusCode ?? 0,
          body,
          contentType: typeof header === 'string' ? header : '',
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/** 这些字符串只可能来自文件内容，正常 404 JSON 里不会出现。 */
const LEAK_MARKERS = [
  '"name": "real-talk-english-server"', // server/package.json
  '"lockfileVersion"', // server/package-lock.json
  '[core]', // .git/config
  'SQLite format 3', // *.db
  'JWT_SECRET', // .env / .env.example
];

/** 全部私有路径向量：目录遍历、反斜杠、编码变体、大小写、NTFS 花招。 */
const PRIVATE_VECTORS = [
  '/server/package.json',
  '/server%5cpackage.json',
  '/server%5Cpackage.json',
  '/server\\package.json',
  '/server%5Cpackage-lock.json',
  '/data%5c..%5cserver%5cpackage.json',
  '/data/../server/package.json',
  '/%2e%2e/server/package.json',
  '/%2e/server/package.json',
  '/server%2fpackage.json',
  '//server/package.json',
  '/SERVER/package.json',
  '/server./package.json',
  '/./server/package.json',
  '/css/../server/package.json',
  '/node_modules/express/package.json',
  '/.git/config',
  '/.env',
  '/server/data/app.db',
  '/server/package.json%00.png',
  '/server/package.json::$DATA',
];

test('私有路径全部 404 且不泄漏任何文件内容', async () => {
  for (const vector of PRIVATE_VECTORS) {
    const res = await rawGet(vector);

    assert.equal(res.status, 404, `向量 ${vector} 期望 404，实际 ${res.status}`);
    assert.match(
      res.contentType,
      /application\/json/,
      `向量 ${vector} 期望返回 JSON，实际 ${res.contentType}`
    );

    for (const marker of LEAK_MARKERS) {
      assert.equal(
        res.body.includes(marker),
        false,
        `向量 ${vector} 泄漏了文件内容标记：${marker}`
      );
    }

    assert.equal(
      res.body.includes('"code":"NOT_FOUND"'),
      true,
      `向量 ${vector} 的 404 响应不是统一错误格式`
    );
  }

  console.log(`[security] ${PRIVATE_VECTORS.length} 个私有路径向量全部 404，无内容泄漏`);
});

test('正常静态资源仍然可以访问（防止把静态托管改坏）', async () => {
  const cases: { path: string; marker: string }[] = [
    { path: '/', marker: '<!DOCTYPE html>' },
    { path: '/index.html', marker: '<!DOCTYPE html>' },
    { path: '/css/style.css', marker: '实战英语' },
    { path: '/js/app.js', marker: 'use strict' },
    { path: '/content/scenes-index.json', marker: '"key": "travel"' },
    { path: '/content/scenes/hotel-check-in.json', marker: '"id": "hotel-check-in"' },
  ];

  for (const { path, marker } of cases) {
    const res = await rawGet(path);

    assert.equal(res.status, 200, `正常资源 ${path} 期望 200，实际 ${res.status}`);
    assert.equal(res.body.includes(marker), true, `正常资源 ${path} 内容里缺少 ${marker}`);
  }
});

test('内容接口在收紧静态托管后仍然正常', async () => {
  const res = await rawGet('/api/v1/categories');

  assert.equal(res.status, 200);
  assert.match(res.contentType, /application\/json/);
  assert.equal(res.body.includes('"ok":true'), true);
});
