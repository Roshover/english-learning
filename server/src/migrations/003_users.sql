-- 003_users.sql — 账号与用户数据（Stage 4a）
--
-- 设计要点：
--   1) 密码只存 scrypt 派生值（格式 scrypt$N$r$p$salt$hash），绝不存明文；
--   2) 会话只存 sha256(token) 的 hex，原令牌只发给客户端，库泄露也无法直接冒用；
--   3) 时间统一 ISO8601 UTC 字符串（如 2026-11-14T15:00:00.000Z），字符串比较即时间比较；
--   4) 所有用户数据表都以 user_id 为第一列，查询必须带 user_id 条件。

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- 统一小写存储
  password_hash TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,         -- sha256(token) hex
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- 生词本：word 保留原始大小写用于展示，word_lower 用于唯一性与比较
CREATE TABLE user_wordbook (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  word TEXT NOT NULL,
  word_lower TEXT NOT NULL,
  phonetic TEXT,
  meaning TEXT,
  scene_id TEXT,
  source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, word_lower)
);

-- 逐句笔记：一个用户对一个场景的某一行只有一条笔记
CREATE TABLE user_notes (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  line_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scene_id, line_index)
);

-- 用户偏好：一个用户一行，字段可空（没设置过就不返回该字段）
CREATE TABLE user_prefs (
  user_id INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  lang TEXT,
  tts_rate REAL,
  tts_voice TEXT,
  accent TEXT,
  show_translation INTEGER,
  updated_at TEXT NOT NULL
);
