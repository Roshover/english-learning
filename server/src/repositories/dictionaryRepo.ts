/**
 * 词典仓库层：所有词典相关的 SQL 都只写在这个文件里。
 *
 * 查词顺序与旧的客户端实现（js/dict.js 的 matchDict + variants）保持一致：
 *   1. dict_entries 精确匹配；
 *   2. dict_forms 查词形变化 → 原形；
 *   3. 用同一套变形规则生成候选，逐个再查一次。
 * 这样服务端返回的结果与「前端以前读 data/dict-core.js（现为 server/seed/dict-core.js）」完全同源，避免回归。
 */

import type { DatabaseSync } from 'node:sqlite';

export type DictionaryMatch = 'exact' | 'form' | 'variant';

export interface DictionaryEntryDTO {
  /** 归一化后的查询词 */
  query: string;
  /** 命中的原形 */
  word: string;
  phonetic?: string;
  translationZh: string;
  matchedBy: DictionaryMatch;
}

export interface RandomWordDTO {
  word: string;
  phonetic?: string;
  translationZh: string;
}

type Row = Record<string, unknown>;

function text(row: Row, column: string): string | null {
  const value = row[column];
  return typeof value === 'string' ? value : null;
}

/** 与客户端 variants() 第一步一致：小写 + 只保留 a-z 和单引号。 */
export function normalizeWord(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z']/g, '')
    .trim();
}

/**
 * 变形规则：逐字照抄客户端 js/dict.js 里的 variants()，不要自己发挥，
 * 否则同一查询在前后端会得到不同结果。
 */
export function variants(raw: string): string[] {
  const w = normalizeWord(raw);
  if (!w) return [];
  const arr = [w];
  if (w.length > 3 && /ies$/.test(w)) arr.push(w.slice(0, -3) + 'y');
  if (w.length > 3 && /(ches|shes|xes|ses|zes)$/.test(w)) arr.push(w.slice(0, -2));
  if (w.length > 2 && /s$/.test(w) && !/ss$/.test(w)) arr.push(w.slice(0, -1));
  if (w.length > 3 && /ed$/.test(w)) {
    arr.push(w.slice(0, -2));
    arr.push(w.slice(0, -1));
  }
  if (w.length > 4 && /ing$/.test(w)) {
    arr.push(w.slice(0, -3));
    arr.push(w.slice(0, -3) + 'e');
  }
  return arr.filter((v, i, a) => v !== '' && a.indexOf(v) === i);
}

/** 专有名词/不适合学习的词的中文释义特征（与客户端 randomWords 完全一致）。 */
const PROPER_NOUN_RE =
  /^[a-z]?\.\s*[一-鿿]*[·•]|人名|地名|姓氏|城市|国家|州名|县名|岛名|山名|河名|湖名|海名|港名|纳粹|王朝|朝代/;

/** 随机词候选规则：与客户端 randomWords 的过滤条件逐条一致。 */
function isRandomCandidate(word: string, translationZh: string): boolean {
  if (word.length < 3 || word.length > 15) return false;
  if (!/^[a-z]+$/.test(word)) return false;
  if (PROPER_NOUN_RE.test(translationZh)) return false;
  if (/^n\.\s*$/.test(translationZh) || translationZh.length < 4) return false;
  return true;
}

function findEntry(db: DatabaseSync, word: string): Row | undefined {
  return db
    .prepare('SELECT word, phonetic, translation_zh FROM dict_entries WHERE word = ?')
    .get(word);
}

/** 查词形变化对应的原形词条；没有这个变形则返回 undefined。 */
function findEntryByForm(db: DatabaseSync, form: string): Row | undefined {
  const formRow = db.prepare('SELECT base_word FROM dict_forms WHERE form = ?').get(form);
  const baseWord = formRow === undefined ? null : text(formRow, 'base_word');
  if (baseWord === null) {
    return undefined;
  }
  return findEntry(db, baseWord);
}

function toDTO(query: string, row: Row, matchedBy: DictionaryMatch): DictionaryEntryDTO {
  const dto: DictionaryEntryDTO = {
    query,
    word: text(row, 'word') ?? query,
    translationZh: text(row, 'translation_zh') ?? '',
    matchedBy,
  };

  const phonetic = text(row, 'phonetic');
  if (phonetic !== null && phonetic !== '') {
    dto.phonetic = phonetic;
  }

  return dto;
}

/**
 * 查词。命中返回词条 DTO，未命中返回 null。
 * matchedBy 说明是怎么命中的：exact（原词就是词条）/ form（词形变化）/ variant（规则变形）。
 */
export function lookupDictionary(db: DatabaseSync, rawWord: string): DictionaryEntryDTO | null {
  const query = normalizeWord(rawWord);
  if (query === '') {
    return null;
  }

  // 1) 精确命中
  const exact = findEntry(db, query);
  if (exact !== undefined) {
    return toDTO(query, exact, 'exact');
  }

  // 2) 词形变化表（did → do、reservations → reservation）
  const byForm = findEntryByForm(db, query);
  if (byForm !== undefined) {
    return toDTO(query, byForm, 'form');
  }

  // 3) 规则变形（skipped 掉第 0 个，它就是 query 本身，前面已经查过了）
  for (const candidate of variants(rawWord)) {
    if (candidate === query) {
      continue;
    }
    const byVariant = findEntry(db, candidate) ?? findEntryByForm(db, candidate);
    if (byVariant !== undefined) {
      return toDTO(query, byVariant, 'variant');
    }
  }

  return null;
}

/** 随机取词时每次多捞一些候选，再按规则过滤（SQLite 没有内置 REGEXP）。 */
const RANDOM_BATCH_FACTOR = 20;
const RANDOM_MAX_ROUNDS = 5;

/** 随机取 count 个适合学习的词；返回数量可能少于 count（数据不够时）。 */
export function getRandomDictionaryEntries(db: DatabaseSync, count: number): RandomWordDTO[] {
  const picked: RandomWordDTO[] = [];
  const seen = new Set<string>();
  const batchSize = count * RANDOM_BATCH_FACTOR;

  for (let round = 0; round < RANDOM_MAX_ROUNDS && picked.length < count; round += 1) {
    const rows = db
      .prepare('SELECT word, phonetic, translation_zh FROM dict_entries ORDER BY RANDOM() LIMIT ?')
      .all(batchSize);

    for (const row of rows) {
      if (picked.length >= count) {
        break;
      }

      const word = text(row, 'word');
      const translationZh = text(row, 'translation_zh');
      if (word === null || translationZh === null) {
        continue;
      }
      if (!isRandomCandidate(word, translationZh) || seen.has(word)) {
        continue;
      }

      seen.add(word);
      const dto: RandomWordDTO = { word, translationZh };
      const phonetic = text(row, 'phonetic');
      if (phonetic !== null && phonetic !== '') {
        dto.phonetic = phonetic;
      }
      picked.push(dto);
    }
  }

  return picked;
}

/** 词典各表行数，导入自检与幂等测试用。 */
export function getDictionaryCounts(db: DatabaseSync): { entries: number; forms: number } {
  const entries = db.prepare('SELECT COUNT(*) AS count FROM dict_entries').get();
  const forms = db.prepare('SELECT COUNT(*) AS count FROM dict_forms').get();
  return {
    entries: asCount(entries),
    forms: asCount(forms),
  };
}

function asCount(row: Row | undefined): number {
  if (row === undefined) {
    return 0;
  }
  const value = row['count'];
  return typeof value === 'number' ? value : 0;
}
