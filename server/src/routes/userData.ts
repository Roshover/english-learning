/**
 * 用户数据接口：生词本 / 笔记 / 偏好 / 同步。
 *
 * 全部接口都需要登录；所有仓库调用都带 user.id，越权在数据层就被挡住。
 * 这一层只做参数校验与响应包装，SQL 全部在 repositories/userDataRepo.ts。
 */

import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendCreated, sendError, sendOk } from '../lib/response.js';
import {
  nowIso,
  optionalString,
  parseNonNegativeInteger,
  requiredString,
  timestampToIso,
} from '../lib/validation.js';
import { createRequireAuth, getAuth } from '../middleware/auth.js';
import type { PrefsPatch } from '../repositories/userDataRepo.js';
import {
  deleteNote,
  deleteWordbook,
  findNote,
  findWordbook,
  getPrefs,
  listNotes,
  listWordbook,
  normalizeWordKey,
  savePrefs,
  upsertNote,
  upsertWordbook,
} from '../repositories/userDataRepo.js';

const WORD_MAX_LENGTH = 100;
const PHONETIC_MAX_LENGTH = 100;
const MEANING_MAX_LENGTH = 500;
const SCENE_ID_MAX_LENGTH = 200;
const SOURCE_MAX_LENGTH = 40;
const NOTE_TEXT_MAX_LENGTH = 2000;
const LANG_MAX_LENGTH = 20;
const TTS_VOICE_MAX_LENGTH = 100;
const ACCENT_MAX_LENGTH = 20;

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

function readBody(raw: unknown): Record<string, unknown> {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function hasKey(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

/** 解析偏好的部分更新（PUT /prefs 与 sync.prefs 共用）。 */
function parsePrefsPatch(rawBody: unknown): Parsed<PrefsPatch> {
  if (rawBody === null || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, message: 'prefs 必须是对象' };
  }

  const raw = rawBody as Record<string, unknown>;
  const patch: PrefsPatch = {};

  if (hasKey(raw, 'lang')) {
    const value = optionalString(raw['lang'], LANG_MAX_LENGTH);
    if (value === null) {
      return { ok: false, message: `lang 最多 ${LANG_MAX_LENGTH} 个字符` };
    }
    if (value !== undefined) {
      patch.lang = value;
    }
  }

  if (hasKey(raw, 'ttsRate')) {
    const value = raw['ttsRate'];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10) {
      return { ok: false, message: 'ttsRate 必须是 0~10 之间的数字' };
    }
    patch.ttsRate = value;
  }

  if (hasKey(raw, 'ttsVoice')) {
    const value = optionalString(raw['ttsVoice'], TTS_VOICE_MAX_LENGTH);
    if (value === null) {
      return { ok: false, message: `ttsVoice 最多 ${TTS_VOICE_MAX_LENGTH} 个字符` };
    }
    if (value !== undefined) {
      patch.ttsVoice = value;
    }
  }

  if (hasKey(raw, 'accent')) {
    const value = optionalString(raw['accent'], ACCENT_MAX_LENGTH);
    if (value === null) {
      return { ok: false, message: `accent 最多 ${ACCENT_MAX_LENGTH} 个字符` };
    }
    if (value !== undefined) {
      patch.accent = value;
    }
  }

  if (hasKey(raw, 'showTranslation')) {
    const value = raw['showTranslation'];
    if (typeof value !== 'boolean') {
      return { ok: false, message: 'showTranslation 必须是布尔值' };
    }
    patch.showTranslation = value;
  }

  return { ok: true, value: patch };
}

interface SyncWordbookItem {
  word: string;
  wordKey: string;
  phonetic?: string | undefined;
  meaning?: string | undefined;
  sceneId?: string | undefined;
  source?: string | undefined;
  updatedAtIso: string | null;
}

interface SyncNoteItem {
  sceneId: string;
  lineIndex: number;
  text: string;
  updatedAtIso: string | null;
}

/** 先整体校验 wordbook 数组，校验通过再写库，避免写一半失败。 */
function parseSyncWordbook(items: unknown[]): Parsed<SyncWordbookItem[]> {
  const result: SyncWordbookItem[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: `wordbook[${index}] 必须是对象` };
    }

    const raw = item as Record<string, unknown>;
    const word = requiredString(raw['word'], WORD_MAX_LENGTH);
    if (word === null) {
      return {
        ok: false,
        message: `wordbook[${index}].word 不能为空且最多 ${WORD_MAX_LENGTH} 个字符`,
      };
    }

    const phonetic = optionalString(raw['phonetic'], PHONETIC_MAX_LENGTH);
    if (phonetic === null) {
      return { ok: false, message: `wordbook[${index}].phonetic 过长` };
    }

    const meaning = optionalString(raw['meaning'], MEANING_MAX_LENGTH);
    if (meaning === null) {
      return { ok: false, message: `wordbook[${index}].meaning 过长` };
    }

    // 老的 localStorage 用 scene，新接口用 sceneId，两种都接受
    const sceneId = optionalString(raw['sceneId'] ?? raw['scene'], SCENE_ID_MAX_LENGTH);
    if (sceneId === null) {
      return { ok: false, message: `wordbook[${index}].scene 过长` };
    }

    const source = optionalString(raw['source'], SOURCE_MAX_LENGTH);
    if (source === null) {
      return { ok: false, message: `wordbook[${index}].source 过长` };
    }

    result.push({
      word,
      wordKey: normalizeWordKey(word),
      phonetic,
      meaning,
      sceneId,
      source,
      updatedAtIso: timestampToIso(raw['ts']),
    });
  }

  return { ok: true, value: result };
}

function parseSyncNotes(items: unknown[]): Parsed<SyncNoteItem[]> {
  const result: SyncNoteItem[] = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: `notes[${index}] 必须是对象` };
    }

    const raw = item as Record<string, unknown>;
    const sceneId = requiredString(raw['sceneId'], SCENE_ID_MAX_LENGTH);
    if (sceneId === null) {
      return { ok: false, message: `notes[${index}].sceneId 不合法` };
    }

    const lineIndex = parseNonNegativeInteger(raw['index']);
    if (lineIndex === null) {
      return { ok: false, message: `notes[${index}].index 必须是非负整数` };
    }

    if (typeof raw['text'] !== 'string') {
      return { ok: false, message: `notes[${index}].text 必须是字符串` };
    }
    const noteText = raw['text'].trim();
    if (noteText.length > NOTE_TEXT_MAX_LENGTH) {
      return { ok: false, message: `notes[${index}].text 最多 ${NOTE_TEXT_MAX_LENGTH} 个字符` };
    }

    result.push({
      sceneId,
      lineIndex,
      text: noteText,
      updatedAtIso: timestampToIso(raw['ts']),
    });
  }

  return { ok: true, value: result };
}

export function createUserDataRouter(db: DatabaseSync): Router {
  const router = Router();
  const requireAuth = createRequireAuth(db);

  // ---------- 生词本 ----------

  router.get('/wordbook', requireAuth, (_req, res) => {
    sendOk(res, listWordbook(db, getAuth(res).user.id));
  });

  router.post('/wordbook', requireAuth, (req, res) => {
    const body = readBody(req.body);

    const word = requiredString(body['word'], WORD_MAX_LENGTH);
    if (word === null) {
      sendError(res, 400, 'VALIDATION_ERROR', `word 不能为空且最多 ${WORD_MAX_LENGTH} 个字符`);
      return;
    }

    const phonetic = optionalString(body['phonetic'], PHONETIC_MAX_LENGTH);
    const meaning = optionalString(body['meaning'], MEANING_MAX_LENGTH);
    const sceneId = optionalString(body['sceneId'], SCENE_ID_MAX_LENGTH);
    const source = optionalString(body['source'], SOURCE_MAX_LENGTH);
    if (phonetic === null || meaning === null || sceneId === null || source === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'phonetic / meaning / sceneId / source 过长');
      return;
    }

    const saved = upsertWordbook(
      db,
      getAuth(res).user.id,
      { word, phonetic, meaning, sceneId, source },
      nowIso()
    );
    sendCreated(res, saved);
  });

  // 幂等删除：不存在也返回 204
  router.delete('/wordbook/:word', requireAuth, (req, res) => {
    const wordKey = normalizeWordKey(req.params['word'] ?? '');
    if (wordKey !== '') {
      deleteWordbook(db, getAuth(res).user.id, wordKey);
    }
    res.status(204).end();
  });

  // ---------- 笔记 ----------

  router.get('/notes', requireAuth, (_req, res) => {
    sendOk(res, listNotes(db, getAuth(res).user.id));
  });

  router.put('/notes/:sceneId/:lineIndex', requireAuth, (req, res) => {
    const sceneId = requiredString(req.params['sceneId'], SCENE_ID_MAX_LENGTH);
    const lineIndex = parseNonNegativeInteger(req.params['lineIndex']);
    if (sceneId === null || lineIndex === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'sceneId 或 lineIndex 不合法');
      return;
    }

    const body = readBody(req.body);
    if (typeof body['text'] !== 'string') {
      sendError(res, 400, 'VALIDATION_ERROR', 'text 必须是字符串');
      return;
    }

    const noteText = body['text'].trim();
    if (noteText.length > NOTE_TEXT_MAX_LENGTH) {
      sendError(res, 400, 'VALIDATION_ERROR', `text 最多 ${NOTE_TEXT_MAX_LENGTH} 个字符`);
      return;
    }

    const userId = getAuth(res).user.id;

    // 空文本 = 删除这条笔记
    if (noteText === '') {
      deleteNote(db, userId, sceneId, lineIndex);
      res.status(204).end();
      return;
    }

    sendOk(res, upsertNote(db, userId, sceneId, lineIndex, noteText, nowIso()));
  });

  router.delete('/notes/:sceneId/:lineIndex', requireAuth, (req, res) => {
    const sceneId = requiredString(req.params['sceneId'], SCENE_ID_MAX_LENGTH);
    const lineIndex = parseNonNegativeInteger(req.params['lineIndex']);
    if (sceneId === null || lineIndex === null) {
      sendError(res, 400, 'VALIDATION_ERROR', 'sceneId 或 lineIndex 不合法');
      return;
    }

    deleteNote(db, getAuth(res).user.id, sceneId, lineIndex);
    res.status(204).end();
  });

  // ---------- 偏好 ----------

  router.get('/prefs', requireAuth, (_req, res) => {
    sendOk(res, getPrefs(db, getAuth(res).user.id));
  });

  router.put('/prefs', requireAuth, (req, res) => {
    const parsed = parsePrefsPatch(req.body);
    if (!parsed.ok) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.message);
      return;
    }

    sendOk(res, savePrefs(db, getAuth(res).user.id, parsed.value, nowIso()));
  });

  // ---------- 同步（localStorage 老数据 → 服务端，last-write-wins） ----------

  router.post('/sync', requireAuth, (req, res) => {
    if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
      sendError(res, 400, 'VALIDATION_ERROR', '请求体必须是 JSON 对象');
      return;
    }

    const body = req.body as Record<string, unknown>;
    const wordbookRaw = body['wordbook'] ?? [];
    const notesRaw = body['notes'] ?? [];

    if (!Array.isArray(wordbookRaw)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'wordbook 必须是数组');
      return;
    }
    if (!Array.isArray(notesRaw)) {
      sendError(res, 400, 'VALIDATION_ERROR', 'notes 必须是数组');
      return;
    }

    const parsedPrefs: Parsed<PrefsPatch> =
      body['prefs'] === undefined ? { ok: true, value: {} } : parsePrefsPatch(body['prefs']);
    if (!parsedPrefs.ok) {
      sendError(res, 400, 'VALIDATION_ERROR', parsedPrefs.message);
      return;
    }

    const wordbookItems = parseSyncWordbook(wordbookRaw);
    if (!wordbookItems.ok) {
      sendError(res, 400, 'VALIDATION_ERROR', wordbookItems.message);
      return;
    }

    const noteItems = parseSyncNotes(notesRaw);
    if (!noteItems.ok) {
      sendError(res, 400, 'VALIDATION_ERROR', noteItems.message);
      return;
    }

    const userId = getAuth(res).user.id;
    const now = nowIso();

    // 生词本：只有「传入了更晚的时间」才覆盖；ts 缺失/非法时服务端优先，仅在库里没有时插入
    for (const item of wordbookItems.value) {
      const existing = findWordbook(db, userId, item.wordKey);
      if (existing !== null) {
        if (item.updatedAtIso === null || item.updatedAtIso <= existing.updatedAt) {
          continue;
        }
      }

      upsertWordbook(
        db,
        userId,
        {
          word: item.word,
          phonetic: item.phonetic,
          meaning: item.meaning,
          sceneId: item.sceneId,
          source: item.source,
        },
        item.updatedAtIso ?? now
      );
    }

    // 笔记：空文本视为删除；同样按时间戳做 last-write-wins
    for (const item of noteItems.value) {
      const existing = findNote(db, userId, item.sceneId, item.lineIndex);

      if (item.text === '') {
        if (
          existing !== null &&
          item.updatedAtIso !== null &&
          item.updatedAtIso > existing.updatedAt
        ) {
          deleteNote(db, userId, item.sceneId, item.lineIndex);
        }
        continue;
      }

      if (
        existing !== null &&
        (item.updatedAtIso === null || item.updatedAtIso <= existing.updatedAt)
      ) {
        continue;
      }

      upsertNote(db, userId, item.sceneId, item.lineIndex, item.text, item.updatedAtIso ?? now);
    }

    if (body['prefs'] !== undefined) {
      savePrefs(db, userId, parsedPrefs.value, now);
    }

    sendOk(res, {
      wordbook: listWordbook(db, userId),
      notes: listNotes(db, userId),
      prefs: getPrefs(db, userId),
      serverTime: nowIso(),
    });
  });

  return router;
}
