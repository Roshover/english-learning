/**
 * 内容接口（只读），挂在 /api/v1 下。
 *
 * 这一层只做三件事：读请求参数 → 调仓库 → 用统一格式返回。
 * 不写 SQL、不做业务计算。
 */

import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendError, sendOk } from '../lib/response.js';
import {
  getCategories,
  getGlossary,
  getLexicon,
  getPatterns,
  getSceneById,
  getSceneSummaries,
  getScenesByIds,
} from '../repositories/contentRepo.js';

export function createContentRouter(db: DatabaseSync): Router {
  const router = Router();

  // GET /api/v1/categories
  router.get('/categories', (_req, res) => {
    sendOk(res, getCategories(db));
  });

  // GET /api/v1/scenes?category=<key>&q=<关键词>
  router.get('/scenes', (req, res) => {
    sendOk(
      res,
      getSceneSummaries(db, {
        category: queryString(req.query['category']),
        q: queryString(req.query['q']),
      })
    );
  });

  // GET /api/v1/scenes/bundle?ids=a,b,c
  // 注意：这条必须写在 /scenes/:id 之前，否则 "bundle" 会被当成场景 id。
  router.get('/scenes/bundle', (req, res) => {
    const ids = (queryString(req.query['ids']) ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== '');

    sendOk(res, getScenesByIds(db, ids));
  });

  // GET /api/v1/scenes/:id
  router.get('/scenes/:id', (req, res) => {
    const id = req.params['id'] ?? '';
    const scene = getSceneById(db, id);
    if (scene === null) {
      sendError(res, 404, 'NOT_FOUND', `未找到场景：${id}`);
      return;
    }
    sendOk(res, scene);
  });

  // GET /api/v1/patterns
  router.get('/patterns', (_req, res) => {
    sendOk(res, getPatterns(db));
  });

  // GET /api/v1/lexicon
  // 一次性返回前端本地查词所需的全部词库（旧 window.RTE_GLOSSARY / RTE_COMMON 的形态）。
  router.get('/lexicon', (_req, res) => {
    sendOk(res, getLexicon(db));
  });

  // GET /api/v1/glossary/:word（单词大小写不敏感）
  router.get('/glossary/:word', (req, res) => {
    const word = req.params['word'] ?? '';
    const entry = getGlossary(db, word);
    if (entry === null) {
      sendError(res, 404, 'NOT_FOUND', `词库里没有这个词：${word}`);
      return;
    }
    sendOk(res, entry);
  });

  return router;
}

/** 查询参数只接受非空字符串，其它类型（数组、对象、缺失）一律当作没传。 */
function queryString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}
