/**
 * 词典接口（只读），挂在 /api/v1 下。
 *
 *   GET /api/v1/dictionary/random?count=4   随机取词（精学单词用）
 *   GET /api/v1/dictionary/:word            查词（含词形还原）
 *
 * 这一层只做参数整理与响应包装，查词逻辑都在 repositories/dictionaryRepo.ts。
 */

import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendError, sendOk } from '../lib/response.js';
import { getRandomDictionaryEntries, lookupDictionary } from '../repositories/dictionaryRepo.js';

const DEFAULT_RANDOM_COUNT = 4;
const MAX_RANDOM_COUNT = 20;

export function createDictionaryRouter(db: DatabaseSync): Router {
  const router = Router();

  // 注意：/dictionary/random 必须写在 /dictionary/:word 之前，否则 "random" 会被当成单词。
  router.get('/dictionary/random', (req, res) => {
    sendOk(res, getRandomDictionaryEntries(db, parseCount(req.query['count'])));
  });

  router.get('/dictionary/:word', (req, res) => {
    const word = req.params['word'] ?? '';
    const entry = lookupDictionary(db, word);
    if (entry === null) {
      sendError(res, 404, 'NOT_FOUND', `词典里没有这个词：${word}`);
      return;
    }
    sendOk(res, entry);
  });

  return router;
}

/** count 限定 1~20；缺省/非法（含 0、负数、非数字）一律回退默认值 4。 */
function parseCount(value: unknown): number {
  if (typeof value !== 'string') {
    return DEFAULT_RANDOM_COUNT;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return DEFAULT_RANDOM_COUNT;
  }
  const count = Number(trimmed);
  if (!Number.isInteger(count) || count < 1) {
    return DEFAULT_RANDOM_COUNT;
  }
  return Math.min(count, MAX_RANDOM_COUNT);
}
