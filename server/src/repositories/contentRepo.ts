/**
 * 内容仓库层：所有 SQL 都只写在这个文件里。
 *
 * 路由层只调用这里的函数，拿到「已经组装好的 JSON 对象」。
 * 好处：将来换 Postgres / 加缓存时只改这一层，路由和接口格式完全不动。
 *
 * 约定：源数据里的可选字段（phonetic / pos / example / level / icon / minutes ...）
 * 在数据库里是可空的；组装时「有值才赋值」，绝不给客户端返回 null。
 */

import type { DatabaseSync } from 'node:sqlite';

// ---------- 对外 DTO（就是接口返回的 JSON 结构） ----------

/** 双语文本，对应源数据里的 { zh, en }。 */
export interface Bilingual {
  zh: string;
  en: string;
}

export interface CategoryDTO {
  key: string;
  icon?: string;
  name: Bilingual;
  desc?: Bilingual;
  sceneIds: string[];
  sceneCount: number;
}

export interface SceneSummaryDTO {
  id: string;
  categoryKey: string;
  category: Bilingual;
  icon?: string;
  minutes?: number;
  level?: Bilingual;
  title: Bilingual;
  scene: Bilingual;
  vocabularyCount: number;
  lineCount: number;
}

export interface VocabularyItemDTO {
  word: string;
  phonetic?: string;
  pos?: string;
  meaning: Bilingual;
  example?: string;
}

export interface DialogueLineDTO {
  roleKey: string;
  role: Bilingual;
  en: string;
  zh: string;
}

export interface DialogueDividerDTO {
  divider: Bilingual;
}

export type DialogueItemDTO = DialogueLineDTO | DialogueDividerDTO;

export interface SceneDTO {
  id: string;
  category: Bilingual;
  icon?: string;
  minutes?: number;
  level?: Bilingual;
  title: Bilingual;
  scene: Bilingual;
  vocabulary: VocabularyItemDTO[];
  dialogue: DialogueItemDTO[];
}

export interface PatternExampleDTO {
  en: string;
  zh?: string;
}

export interface PatternDTO {
  formula: string;
  meaning: Bilingual;
  usage: Bilingual;
  examples: PatternExampleDTO[];
}

export interface PatternCategoryDTO {
  key: string;
  icon?: string;
  name: Bilingual;
  patterns: PatternDTO[];
}

export interface PatternsDTO {
  categories: PatternCategoryDTO[];
}

export interface CollocationDTO {
  en: string;
  zh?: string;
}

export interface GlossaryEntryDTO {
  word: string;
  phonetic?: string;
  pos?: string;
  meaning: Bilingual;
  collocations?: CollocationDTO[];
}

// ---------- 数据库行处理的小工具 ----------

/** 一行查询结果：列名 → 值。 */
type Row = Record<string, unknown>;

/** 取值并转成 string；列不存在 / 为 NULL / 类型不对时返回 null。 */
function text(row: Row, column: string): string | null {
  const value = row[column];
  return typeof value === 'string' ? value : null;
}

/** 取值并转成 number；列不存在 / 为 NULL / 类型不对时返回 null。 */
function number(row: Row, column: string): number | null {
  const value = row[column];
  return typeof value === 'number' ? value : null;
}

/** 组装 { zh, en }；缺的一侧补空串（源数据里这两个字段基本都是 NOT NULL）。 */
function bilingual(zh: string | null, en: string | null): Bilingual {
  return { zh: zh ?? '', en: en ?? '' };
}

/** 组装可选的 { zh, en }：两侧都没有值时返回 undefined，调用方就不要写这个 key。 */
function bilingualOrUndefined(zh: string | null, en: string | null): Bilingual | undefined {
  return zh === null && en === null ? undefined : bilingual(zh, en);
}

/**
 * 把用户输入变成 LIKE 模式：转小写 + 转义 LIKE 的通配符（% _ \），
 * 避免用户搜 "%" 时匹配到全部内容。
 */
function likePattern(input: string): string {
  const escaped = input.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`);
  return `%${escaped}%`;
}

// ---------- 分类 ----------

/** 全部分类，按 sort 升序；sceneIds 是该分类下已导入的场景。 */
export function getCategories(db: DatabaseSync): CategoryDTO[] {
  const categoryRows = db.prepare('SELECT * FROM categories ORDER BY sort, id').all();
  const sceneIdRows = db.prepare('SELECT id, category_key FROM scenes ORDER BY sort, id').all();

  const sceneIdsByCategory = new Map<string, string[]>();
  for (const row of sceneIdRows) {
    const categoryKey = text(row, 'category_key');
    const sceneId = text(row, 'id');
    if (categoryKey === null || sceneId === null) {
      continue;
    }
    const ids = sceneIdsByCategory.get(categoryKey) ?? [];
    ids.push(sceneId);
    sceneIdsByCategory.set(categoryKey, ids);
  }

  return categoryRows.map((row) => {
    const key = text(row, 'key') ?? '';
    const sceneIds = sceneIdsByCategory.get(key) ?? [];

    const dto: CategoryDTO = {
      key,
      name: bilingual(text(row, 'name_zh'), text(row, 'name_en')),
      sceneIds,
      sceneCount: sceneIds.length,
    };

    const icon = text(row, 'icon');
    if (icon !== null) {
      dto.icon = icon;
    }

    const desc = bilingualOrUndefined(text(row, 'desc_zh'), text(row, 'desc_en'));
    if (desc !== undefined) {
      dto.desc = desc;
    }

    return dto;
  });
}

// ---------- 场景：摘要列表 ----------

export interface SceneQuery {
  category?: string | undefined;
  q?: string | undefined;
}

/**
 * 场景摘要列表，供首页卡片使用。
 *
 * 搜索口径与前端 sceneMatchesSearch 一致：在 title / scene（中英）+ 该场景所有词汇里
 * 做大小写不敏感的子串匹配。
 * lineCount 只数「有英文台词」的行，和前端统计卡片的口径一致。
 */
export function getSceneSummaries(db: DatabaseSync, query: SceneQuery = {}): SceneSummaryDTO[] {
  const conditions: string[] = [];
  const params: string[] = [];

  if (query.category !== undefined && query.category !== '') {
    conditions.push('s.category_key = ?');
    params.push(query.category);
  }

  if (query.q !== undefined && query.q !== '') {
    const pattern = likePattern(query.q);
    conditions.push(`(
      lower(s.title_zh) LIKE ? ESCAPE '\\'
      OR lower(s.title_en) LIKE ? ESCAPE '\\'
      OR lower(s.scene_zh) LIKE ? ESCAPE '\\'
      OR lower(s.scene_en) LIKE ? ESCAPE '\\'
      OR EXISTS (
        SELECT 1 FROM scene_vocabulary v
        WHERE v.scene_id = s.id AND lower(v.word) LIKE ? ESCAPE '\\'
      )
    )`);
    params.push(pattern, pattern, pattern, pattern, pattern);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = db
    .prepare(
      `SELECT
         s.id, s.category_key, s.icon, s.minutes,
         s.level_zh, s.level_en,
         s.category_zh, s.category_en,
         s.title_zh, s.title_en, s.scene_zh, s.scene_en,
         (SELECT COUNT(*) FROM scene_vocabulary v WHERE v.scene_id = s.id) AS vocabulary_count,
         (SELECT COUNT(*) FROM scene_dialogue d
            WHERE d.scene_id = s.id AND d.en IS NOT NULL AND d.en <> '') AS line_count
       FROM scenes s
       LEFT JOIN categories c ON c.key = s.category_key
       ${where}
       ORDER BY COALESCE(c.sort, 0), s.sort, s.id`
    )
    .all(...params);

  return rows.map((row) => {
    const dto: SceneSummaryDTO = {
      id: text(row, 'id') ?? '',
      categoryKey: text(row, 'category_key') ?? '',
      category: bilingual(text(row, 'category_zh'), text(row, 'category_en')),
      title: bilingual(text(row, 'title_zh'), text(row, 'title_en')),
      scene: bilingual(text(row, 'scene_zh'), text(row, 'scene_en')),
      vocabularyCount: number(row, 'vocabulary_count') ?? 0,
      lineCount: number(row, 'line_count') ?? 0,
    };

    const icon = text(row, 'icon');
    if (icon !== null) {
      dto.icon = icon;
    }

    const minutes = number(row, 'minutes');
    if (minutes !== null) {
      dto.minutes = minutes;
    }

    const level = bilingualOrUndefined(text(row, 'level_zh'), text(row, 'level_en'));
    if (level !== undefined) {
      dto.level = level;
    }

    return dto;
  });
}

// ---------- 场景：完整对象 ----------

/**
 * 取一个完整场景（含全部词汇与对话）。
 * 结构与 data/scenes/<id>.js 里那个对象逐字段一致；找不到返回 null。
 */
export function getSceneById(db: DatabaseSync, id: string): SceneDTO | null {
  const sceneRow = db.prepare('SELECT * FROM scenes WHERE id = ?').get(id);
  if (sceneRow === undefined) {
    return null;
  }

  const vocabularyRows = db
    .prepare('SELECT * FROM scene_vocabulary WHERE scene_id = ? ORDER BY sort, id')
    .all(id);
  const dialogueRows = db
    .prepare('SELECT * FROM scene_dialogue WHERE scene_id = ? ORDER BY sort, id')
    .all(id);

  return buildScene(sceneRow, vocabularyRows, dialogueRows);
}

/**
 * 批量取场景（bundle 用）：顺序按传入的 ids，找不到的 id 直接跳过。
 * 场景数量很小，这里逐个取即可；将来数据量大再改成一条 IN 查询。
 */
export function getScenesByIds(db: DatabaseSync, ids: string[]): SceneDTO[] {
  const scenes: SceneDTO[] = [];
  for (const id of ids) {
    const scene = getSceneById(db, id);
    if (scene !== null) {
      scenes.push(scene);
    }
  }
  return scenes;
}

function buildScene(sceneRow: Row, vocabularyRows: Row[], dialogueRows: Row[]): SceneDTO {
  const dto: SceneDTO = {
    id: text(sceneRow, 'id') ?? '',
    category: bilingual(text(sceneRow, 'category_zh'), text(sceneRow, 'category_en')),
    title: bilingual(text(sceneRow, 'title_zh'), text(sceneRow, 'title_en')),
    scene: bilingual(text(sceneRow, 'scene_zh'), text(sceneRow, 'scene_en')),
    vocabulary: vocabularyRows.map(buildVocabularyItem),
    dialogue: dialogueRows.map(buildDialogueItem),
  };

  const icon = text(sceneRow, 'icon');
  if (icon !== null) {
    dto.icon = icon;
  }

  const minutes = number(sceneRow, 'minutes');
  if (minutes !== null) {
    dto.minutes = minutes;
  }

  const level = bilingualOrUndefined(text(sceneRow, 'level_zh'), text(sceneRow, 'level_en'));
  if (level !== undefined) {
    dto.level = level;
  }

  return dto;
}

function buildVocabularyItem(row: Row): VocabularyItemDTO {
  const item: VocabularyItemDTO = {
    word: text(row, 'word') ?? '',
    meaning: bilingual(text(row, 'meaning_zh'), text(row, 'meaning_en')),
  };

  const phonetic = text(row, 'phonetic');
  if (phonetic !== null) {
    item.phonetic = phonetic;
  }

  const pos = text(row, 'pos');
  if (pos !== null) {
    item.pos = pos;
  }

  const example = text(row, 'example');
  if (example !== null) {
    item.example = example;
  }

  return item;
}

function buildDialogueItem(row: Row): DialogueItemDTO {
  if (text(row, 'kind') === 'divider') {
    const divider: DialogueDividerDTO = {
      divider: bilingual(text(row, 'divider_zh'), text(row, 'divider_en')),
    };
    return divider;
  }

  const line: DialogueLineDTO = {
    roleKey: text(row, 'role_key') ?? '',
    role: bilingual(text(row, 'role_zh'), text(row, 'role_en')),
    en: text(row, 'en') ?? '',
    zh: text(row, 'zh') ?? '',
  };
  return line;
}

// ---------- 句型公式 ----------

/** 全部句型，结构与 window.RTE_PATTERNS 一致：{ categories: [{ key, icon, name, patterns }] }。 */
export function getPatterns(db: DatabaseSync): PatternsDTO {
  const categoryRows = db.prepare('SELECT * FROM pattern_categories ORDER BY sort, id').all();
  const patternRows = db.prepare('SELECT * FROM patterns ORDER BY sort, id').all();
  const exampleRows = db
    .prepare('SELECT * FROM pattern_examples ORDER BY pattern_id, sort, id')
    .all();

  const examplesByPattern = new Map<number, PatternExampleDTO[]>();
  for (const row of exampleRows) {
    const patternId = number(row, 'pattern_id');
    if (patternId === null) {
      continue;
    }
    const examples = examplesByPattern.get(patternId) ?? [];
    const example: PatternExampleDTO = { en: text(row, 'en') ?? '' };
    const zh = text(row, 'zh');
    if (zh !== null) {
      example.zh = zh;
    }
    examples.push(example);
    examplesByPattern.set(patternId, examples);
  }

  const patternsByCategory = new Map<string, PatternDTO[]>();
  for (const row of patternRows) {
    const categoryKey = text(row, 'category_key');
    const patternId = number(row, 'id');
    if (categoryKey === null || patternId === null) {
      continue;
    }

    const pattern: PatternDTO = {
      formula: text(row, 'formula') ?? '',
      meaning: bilingual(text(row, 'meaning_zh'), text(row, 'meaning_en')),
      usage: bilingual(text(row, 'usage_zh'), text(row, 'usage_en')),
      examples: examplesByPattern.get(patternId) ?? [],
    };

    const patterns = patternsByCategory.get(categoryKey) ?? [];
    patterns.push(pattern);
    patternsByCategory.set(categoryKey, patterns);
  }

  const categories = categoryRows.map((row) => {
    const key = text(row, 'key') ?? '';
    const dto: PatternCategoryDTO = {
      key,
      name: bilingual(text(row, 'name_zh'), text(row, 'name_en')),
      patterns: patternsByCategory.get(key) ?? [],
    };

    const icon = text(row, 'icon');
    if (icon !== null) {
      dto.icon = icon;
    }

    return dto;
  });

  return { categories };
}

// ---------- 通用词库 ----------

/** 按单词查词库（大小写不敏感）；词条没有 phonetic / pos / collocations 时省略这些 key。 */
export function getGlossary(db: DatabaseSync, word: string): GlossaryEntryDTO | null {
  const normalized = word.trim().toLowerCase();
  if (normalized === '') {
    return null;
  }

  const row = db.prepare('SELECT * FROM glossary WHERE lower(word) = ?').get(normalized);
  if (row === undefined) {
    return null;
  }

  const dto: GlossaryEntryDTO = {
    word: text(row, 'word') ?? normalized,
    meaning: bilingual(text(row, 'meaning_zh'), text(row, 'meaning_en')),
  };

  const phonetic = text(row, 'phonetic');
  if (phonetic !== null) {
    dto.phonetic = phonetic;
  }

  const pos = text(row, 'pos');
  if (pos !== null) {
    dto.pos = pos;
  }

  const glossaryId = number(row, 'id');
  if (glossaryId !== null) {
    const collocationRows = db
      .prepare('SELECT * FROM glossary_collocations WHERE glossary_id = ? ORDER BY sort, id')
      .all(glossaryId);

    if (collocationRows.length > 0) {
      dto.collocations = collocationRows.map((collocationRow) => {
        const collocation: CollocationDTO = { en: text(collocationRow, 'en') ?? '' };
        const zh = text(collocationRow, 'zh');
        if (zh !== null) {
          collocation.zh = zh;
        }
        return collocation;
      });
    }
  }

  return dto;
}

// ---------- 调试 / 测试用 ----------

/** 内容层全部表（表名是写死的常量，不来自请求参数，所以可以安全拼接）。 */
const CONTENT_TABLES = [
  'categories',
  'scenes',
  'scene_vocabulary',
  'scene_dialogue',
  'pattern_categories',
  'patterns',
  'pattern_examples',
  'glossary',
  'glossary_collocations',
  'common_words',
] as const;

/** 内容层各表的行数，导入自检与幂等测试用。 */
export function getContentCounts(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of CONTENT_TABLES) {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get();
    counts[table] = number(row ?? {}, 'count') ?? 0;
  }
  return counts;
}
