/**
 * 用户数据仓库（生词本 / 笔记 / 偏好）：所有相关 SQL 都写在这里。
 *
 * 安全底线：每个函数的第一个业务参数都是 userId，所有 WHERE 都带 user_id，
 * 保证一个用户永远查不到、改不了另一个用户的数据。
 */

import type { DatabaseSync } from 'node:sqlite';

export interface WordbookDTO {
  word: string;
  phonetic?: string;
  meaning?: string;
  sceneId?: string;
  source?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WordbookInput {
  word: string;
  phonetic?: string | undefined;
  meaning?: string | undefined;
  sceneId?: string | undefined;
  source?: string | undefined;
}

export interface NoteDTO {
  sceneId: string;
  lineIndex: number;
  text: string;
  updatedAt: string;
}

export interface PrefsDTO {
  lang?: string;
  ttsRate?: number;
  ttsVoice?: string;
  accent?: string;
  showTranslation?: boolean;
}

/** 偏好更新：只有出现的字段才会被更新。 */
export interface PrefsPatch {
  lang?: string | undefined;
  ttsRate?: number | undefined;
  ttsVoice?: string | undefined;
  accent?: string | undefined;
  showTranslation?: boolean | undefined;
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

/** 生词本统一用「trim + 小写」做唯一键。 */
export function normalizeWordKey(word: string): string {
  return word.trim().toLowerCase();
}

function toWordbookDTO(row: Row): WordbookDTO {
  const dto: WordbookDTO = {
    word: text(row, 'word') ?? '',
    createdAt: text(row, 'created_at') ?? '',
    updatedAt: text(row, 'updated_at') ?? '',
  };

  const phonetic = text(row, 'phonetic');
  if (phonetic !== null) {
    dto.phonetic = phonetic;
  }
  const meaning = text(row, 'meaning');
  if (meaning !== null) {
    dto.meaning = meaning;
  }
  const sceneId = text(row, 'scene_id');
  if (sceneId !== null) {
    dto.sceneId = sceneId;
  }
  const source = text(row, 'source');
  if (source !== null) {
    dto.source = source;
  }

  return dto;
}

function toNoteDTO(row: Row): NoteDTO {
  return {
    sceneId: text(row, 'scene_id') ?? '',
    lineIndex: number(row, 'line_index') ?? 0,
    text: text(row, 'text') ?? '',
    updatedAt: text(row, 'updated_at') ?? '',
  };
}

// ---------- 生词本 ----------

/** 生词本列表，按收藏时间倒序。 */
export function listWordbook(db: DatabaseSync, userId: number): WordbookDTO[] {
  const rows = db
    .prepare('SELECT * FROM user_wordbook WHERE user_id = ? ORDER BY created_at DESC, word_lower')
    .all(userId);
  return rows.map(toWordbookDTO);
}

/** 查单条（按归一化后的 word_lower），不存在返回 null。 */
export function findWordbook(
  db: DatabaseSync,
  userId: number,
  wordKey: string
): WordbookDTO | null {
  const row = db
    .prepare('SELECT * FROM user_wordbook WHERE user_id = ? AND word_lower = ?')
    .get(userId, wordKey);
  return row === undefined ? null : toWordbookDTO(row);
}

/** 新增或更新（同一 word_lower 只保留一条；created_at 保留首次收藏时间）。 */
export function upsertWordbook(
  db: DatabaseSync,
  userId: number,
  input: WordbookInput,
  now: string
): WordbookDTO {
  const word = input.word.trim();
  const wordKey = normalizeWordKey(word);

  db.prepare(
    `INSERT INTO user_wordbook
       (user_id, word, word_lower, phonetic, meaning, scene_id, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, word_lower) DO UPDATE SET
       word = excluded.word,
       phonetic = excluded.phonetic,
       meaning = excluded.meaning,
       scene_id = excluded.scene_id,
       source = excluded.source,
       updated_at = excluded.updated_at`
  ).run(
    userId,
    word,
    wordKey,
    input.phonetic ?? null,
    input.meaning ?? null,
    input.sceneId ?? null,
    input.source ?? null,
    now,
    now
  );

  const saved = findWordbook(db, userId, wordKey);
  if (saved === null) {
    throw new Error('写入生词后回读失败');
  }
  return saved;
}

export function deleteWordbook(db: DatabaseSync, userId: number, wordKey: string): void {
  db.prepare('DELETE FROM user_wordbook WHERE user_id = ? AND word_lower = ?').run(userId, wordKey);
}

// ---------- 笔记 ----------

/** 笔记列表（按场景、行号排序）。 */
export function listNotes(db: DatabaseSync, userId: number): NoteDTO[] {
  const rows = db
    .prepare('SELECT * FROM user_notes WHERE user_id = ? ORDER BY scene_id, line_index')
    .all(userId);
  return rows.map(toNoteDTO);
}

export function findNote(
  db: DatabaseSync,
  userId: number,
  sceneId: string,
  lineIndex: number
): NoteDTO | null {
  const row = db
    .prepare('SELECT * FROM user_notes WHERE user_id = ? AND scene_id = ? AND line_index = ?')
    .get(userId, sceneId, lineIndex);
  return row === undefined ? null : toNoteDTO(row);
}

/** 写入/更新一条笔记（同一场景同一行只保留一条）。 */
export function upsertNote(
  db: DatabaseSync,
  userId: number,
  sceneId: string,
  lineIndex: number,
  noteText: string,
  now: string
): NoteDTO {
  db.prepare(
    `INSERT INTO user_notes (user_id, scene_id, line_index, text, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, scene_id, line_index) DO UPDATE SET
       text = excluded.text,
       updated_at = excluded.updated_at`
  ).run(userId, sceneId, lineIndex, noteText, now, now);

  const saved = findNote(db, userId, sceneId, lineIndex);
  if (saved === null) {
    throw new Error('写入笔记后回读失败');
  }
  return saved;
}

export function deleteNote(
  db: DatabaseSync,
  userId: number,
  sceneId: string,
  lineIndex: number
): void {
  db.prepare('DELETE FROM user_notes WHERE user_id = ? AND scene_id = ? AND line_index = ?').run(
    userId,
    sceneId,
    lineIndex
  );
}

// ---------- 偏好 ----------

interface RawPrefs {
  lang: string | null;
  ttsRate: number | null;
  ttsVoice: string | null;
  accent: string | null;
  showTranslation: number | null;
}

function readRawPrefs(db: DatabaseSync, userId: number): RawPrefs {
  const row = db.prepare('SELECT * FROM user_prefs WHERE user_id = ?').get(userId);
  return {
    lang: row === undefined ? null : text(row, 'lang'),
    ttsRate: row === undefined ? null : number(row, 'tts_rate'),
    ttsVoice: row === undefined ? null : text(row, 'tts_voice'),
    accent: row === undefined ? null : text(row, 'accent'),
    showTranslation: row === undefined ? null : number(row, 'show_translation'),
  };
}

/**
 * 读取偏好。没设置过的字段不返回（不是 undefined 值，而是整个 key 不出现）；
 * 一条记录都没有时返回 {}。
 */
export function getPrefs(db: DatabaseSync, userId: number): PrefsDTO {
  const raw = readRawPrefs(db, userId);
  const prefs: PrefsDTO = {};

  if (raw.lang !== null) {
    prefs.lang = raw.lang;
  }
  if (raw.ttsRate !== null) {
    prefs.ttsRate = raw.ttsRate;
  }
  if (raw.ttsVoice !== null) {
    prefs.ttsVoice = raw.ttsVoice;
  }
  if (raw.accent !== null) {
    prefs.accent = raw.accent;
  }
  if (raw.showTranslation !== null) {
    prefs.showTranslation = raw.showTranslation === 1;
  }

  return prefs;
}

/** 部分更新偏好：只改传入的字段，其余保持原值。 */
export function savePrefs(
  db: DatabaseSync,
  userId: number,
  patch: PrefsPatch,
  now: string
): PrefsDTO {
  const current = readRawPrefs(db, userId);

  const next: RawPrefs = {
    lang: patch.lang !== undefined ? patch.lang : current.lang,
    ttsRate: patch.ttsRate !== undefined ? patch.ttsRate : current.ttsRate,
    ttsVoice: patch.ttsVoice !== undefined ? patch.ttsVoice : current.ttsVoice,
    accent: patch.accent !== undefined ? patch.accent : current.accent,
    showTranslation:
      patch.showTranslation !== undefined
        ? patch.showTranslation
          ? 1
          : 0
        : current.showTranslation,
  };

  db.prepare(
    `INSERT INTO user_prefs (user_id, lang, tts_rate, tts_voice, accent, show_translation, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       lang = excluded.lang,
       tts_rate = excluded.tts_rate,
       tts_voice = excluded.tts_voice,
       accent = excluded.accent,
       show_translation = excluded.show_translation,
       updated_at = excluded.updated_at`
  ).run(userId, next.lang, next.ttsRate, next.ttsVoice, next.accent, next.showTranslation, now);

  return getPrefs(db, userId);
}
