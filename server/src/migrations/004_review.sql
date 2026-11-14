-- 004_review.sql — 复习调度（SRS）与学习进度（Stage 5a）
--
-- 设计要点：
--   1) review_schedule 用 (user_id, word_lower) 做主键，与 user_wordbook.word_lower 对齐；
--   2) review_log 只追加，用来做统计/回溯，不参与队列计算；
--   3) user_progress 记录「看到第几句、播了多少句、花了多少秒、是否完成」；
--   4) 时间统一 ISO8601 UTC 字符串，字符串比较即时间比较。

CREATE TABLE review_schedule (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  word_lower TEXT NOT NULL,
  ease REAL NOT NULL DEFAULT 2.5,
  interval_days INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  due_at TEXT NOT NULL,
  last_reviewed_at TEXT,
  PRIMARY KEY (user_id, word_lower)
);

CREATE INDEX idx_review_due ON review_schedule (user_id, due_at);

CREATE TABLE review_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  word_lower TEXT NOT NULL,
  rating INTEGER NOT NULL,
  interval_days INTEGER NOT NULL,
  ease REAL NOT NULL,
  reviewed_at TEXT NOT NULL
);

CREATE INDEX idx_review_log_user ON review_log (user_id, reviewed_at);

CREATE TABLE user_progress (
  user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  last_line_index INTEGER NOT NULL DEFAULT 0,
  lines_played INTEGER NOT NULL DEFAULT 0,
  seconds_spent INTEGER NOT NULL DEFAULT 0,
  completed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, scene_id)
);
