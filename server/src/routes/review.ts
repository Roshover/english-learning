/**
 * 复习调度与学习进度接口（都需要登录）。
 *
 *   GET  /api/v1/review/queue?limit=20
 *   POST /api/v1/review/:word/answer   body { rating: 0~5 }
 *   GET  /api/v1/review/stats
 *   GET  /api/v1/progress
 *   POST /api/v1/progress/scene/:sceneId
 *
 * 这一层只做参数校验与响应包装，算法在 lib/srs.ts，SQL 在 repositories/reviewRepo.ts。
 */

import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { INITIAL_SRS_STATE, isValidRating, reviewOnce } from '../lib/srs.js';
import type { SrsState } from '../lib/srs.js';
import { sendError, sendOk } from '../lib/response.js';
import { nowIso, parseNonNegativeInteger, requiredString } from '../lib/validation.js';
import { createRequireAuth, getAuth } from '../middleware/auth.js';
import type { ProgressInput } from '../repositories/reviewRepo.js';
import {
  appendReviewLog,
  findWordbookWord,
  getReviewStats,
  getSchedule,
  listDueQueue,
  listProgress,
  saveProgress,
  upsertSchedule,
} from '../repositories/reviewRepo.js';

const DEFAULT_QUEUE_LIMIT = 20;
const MAX_QUEUE_LIMIT = 100;
const SCENE_ID_MAX_LENGTH = 200;

/** 新词的 dueAt 用 epoch 0 表示「立即到期」。 */
const EPOCH_ISO = new Date(0).toISOString();

function readBody(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parseLimit(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) {
    return DEFAULT_QUEUE_LIMIT;
  }
  const limit = Number(value.trim());
  if (!Number.isInteger(limit)) {
    return DEFAULT_QUEUE_LIMIT;
  }
  return Math.min(Math.max(limit, 1), MAX_QUEUE_LIMIT);
}

export function createReviewRouter(db: DatabaseSync): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  // ---------- 到期队列 ----------
  router.get('/review/queue', requireAuth, (req, res) => {
    const userId = getAuth(res).user.id;
    const limit = parseLimit(req.query['limit']);
    const rows = listDueQueue(db, userId, nowIso(), limit);

    const items = rows.map((row) => {
      const isNew = row.dueAt === null;
      const item: Record<string, unknown> = {
        word: row.word,
        dueAt: row.dueAt ?? EPOCH_ISO,
        reps: row.reps ?? 0,
        lapses: row.lapses ?? 0,
        ease: row.ease ?? INITIAL_SRS_STATE.ease,
        intervalDays: row.intervalDays ?? 0,
        isNew,
      };

      // 可选字段：没有就整个 key 不出现，不返回 null
      if (row.phonetic !== null && row.phonetic !== '') {
        item.phonetic = row.phonetic;
      }
      if (row.meaning !== null && row.meaning !== '') {
        item.meaning = row.meaning;
      }

      return item;
    });

    sendOk(res, items);
  });

  // ---------- 提交一次复习 ----------
  router.post('/review/:word/answer', requireAuth, (req, res) => {
    const userId = getAuth(res).user.id;
    const word = req.params['word'] ?? '';

    // 只允许复习自己生词本里的词（越权在这里被挡住）
    const wordRow = findWordbookWord(db, userId, word);
    if (wordRow === undefined) {
      sendError(res, 404, 'NOT_FOUND', '生词本里没有这个词');
      return;
    }

    const body = readBody(req.body);
    const rating = body['rating'];
    if (!isValidRating(rating)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'rating 必须是 0~5 的整数');
      return;
    }

    const schedule = getSchedule(db, userId, wordRow.word);
    const state: SrsState =
      schedule === undefined
        ? { ...INITIAL_SRS_STATE }
        : {
            ease: schedule.ease,
            intervalDays: schedule.intervalDays,
            reps: schedule.reps,
            lapses: schedule.lapses,
          };

    const now = nowIso();
    const result = reviewOnce(state, rating, Date.parse(now));

    upsertSchedule(db, userId, wordRow.word, result, now);
    appendReviewLog(db, userId, wordRow.word, rating, result, now);

    sendOk(res, {
      word: wordRow.word,
      rating,
      ease: result.ease,
      intervalDays: result.intervalDays,
      reps: result.reps,
      lapses: result.lapses,
      dueAt: result.dueAt,
    });
  });

  // ---------- 复习统计 ----------
  router.get('/review/stats', requireAuth, (_req, res) => {
    sendOk(res, getReviewStats(db, getAuth(res).user.id, nowIso()));
  });

  // ---------- 学习进度 ----------
  router.get('/progress', requireAuth, (_req, res) => {
    sendOk(res, listProgress(db, getAuth(res).user.id));
  });

  router.post('/progress/scene/:sceneId', requireAuth, (req, res) => {
    const sceneId = requiredString(req.params['sceneId'], SCENE_ID_MAX_LENGTH);
    if (sceneId === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'sceneId 不合法');
      return;
    }

    const body = readBody(req.body);
    const input: ProgressInput = {};

    const numericFields: { key: string; assign: (value: number) => void }[] = [
      { key: 'lastLineIndex', assign: (value) => (input.lastLineIndex = value) },
      { key: 'linesPlayed', assign: (value) => (input.linesPlayed = value) },
      { key: 'secondsSpent', assign: (value) => (input.secondsSpent = value) },
    ];

    for (const field of numericFields) {
      const raw = body[field.key];
      if (raw === undefined) continue;
      const value = parseNonNegativeInteger(raw);
      if (value === null) {
        sendError(res, 400, 'VALIDATION_ERROR', `${field.key} 必须是非负整数`);
        return;
      }
      field.assign(value);
    }

    if (body['completed'] !== undefined) {
      if (typeof body['completed'] !== 'boolean') {
        sendError(res, 400, 'VALIDATION_ERROR', 'completed 必须是布尔值');
        return;
      }
      input.completed = body['completed'];
    }

    sendOk(res, saveProgress(db, getAuth(res).user.id, sceneId, input, nowIso()));
  });

  return router;
}
