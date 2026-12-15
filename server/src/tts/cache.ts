/**
 * TTS 磁盘缓存。
 *
 * - 目录默认 `server/data/tts-cache/`（可用 TTS_CACHE_DIR 覆盖，已 gitignore）；
 * - key = sha256(provider/model/dtype/voice/speed/text/格式版本)，每个 key 一个 `.wav`；
 * - 写入走「临时文件 + rename」原子替换，避免半截文件被后续请求读到；
 * - 读取时校验 WAV 头，损坏/截断的文件按未命中处理（下次合成后覆盖重建）。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { TTS_DTYPE, TTS_MODEL_ID, TTS_PROVIDER, TTS_SPEED } from './voices.js';
import { parseWav16Mono } from './wav.js';

/** 缓存格式版本：WAV 编码或 key 组成变化时递增，旧缓存自然失效。 */
const CACHE_KEY_VERSION = 1;

/** 缓存文件固定采样率（与 Kokoro 输出一致）。 */
export const TTS_SAMPLE_RATE = 24000;

/** 计算缓存 key（sha256 hex）。voice 必须是白名单 id，text 已 trim。 */
export function computeTtsCacheKey(voice: string, text: string): string {
  const payload = JSON.stringify({
    v: CACHE_KEY_VERSION,
    provider: TTS_PROVIDER,
    model: TTS_MODEL_ID,
    dtype: TTS_DTYPE,
    voice,
    speed: TTS_SPEED,
    format: 'wav16-mono',
    text,
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export class TtsDiskCache {
  constructor(readonly dir: string) {}

  filePathFor(key: string): string {
    return path.join(this.dir, `${key}.wav`);
  }

  /**
   * 读缓存；不存在/读取失败/文件损坏/格式不符都返回 null（不抛异常），
   * 由调用方重新合成并覆盖。
   */
  async read(key: string): Promise<Buffer | null> {
    const file = this.filePathFor(key);
    let data: Buffer;
    try {
      data = await fs.promises.readFile(file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        console.warn(`[tts] 读取缓存失败，按未命中处理：${file}（${String(code)}）`);
      }
      return null;
    }
    // 采样率以实际写入为准（Kokoro 目前是 24kHz），这里只校验通用 16-bit PCM 单声道格式
    const info = parseWav16Mono(data);
    if (info === null) {
      console.warn(`[tts] 缓存文件损坏或格式不符，重新生成：${file}`);
      return null;
    }
    return data;
  }

  /** 原子写入：先写同目录临时文件，再 rename 到最终路径。 */
  async write(key: string, data: Buffer): Promise<void> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const finalPath = this.filePathFor(key);
    const tempPath = path.join(
      this.dir,
      `.${key}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    );
    try {
      await fs.promises.writeFile(tempPath, data);
      await fs.promises.rename(tempPath, finalPath);
    } catch (error) {
      try {
        await fs.promises.unlink(tempPath);
      } catch {
        // 临时文件可能根本没创建成功，忽略清理失败
      }
      throw error;
    }
  }
}
