/**
 * TTS 接口（挂在 /api/v1 下，公开，无需鉴权，和内容接口一致）。
 *
 *   GET /api/v1/tts/voices  查询可用声音（标准 JSON 信封；不加载模型）
 *   GET /api/v1/tts         合成并返回 audio/wav 二进制
 *
 * 注意：`GET /api/v1/tts` 成功时返回的是原始 `audio/wav` 而不是 `{ok,data}` 信封，
 * 这是「统一 JSON 信封」的明确例外（音频不可能再包一层 JSON）；
 * 失败时仍然返回统一的 JSON 错误信封 `{ok:false,error:{code,message}}`。
 *
 * 这一层只做参数解析/校验和响应拼装；校验规则、缓存、队列都在 TtsService 里。
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { sendError, sendOk } from '../lib/response.js';
import { TtsError } from '../tts/errors.js';
import type { TtsService } from '../tts/service.js';
import { findTtsVoice, TTS_MAX_TEXT_LENGTH } from '../tts/voices.js';

/** 成功响应的缓存策略：同一文本/声音的结果稳定，允许浏览器缓存 1 天。 */
const AUDIO_CACHE_CONTROL = 'public, max-age=86400';

/** 查询参数只接受单个字符串（数组/对象/缺失都按无效处理）。 */
function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

async function handleSynthesize(req: Request, res: Response, service: TtsService): Promise<void> {
  const rawVoice = queryString(req.query['voice']);
  const rawText = queryString(req.query['text']);

  if (rawVoice === undefined || rawVoice.trim() === '') {
    sendError(res, 400, 'VALIDATION_ERROR', 'voice 参数必填');
    return;
  }
  const voice = rawVoice.trim();
  if (!findTtsVoice(voice)) {
    sendError(res, 400, 'VALIDATION_ERROR', '不支持的 voice 参数');
    return;
  }

  if (rawText === undefined) {
    sendError(res, 400, 'VALIDATION_ERROR', 'text 参数必填');
    return;
  }
  const text = rawText.trim();
  if (text === '') {
    sendError(res, 400, 'VALIDATION_ERROR', 'text 不能为空');
    return;
  }
  if (text.length > TTS_MAX_TEXT_LENGTH) {
    sendError(res, 400, 'VALIDATION_ERROR', `text 过长（最多 ${TTS_MAX_TEXT_LENGTH} 字符）`);
    return;
  }

  let result;
  try {
    result = await service.synthesize(voice, text);
  } catch (error) {
    if (error instanceof TtsError) {
      sendError(res, error.status, error.code, error.message);
      return;
    }
    throw error;
  }

  res.status(200);
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('Content-Length', String(result.wav.length));
  res.setHeader('Cache-Control', AUDIO_CACHE_CONTROL);
  // 便于排查/验收：hit = 磁盘缓存命中，miss = 本次真实合成
  res.setHeader('X-TTS-Cache', result.cached ? 'hit' : 'miss');
  res.end(result.wav);
}

export function createTtsRouter(service: TtsService): Router {
  const router = Router();

  // 模型文件是否齐全只做 stat，不加载模型、不联网
  router.get('/tts/voices', (_req, res) => {
    sendOk(res, service.getVoicesStatus());
  });

  router.get('/tts', (req, res, next) => {
    handleSynthesize(req, res, service).catch(next);
  });

  return router;
}
