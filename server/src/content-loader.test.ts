/**
 * 内容加载 / 校验 / 启动同步测试（全部用临时 content 副本 + 内存/临时数据库）。
 *
 * 覆盖：
 *   1) 真实内容统计基线、hash 稳定；README / 模板不影响 hash
 *   2) 未登记的场景文件只提醒、不参与 hash；_ 开头文件完全忽略
 *   3) ensureContentFresh：首次导入 → 第二次跳过 → 内容变化后重新导入
 *   4) 校验失败（缺字段 / 引用不存在 / JSON 错误）时数据库内容与 meta 不变
 *   5) 校验一次收集多个错误（不只报第一个）
 *   6) 重新导入不删除 / 改变用户表
 *   7) 迁移到 005 后 user_version=5 且 content_meta 存在
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  checkContent,
  ContentValidationError,
  loadContent,
  REPO_ROOT,
  type ContentStats,
} from './content/loader.js';
import { closeDb, openDb } from './db.js';
import { getContentCounts, getContentMeta, getSceneById } from './repositories/contentRepo.js';
import { ensureContentFresh, importContent } from './scripts/import-content.js';

const EXPECTED_STATS: ContentStats = {
  categories: 3,
  scenes: 2,
  vocabulary: 31,
  // 带英文台词的对话行 47；scene_dialogue 表共 57 行（含 10 个分节标题）
  dialogueLines: 47,
  patterns: 36,
  patternExamples: 72,
  glossaryWords: 24,
  commonWords: 279,
};

/** 把真实 content/ 复制到临时 repoRoot，供只改临时副本的测试使用。 */
function makeTempRepo(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rte-content-loader-'));
  fs.cpSync(path.join(REPO_ROOT, 'content'), path.join(root, 'content'), { recursive: true });
  return root;
}

function removeTempRepo(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function writeJson(file: string, value: unknown): void {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

test('真实内容：统计与基线一致，hash 稳定；README / 模板不影响 hash', () => {
  const first = loadContent();
  assert.deepEqual(first.stats, EXPECTED_STATS);
  assert.match(first.hash, /^[0-9a-f]{64}$/);

  // 同样的内容再算一次，hash 必须相同（启动跳过导入依赖这一点）
  assert.equal(loadContent().hash, first.hash);

  const root = makeTempRepo();
  try {
    const copy = loadContent(root);
    assert.equal(copy.hash, first.hash, '同一份内容在不同 repoRoot 下 hash 应相同');

    // README 改内容：不参与 hash
    fs.writeFileSync(path.join(root, 'content', 'README.md'), '# changed readme\n', 'utf8');
    const templatePath = path.join(root, 'content', 'scenes', '_TEMPLATE.json');
    const template = readJson(templatePath);
    template['title'] = { zh: '模板标题已改', en: 'Template title changed' };
    writeJson(templatePath, template);

    const afterDocs = loadContent(root);
    assert.equal(afterDocs.hash, first.hash, 'README / _TEMPLATE 不应影响内容 hash');

    // 真正被加载的内容文件变化：hash 必须变化
    const glossaryPath = path.join(root, 'content', 'glossary.json');
    fs.appendFileSync(glossaryPath, '\n', 'utf8');
    const afterContent = loadContent(root);
    assert.notEqual(afterContent.hash, first.hash, '被加载的 JSON 字节变化后 hash 应变化');
  } finally {
    removeTempRepo(root);
  }
});

test('未登记的场景文件只给 warning、不参与 hash；_ 开头文件完全忽略', () => {
  const root = makeTempRepo();
  try {
    const baseHash = loadContent(root).hash;

    // 非 _ 开头的孤儿场景文件：warning，但不加载、不计入 hash
    fs.writeFileSync(
      path.join(root, 'content', 'scenes', 'orphan-scene.json'),
      JSON.stringify({ id: 'orphan-scene' }),
      'utf8'
    );
    // _ 开头的草稿/模板：完全忽略（即使内容不是合法场景 JSON 也不报错）
    fs.writeFileSync(path.join(root, 'content', 'scenes', '_DRAFT.json'), '{ not json', 'utf8');

    const result = checkContent(root);
    assert.equal(result.ok, true, '孤儿文件与 _ 草稿不应让校验失败');
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]?.file ?? '', /content\/scenes\/orphan-scene\.json$/);
    assert.match(result.warnings[0]?.message ?? '', /未在 content\/scenes-index\.json 中登记/);
    assert.equal(result.hash, baseHash, '孤儿文件与 _ 草稿不应影响 hash');
  } finally {
    removeTempRepo(root);
  }
});

test('ensureContentFresh：首次导入 → 第二次跳过 → 内容变化后重新导入', () => {
  const root = makeTempRepo();
  const db = openDb(':memory:');
  try {
    const first = ensureContentFresh(db, root);
    assert.equal(first.imported, true);
    assert.deepEqual(first.stats, EXPECTED_STATS);
    assert.equal(first.hash, loadContent(root).hash);

    const metaAfterFirst = getContentMeta(db);
    assert.ok(metaAfterFirst);
    assert.equal(metaAfterFirst.hash, first.hash);
    const countsAfterFirst = getContentCounts(db);
    assert.equal(countsAfterFirst['scenes'], 2);
    assert.equal(countsAfterFirst['scene_dialogue'], 57);

    // 第二次：hash 相同 → 跳过，不改内容表也不改 meta
    const second = ensureContentFresh(db, root);
    assert.equal(second.imported, false);
    assert.equal(second.stats, undefined);
    assert.equal(second.hash, first.hash);
    assert.deepEqual(getContentCounts(db), countsAfterFirst);
    assert.deepEqual(getContentMeta(db), metaAfterFirst);

    // 只改 README：仍然跳过
    fs.writeFileSync(path.join(root, 'content', 'README.md'), '# no-op\n', 'utf8');
    const afterReadme = ensureContentFresh(db, root);
    assert.equal(afterReadme.imported, false);
    assert.deepEqual(getContentMeta(db), metaAfterFirst);

    // 改真正的内容：触发重新导入并更新 meta
    const scenePath = path.join(root, 'content', 'scenes', 'hotel-check-in.json');
    const scene = readJson(scenePath);
    scene['title'] = { zh: '酒店入住（测试修改）', en: 'Hotel Check-in (test edit)' };
    writeJson(scenePath, scene);

    const third = ensureContentFresh(db, root);
    assert.equal(third.imported, true);
    assert.ok(third.stats);
    assert.notEqual(third.hash, first.hash);
    assert.equal(getSceneById(db, 'hotel-check-in')?.title.zh, '酒店入住（测试修改）');
    assert.equal(getContentMeta(db)?.hash, third.hash);
    assert.notEqual(getContentMeta(db)?.importedAt, metaAfterFirst.importedAt);
  } finally {
    closeDb(db);
    removeTempRepo(root);
  }
});

test('校验失败（缺字段 / 引用不存在 / JSON 错误）时数据库内容与 meta 不变', () => {
  const goodRoot = makeTempRepo();
  const db = openDb(':memory:');
  try {
    assert.equal(ensureContentFresh(db, goodRoot).imported, true);
    const countsBefore = getContentCounts(db);
    const metaBefore = getContentMeta(db);
    const sceneBefore = getSceneById(db, 'hotel-check-in');

    const scenarios: {
      name: string;
      mutate: (root: string) => void;
      expectFile: string;
      expectMessage: string;
    }[] = [
      {
        name: '缺字段',
        mutate: (root) => {
          const file = path.join(root, 'content', 'scenes', 'hotel-check-in.json');
          const scene = readJson(file);
          delete scene['title'];
          writeJson(file, scene);
        },
        expectFile: 'content/scenes/hotel-check-in.json',
        expectMessage: '缺失',
      },
      {
        name: '引用不存在的场景',
        mutate: (root) => {
          const file = path.join(root, 'content', 'scenes-index.json');
          const index = readJson(file);
          const categories = index['categories'] as { sceneIds: string[] }[];
          categories[0]?.sceneIds.push('ghost-scene');
          writeJson(file, index);
        },
        expectFile: 'content/scenes/ghost-scene.json',
        expectMessage: '文件不存在',
      },
      {
        name: 'JSON 语法错误',
        mutate: (root) => {
          fs.writeFileSync(path.join(root, 'content', 'glossary.json'), '{ not json', 'utf8');
        },
        expectFile: 'content/glossary.json',
        expectMessage: 'JSON 语法错误',
      },
    ];

    for (const scenario of scenarios) {
      const brokenRoot = makeTempRepo();
      try {
        scenario.mutate(brokenRoot);

        let thrown: unknown;
        try {
          ensureContentFresh(db, brokenRoot);
        } catch (error) {
          thrown = error;
        }
        assert.ok(
          thrown instanceof ContentValidationError,
          `${scenario.name} 应抛 ContentValidationError`
        );
        assert.ok(
          thrown.errors.some(
            (error) =>
              error.file === scenario.expectFile && error.message.includes(scenario.expectMessage)
          ),
          `${scenario.name} 应报告 ${scenario.expectFile}：${scenario.expectMessage}；实际：` +
            JSON.stringify(thrown.errors)
        );

        // 数据库内容表、meta 与场景数据都必须保持原样
        assert.deepEqual(getContentCounts(db), countsBefore, `${scenario.name} 后内容表不应变化`);
        assert.deepEqual(getContentMeta(db), metaBefore, `${scenario.name} 后 meta 不应变化`);
        assert.deepEqual(getSceneById(db, 'hotel-check-in'), sceneBefore);
      } finally {
        removeTempRepo(brokenRoot);
      }
    }
  } finally {
    closeDb(db);
    removeTempRepo(goodRoot);
  }
});

test('校验一次收集多个错误（不只报第一个）', () => {
  const root = makeTempRepo();
  try {
    const manifestPath = path.join(root, 'content', 'manifest.json');
    const manifest = readJson(manifestPath);
    manifest['schemaVersion'] = 2;
    writeJson(manifestPath, manifest);

    const scenePath = path.join(root, 'content', 'scenes', 'hotel-check-in.json');
    const scene = readJson(scenePath);
    delete scene['title'];
    writeJson(scenePath, scene);

    const indexPath = path.join(root, 'content', 'scenes-index.json');
    const index = readJson(indexPath);
    const categories = index['categories'] as { sceneIds: string[] }[];
    categories[0]?.sceneIds.push('ghost-scene');
    writeJson(indexPath, index);

    const patternsPath = path.join(root, 'content', 'patterns.json');
    const patterns = readJson(patternsPath);
    const patternCategories = patterns['categories'] as {
      patterns: Record<string, unknown>[];
    }[];
    delete patternCategories[0]?.patterns[0]?.['formula'];
    writeJson(patternsPath, patterns);

    const result = checkContent(root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.length >= 4, `应收集全部错误，实际 ${result.errors.length} 个`);

    const files = new Set(result.errors.map((error) => error.file));
    for (const file of [
      'content/manifest.json',
      'content/scenes/hotel-check-in.json',
      'content/scenes/ghost-scene.json',
      'content/patterns.json',
    ]) {
      assert.ok(files.has(file), `错误里应包含 ${file}`);
    }
    assert.ok(result.errors.every((error) => error.message !== ''));
    assert.ok(result.errors.every((error) => error.path !== undefined));
  } finally {
    removeTempRepo(root);
  }
});

test('重新导入内容不会删除或改变用户表', () => {
  const root = makeTempRepo();
  const db = openDb(':memory:');
  try {
    ensureContentFresh(db, root);

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO users (email, password_hash, display_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run('keep@example.com', 'scrypt$fake', 'Keep', now, now);
    const userId = Number(
      (db.prepare('SELECT id FROM users WHERE email = ?').get('keep@example.com') as { id: number })
        .id
    );
    db.prepare(
      `INSERT INTO user_notes (user_id, scene_id, line_index, text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(userId, 'hotel-check-in', 2, '保留我的笔记', now, now);

    // 强制重新导入
    importContent(db, root);

    const user = db.prepare('SELECT email, display_name FROM users WHERE id = ?').get(userId) as
      { email?: string; display_name?: string } | undefined;
    assert.ok(user);
    assert.equal(user.email, 'keep@example.com');
    assert.equal(user.display_name, 'Keep');

    const note = db.prepare('SELECT text FROM user_notes WHERE user_id = ?').get(userId) as
      { text?: string } | undefined;
    assert.ok(note);
    assert.equal(note.text, '保留我的笔记');
  } finally {
    closeDb(db);
    removeTempRepo(root);
  }
});

test('迁移后 user_version=5 且 content_meta 表存在', () => {
  const db = openDb(':memory:');
  try {
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number };
    assert.equal(versionRow.user_version, 5);

    const tableRow = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'content_meta'")
      .get() as { name?: string } | undefined;
    assert.equal(tableRow?.name, 'content_meta');

    const columns = db.prepare('PRAGMA table_info(content_meta)').all() as { name?: string }[];
    assert.deepEqual(
      columns.map((column) => column.name),
      ['key', 'hash', 'imported_at']
    );
  } finally {
    closeDb(db);
  }
});
