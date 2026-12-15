/**
 * Kokoro 推理引擎（懒加载）。
 *
 * 关键点：
 *   - `import('kokoro-js')` / `import('@huggingface/transformers')` 直到首次合成才执行，
 *     服务启动、路由创建、`/tts/voices` 都不会加载模型、不占推理内存；
 *   - 强制 `env.allowRemoteModels = false`、`env.localModelPath` 指向本地模型父目录、
 *     关闭 FSCache/浏览器缓存，保证运行时绝不联网下载；
 *   - 加载失败会清空缓存 Promise，后续请求可以重试；
 *   - 生成结果直接返回 Float32Array 样本 + 采样率，WAV 转换在 service 层做。
 */

import path from 'node:path';
import { TtsError } from './errors.js';
import { findMissingModelFiles, toPosixPath } from './model.js';
import { TTS_DTYPE, TTS_SPEED } from './voices.js';

export interface TtsAudioChunk {
  /** 单声道 float 样本（约 [-1, 1]） */
  audio: Float32Array;
  /** 实际采样率（Kokoro-82M 为 24000） */
  samplingRate: number;
}

/** 可替换的合成引擎接口（测试用 fake 注入）。 */
export interface TtsEngine {
  generate(text: string, voiceId: string): Promise<TtsAudioChunk>;
}

/** 只声明用到的 KokoroTTS 形状，避免把 kokoro-js 的巨型联合类型带进业务代码。 */
interface KokoroModel {
  generate(
    text: string,
    options: { voice: string; speed: number }
  ): Promise<{ audio: Float32Array; sampling_rate: number }>;
}

export interface KokoroEngineOptions {
  /** 模型目录（含 config.json / tokenizer / onnx/model_quantized.onnx） */
  modelDir: string;
}

export class KokoroEngine implements TtsEngine {
  private loading: Promise<KokoroModel> | null = null;

  constructor(private readonly options: KokoroEngineOptions) {}

  private ensureModel(): Promise<KokoroModel> {
    if (!this.loading) {
      this.loading = this.loadModel().catch((error: unknown) => {
        // 失败后清空，允许后续请求重新尝试（例如模型文件补齐后）
        this.loading = null;
        throw error;
      });
    }
    return this.loading;
  }

  private async loadModel(): Promise<KokoroModel> {
    const missing = findMissingModelFiles(this.options.modelDir);
    if (missing.length > 0) {
      console.warn(`[tts] 模型文件缺失：${missing.join(', ')}`);
      throw new TtsError('TTS_UNAVAILABLE', 503, '本地语音模型未就绪');
    }

    const modelDir = path.resolve(this.options.modelDir);
    const modelRoot = path.dirname(modelDir);
    const modelId = path.basename(modelDir);

    let model: unknown;
    try {
      const [{ KokoroTTS }, { env }] = await Promise.all([
        import('kokoro-js'),
        import('@huggingface/transformers'),
      ]);

      // 本地离线配置：只允许从 localModelPath 读取，绝不访问远程仓库
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.localModelPath = `${toPosixPath(modelRoot)}/`;
      env.cacheDir = `${toPosixPath(path.join(modelRoot, '.transformers-cache'))}/`;
      env.useFSCache = false;
      env.useBrowserCache = false;

      model = await KokoroTTS.from_pretrained(modelId, {
        dtype: TTS_DTYPE,
        device: 'cpu',
      });
    } catch (error) {
      console.error('[tts] Kokoro 模型加载失败：', error);
      throw new TtsError('TTS_UNAVAILABLE', 503, '本地语音模型加载失败');
    }

    return model as KokoroModel;
  }

  async generate(text: string, voiceId: string): Promise<TtsAudioChunk> {
    const model = await this.ensureModel();

    let raw: { audio: Float32Array; sampling_rate: number };
    try {
      raw = await model.generate(text, { voice: voiceId, speed: TTS_SPEED });
    } catch (error) {
      console.error('[tts] Kokoro 合成失败：', error);
      throw new TtsError('TTS_FAILED', 500, '本地语音合成失败，请稍后重试');
    }

    const audio =
      raw.audio instanceof Float32Array ? raw.audio : Float32Array.from(raw.audio ?? []);
    return { audio, samplingRate: raw.sampling_rate };
  }
}
