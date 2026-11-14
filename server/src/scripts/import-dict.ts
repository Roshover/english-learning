/**
 * 词典导入：把 server/seed/dict-core.js 灌进 SQLite。
 *
 * 数据格式（原 data/dict-core.js，由 tools/build-dict.mjs 生成）：
 *   window.RTE_DICT      = { word: [phonetic, translationZh] }
 *   window.RTE_DICT_FORMS = { form: baseWord }
 *
 * 用法：
 *   npm run import:dict          # 命令行：导入到 .env / 默认的数据库
 *   或者在代码里：importDict(db)  # 测试用它灌内存库
 *
 * 幂等：每次先清空 dict_forms / dict_entries，再全量写入。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { closeDb, openDb } from '../db.js';
import { config } from '../env.js';

/**
 * 种子文件位置：server/seed/dict-core.js。
 * 开发时是 server/src/scripts → 上两级到 server；构建后 server/dist/scripts → 同样上两级。
 */
const SEED_PATH = path.resolve(import.meta.dirname, '../../seed/dict-core.js');

export interface DictStats {
  /** 写入的词条数 */
  entries: number;
  /** 写入的词形变化数 */
  forms: number;
  /** 原形不存在而被跳过的变形数 */
  skippedForms: number;
  /** 数据不完整（缺释义 / 非数组）而被跳过的词条数 */
  skippedEntries: number;
}

interface SeedData {
  dict: Record<string, unknown>;
  forms: Record<string, unknown>;
}

/** 在 vm 沙箱里执行种子脚本，拿到 RTE_DICT / RTE_DICT_FORMS。 */
function loadSeed(): SeedData {
  if (!fs.existsSync(SEED_PATH)) {
    throw new Error(`找不到词典种子文件：${SEED_PATH}（可用 node tools/build-dict.mjs 重新生成）`);
  }

  const sandbox = { window: {} as Record<string, unknown>, console };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(SEED_PATH, 'utf8'), sandbox, { filename: 'dict-core.js' });

  const dict = sandbox.window['RTE_DICT'];
  const forms = sandbox.window['RTE_DICT_FORMS'];

  if (dict === null || typeof dict !== 'object') {
    throw new Error('词典种子文件里没有 window.RTE_DICT');
  }

  return {
    dict: dict as Record<string, unknown>,
    forms: forms !== null && typeof forms === 'object' ? (forms as Record<string, unknown>) : {},
  };
}

/** 导入全部词典数据，返回写入统计。整个过程在一个事务里，失败整体回滚。 */
export function importDict(db: DatabaseSync): DictStats {
  const seed = loadSeed();

  db.exec('BEGIN');
  try {
    const stats = insertDict(db, seed);
    db.exec('COMMIT');
    return stats;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function insertDict(db: DatabaseSync, seed: SeedData): DictStats {
  const stats: DictStats = { entries: 0, forms: 0, skippedForms: 0, skippedEntries: 0 };

  // 先删子表，再删父表（外键 ON DELETE CASCADE 之外再显式清一次，语义更直观）
  db.exec('DELETE FROM dict_forms');
  db.exec('DELETE FROM dict_entries');

  const insertEntry = db.prepare(
    'INSERT INTO dict_entries (word, phonetic, translation_zh) VALUES (?, ?, ?)'
  );
  const insertForm = db.prepare('INSERT INTO dict_forms (form, base_word) VALUES (?, ?)');

  const insertedWords = new Set<string>();

  for (const [rawWord, value] of Object.entries(seed.dict)) {
    const word = rawWord.trim().toLowerCase();
    if (!Array.isArray(value) || word === '') {
      stats.skippedEntries += 1;
      continue;
    }

    const rawPhonetic = value[0];
    const rawTranslation = value[1];
    const phonetic = typeof rawPhonetic === 'string' && rawPhonetic !== '' ? rawPhonetic : null;
    const translationZh = typeof rawTranslation === 'string' ? rawTranslation.trim() : '';

    // translation_zh 是 NOT NULL，没有释义的条目不导入。
    if (translationZh === '') {
      stats.skippedEntries += 1;
      continue;
    }

    insertEntry.run(word, phonetic, translationZh);
    insertedWords.add(word);
    stats.entries += 1;
  }

  for (const [rawForm, rawBase] of Object.entries(seed.forms)) {
    const form = rawForm.trim().toLowerCase();
    const baseWord = typeof rawBase === 'string' ? rawBase.trim().toLowerCase() : '';

    // 防御：变形指向的原形不存在就跳过，宁可少一条也不要外键报错。
    if (form === '' || baseWord === '' || !insertedWords.has(baseWord)) {
      stats.skippedForms += 1;
      continue;
    }

    insertForm.run(form, baseWord);
    stats.forms += 1;
  }

  return stats;
}

// ---------- CLI ----------

function printStats(stats: DictStats, dbPath: string): void {
  console.log(`[import:dict] 种子文件：${SEED_PATH}`);
  console.log(`[import:dict] 数据库：${dbPath}`);
  console.log('[import:dict] 词典导入完成：');
  console.log(`  词条数        ${stats.entries}`);
  console.log(`  变形数        ${stats.forms}`);
  if (stats.skippedForms > 0) {
    console.log(`  跳过的变形    ${stats.skippedForms}（原形不存在）`);
  }
  if (stats.skippedEntries > 0) {
    console.log(`  跳过的词条    ${stats.skippedEntries}（缺少释义）`);
  }
}

/** 只有「直接运行本文件」时才连库导入；被测试 import 时不执行。 */
function isCliEntry(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) {
    return false;
  }
  const currentFile = fileURLToPath(import.meta.url);
  return path.resolve(entry).toLowerCase() === currentFile.toLowerCase();
}

if (isCliEntry()) {
  const db = openDb();
  try {
    printStats(importDict(db), config.dbPath);
  } finally {
    closeDb(db);
  }
}
