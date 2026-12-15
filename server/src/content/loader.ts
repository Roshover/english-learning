/**
 * 课程内容加载与校验（content/*.json 是唯一内容源）。
 *
 * 设计要点：
 *   1) 只读 JSON（fs + JSON.parse），不再用 node:vm 执行 data/*.js；
 *   2) 一次收集全部错误（文件 + 字段路径 + 中文原因），不在第一个错误处停下；
 *   3) 校验失败时 loadContent 抛 ContentValidationError，调用方据此保持数据库不动；
 *   4) 内容 hash 只覆盖真正参与加载的文件（manifest / scenes-index / 清单引用的场景 /
 *      patterns / glossary / common-words），按相对路径排序后对「路径 + 原始字节」做 sha256。
 *      README.md、_TEMPLATE.json、未登记的场景文件都不计入，所以改文档不会触发重新导入。
 *
 * 目录约定：
 *   repoRoot/
 *     content/manifest.json          { schemaVersion: 1 }
 *     content/scenes-index.json      { categories: [...] }
 *     content/scenes/<id>.json       每个场景一个文件（_ 开头的文件忽略）
 *     content/patterns.json          { categories: [...] }
 *     content/glossary.json          { word: entry }
 *     content/common-words.json      { word: meaningZh }
 *
 * 默认 repoRoot 从本文件位置推出：
 *   server/src/content → 上三级 = 仓库根；server/dist/content → 上三级同样是仓库根。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 仓库根目录（含 content/ 的那一层）。 */
export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

const CONTENT_DIR = 'content';

/** manifest.schemaVersion 当前唯一支持的版本。 */
export const CONTENT_SCHEMA_VERSION = 1;

// ---------- 内容结构（与旧 data/*.js 的对象字段一一对应） ----------

export interface Bilingual {
  zh: string;
  en: string;
}

export interface ContentCategory {
  key: string;
  icon?: string;
  name: Bilingual;
  desc?: Bilingual;
  sceneIds: string[];
}

export interface ContentVocabulary {
  word: string;
  phonetic?: string;
  pos?: string;
  meaning: Bilingual;
  example?: string;
}

export interface ContentDialogueLine {
  roleKey: string;
  role: Bilingual;
  en: string;
  zh: string;
}

export interface ContentDialogueDivider {
  divider: Bilingual;
}

export type ContentDialogueItem = ContentDialogueLine | ContentDialogueDivider;

export interface ContentScene {
  id: string;
  category?: Bilingual;
  icon?: string;
  minutes?: number;
  level?: Bilingual;
  title: Bilingual;
  scene: Bilingual;
  vocabulary: ContentVocabulary[];
  dialogue: ContentDialogueItem[];
}

/** 场景 + 它所属分类与在分类内的顺序（导入时写入 scenes.category_key / sort）。 */
export interface LoadedScene {
  scene: ContentScene;
  categoryKey: string;
  sort: number;
}

export interface ContentPatternExample {
  en: string;
  zh?: string;
}

export interface ContentPattern {
  formula: string;
  meaning: Bilingual;
  usage: Bilingual;
  examples: ContentPatternExample[];
}

export interface ContentPatternCategory {
  key: string;
  icon?: string;
  name: Bilingual;
  patterns: ContentPattern[];
}

export interface ContentCollocation {
  en: string;
  zh?: string;
}

export interface ContentGlossaryEntry {
  phonetic?: string;
  pos?: string;
  meaning: Bilingual;
  collocations?: ContentCollocation[];
}

export type ContentGlossary = Record<string, ContentGlossaryEntry>;

export type ContentCommon = Record<string, string>;

export interface ContentData {
  categories: ContentCategory[];
  scenes: LoadedScene[];
  patterns: ContentPatternCategory[];
  glossary: ContentGlossary;
  common: ContentCommon;
}

/** 导入统计，CLI 打印与测试断言都用它。字段与旧版保持一致。 */
export interface ContentStats {
  categories: number;
  scenes: number;
  vocabulary: number;
  dialogueLines: number;
  patterns: number;
  patternExamples: number;
  glossaryWords: number;
  commonWords: number;
}

/** 一条校验错误：定位到文件 + 字段路径 + 中文原因。 */
export interface ContentError {
  /** 相对仓库根的路径，例如 content/scenes/hotel-check-in.json */
  file: string;
  /** 字段路径，例如 categories[0].sceneIds[1]；文件级错误为空串 */
  path: string;
  message: string;
}

/** 一条校验提醒（不阻止导入）。 */
export interface ContentWarning {
  file: string;
  path: string;
  message: string;
}

export interface ContentCheckResult {
  ok: boolean;
  errors: ContentError[];
  warnings: ContentWarning[];
  /** 仅当所有参与 hash 的文件都读取成功时才有值 */
  hash?: string;
  /** 仅当校验通过时才有值 */
  stats?: ContentStats;
  /** 仅当校验通过时才有值 */
  data?: ContentData;
}

export interface LoadedContent extends ContentData {
  hash: string;
  stats: ContentStats;
  warnings: ContentWarning[];
}

/** 校验失败的异常：errors 是全部错误（不是只有第一个）。 */
export class ContentValidationError extends Error {
  readonly errors: ContentError[];
  readonly warnings: ContentWarning[];

  constructor(errors: ContentError[], warnings: ContentWarning[]) {
    super(`内容校验失败：共 ${errors.length} 个错误`);
    this.name = 'ContentValidationError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

/** 把错误/提醒格式化成一行，CLI 与启动日志共用。 */
export function formatContentIssue(
  issue: ContentError | ContentWarning,
  kind: 'error' | 'warning'
): string {
  const location = issue.path === '' ? issue.file : `${issue.file} → ${issue.path}`;
  return `${kind === 'error' ? '✗' : '⚠️'} ${location}：${issue.message}`;
}

// ---------- 读取文件 ----------

interface ReadJsonResult {
  value: unknown;
  bytes: Buffer;
}

interface HashFile {
  rel: string;
  bytes: Buffer;
}

/** 读取并解析一个 JSON 文件；失败时登记错误并返回 null（不抛异常）。 */
function readJsonFile(
  repoRoot: string,
  rel: string,
  errors: ContentError[]
): ReadJsonResult | null {
  const abs = path.join(repoRoot, rel);
  const file = toPosix(rel);
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(abs);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    errors.push({
      file,
      path: '',
      message: code === 'ENOENT' ? '文件不存在' : `无法读取文件：${errorMessage(error)}`,
    });
    return null;
  }

  try {
    // 去掉可能存在的 UTF-8 BOM；原始字节仍按文件原样参与 hash。
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    return { value: JSON.parse(text) as unknown, bytes };
  } catch (error) {
    errors.push({ file, path: '', message: `JSON 语法错误：${errorMessage(error)}` });
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toPosix(file: string): string {
  return file.split(path.sep).join('/');
}

// ---------- 字段校验小工具 ----------

interface Context {
  errors: ContentError[];
  warnings: ContentWarning[];
}
interface ValueContext extends Context {
  file: string;
  /** 当前值所在的字段路径 */
  path: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function fail(ctx: ValueContext, message: string): void {
  ctx.errors.push({ file: ctx.file, path: ctx.path, message });
}

function warn(ctx: ValueContext, message: string): void {
  ctx.warnings.push({ file: ctx.file, path: ctx.path, message });
}

/** 必填非空字符串；缺失或类型错误时登记错误并返回空串。 */
function requireString(value: unknown, ctx: ValueContext): string {
  if (value === undefined) {
    fail(ctx, '缺失（必填）');
    return '';
  }
  if (!isNonEmptyString(value)) {
    fail(ctx, '必须是非空字符串');
    return '';
  }
  return value;
}

/** 可选字符串：只检查类型；缺省返回 undefined。 */
function optionalString(value: unknown, ctx: ValueContext): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    fail(ctx, '必须是字符串');
    return undefined;
  }
  return value;
}

/** 可选数字：只检查类型；缺省返回 undefined。 */
function optionalNumber(value: unknown, ctx: ValueContext): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(ctx, '必须是数字');
    return undefined;
  }
  return value;
}

/** 必填双语对象 { zh, en }，两侧都必须是非空字符串。 */
function requireBilingual(value: unknown, ctx: ValueContext): Bilingual {
  if (value === undefined) {
    fail(ctx, '缺失（需要 { zh, en } 双语对象）');
    return { zh: '', en: '' };
  }
  if (!isObject(value)) {
    fail(ctx, '必须是 { zh, en } 双语对象');
    return { zh: '', en: '' };
  }
  const zh = requireString(value['zh'], { ...ctx, path: `${ctx.path}.zh` });
  const en = requireString(value['en'], { ...ctx, path: `${ctx.path}.en` });
  return { zh, en };
}

/** 可选双语对象：缺省返回 undefined，出现则按 { zh, en } 校验。 */
function optionalBilingual(value: unknown, ctx: ValueContext): Bilingual | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requireBilingual(value, ctx);
}

function requireArray(value: unknown, ctx: ValueContext): unknown[] {
  if (value === undefined) {
    fail(ctx, '缺失（必填数组）');
    return [];
  }
  if (!Array.isArray(value)) {
    fail(ctx, '必须是数组');
    return [];
  }
  return value;
}

// ---------- 各部分校验 ----------

interface ManifestResult {
  schemaVersion: number;
}

function validateManifest(value: unknown, ctx: Context, file: string): ManifestResult {
  const v: ValueContext = { ...ctx, file, path: 'schemaVersion' };
  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是对象 { "schemaVersion": 1 }' });
    return { schemaVersion: 0 };
  }
  const raw = value['schemaVersion'];
  if (raw === undefined) {
    fail(v, '缺失（当前只支持 schemaVersion = 1）');
    return { schemaVersion: 0 };
  }
  if (raw !== CONTENT_SCHEMA_VERSION) {
    fail(v, `不受支持的版本：期望 ${CONTENT_SCHEMA_VERSION}，实际 ${JSON.stringify(raw)}`);
    return { schemaVersion: 0 };
  }
  return { schemaVersion: raw };
}

interface IndexResult {
  categories: ContentCategory[];
  /** 清单登记的 sceneId（去重、按首次出现顺序） → 所属分类与分类内顺序 */
  registrations: { id: string; categoryKey: string; sort: number }[];
}

function validateIndex(value: unknown, ctx: Context, file: string): IndexResult {
  const result: IndexResult = { categories: [], registrations: [] };
  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是对象 { "categories": [...] }' });
    return result;
  }
  if (value['categories'] === undefined) {
    ctx.errors.push({ file, path: 'categories', message: '缺失（必填数组）' });
    return result;
  }
  const rawCategories = requireArray(value['categories'], { ...ctx, file, path: 'categories' });

  const seenCategoryKeys = new Set<string>();
  const seenSceneIds = new Set<string>();

  rawCategories.forEach((rawCategory, index) => {
    const base = `categories[${index}]`;
    if (!isObject(rawCategory)) {
      ctx.errors.push({ file, path: base, message: '必须是对象' });
      return;
    }

    const category: ContentCategory = {
      key: '',
      name: { zh: '', en: '' },
      sceneIds: [],
    };

    const keyCtx = { ...ctx, file, path: `${base}.key` };
    const key = requireString(rawCategory['key'], keyCtx);
    category.key = key;
    if (key !== '') {
      if (seenCategoryKeys.has(key)) {
        fail(keyCtx, `分类 key "${key}" 重复（key 必须唯一）`);
      } else {
        seenCategoryKeys.add(key);
      }
    }

    category.name = requireBilingual(rawCategory['name'], {
      ...ctx,
      file,
      path: `${base}.name`,
    });

    const icon = optionalString(rawCategory['icon'], {
      ...ctx,
      file,
      path: `${base}.icon`,
    });
    if (icon !== undefined) {
      category.icon = icon;
    }
    if (icon === undefined && rawCategory['icon'] === undefined) {
      warn({ ...ctx, file, path: `${base}.icon` }, '建议补充 icon（一个 emoji）');
    }

    const desc = optionalBilingual(rawCategory['desc'], {
      ...ctx,
      file,
      path: `${base}.desc`,
    });
    if (desc !== undefined) {
      category.desc = desc;
    }

    if (rawCategory['sceneIds'] === undefined) {
      ctx.errors.push({ file, path: `${base}.sceneIds`, message: '缺失（必填数组，可为空数组）' });
    } else if (!Array.isArray(rawCategory['sceneIds'])) {
      ctx.errors.push({ file, path: `${base}.sceneIds`, message: '必须是数组' });
    } else {
      rawCategory['sceneIds'].forEach((rawId, sort) => {
        const idCtx = { ...ctx, file, path: `${base}.sceneIds[${sort}]` };
        const id = requireString(rawId, idCtx);
        if (id === '') {
          return;
        }
        category.sceneIds.push(id);
        if (seenSceneIds.has(id)) {
          fail(idCtx, `场景 id "${id}" 重复登记（场景 id 必须全局唯一）`);
          return;
        }
        seenSceneIds.add(id);
        result.registrations.push({ id, categoryKey: category.key, sort });
      });
    }

    result.categories.push(category);
  });

  return result;
}

function validateScene(value: unknown, id: string, ctx: Context, file: string): ContentScene {
  const scene: ContentScene = {
    id,
    title: { zh: '', en: '' },
    scene: { zh: '', en: '' },
    vocabulary: [],
    dialogue: [],
  };

  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是场景对象' });
    return scene;
  }

  // id 必须与文件名 / 清单登记一致
  const idCtx = { ...ctx, file, path: 'id' };
  const rawId = requireString(value['id'], idCtx);
  if (rawId !== '' && rawId !== id) {
    fail(idCtx, `场景 id "${rawId}" 与文件名/清单登记 "${id}" 不一致`);
  }
  scene.id = rawId === '' ? id : rawId;

  const category = optionalBilingual(value['category'], { ...ctx, file, path: 'category' });
  if (category !== undefined) {
    scene.category = category;
  }

  const icon = optionalString(value['icon'], { ...ctx, file, path: 'icon' });
  if (icon !== undefined) {
    scene.icon = icon;
  }
  if (icon === undefined && value['icon'] === undefined) {
    warn({ ...ctx, file, path: 'icon' }, '建议补充 icon（一个 emoji）');
  }

  const minutes = optionalNumber(value['minutes'], { ...ctx, file, path: 'minutes' });
  if (minutes !== undefined) {
    scene.minutes = minutes;
  }

  const level = optionalBilingual(value['level'], { ...ctx, file, path: 'level' });
  if (level !== undefined) {
    scene.level = level;
  }

  scene.title = requireBilingual(value['title'], { ...ctx, file, path: 'title' });
  scene.scene = requireBilingual(value['scene'], { ...ctx, file, path: 'scene' });

  // 词汇
  const rawVocabulary = requireArray(value['vocabulary'], {
    ...ctx,
    file,
    path: 'vocabulary',
  });
  rawVocabulary.forEach((rawItem, index) => {
    const base = `vocabulary[${index}]`;
    if (!isObject(rawItem)) {
      ctx.errors.push({ file, path: base, message: '必须是对象' });
      return;
    }
    const item: ContentVocabulary = {
      word: requireString(rawItem['word'], { ...ctx, file, path: `${base}.word` }),
      meaning: requireBilingual(rawItem['meaning'], { ...ctx, file, path: `${base}.meaning` }),
    };
    const phonetic = optionalString(rawItem['phonetic'], {
      ...ctx,
      file,
      path: `${base}.phonetic`,
    });
    if (phonetic !== undefined) {
      item.phonetic = phonetic;
    }
    const pos = optionalString(rawItem['pos'], { ...ctx, file, path: `${base}.pos` });
    if (pos !== undefined) {
      item.pos = pos;
    }
    const example = optionalString(rawItem['example'], {
      ...ctx,
      file,
      path: `${base}.example`,
    });
    if (example !== undefined) {
      item.example = example;
    }
    scene.vocabulary.push(item);
  });

  // 对话
  const rawDialogue = requireArray(value['dialogue'], { ...ctx, file, path: 'dialogue' });
  let realLines = 0;
  rawDialogue.forEach((rawItem, index) => {
    const base = `dialogue[${index}]`;
    if (!isObject(rawItem)) {
      ctx.errors.push({ file, path: base, message: '必须是对象（divider 或 line）' });
      return;
    }

    if (rawItem['divider'] !== undefined) {
      const divider = requireBilingual(rawItem['divider'], {
        ...ctx,
        file,
        path: `${base}.divider`,
      });
      scene.dialogue.push({ divider });
      return;
    }

    const line: ContentDialogueLine = {
      roleKey: requireString(rawItem['roleKey'], { ...ctx, file, path: `${base}.roleKey` }),
      role: requireBilingual(rawItem['role'], { ...ctx, file, path: `${base}.role` }),
      en: requireString(rawItem['en'], { ...ctx, file, path: `${base}.en` }),
      zh: requireString(rawItem['zh'], { ...ctx, file, path: `${base}.zh` }),
    };
    if (line.en !== '') {
      realLines += 1;
    }
    scene.dialogue.push(line);
  });

  if (realLines === 0) {
    ctx.errors.push({
      file,
      path: 'dialogue',
      message: '里没有任何对话行（至少需要一条带 en 的 roleKey 对话）',
    });
  }

  return scene;
}

function validatePatterns(value: unknown, ctx: Context, file: string): ContentPatternCategory[] {
  const categories: ContentPatternCategory[] = [];
  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是对象 { "categories": [...] }' });
    return categories;
  }
  if (value['categories'] === undefined) {
    ctx.errors.push({ file, path: 'categories', message: '缺失（必填数组）' });
    return categories;
  }
  const rawCategories = requireArray(value['categories'], { ...ctx, file, path: 'categories' });
  const seenKeys = new Set<string>();

  rawCategories.forEach((rawCategory, index) => {
    const base = `categories[${index}]`;
    if (!isObject(rawCategory)) {
      ctx.errors.push({ file, path: base, message: '必须是对象' });
      return;
    }
    const keyCtx = { ...ctx, file, path: `${base}.key` };
    const key = requireString(rawCategory['key'], keyCtx);
    if (key !== '') {
      if (seenKeys.has(key)) {
        fail(keyCtx, `分类 key "${key}" 重复（key 必须唯一）`);
      } else {
        seenKeys.add(key);
      }
    }
    const category: ContentPatternCategory = {
      key,
      name: requireBilingual(rawCategory['name'], { ...ctx, file, path: `${base}.name` }),
      patterns: [],
    };
    const icon = optionalString(rawCategory['icon'], {
      ...ctx,
      file,
      path: `${base}.icon`,
    });
    if (icon !== undefined) {
      category.icon = icon;
    }

    const rawPatterns = requireArray(rawCategory['patterns'], {
      ...ctx,
      file,
      path: `${base}.patterns`,
    });
    rawPatterns.forEach((rawPattern, patternIndex) => {
      const pbase = `${base}.patterns[${patternIndex}]`;
      if (!isObject(rawPattern)) {
        ctx.errors.push({ file, path: pbase, message: '必须是对象' });
        return;
      }
      const pattern: ContentPattern = {
        formula: requireString(rawPattern['formula'], {
          ...ctx,
          file,
          path: `${pbase}.formula`,
        }),
        meaning: requireBilingual(rawPattern['meaning'], {
          ...ctx,
          file,
          path: `${pbase}.meaning`,
        }),
        usage: requireBilingual(rawPattern['usage'], {
          ...ctx,
          file,
          path: `${pbase}.usage`,
        }),
        examples: [],
      };

      const rawExamples = requireArray(rawPattern['examples'], {
        ...ctx,
        file,
        path: `${pbase}.examples`,
      });
      rawExamples.forEach((rawExample, exampleIndex) => {
        const ebase = `${pbase}.examples[${exampleIndex}]`;
        if (!isObject(rawExample)) {
          ctx.errors.push({ file, path: ebase, message: '必须是对象 { en, zh? }' });
          return;
        }
        const example: ContentPatternExample = {
          en: requireString(rawExample['en'], { ...ctx, file, path: `${ebase}.en` }),
        };
        const zh = optionalString(rawExample['zh'], {
          ...ctx,
          file,
          path: `${ebase}.zh`,
        });
        if (zh !== undefined) {
          example.zh = zh;
        }
        pattern.examples.push(example);
      });

      category.patterns.push(pattern);
    });

    categories.push(category);
  });

  return categories;
}

function validateGlossary(value: unknown, ctx: Context, file: string): ContentGlossary {
  const glossary: ContentGlossary = {};
  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是对象（单词 → 词条）' });
    return glossary;
  }

  for (const [word, rawEntry] of Object.entries(value)) {
    const pathLabel = `["${word}"]`;
    if (word.trim() === '') {
      ctx.errors.push({ file, path: '', message: '词条 key 不能为空' });
      continue;
    }
    if (!isObject(rawEntry)) {
      ctx.errors.push({ file, path: pathLabel, message: '必须是词条对象' });
      continue;
    }
    const entry: ContentGlossaryEntry = {
      meaning: requireBilingual(rawEntry['meaning'], {
        ...ctx,
        file,
        path: `${pathLabel}.meaning`,
      }),
    };
    const phonetic = optionalString(rawEntry['phonetic'], {
      ...ctx,
      file,
      path: `${pathLabel}.phonetic`,
    });
    if (phonetic !== undefined) {
      entry.phonetic = phonetic;
    }
    const pos = optionalString(rawEntry['pos'], { ...ctx, file, path: `${pathLabel}.pos` });
    if (pos !== undefined) {
      entry.pos = pos;
    }

    if (rawEntry['collocations'] !== undefined) {
      if (!Array.isArray(rawEntry['collocations'])) {
        ctx.errors.push({
          file,
          path: `${pathLabel}.collocations`,
          message: '必须是数组',
        });
      } else {
        const collocations: ContentCollocation[] = [];
        rawEntry['collocations'].forEach((rawCollocation, index) => {
          const cbase = `${pathLabel}.collocations[${index}]`;
          if (!isObject(rawCollocation)) {
            ctx.errors.push({ file, path: cbase, message: '必须是对象 { en, zh? }' });
            return;
          }
          const collocation: ContentCollocation = {
            en: requireString(rawCollocation['en'], { ...ctx, file, path: `${cbase}.en` }),
          };
          const zh = optionalString(rawCollocation['zh'], {
            ...ctx,
            file,
            path: `${cbase}.zh`,
          });
          if (zh !== undefined) {
            collocation.zh = zh;
          }
          collocations.push(collocation);
        });
        if (collocations.length > 0) {
          entry.collocations = collocations;
        }
      }
    }

    glossary[word] = entry;
  }

  return glossary;
}

function validateCommon(value: unknown, ctx: Context, file: string): ContentCommon {
  const common: ContentCommon = {};
  if (!isObject(value)) {
    ctx.errors.push({ file, path: '', message: '顶层必须是对象（单词 → 中文释义）' });
    return common;
  }
  for (const [word, rawMeaning] of Object.entries(value)) {
    if (word.trim() === '') {
      ctx.errors.push({ file, path: '', message: '单词 key 不能为空' });
      continue;
    }
    if (!isNonEmptyString(rawMeaning)) {
      ctx.errors.push({
        file,
        path: `["${word}"]`,
        message: '必须是非空字符串（中文释义）',
      });
      continue;
    }
    common[word] = rawMeaning;
  }
  return common;
}

// ---------- 统计与 hash ----------

function computeStats(data: ContentData): ContentStats {
  const stats: ContentStats = {
    categories: data.categories.length,
    scenes: data.scenes.length,
    vocabulary: 0,
    dialogueLines: 0,
    patterns: 0,
    patternExamples: 0,
    glossaryWords: Object.keys(data.glossary).length,
    commonWords: Object.keys(data.common).length,
  };

  for (const { scene } of data.scenes) {
    stats.vocabulary += scene.vocabulary.length;
    // 与旧导入器一致：分节标题不计入「对话行」，只数有英文台词的行。
    stats.dialogueLines += scene.dialogue.filter(
      (item) => !('divider' in item) && item.en !== ''
    ).length;
  }

  for (const category of data.patterns) {
    stats.patterns += category.patterns.length;
    for (const pattern of category.patterns) {
      stats.patternExamples += pattern.examples.length;
    }
  }

  return stats;
}

function computeHash(files: HashFile[]): string {
  const sorted = [...files].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const hash = crypto.createHash('sha256');
  for (const entry of sorted) {
    // 同时混入相对路径与原始字节，并用 NUL 分隔，避免不同文件拼接产生歧义。
    hash.update(entry.rel, 'utf8');
    hash.update('\0');
    hash.update(entry.bytes);
    hash.update('\0');
  }
  return hash.digest('hex');
}

// ---------- 对外入口 ----------

/**
 * 读取并校验全部内容。任何错误都会收集在返回值里，绝不抛异常。
 * 校验通过时才返回 data/stats/hash；有错误时 hash 仍会尽量给出（便于诊断）。
 */
export function checkContent(repoRoot: string = REPO_ROOT): ContentCheckResult {
  const ctx: Context = { errors: [], warnings: [] };
  const hashFiles: HashFile[] = [];
  let hashComplete = true;

  const load = (rel: string): unknown => {
    const parsed = readJsonFile(repoRoot, `${CONTENT_DIR}/${rel}`, ctx.errors);
    if (parsed === null) {
      hashComplete = false;
      return undefined;
    }
    hashFiles.push({ rel: toPosix(`${CONTENT_DIR}/${rel}`), bytes: parsed.bytes });
    return parsed.value;
  };

  // 1) manifest
  const manifestValue = load('manifest.json');
  if (manifestValue !== undefined) {
    validateManifest(manifestValue, ctx, `${CONTENT_DIR}/manifest.json`);
  }

  // 2) 场景清单
  const indexValue = load('scenes-index.json');
  const index =
    indexValue === undefined
      ? { categories: [], registrations: [] }
      : validateIndex(indexValue, ctx, `${CONTENT_DIR}/scenes-index.json`);

  // 3) 清单登记的场景（按清单首次出现顺序）
  const loadedScenes: LoadedScene[] = [];
  for (const registration of index.registrations) {
    const rel = `${CONTENT_DIR}/scenes/${registration.id}.json`;
    const parsed = readJsonFile(repoRoot, rel, ctx.errors);
    if (parsed === null) {
      hashComplete = false;
      continue;
    }
    hashFiles.push({ rel: toPosix(rel), bytes: parsed.bytes });
    const scene = validateScene(parsed.value, registration.id, ctx, toPosix(rel));
    loadedScenes.push({
      scene,
      categoryKey: registration.categoryKey,
      sort: registration.sort,
    });
  }

  // 4) 未登记的场景文件（只提醒，不加载；_ 开头的文件完全忽略）
  const scenesDir = path.join(repoRoot, CONTENT_DIR, 'scenes');
  let sceneFiles: string[] = [];
  try {
    sceneFiles = fs.readdirSync(scenesDir);
  } catch {
    // 目录不存在时，登记场景的读取已经报过错了
  }
  const registeredIds = new Set(index.registrations.map((registration) => registration.id));
  const knownFiles = new Set(index.registrations.map((registration) => `${registration.id}.json`));
  for (const name of sceneFiles.sort()) {
    if (!name.endsWith('.json') || name.startsWith('_') || knownFiles.has(name)) {
      continue;
    }
    const id = name.slice(0, -'.json'.length);
    if (!registeredIds.has(id)) {
      ctx.warnings.push({
        file: toPosix(`${CONTENT_DIR}/scenes/${name}`),
        path: '',
        message:
          '未在 content/scenes-index.json 中登记，不会被加载；请登记 id 或改成 _ 开头的模板/草稿',
      });
    }
  }

  // 5) 句型、词库、常用词
  const patternsValue = load('patterns.json');
  const patterns =
    patternsValue === undefined
      ? []
      : validatePatterns(patternsValue, ctx, `${CONTENT_DIR}/patterns.json`);

  const glossaryValue = load('glossary.json');
  const glossary =
    glossaryValue === undefined
      ? {}
      : validateGlossary(glossaryValue, ctx, `${CONTENT_DIR}/glossary.json`);

  const commonValue = load('common-words.json');
  const common =
    commonValue === undefined
      ? {}
      : validateCommon(commonValue, ctx, `${CONTENT_DIR}/common-words.json`);

  const data: ContentData = {
    categories: index.categories,
    scenes: loadedScenes,
    patterns,
    glossary,
    common,
  };

  const result: ContentCheckResult = {
    ok: ctx.errors.length === 0,
    errors: ctx.errors,
    warnings: ctx.warnings,
  };
  if (hashComplete && hashFiles.length > 0) {
    result.hash = computeHash(hashFiles);
  }
  if (result.ok) {
    result.stats = computeStats(data);
    result.data = data;
  }
  return result;
}

/**
 * 读取并校验内容；有错误时抛 ContentValidationError（errors 包含全部错误）。
 * 校验失败时调用方不应触碰数据库。
 */
export function loadContent(repoRoot: string = REPO_ROOT): LoadedContent {
  const result = checkContent(repoRoot);
  if (
    !result.ok ||
    result.data === undefined ||
    result.hash === undefined ||
    result.stats === undefined
  ) {
    throw new ContentValidationError(result.errors, result.warnings);
  }
  return {
    ...result.data,
    hash: result.hash,
    stats: result.stats,
    warnings: result.warnings,
  };
}
