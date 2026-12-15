/**
 * 内容导入：把 content/*.json 里的课程内容灌进 SQLite。
 *
 * 内容源与校验都在 ../content/loader.ts：
 *   - content/*.json 是唯一内容源（不再有 data/*.js，也不再用 node:vm 执行脚本）；
 *   - 先完整校验 + 计算内容 hash，校验失败时绝不触碰数据库；
 *   - 导入在事务里：清空内容表 → 全量写入 → 更新 content_meta（hash + 导入时间）。
 *
 * 用法：
 *   npm run import                 # 命令行：强制重新导入到 .env / 默认的数据库
 *   npm run check:content          # 只校验，不碰数据库
 *   或者在代码里：
 *     importContent(db)            # 测试用它灌临时库
 *     ensureContentFresh(db)       # 服务启动时用：hash 没变就跳过
 *
 * 幂等：每次先把内容表清空，再全量写入；连跑两次结果完全一致（用户数据表不受影响）。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import {
  ContentValidationError,
  formatContentIssue,
  loadContent,
  REPO_ROOT,
  type ContentData,
  type ContentStats,
  type ContentWarning,
  type LoadedContent,
} from '../content/loader.js';
import { closeDb, openDb } from '../db.js';
import { config } from '../env.js';
import { getContentMeta, setContentMeta } from '../repositories/contentRepo.js';

/** 导入统计（与旧版字段保持一致，测试/CLI 依赖它）。 */
export type ImportStats = ContentStats;

/** ensureContentFresh 的返回值：是否真的导入了 + 当前内容 hash + 提醒。 */
export interface EnsureContentResult {
  imported: boolean;
  hash: string;
  /** 仅 imported=true 时有值 */
  stats?: ImportStats;
  warnings: ContentWarning[];
}

/**
 * 导入全部内容（强制），返回各表写入条数。
 * 校验在事务之前完成；校验失败时数据库内容与 content_meta 都保持不变。
 */
export function importContent(db: DatabaseSync, repoRoot: string = REPO_ROOT): ImportStats {
  return importLoaded(db, loadContent(repoRoot));
}

/**
 * 启动时同步内容：
 *   1) 加载 + 校验 + 算 hash；
 *   2) 与 content_meta 里记录的 hash 相同 → 跳过（不触碰任何表）；
 *   3) 不同或从未导入 → 在事务里重新导入并更新 content_meta。
 *
 * 校验失败会抛 ContentValidationError，调用方应打印全部错误并以非 0 退出；
 * 此时数据库内容不会被清空或改动。
 */
export function ensureContentFresh(
  db: DatabaseSync,
  repoRoot: string = REPO_ROOT
): EnsureContentResult {
  const content = loadContent(repoRoot);
  const meta = getContentMeta(db);
  if (meta !== undefined && meta.hash === content.hash) {
    return { imported: false, hash: content.hash, warnings: content.warnings };
  }
  const stats = importLoaded(db, content);
  return { imported: true, hash: content.hash, stats, warnings: content.warnings };
}

/** 用已经加载好的内容执行导入（一个事务内完成清空 + 写入 + 更新 meta）。 */
function importLoaded(db: DatabaseSync, content: LoadedContent): ImportStats {
  db.exec('BEGIN');
  try {
    clearContent(db);
    const stats = insertContent(db, content);
    setContentMeta(db, content.hash);
    db.exec('COMMIT');
    return stats;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // 事务可能已被 SQLite 自动回滚；以原始错误为准。
    }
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

function insertContent(db: DatabaseSync, data: ContentData): ImportStats {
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

    scene.vocabulary.forEach((vocabulary, vocabularySort) => {
      insertVocabulary.run(
        scene.id,
        vocabulary.word,
        vocabulary.phonetic ?? null,
        vocabulary.pos ?? null,
        vocabulary.meaning.zh,
        vocabulary.meaning.en,
        vocabulary.example ?? null,
        vocabularySort
      );
      stats.vocabulary += 1;
    });

    scene.dialogue.forEach((dialogue, dialogueSort) => {
      const isDivider = 'divider' in dialogue;

      insertDialogue.run(
        scene.id,
        dialogueSort,
        isDivider ? 'divider' : 'line',
        isDivider ? dialogue.divider.zh : null,
        isDivider ? dialogue.divider.en : null,
        isDivider ? null : dialogue.roleKey,
        isDivider ? null : dialogue.role.zh,
        isDivider ? null : dialogue.role.en,
        isDivider ? null : dialogue.en,
        isDivider ? null : dialogue.zh
      );

      // 与前端一致：只有带英文台词的才算「行」，分节标题不算。
      if (!isDivider && dialogue.en !== '') {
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

    category.patterns.forEach((pattern, patternSort) => {
      const result = insertPattern.run(
        category.key,
        pattern.formula,
        pattern.meaning.zh,
        pattern.meaning.en,
        pattern.usage.zh,
        pattern.usage.en,
        patternSort
      );
      const patternId = Number(result.lastInsertRowid);
      stats.patterns += 1;

      pattern.examples.forEach((example, exampleSort) => {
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
      entry.meaning.zh,
      entry.meaning.en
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

function printWarnings(warnings: ContentWarning[]): void {
  for (const warning of warnings) {
    console.warn(formatContentIssue(warning, 'warning'));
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
    // 先加载校验（失败不碰数据库），再在事务里强制导入。
    const content = loadContent();
    printWarnings(content.warnings);
    const stats = importLoaded(db, content);
    printStats(stats, config.dbPath);
  } catch (error) {
    if (error instanceof ContentValidationError) {
      console.error(`[import] 内容校验失败，共 ${error.errors.length} 个错误（数据库未改动）：`);
      for (const issue of error.errors) {
        console.error(formatContentIssue(issue, 'error'));
      }
      printWarnings(error.warnings);
    } else {
      console.error('[import] 导入失败：', error);
    }
    process.exitCode = 1;
  } finally {
    closeDb(db);
  }
}
