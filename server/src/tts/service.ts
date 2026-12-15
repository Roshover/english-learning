/**
 * TTS 业务服务：参数校验 → 缓存 → 排队/去重 → 调引擎 → 转 WAV → 写缓存。
 *
 * 与路由层分离：路由只做查询参数解析和 HTTP 响应（音频字节 / 错误信封），
 * 这里不关心 Express。引擎/模型目录/缓存目录/队列上限都可注入，便于测试用 fake。
 */

import { config } from '../env.js';
import { computeTtsCacheKey, TtsDiskCache, TTS_SAMPLE_RATE } from './cache.js';
import { KokoroEngine } from './engine.js';
import type { TtsEngine } from './engine.js';
import { TtsError } from './errors.js';
import { isModelAvailable } from './model.js';
import { TtsQueue } from './queue.js';
import { encodeWav16Mono } from './wav.js';
import {
  findTtsVoice,
  TTS_DTYPE,
  TTS_MAX_TEXT_LENGTH,
  TTS_MODEL_ID,
  TTS_PROVIDER,
  TTS_VOICES,
} from './voices.js';
import type { TtsVoiceInfo } from './voices.js';

/** 默认最多允许 16 条请求排队（不含正在合成的 1 条），超出返回 503 TTS_BUSY。 */
export const DEFAULT_MAX_PENDING = 16;

export interface TtsLogger {
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface TtsServiceOptions {
  /** 模型目录；默认取 config.ttsModelDir（server/models/kokoro-v1.0-en） */
  modelDir?: string;
  /** 磁盘缓存目录；默认取 config.ttsCacheDir（server/data/tts-cache） */
  cacheDir?: string;
  /** 可替换引擎（测试用 fake）；默认 KokoroEngine（懒加载） */
  engine?: TtsEngine;
  /** 排队上限；默认 16 */
  maxPending?: number;
  logger?: TtsLogger;
}

export interface TtsVoiceStatus {
  provider: typeof TTS_PROVIDER;
  /** 模型必需文件是否齐全（只看文件，不加载模型、不联网） */
  available: boolean;
  model: string;
  dtype: string;
  voices: TtsVoiceInfo[];
}

export interface TtsSynthesisResult {
  wav: Buffer;
  /** true = 命中磁盘缓存；false = 本次真实调用引擎生成 */
  cached: boolean;
  /** 缓存 key（sha256 hex） */
  key: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class TtsService {
  readonly modelDir: string;
  readonly cacheDir: string;
  readonly maxPending: number;

  private readonly engine: TtsEngine;
  private readonly cache: TtsDiskCache;
  private readonly queue: TtsQueue;
  private readonly logger: TtsLogger;
  private readonly inflight = new Map<string, Promise<TtsSynthesisResult>>();
  private unavailableWarned = false;

  constructor(options: TtsServiceOptions = {}) {
    this.modelDir = options.modelDir ?? config.ttsModelDir;
    this.cacheDir = options.cacheDir ?? config.ttsCacheDir;
    this.maxPending = options.maxPending ?? DEFAULT_MAX_PENDING;
    this.engine = options.engine ?? new KokoroEngine({ modelDir: this.modelDir });
    this.cache = new TtsDiskCache(this.cacheDir);
    this.queue = new TtsQueue(this.maxPending);
    this.logger = options.logger ?? console;
  }

  /** 模型文件是否齐全；不加载模型、不联网。 */
  isAvailable(): boolean {
    return isModelAvailable(this.modelDir);
  }

  /** 当前排队数（不含正在合成的那条）；诊断/测试用。 */
  get pendingCount(): number {
    return this.queue.pendingCount;
  }

  /** `/tts/voices` 的数据；同样不触发模型加载。 */
  getVoicesStatus(): TtsVoiceStatus {
    return {
      provider: TTS_PROVIDER,
      available: this.isAvailable(),
      model: TTS_MODEL_ID,
      dtype: TTS_DTYPE,
      voices: TTS_VOICES.map((voice) => ({ ...voice })),
    };
  }

  /**
   * 校验 voice / text 并合成（或读缓存）。
   * 失败抛 TtsError（VALIDATION_ERROR / TTS_UNAVAILABLE / TTS_BUSY / TTS_FAILED）。
   */
  async synthesize(voiceId: string, text: string): Promise<TtsSynthesisResult> {
    const { voice, text: normalized } = this.validate(voiceId, text);
    const key = computeTtsCacheKey(voice.id, normalized);

    // 1) 模型文件不齐：一律 503（即使磁盘上有旧缓存也不返回，避免“模型不可用却看似可用”）。
    //    这里只做文件 stat，不加载模型；后续缓存命中仍不会触发模型加载。
    if (!this.isAvailable()) {
      this.warnUnavailableOnce();
      throw new TtsError('TTS_UNAVAILABLE', 503, '本地语音模型未就绪');
    }

    // 2) 缓存命中：直接返回，不进队列、不加载模型
    const cached = await this.cache.read(key);
    if (cached) {
      return { wav: cached, cached: true, key };
    }

    // 3) 相同 key 已有合成在进行：复用同一个 Promise，避免重复推理
    const existing = this.inflight.get(key);
    if (existing) {
      return existing;
    }

    const task = this.generateAndStore(key, voice.id, normalized).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private validate(voiceId: string, text: string): { voice: TtsVoiceInfo; text: string } {
    const voice = typeof voiceId === 'string' ? findTtsVoice(voiceId) : undefined;
    if (!voice) {
      throw new TtsError('VALIDATION_ERROR', 400, '不支持的 voice 参数');
    }
    const normalized = typeof text === 'string' ? text.trim() : '';
    if (normalized === '') {
      throw new TtsError('VALIDATION_ERROR', 400, 'text 不能为空');
    }
    if (normalized.length > TTS_MAX_TEXT_LENGTH) {
      throw new TtsError('VALIDATION_ERROR', 400, `text 过长（最多 ${TTS_MAX_TEXT_LENGTH} 字符）`);
    }
    return { voice, text: normalized };
  }

  private warnUnavailableOnce(): void {
    if (this.unavailableWarned) return;
    this.unavailableWarned = true;
    this.logger.warn(
      `[tts] 本地模型文件不完整或不存在：${this.modelDir}；合成接口将返回 503 TTS_UNAVAILABLE`
    );
  }

  private async generateAndStore(
    key: string,
    voiceId: string,
    text: string
  ): Promise<TtsSynthesisResult> {
    return this.queue.run(async () => {
      // 排队期间可能已被预热脚本/其他进程写入缓存，再查一次避免重复合成
      const raced = await this.cache.read(key);
      if (raced) {
        return { wav: raced, cached: true, key };
      }

      let chunk;
      try {
        chunk = await this.engine.generate(text, voiceId);
      } catch (error) {
        throw this.mapEngineError(error, voiceId);
      }

      if (!(chunk.audio instanceof Float32Array) || chunk.audio.length === 0) {
        this.logger.error(`[tts] 引擎返回了空音频（voice=${voiceId}）`);
        throw new TtsError('TTS_FAILED', 500, '本地语音合成失败，请稍后重试');
      }

      const samplingRate =
        Number.isFinite(chunk.samplingRate) && chunk.samplingRate > 0
          ? chunk.samplingRate
          : TTS_SAMPLE_RATE;

      let wav: Buffer;
      try {
        wav = encodeWav16Mono(chunk.audio, samplingRate);
      } catch (error) {
        this.logger.error(`[tts] WAV 编码失败：${errorMessage(error)}`);
        throw new TtsError('TTS_FAILED', 500, '本地语音合成失败，请稍后重试');
      }

      try {
        await this.cache.write(key, wav);
      } catch (error) {
        // 缓存写失败不影响本次返回；下次请求会重新合成
        this.logger.warn(`[tts] 写入缓存失败（本次仍返回音频）：${errorMessage(error)}`);
      }

      return { wav, cached: false, key };
    });
  }

  private mapEngineError(error: unknown, voiceId: string): TtsError {
    if (error instanceof TtsError) {
      // 模型加载失败 / 队列满 / 合成失败：只把安全文案给到调用方，细节留在日志
      this.logger.error(`[tts] 合成失败（voice=${voiceId}）：${error.code} ${error.message}`);
      return error;
    }
    this.logger.error(`[tts] 合成失败（voice=${voiceId}）：${errorMessage(error)}`);
    return new TtsError('TTS_FAILED', 500, '本地语音合成失败，请稍后重试');
  }
}
