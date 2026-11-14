-- 001_init.sql — 内容层初始表结构（Stage 1）
--
-- 约定：
--   1) 表名 / 字段名一律 snake_case；类型只用 SQLite 的通用类型（INTEGER / TEXT），
--      为将来迁移到 Postgres 之类的数据库保留余地。
--   2) 业务 id（如 scenes.id）用 TEXT；代理主键用 INTEGER PRIMARY KEY（自增）。
--   3) 可选字段一律允许 NULL。接口组装时「有值才输出该字段」，绝不输出 null。
--   4) 双语字段统一拆成 *_zh / *_en 两列，避免在 SQLite 里存 JSON。

-- 场景分类（来源：data/scenes-index.js 的 categories）
CREATE TABLE categories (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  icon TEXT,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  desc_zh TEXT,
  desc_en TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 场景（来源：data/scenes/<id>.js），id 直接用业务 id，如 hotel-check-in
CREATE TABLE scenes (
  id TEXT PRIMARY KEY,
  category_key TEXT NOT NULL,
  icon TEXT,
  minutes INTEGER,
  level_zh TEXT,
  level_en TEXT,
  category_zh TEXT,
  category_en TEXT,
  title_zh TEXT NOT NULL,
  title_en TEXT NOT NULL,
  scene_zh TEXT NOT NULL,
  scene_en TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 场景词汇（来源：场景对象的 vocabulary 数组）
CREATE TABLE scene_vocabulary (
  id INTEGER PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  word TEXT NOT NULL,
  phonetic TEXT,
  pos TEXT,
  meaning_zh TEXT,
  meaning_en TEXT,
  example TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 场景对话（来源：场景对象的 dialogue 数组）
-- kind = 'divider' 时分节标题存在 divider_zh / divider_en；
-- kind = 'line' 时是一句台词，角色在 role_key / role_zh / role_en。
CREATE TABLE scene_dialogue (
  id INTEGER PRIMARY KEY,
  scene_id TEXT NOT NULL REFERENCES scenes (id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL,
  divider_zh TEXT,
  divider_en TEXT,
  role_key TEXT,
  role_zh TEXT,
  role_en TEXT,
  en TEXT,
  zh TEXT
);

-- 句型分类（来源：data/patterns.js 的 categories）
CREATE TABLE pattern_categories (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  icon TEXT,
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 句型公式（来源：pattern_categories[].patterns[]）
CREATE TABLE patterns (
  id INTEGER PRIMARY KEY,
  category_key TEXT NOT NULL,
  formula TEXT NOT NULL,
  meaning_zh TEXT,
  meaning_en TEXT,
  usage_zh TEXT,
  usage_en TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 句型例句（来源：patterns[].examples[]）
CREATE TABLE pattern_examples (
  id INTEGER PRIMARY KEY,
  pattern_id INTEGER NOT NULL REFERENCES patterns (id) ON DELETE CASCADE,
  en TEXT NOT NULL,
  zh TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 通用词库（来源：data/glossary.js，key 即单词）
CREATE TABLE glossary (
  id INTEGER PRIMARY KEY,
  word TEXT NOT NULL UNIQUE,
  phonetic TEXT,
  pos TEXT,
  meaning_zh TEXT,
  meaning_en TEXT
);

-- 词库常用搭配（来源：glossary[].collocations[]）
CREATE TABLE glossary_collocations (
  id INTEGER PRIMARY KEY,
  glossary_id INTEGER NOT NULL REFERENCES glossary (id) ON DELETE CASCADE,
  en TEXT NOT NULL,
  zh TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- 常用基础词（来源：data/common-words.js，单词 → 简明中文释义）
CREATE TABLE common_words (
  word TEXT PRIMARY KEY,
  meaning_zh TEXT NOT NULL
);

-- 外键列建索引：既加速按场景 / 分类的查询，也让级联删除不必全表扫描。
CREATE INDEX idx_scenes_category_key ON scenes (category_key);
CREATE INDEX idx_scene_vocabulary_scene_id ON scene_vocabulary (scene_id);
CREATE INDEX idx_scene_dialogue_scene_id ON scene_dialogue (scene_id);
CREATE INDEX idx_patterns_category_key ON patterns (category_key);
CREATE INDEX idx_pattern_examples_pattern_id ON pattern_examples (pattern_id);
CREATE INDEX idx_glossary_collocations_glossary_id ON glossary_collocations (glossary_id);
