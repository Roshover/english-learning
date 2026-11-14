/**
 * 词典服务端测试：导入 → 查词（精确 / 词形 / 变体）→ 随机取词 → 幂等。
 *
 * 断言口径尽量贴近旧客户端（js/dict.js）：
 *   - did → do、reservations → reservation 是词形表命中；
 *   - thresholded → threshold 是规则变形命中；
 *   - running 本身就是一个词条，精确命中优先（与旧客户端 matchDict 的顺序一致）。
 */

import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { getDictionaryCounts } from './repositories/dictionaryRepo.js';
import { importDict } from './scripts/import-dict.js';

let db: DatabaseSync;
let server: Server;
let baseUrl = '';

before(async () => {
  db = openDb(':memory:');
  importDict(db);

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

interface DictionaryBody {
  ok: boolean;
  data: {
    query: string;
    word: string;
    phonetic?: string;
    translationZh: string;
    matchedBy: string;
  };
}

async function fetchWord(word: string): Promise<{ status: number; body: DictionaryBody }> {
  const res = await fetch(`${baseUrl}/api/v1/dictionary/${encodeURIComponent(word)}`);
  return { status: res.status, body: (await res.json()) as DictionaryBody };
}

test('导入后词条与变形数量正常，且重复导入幂等', () => {
  const first = importDict(db);
  const countsAfterFirst = getDictionaryCounts(db);

  assert.equal(countsAfterFirst.entries, first.entries);
  assert.equal(countsAfterFirst.forms, first.forms);
  assert.ok(countsAfterFirst.entries >= 10000, `词条数偏少：${countsAfterFirst.entries}`);
  assert.ok(countsAfterFirst.forms >= 10000, `变形数偏少：${countsAfterFirst.forms}`);

  const second = importDict(db);
  assert.deepEqual(getDictionaryCounts(db), countsAfterFirst);
  assert.deepEqual(second, first);
});

test('精确命中：resilient', async () => {
  const { status, body } = await fetchWord('resilient');

  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.word, 'resilient');
  assert.equal(body.data.query, 'resilient');
  assert.equal(body.data.matchedBy, 'exact');
  assert.ok(body.data.translationZh.length > 0);
  assert.ok(typeof body.data.phonetic === 'string' && body.data.phonetic.length > 0);
});

test('词形还原：did→do、reservations→reservation、runs→run', async () => {
  const cases = [
    { query: 'did', word: 'do' },
    { query: 'reservations', word: 'reservation' },
    { query: 'runs', word: 'run' },
  ];

  for (const item of cases) {
    const { status, body } = await fetchWord(item.query);
    assert.equal(status, 200, `${item.query} 期望 200`);
    assert.equal(body.data.word, item.word, `${item.query} 期望还原为 ${item.word}`);
    assert.equal(body.data.matchedBy, 'form');
  }
});

test('规则变形命中：thresholded→threshold', async () => {
  const { status, body } = await fetchWord('thresholded');

  assert.equal(status, 200);
  assert.equal(body.data.word, 'threshold');
  assert.equal(body.data.matchedBy, 'variant');
});

test('精确优先于规则变形：running 命中自身词条（与旧客户端一致）', async () => {
  const { status, body } = await fetchWord('running');

  assert.equal(status, 200);
  assert.equal(body.data.word, 'running');
  assert.equal(body.data.matchedBy, 'exact');
});

test('查询词会归一化：大小写 / 标点都不影响', async () => {
  const upper = await fetchWord('Resilient');
  assert.equal(upper.status, 200);
  assert.equal(upper.body.data.query, 'resilient');
  assert.equal(upper.body.data.word, 'resilient');

  const punctuated = await fetchWord('resilient!');
  assert.equal(punctuated.status, 200);
  assert.equal(punctuated.body.data.query, 'resilient');
});

test('音标为空时省略 phonetic 字段（不返回 null）', async () => {
  const { status, body } = await fetchWord('sales');

  assert.equal(status, 200);
  assert.equal(body.data.word, 'sales');
  assert.equal('phonetic' in body.data, false);
});

test('查不到的词返回 404 JSON', async () => {
  const { status, body } = await fetchWord('zzzznotaword');

  assert.equal(status, 404);
  assert.equal(body.ok, false);
  const error = (body as unknown as { error: { code: string } }).error;
  assert.equal(error.code, 'NOT_FOUND');
});

test('随机取词 5 次，每次 4 个且都符合过滤规则', async () => {
  // 与旧客户端 randomWords 完全相同的过滤规则
  const PROPER_NOUN_RE =
    /^[a-z]?\.\s*[一-鿿]*[·•]|人名|地名|姓氏|城市|国家|州名|县名|岛名|山名|河名|湖名|海名|港名|纳粹|王朝|朝代/;

  for (let round = 0; round < 5; round += 1) {
    const res = await fetch(`${baseUrl}/api/v1/dictionary/random?count=4`);
    assert.equal(res.status, 200);

    const body = (await res.json()) as {
      ok: boolean;
      data: { word: string; phonetic?: string; translationZh: string }[];
    };

    assert.equal(body.ok, true);
    assert.equal(body.data.length, 4, `第 ${round + 1} 次随机结果不是 4 个`);

    const seen = new Set<string>();
    for (const item of body.data) {
      assert.match(item.word, /^[a-z]{3,15}$/, `词形不合法：${item.word}`);
      assert.ok(item.translationZh.length >= 4, `释义过短：${item.word}`);
      assert.equal(/^n\.\s*$/.test(item.translationZh), false, `释义只有词性：${item.word}`);
      assert.equal(
        PROPER_NOUN_RE.test(item.translationZh),
        false,
        `命中专有名词规则：${item.word}`
      );
      assert.equal(seen.has(item.word), false, `同一批出现重复词：${item.word}`);
      seen.add(item.word);
    }
  }
});

test('count 参数非法 / 越界都不会报 500', async () => {
  const expected: { query: string; count: number }[] = [
    { query: 'count=0', count: 4 }, // 0 非法 → 默认 4
    { query: 'count=999', count: 20 }, // 越界 → 上限 20
    { query: 'count=abc', count: 4 }, // 非数字 → 默认 4
    { query: 'count=-3', count: 4 }, // 负数 → 默认 4
    { query: '', count: 4 }, // 缺省 → 默认 4
  ];

  for (const item of expected) {
    const res = await fetch(`${baseUrl}/api/v1/dictionary/random?${item.query}`);
    assert.equal(res.status, 200, `${item.query} 期望 200`);

    const body = (await res.json()) as { data: unknown[] };
    assert.equal(body.data.length, item.count, `${item.query} 期望 ${item.count} 个`);
  }
});
