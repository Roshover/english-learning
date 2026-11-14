-- 002_dictionary.sql — 词典服务端化（Stage 3）
--
-- 数据来源：server/seed/dict-core.js（原 data/dict-core.js，由 tools/build-dict.mjs 生成）。
-- 客户端不再下载 1.5MB 的词典文件，改由后端按需查询。
--
-- 约定与内容层一致：表名/字段名 snake_case，可选字段允许 NULL，
-- 接口组装时「有值才输出」，不输出 null。

-- 词条：原形（小写）→ 音标 + 中文释义
-- word 是主键，自带索引，不再额外建。
CREATE TABLE dict_entries (
  word TEXT PRIMARY KEY,
  phonetic TEXT,
  translation_zh TEXT NOT NULL
);

-- 词形变化：变形（小写）→ 原形
CREATE TABLE dict_forms (
  form TEXT PRIMARY KEY,
  base_word TEXT NOT NULL REFERENCES dict_entries (word) ON DELETE CASCADE
);

-- 按原形反查变形（导入后校验 / 将来做词形展示会用到）
CREATE INDEX idx_dict_forms_base ON dict_forms (base_word);
