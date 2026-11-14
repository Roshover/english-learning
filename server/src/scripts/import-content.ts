/**
 * 内容导入：把 data/*.js 里的内容灌进 SQLite。
 *
 * 为什么用 node:vm 而不是 import / require？
 * 因为 data/*.js 是「挂 window 全局变量的普通脚本」，不是模块；
 * 在沙箱里跑一遍，就能像浏览器那样拿到 window.RTE_INDEX / window.RTE_SCENES 等对象。
 *
 * 用法：
 *   npm run import                 # 命令行：导入到 .env / 默认的数据库
 *   或者在代码里：importContent(db) # 测试用它灌临时库
 *
 * 幂等：每次先把内容表清空，再全量写入；连跑两次结果完全一致。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { closeDb, openDb } from '../db.js';
import { config } from '../env.js';

/**
 * 仓库根目录（data/ 所在的那一层）。
 * 开发时是 server/src/scripts → 上三级 = 仓库根；构建后 server/dist/scripts → 同样上三级。
 * 两种运行方式算出来是同一个目录，所以不用单独传路径。
 */
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

/** 导入统计，CLI 打印与测试断言都用它。 */
export interface ImportStats {
  categories: number;
  scenes: number;
  vocabulary: number;
  dialogueLines: number;
  patterns: number;
  patternExamples: number;
  glossaryWords: number;
  commonWords: number;
}

// ---------- data/*.js 里的数据结构（只声明用得到的字段） ----------

interface RawBilingual {
  zh?: string;
  en?: string;
}

interface RawCategory {
  key: string;
  icon?: string;
  name: { zh: string; en: string };
  desc?: RawBilingual;
  sceneIds?: string[];
}

interface RawIndex {
  categories?: RawCategory[];
}

interface RawVocabulary {
  word: string;
  phonetic?: string;
  pos?: string;
  meaning?: RawBilingual;
  example?: string;
}

interface RawDialogue {
  divider?: RawBilingual;
  roleKey?: string;
  role?: RawBilingual;
  en?: string;
  zh?: string;
}

interface RawScene {
  id: string;
  category?: RawBilingual;
  icon?: string;
  minutes?: number;
  level?: RawBilingual;
  title: { zh: string; en: string };
  scene: { zh: string; en: string };
  vocabulary?: RawVocabulary[];
  dialogue?: RawDialogue[];
}

interface RawPatternExample {
  en: string;
  zh?: string;
}

interface RawPattern {
  formula: string;
  meaning?: RawBilingual;
  usage?: RawBilingual;
  examples?: RawPatternExample[];
}

interface RawPatternCategory {
  key: string;
  icon?: string;
  name: { zh: string; en: string };
  patterns?: RawPattern[];
}

interface RawPatterns {
  categories?: RawPatternCategory[];
}

interface RawGlossaryEntry {
  phonetic?: string;
  pos?: string;
  meaning?: RawBilingual;
  collocations?: { en: string; zh?: string }[];
}

type RawGlossary = Record<string, RawGlossaryEntry>;

type RawCommon = Record<string, string>;

/** 一个待导入的场景：内容 + 它所属的分类 + 在该分类里的顺序。 */
interface LoadedScene {
  scene: RawScene;
  categoryKey: string;
  sort: number;
}

interface SourceData {
  categories: RawCategory[];
  scenes: LoadedScene[];
  patterns: RawPatternCategory[];
  glossary: RawGlossary;
  common: RawCommon;
}

// ---------- 读取 data/*.js ----------

/**
 * 在 vm 沙箱里加载所有内容文件，返回内存中的源数据。
 * 清单里登记的场景文件缺失、或文件里没挂上 window.RTE_SCENES[id]，都直接报错，
 * 避免「静默少导入」这种难排查的问题。
 */
function loadSourceData(repoRoot: string): SourceData {
  const sandbox = { window: {} as Record<string, unknown>, console };
  vm.createContext(sandbox);

  const dataDir = path.join(repoRoot, 'data');

  const run = (file: string): void => {
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
  };

  // 1) 场景清单
  run(path.join(dataDir, 'scenes-index.js'));
  const index = sandbox.window['RTE_INDEX'] as RawIndex | undefined;
  if (index === undefined || !Array.isArray(index.categories)) {
    throw new Error('data/scenes-index.js 未正确定义 window.RTE_INDEX.categories');
  }

  // 2) 清单里登记的所有场景文件（按清单顺序）
  const scenes: LoadedScene[] = [];
  const loadedIds = new Set<string>();

  for (const category of index.categories) {
    (category.sceneIds ?? []).forEach((id, sort) => {
      if (loadedIds.has(id)) {
        return;
      }
      loadedIds.add(id);

      const file = path.join(dataDir, 'scenes', `${id}.js`);
      if (!fs.existsSync(file)) {
        throw new Error(`清单里登记的场景找不到文件：${file}`);
      }
      run(file);

      const registry = sandbox.window['RTE_SCENES'] as Record<string, RawScene> | undefined;
      const scene = registry?.[id];
      if (scene === undefined) {
        throw new Error(`data/scenes/${id}.js 里没有定义 window.RTE_SCENES['${id}']`);
      }

      scenes.push({ scene, categoryKey: category.key, sort });
    });
  }

  // 3) 句型公式
  run(path.join(dataDir, 'patterns.js'));
  const patterns = sandbox.window['RTE_PATTERNS'] as RawPatterns | undefined;
  if (patterns === undefined || !Array.isArray(patterns.categories)) {
    throw new Error('data/patterns.js 未正确定义 window.RTE_PATTERNS.categories');
  }

  // 4) 通用词库
  run(path.join(dataDir, 'glossary.js'));
  const glossary = sandbox.window['RTE_GLOSSARY'] as RawGlossary | undefined;
  if (glossary === undefined) {
    throw new Error('data/glossary.js 未正确定义 window.RTE_GLOSSARY');
  }

  // 5) 常用基础词
  run(path.join(dataDir, 'common-words.js'));
  const common = sandbox.window['RTE_COMMON'] as RawCommon | undefined;
  if (common === undefined) {
    throw new Error('data/common-words.js 未正确定义 window.RTE_COMMON');
  }

  return {
    categories: index.categories,
    scenes,
    patterns: patterns.categories,
    glossary,
    common,
  };
}

// ---------- 写入数据库 ----------

/**
 * 导入全部内容，返回各表写入条数。
 * 整个过程在一个事务里：要么全部成功，要么全部回滚（不会留下导了一半的库）。
 */
export function importContent(db: DatabaseSync, repoRoot: string = REPO_ROOT): ImportStats {
  const data = loadSourceData(repoRoot);

  db.exec('BEGIN');
  try {
    clearContent(db);
    const stats = insertContent(db, data);
    db.exec('COMMIT');
    return stats;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 按外键从子表到父表的顺序清空，保证开启外键约束时也能删干净。 */
function clearContent(db: DatabaseSync): void {
  const tables = [
    'pattern_examples',
    'patterns',
    'pattern_categories',
    'glossary_collocations',
    'glossary',
    'scene_dialogue',
    'scene_vocabulary',
    'scenes',
    'categories',
    'common_words',
  ];

  for (const table of tables) {
    db.exec(`DELETE FROM ${table}`);
  }
}

function insertContent(db: DatabaseSync, data: SourceData): ImportStats {
  const stats: ImportStats = {
    categories: 0,
    scenes: 0,
    vocabulary: 0,
    dialogueLines: 0,
    patterns: 0,
    patternExamples: 0,
    glossaryWords: 0,
    commonWords: 0,
  };

  const insertCategory = db.prepare(
    `INSERT INTO categories (key, icon, name_zh, name_en, desc_zh, desc_en, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const insertScene = db.prepare(
    `INSERT INTO scenes
       (id, category_key, icon, minutes, level_zh, level_en,
        category_zh, category_en, title_zh, title_en, scene_zh, scene_en, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertVocabulary = db.prepare(
    `INSERT INTO scene_vocabulary (scene_id, word, phonetic, pos, meaning_zh, meaning_en, example, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertDialogue = db.prepare(
    `INSERT INTO scene_dialogue
       (scene_id, sort, kind, divider_zh, divider_en, role_key, role_zh, role_en, en, zh)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertPatternCategory = db.prepare(
    `INSERT INTO pattern_categories (key, icon, name_zh, name_en, sort) VALUES (?, ?, ?, ?, ?)`
  );
  const insertPattern = db.prepare(
    `INSERT INTO patterns (category_key, formula, meaning_zh, meaning_en, usage_zh, usage_en, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const insertPatternExample = db.prepare(
    `INSERT INTO pattern_examples (pattern_id, en, zh, sort) VALUES (?, ?, ?, ?)`
  );
  const insertGlossary = db.prepare(
    `INSERT INTO glossary (word, phonetic, pos, meaning_zh, meaning_en) VALUES (?, ?, ?, ?, ?)`
  );
  const insertCollocation = db.prepare(
    `INSERT INTO glossary_collocations (glossary_id, en, zh, sort) VALUES (?, ?, ?, ?)`
  );
  const insertCommonWord = db.prepare(`INSERT INTO common_words (word, meaning_zh) VALUES (?, ?)`);

  // 1) 分类
  data.categories.forEach((category, sort) => {
    insertCategory.run(
      category.key,
      category.icon ?? null,
      category.name.zh,
      category.name.en,
      category.desc?.zh ?? null,
      category.desc?.en ?? null,
      sort
    );
    stats.categories += 1;
  });

  // 2) 场景 + 词汇 + 对话
  for (const { scene, categoryKey, sort } of data.scenes) {
    insertScene.run(
      scene.id,
      categoryKey,
      scene.icon ?? null,
      scene.minutes ?? null,
      scene.level?.zh ?? null,
      scene.level?.en ?? null,
      scene.category?.zh ?? null,
      scene.category?.en ?? null,
      scene.title.zh,
      scene.title.en,
      scene.scene.zh,
      scene.scene.en,
      sort
    );
    stats.scenes += 1;

    (scene.vocabulary ?? []).forEach((vocabulary, vocabularySort) => {
      insertVocabulary.run(
        scene.id,
        vocabulary.word,
        vocabulary.phonetic ?? null,
        vocabulary.pos ?? null,
        vocabulary.meaning?.zh ?? null,
        vocabulary.meaning?.en ?? null,
        vocabulary.example ?? null,
        vocabularySort
      );
      stats.vocabulary += 1;
    });

    (scene.dialogue ?? []).forEach((dialogue, dialogueSort) => {
      const isDivider = dialogue.divider !== undefined;

      insertDialogue.run(
        scene.id,
        dialogueSort,
        isDivider ? 'divider' : 'line',
        dialogue.divider?.zh ?? null,
        dialogue.divider?.en ?? null,
        dialogue.roleKey ?? null,
        dialogue.role?.zh ?? null,
        dialogue.role?.en ?? null,
        dialogue.en ?? null,
        dialogue.zh ?? null
      );

      // 与前端一致：只有带英文台词的才算「行」，分节标题不算。
      if (!isDivider && dialogue.en !== undefined && dialogue.en !== '') {
        stats.dialogueLines += 1;
      }
    });
  }

  // 3) 句型公式
  data.patterns.forEach((category, categorySort) => {
    insertPatternCategory.run(
      category.key,
      category.icon ?? null,
      category.name.zh,
      category.name.en,
      categorySort
    );

    (category.patterns ?? []).forEach((pattern, patternSort) => {
      const result = insertPattern.run(
        category.key,
        pattern.formula,
        pattern.meaning?.zh ?? null,
        pattern.meaning?.en ?? null,
        pattern.usage?.zh ?? null,
        pattern.usage?.en ?? null,
        patternSort
      );
      const patternId = Number(result.lastInsertRowid);
      stats.patterns += 1;

      (pattern.examples ?? []).forEach((example, exampleSort) => {
        insertPatternExample.run(patternId, example.en, example.zh ?? null, exampleSort);
        stats.patternExamples += 1;
      });
    });
  });

  // 4) 通用词库 + 常用搭配
  for (const [word, entry] of Object.entries(data.glossary)) {
    const result = insertGlossary.run(
      word.toLowerCase(),
      entry.phonetic ?? null,
      entry.pos ?? null,
      entry.meaning?.zh ?? null,
      entry.meaning?.en ?? null
    );
    const glossaryId = Number(result.lastInsertRowid);
    stats.glossaryWords += 1;

    (entry.collocations ?? []).forEach((collocation, collocationSort) => {
      insertCollocation.run(glossaryId, collocation.en, collocation.zh ?? null, collocationSort);
    });
  }

  // 5) 常用基础词（只存中文释义）
  for (const [word, meaningZh] of Object.entries(data.common)) {
    insertCommonWord.run(word.toLowerCase(), meaningZh);
    stats.commonWords += 1;
  }

  return stats;
}

// ---------- CLI ----------

function printStats(stats: ImportStats, dbPath: string): void {
  console.log(`[import] 数据库：${dbPath}`);
  console.log('[import] 内容导入完成：');
  console.log(`  分类数        ${stats.categories}`);
  console.log(`  场景数        ${stats.scenes}`);
  console.log(`  词汇数        ${stats.vocabulary}`);
  console.log(`  对话行数      ${stats.dialogueLines}`);
  console.log(`  句型数        ${stats.patterns}`);
  console.log(`  例句数        ${stats.patternExamples}`);
  console.log(`  词库词数      ${stats.glossaryWords}`);
  console.log(`  常用词数      ${stats.commonWords}`);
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
    printStats(importContent(db), config.dbPath);
  } finally {
    closeDb(db);
  }
}
