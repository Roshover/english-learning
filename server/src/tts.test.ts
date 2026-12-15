/**
 * TTS 接口/服务测试。
 *
 * 不加载真实模型：用 fake 引擎 + 临时模型目录（仅用于文件存在性检查）+ 临时缓存目录，
 * 覆盖 voices 形状、参数校验、503 错误码、排队上限、缓存命中/损坏重建、并发去重、
 * 引擎失败不写缓存、模型不可用优先返回 503 等。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import type { TtsEngine } from './tts/engine.js';
import type { TtsAudioChunk } from './tts/engine.js';
import type { TtsLogger } from './tts/service.js';
import { TtsService } from './tts/service.js';
import { parseWav16Mono } from './tts/wav.js';
import { REQUIRED_MODEL_FILES } from './tts/model.js';

const QUIET_LOGGER: TtsLogger = { warn: () => undefined, error: () => undefined };

type GenerateImpl = (text: string, voiceId: string) => Promise<TtsAudioChunk>;

class FakeEngine implements TtsEngine {
  readonly calls: { text: string; voice: string }[] = [];
  private readonly impl: GenerateImpl;

  constructor(impl?: GenerateImpl) {
    this.impl = impl ?? (() => Promise.resolve(makeChunk()));
  }

  async generate(text: string, voiceId: string): Promise<TtsAudioChunk> {
    this.calls.push({ text, voice: voiceId });
    return this.impl(text, voiceId);
  }
}

function makeChunk(): TtsAudioChunk {
  // 480 样本 @ 24kHz = 20ms；常数 0.5 便于校验 16-bit 量化
  return { audio: new Float32Array(480).fill(0.5), samplingRate: 24000 };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function waitFor(condition: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const started = Date.now();
  return new Promise<void>((resolve, reject) => {
    const tick = (): void => {
      if (condition()) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`waitFor 超时：${label}`));
        return;
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createModelFixtures(modelDir: string): void {
  for (const rel of REQUIRED_MODEL_FILES) {
    const file = path.join(modelDir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'fixture');
  }
}

interface TestContext {
  baseUrl: string;
  engine: FakeEngine;
  service: TtsService;
  cacheDir: string;
  modelDir: string;
  close: () => Promise<void>;
}

interface StartServerOptions {
  modelAvailable?: boolean;
  engine?: FakeEngine;
  maxPending?: number;
}

async function startServer(options: StartServerOptions = {}): Promise<TestContext> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rte-tts-test-'));
  const modelDir = path.join(root, 'kokoro-v1.0-en');
  if (options.modelAvailable !== false) createModelFixtures(modelDir);
  const cacheDir = path.join(root, 'tts-cache');
  const engine = options.engine ?? new FakeEngine();
  const service = new TtsService({
    modelDir,
    cacheDir,
    engine,
    maxPending: options.maxPending,
    logger: QUIET_LOGGER,
  });
  const db: DatabaseSync = openDb(':memory:');
  const server: Server = createApp(db, { ttsService: service }).listen(0);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    engine,
    service,
    cacheDir,
    modelDir,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      closeDb(db);
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function ttsUrl(baseUrl: string, voice: string, text: string): string {
  return `${baseUrl}/api/v1/tts?voice=${encodeURIComponent(voice)}&text=${encodeURIComponent(text)}`;
}

interface ErrorEnvelope {
  ok: false;
  error: { code: string; message: string };
}

function listWavFiles(cacheDir: string): string[] {
  if (!fs.existsSync(cacheDir)) return [];
  return fs.readdirSync(cacheDir).filter((name) => name.endsWith('.wav'));
}

test('GET /api/v1/tts/voices：返回 provider / available / 三个白名单声音，且不调用引擎', async () => {
  const ctx = await startServer();
  try {
    const res = await fetch(`${ctx.baseUrl}/api/v1/tts/voices`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);

    const body = (await res.json()) as {
      ok: boolean;
      data: {
        provider: string;
        available: boolean;
        voices: { id: string; name: string; gender: string; lang: string }[];
      };
    };
    assert.equal(body.ok, true);
    assert.equal(body.data.provider, 'kokoro');
    assert.equal(body.data.available, true);
    assert.deepEqual(body.data.voices, [
      { id: 'af_heart', name: 'Heart', gender: 'female', lang: 'en-US' },
      { id: 'am_michael', name: 'Michael', gender: 'male', lang: 'en-US' },
      { id: 'am_puck', name: 'Puck', gender: 'male', lang: 'en-US' },
    ]);

    assert.equal(ctx.engine.calls.length, 0, 'voices 接口不应加载模型/调用引擎');
    assert.equal(fs.existsSync(ctx.cacheDir), false, 'voices 接口不应创建缓存目录');
  } finally {
    await ctx.close();
  }
});

test('模型目录不完整时 voices.available=false，合成返回 503 TTS_UNAVAILABLE 且不调用引擎', async () => {
  const ctx = await startServer({ modelAvailable: false });
  try {
    const vres = await fetch(`${ctx.baseUrl}/api/v1/tts/voices`);
    assert.equal(vres.status, 200);
    const vbody = (await vres.json()) as {
      ok: boolean;
      data: { available: boolean; voices: unknown[] };
    };
    assert.equal(vbody.ok, true);
    assert.equal(vbody.data.available, false);
    assert.equal(vbody.data.voices.length, 3, '不可用时仍列出声音，由前端按 available 处理');

    const res = await fetch(ttsUrl(ctx.baseUrl, 'af_heart', 'Hello.'));
    assert.equal(res.status, 503);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    const body = (await res.json()) as ErrorEnvelope;
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'TTS_UNAVAILABLE');
    assert.ok(body.error.message.length > 0);
    assert.equal(ctx.engine.calls.length, 0);
    assert.equal(listWavFiles(ctx.cacheDir).length, 0);
  } finally {
    await ctx.close();
  }
});

test('GET /api/v1/tts 参数校验：缺 text / 空 / 超长 / 非法 voice / 重复参数 → 400 VALIDATION_ERROR', async () => {
  const ctx = await startServer();
  try {
    const cases: { label: string; query: string }[] = [
      { label: '缺少 text', query: 'voice=af_heart' },
      { label: 'text 为空', query: 'voice=af_heart&text=' },
      { label: 'text 全空白', query: 'voice=af_heart&text=%20%20%20' },
      { label: 'text 超长', query: `voice=af_heart&text=${'a'.repeat(401)}` },
      { label: 'voice 非法', query: 'voice=af_bella&text=Hello.' },
      { label: 'voice 缺失', query: 'text=Hello.' },
      { label: 'voice 重复', query: 'voice=af_heart&voice=am_puck&text=Hello.' },
      { label: 'text 重复', query: 'voice=af_heart&text=a&text=b' },
    ];

    for (const item of cases) {
      const res = await fetch(`${ctx.baseUrl}/api/v1/tts?${item.query}`);
      assert.equal(res.status, 400, `${item.label} 应返回 400`);
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
      const body = (await res.json()) as ErrorEnvelope;
      assert.equal(body.ok, false, item.label);
      assert.equal(body.error.code, 'VALIDATION_ERROR', item.label);
      assert.ok(body.error.message.length > 0, item.label);
    }

    assert.equal(ctx.engine.calls.length, 0, '校验失败不应调用引擎');
    assert.equal(listWavFiles(ctx.cacheDir).length, 0);
  } finally {
    await ctx.close();
  }
});

test('合成成功返回 16-bit PCM 单声道 24kHz WAV；二次请求命中缓存且不再调用引擎', async () => {
  const ctx = await startServer();
  try {
    const text = 'Hello, world! 50% & more?';
    const url = ttsUrl(ctx.baseUrl, 'af_heart', text);

    const res1 = await fetch(url);
    assert.equal(res1.status, 200);
    assert.match(res1.headers.get('content-type') ?? '', /^audio\/wav/);
    const buf1 = Buffer.from(await res1.arrayBuffer());
    assert.equal(res1.headers.get('content-length'), String(buf1.length));
    assert.equal(res1.headers.get('x-tts-cache'), 'miss');
    assert.equal(res1.headers.get('cache-control'), 'public, max-age=86400');

    const info = parseWav16Mono(buf1, 24000);
    assert.ok(info, '返回值应是合法的 16-bit PCM 单声道 24kHz WAV');
    assert.equal(info.channels, 1);
    assert.equal(info.bitsPerSample, 16);
    assert.equal(info.sampleRate, 24000);
    assert.equal(info.frames, 480);
    assert.equal(buf1.readInt16LE(44), Math.round(0.5 * 0x7fff));

    assert.equal(ctx.engine.calls.length, 1);
    assert.deepEqual(ctx.engine.calls[0], { text, voice: 'af_heart' }, 'URL 解码后应还原完整文本');
    assert.equal(listWavFiles(ctx.cacheDir).length, 1, '应写入一个 .wav 缓存文件');

    const res2 = await fetch(url);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get('x-tts-cache'), 'hit');
    const buf2 = Buffer.from(await res2.arrayBuffer());
    assert.ok(buf1.equals(buf2), '缓存命中应返回完全相同的字节');
    assert.equal(ctx.engine.calls.length, 1, '缓存命中不应再次调用引擎');

    // 文本首尾空白会被 trim 后再合成/缓存；单测其余两个声音也能被接受
    const trimmed = await fetch(ttsUrl(ctx.baseUrl, 'am_puck', '  Padded text.  '));
    assert.equal(trimmed.status, 200);
    const lastCall = ctx.engine.calls[ctx.engine.calls.length - 1];
    assert.deepEqual(lastCall, { text: 'Padded text.', voice: 'am_puck' });

    // 400 字符边界可接受（超长 401 已在上面拒绝）
    const boundary = await fetch(ttsUrl(ctx.baseUrl, 'am_michael', 'a'.repeat(400)));
    assert.equal(boundary.status, 200);
  } finally {
    await ctx.close();
  }
});

test('缓存文件损坏/截断时按未命中处理并重新生成覆盖', async () => {
  const ctx = await startServer();
  try {
    const text = 'Cache me twice.';
    const url = ttsUrl(ctx.baseUrl, 'am_michael', text);

    const first = await fetch(url);
    assert.equal(first.status, 200);
    const firstBuf = Buffer.from(await first.arrayBuffer());
    const files = listWavFiles(ctx.cacheDir);
    assert.equal(files.length, 1);
    const cacheFile = path.join(ctx.cacheDir, files[0] as string);

    // 1) 写坏文件（不是 WAV）
    fs.writeFileSync(cacheFile, Buffer.from('this is not a wav file'));
    const second = await fetch(url);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-tts-cache'), 'miss');
    const secondBuf = Buffer.from(await second.arrayBuffer());
    assert.ok(secondBuf.equals(firstBuf));
    assert.equal(ctx.engine.calls.length, 2, '损坏缓存应按未命中重新合成');
    assert.ok(fs.readFileSync(cacheFile).equals(firstBuf), '重建后应覆盖为完整 WAV');

    // 2) 截断成半个合法 WAV
    fs.writeFileSync(cacheFile, firstBuf.subarray(0, 60));
    const third = await fetch(url);
    assert.equal(third.status, 200);
    assert.equal(third.headers.get('x-tts-cache'), 'miss');
    assert.equal(ctx.engine.calls.length, 3);
    assert.ok(fs.readFileSync(cacheFile).equals(firstBuf));
  } finally {
    await ctx.close();
  }
});

test('相同参数的并发请求复用同一个 in-flight 合成，只调用一次引擎', async () => {
  const gate = deferred();
  const engine = new FakeEngine(async () => {
    await gate.promise;
    return makeChunk();
  });
  const ctx = await startServer({ engine });
  try {
    const url = ttsUrl(ctx.baseUrl, 'af_heart', 'Concurrent same text.');
    const p1 = fetch(url);
    const p2 = fetch(url);

    await waitFor(() => engine.calls.length === 1, 5000, '引擎第一次被调用');
    await sleep(100); // 让第二个请求也走到 in-flight 检查
    assert.equal(engine.calls.length, 1);
    gate.resolve();

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const [b1, b2] = [Buffer.from(await r1.arrayBuffer()), Buffer.from(await r2.arrayBuffer())];
    assert.ok(b1.equals(b2));
    assert.equal(engine.calls.length, 1, '相同 cache key 的并发请求只合成一次');
  } finally {
    gate.resolve();
    await ctx.close();
  }
});

test('排队超过上限时返回 503 TTS_BUSY，其余请求在队列释放后正常返回', async () => {
  const gate = deferred();
  const engine = new FakeEngine(async () => {
    await gate.promise;
    return makeChunk();
  });
  const maxPending = 2;
  const ctx = await startServer({ engine, maxPending });
  try {
    const texts = ['busy-1', 'busy-2', 'busy-3', 'busy-4'];
    const responses = Promise.all(
      texts.map((text) => fetch(ttsUrl(ctx.baseUrl, 'af_heart', text)))
    );

    // 1 条正在合成 + 2 条排队；等排队满后再放行
    await waitFor(() => ctx.service.pendingCount === maxPending, 5000, '队列排满');
    await sleep(150);
    assert.equal(ctx.service.pendingCount, maxPending);
    gate.resolve();

    const results = await responses;
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 200, 200, 503]);

    const busy = results.find((r) => r.status === 503);
    assert.ok(busy);
    const body = (await busy.json()) as ErrorEnvelope;
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'TTS_BUSY');
    assert.equal(engine.calls.length, 3, '排队的 3 条应正常合成，不包含被拒绝的那条');
    assert.equal(listWavFiles(ctx.cacheDir).length, 3);
  } finally {
    gate.resolve();
    await ctx.close();
  }
});

test('引擎失败返回 500 TTS_FAILED 且不写缓存；后续请求可重试成功', async () => {
  let shouldFail = true;
  const engine = new FakeEngine(async () => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error('synthetic engine failure');
    }
    return makeChunk();
  });
  const ctx = await startServer({ engine });
  try {
    const url = ttsUrl(ctx.baseUrl, 'am_michael', 'Please retry me.');
    const first = await fetch(url);
    assert.equal(first.status, 500);
    const body = (await first.json()) as ErrorEnvelope;
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'TTS_FAILED');
    assert.equal(listWavFiles(ctx.cacheDir).length, 0, '合成失败不应写缓存');

    const second = await fetch(url);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get('x-tts-cache'), 'miss');
    assert.equal(engine.calls.length, 2);
    assert.equal(listWavFiles(ctx.cacheDir).length, 1);
  } finally {
    await ctx.close();
  }
});

test('模型文件不可用时即使磁盘已有同文本缓存也返回 503 TTS_UNAVAILABLE', async () => {
  const ctx = await startServer();
  try {
    const url = ttsUrl(ctx.baseUrl, 'af_heart', 'Model disappeared.');
    const first = await fetch(url);
    assert.equal(first.status, 200);
    assert.equal(ctx.engine.calls.length, 1);

    fs.rmSync(ctx.modelDir, { recursive: true, force: true });

    const voices = await fetch(`${ctx.baseUrl}/api/v1/tts/voices`);
    const vbody = (await voices.json()) as { data: { available: boolean } };
    assert.equal(vbody.data.available, false);

    const second = await fetch(url);
    assert.equal(second.status, 503);
    const body = (await second.json()) as ErrorEnvelope;
    assert.equal(body.error.code, 'TTS_UNAVAILABLE');
    assert.equal(ctx.engine.calls.length, 1, '模型不可用时不应尝试调用引擎');
  } finally {
    await ctx.close();
  }
});
