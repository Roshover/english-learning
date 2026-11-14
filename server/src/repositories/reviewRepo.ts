/**
 * reviewRepo.ts — 复习调度 / 复习日志 / 学习进度：所有 SQL 都在这里。
 *
 * 安全底线：每个函数的第一个业务参数都是 userId，所有 WHERE 都带 user_id。
 */

import type { DatabaseSync } from 'node:sqlite';
import type { SrsResult } from '../lib/srs.js';
import { normalizeWordKey } from './userDataRepo.js';

export interface WordbookWordRow {
  word: string;
  phonetic: string | null;
  meaning: string | null;
}

export interface ScheduleRow {
  wordLower: string;
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
  dueAt: string;
  lastReviewedAt: string | null;
}

/** 队列原始行：LEFT JOIN 之后，没复习记录时 schedule 列都是 null。 */
export interface DueRow {
  word: string;
  phonetic: string | null;
  meaning: string | null;
  dueAt: string | null;
  ease: number | null;
  intervalDays: number | null;
  reps: number | null;
  lapses: number | null;
}

export interface ReviewStats {
  total: number;
  newWords: number;
  dueNow: number;
  learned: number;
  avgEase: number;
}

export interface ProgressRow {
  sceneId: string;
  lastLineIndex: number;
  linesPlayed: number;
  secondsSpent: number;
  completed: boolean;
  updatedAt: string;
}

export interface ProgressInput {
  lastLineIndex?: number | undefined;
  linesPlayed?: number | undefined;
  secondsSpent?: number | undefined;
  completed?: boolean | undefined;
}

type Row = Record<string, unknown>;

function text(row: Row, column: string): string | null {
  const value = row[column];
  return typeof value === 'string' ? value : null;
}

function number(row: Row, column: string): number | null {
  const value = row[column];
  return typeof value === 'number' ? value : null;
}

/** 查生词本里的词（用于校验「这个词是否属于该用户」）。 */
export function findWordbookWord(
  db: DatabaseSync,
  userId: number,
  word: string
): WordbookWordRow | undefined {
  const wordKey = normalizeWordKey(word);
  if (wordKey === '') {
    return undefined;
  }
  const row = db
    .prepare(
      'SELECT word, phonetic, meaning FROM user_wordbook WHERE user_id = ? AND word_lower = ?'
    )
    .get(userId, wordKey);
  if (row === undefined) {
    return undefined;
  }
  return {
    word: text(row, 'word') ?? '',
    phonetic: text(row, 'phonetic'),
    meaning: text(row, 'meaning'),
  };
}

export function getSchedule(
  db: DatabaseSync,
  userId: number,
  word: string
): ScheduleRow | undefined {
  const wordKey = normalizeWordKey(word);
  if (wordKey === '') {
    return undefined;
  }
  const row = db
    .prepare('SELECT * FROM review_schedule WHERE user_id = ? AND word_lower = ?')
    .get(userId, wordKey);
  if (row === undefined) {
    return undefined;
  }
  return {
    wordLower: text(row, 'word_lower') ?? wordKey,
    ease: number(row, 'ease') ?? 2.5,
    intervalDays: number(row, 'interval_days') ?? 0,
    reps: number(row, 'reps') ?? 0,
    lapses: number(row, 'lapses') ?? 0,
    dueAt: text(row, 'due_at') ?? '',
    lastReviewedAt: text(row, 'last_reviewed_at'),
  };
}

/**
 * 到期队列。
 *   - 生词本里有、但没有复习记录的词：立即到期（schedule 列为 null）；
 *   - 有记录且 due_at <= now：到期；
 *   - 有记录但 due_at > now：不返回；
 *   - 已从生词本移除的词：自然 join 不上，不返回。
 * 排序：已有复习记录的先按 due_at 升序，然后才是新词（新词之间按字母序）。
 */
export function listDueQueue(
  db: DatabaseSync,
  userId: number,
  nowIso: string,
  limit: number
): DueRow[] {
  const rows = db
    .prepare(
      `SELECT w.word, w.phonetic, w.meaning,
              r.due_at, r.ease, r.interval_days, r.reps, r.lapses
       FROM user_wordbook w
       LEFT JOIN review_schedule r
         ON r.user_id = w.user_id AND r.word_lower = w.word_lower
       WHERE w.user_id = ?
         AND (r.due_at IS NULL OR r.due_at <= ?)
       ORDER BY (r.due_at IS NULL) ASC, r.due_at ASC, w.word_lower ASC
       LIMIT ?`
    )
    .all(userId, nowIso, limit);

  return rows.map((row) => ({
    word: text(row, 'word') ?? '',
    phonetic: text(row, 'phonetic'),
    meaning: text(row, 'meaning'),
    dueAt: text(row, 'due_at'),
    ease: number(row, 'ease'),
    intervalDays: number(row, 'interval_days'),
    reps: number(row, 'reps'),
    lapses: number(row, 'lapses'),
  }));
}

/** 写入/更新复习状态（按 user_id + word_lower upsert）。 */
export function upsertSchedule(
  db: DatabaseSync,
  userId: number,
  word: string,
  srs: SrsResult,
  reviewedAt: string
): void {
  db.prepare(
    `INSERT INTO review_schedule
       (user_id, word_lower, ease, interval_days, reps, lapses, due_at, last_reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, word_lower) DO UPDATE SET
       ease = excluded.ease,
       interval_days = excluded.interval_days,
       reps = excluded.reps,
       lapses = excluded.lapses,
       due_at = excluded.due_at,
       last_reviewed_at = excluded.last_reviewed_at`
  ).run(
    userId,
    normalizeWordKey(word),
    srs.ease,
    srs.intervalDays,
    srs.reps,
    srs.lapses,
    srs.dueAt,
    reviewedAt
  );
}

/** 追加一条复习日志（只增不改）。 */
export function appendReviewLog(
  db: DatabaseSync,
  userId: number,
  word: string,
  rating: number,
  srs: SrsResult,
  reviewedAt: string
): void {
  db.prepare(
    `INSERT INTO review_log (user_id, word_lower, rating, interval_days, ease, reviewed_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, normalizeWordKey(word), rating, srs.intervalDays, srs.ease, reviewedAt);
}

/**
 * 复习统计口径：
 *   total     = 生词本词数
 *   learned   = 生词本里「已经有复习记录」的词数
 *   newWords  = total - learned（从未复习过）
 *   dueNow    = 有复习记录且 due_at <= now 的词数（不含新词，避免和 newWords 重复）
 *   avgEase   = 已进入复习的词的平均 ease（保留两位小数；没有记录时为初始值 2.5）
 */
export function getReviewStats(db: DatabaseSync, userId: number, nowIso: string): ReviewStats {
  const joined = `FROM user_wordbook w
                  JOIN review_schedule r
                    ON r.user_id = w.user_id AND r.word_lower = w.word_lower
                  WHERE w.user_id = ?`;

  const totalRow = db
    .prepare('SELECT COUNT(*) AS count FROM user_wordbook WHERE user_id = ?')
    .get(userId);
  const total = number(totalRow ?? {}, 'count') ?? 0;

  const learnedRow = db.prepare(`SELECT COUNT(*) AS count ${joined}`).get(userId);
  const learned = number(learnedRow ?? {}, 'count') ?? 0;

  const dueRow = db
    .prepare(`SELECT COUNT(*) AS count ${joined} AND r.due_at <= ?`)
    .get(userId, nowIso);
  const dueNow = number(dueRow ?? {}, 'count') ?? 0;

  const easeRow = db.prepare(`SELECT AVG(r.ease) AS avg_ease ${joined}`).get(userId);
  const rawAverage = easeRow === undefined ? null : easeRow['avg_ease'];
  const avgEase =
    typeof rawAverage === 'number' && Number.isFinite(rawAverage)
      ? Math.round(rawAverage * 100) / 100
      : 2.5;

  return { total, newWords: total - learned, dueNow, learned, avgEase };
}

// ---------- 学习进度 ----------

function toProgressRow(row: Row): ProgressRow {
  return {
    sceneId: text(row, 'scene_id') ?? '',
    lastLineIndex: number(row, 'last_line_index') ?? 0,
    linesPlayed: number(row, 'lines_played') ?? 0,
    secondsSpent: number(row, 'seconds_spent') ?? 0,
    completed: (number(row, 'completed') ?? 0) === 1,
    updatedAt: text(row, 'updated_at') ?? '',
  };
}

export function listProgress(db: DatabaseSync, userId: number): ProgressRow[] {
  const rows = db
    .prepare('SELECT * FROM user_progress WHERE user_id = ? ORDER BY updated_at DESC, scene_id')
    .all(userId);
  return rows.map(toProgressRow);
}

export function getProgress(
  db: DatabaseSync,
  userId: number,
  sceneId: string
): ProgressRow | undefined {
  const row = db
    .prepare('SELECT * FROM user_progress WHERE user_id = ? AND scene_id = ?')
    .get(userId, sceneId);
  return row === undefined ? undefined : toProgressRow(row);
}

/**
 * 更新学习进度：
 *   lastLineIndex / linesPlayed 只增不减（取 max），
 *   secondsSpent 累加，
 *   completed 一旦为 true 不会被改回 false。
 */
export function saveProgress(
  db: DatabaseSync,
  userId: number,
  sceneId: string,
  input: ProgressInput,
  now: string
): ProgressRow {
  const current = getProgress(db, userId, sceneId);

  const lastLineIndex = Math.max(
    current?.lastLineIndex ?? 0,
    input.lastLineIndex !== undefined ? input.lastLineIndex : 0
  );
  const linesPlayed = Math.max(
    current?.linesPlayed ?? 0,
    input.linesPlayed !== undefined ? input.linesPlayed : 0
  );
  const secondsSpent = (current?.secondsSpent ?? 0) + (input.secondsSpent ?? 0);
  const completed = (current?.completed ?? false) || (input.completed ?? false);

  db.prepare(
    `INSERT INTO user_progress
       (user_id, scene_id, last_line_index, lines_played, seconds_spent, completed, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, scene_id) DO UPDATE SET
       last_line_index = excluded.last_line_index,
       lines_played = excluded.lines_played,
       seconds_spent = excluded.seconds_spent,
       completed = excluded.completed,
       updated_at = excluded.updated_at`
  ).run(userId, sceneId, lastLineIndex, linesPlayed, secondsSpent, completed ? 1 : 0, now);

  const saved = getProgress(db, userId, sceneId);
  if (saved === undefined) {
    throw new Error('写入学习进度后回读失败');
  }
  return saved;
}
