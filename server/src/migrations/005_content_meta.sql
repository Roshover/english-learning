-- 005_content_meta.sql — 记录已导入内容的 hash 与导入时间
--
-- 背景：content/*.json 是唯一内容源，服务启动时自动校验并导入。
--   - 每次导入后把「全部内容文件的 hash」写进 content_meta；
--   - 下次启动先算 hash，与这里相同就跳过导入（不改内容表、也不改用户表）；
--   - 只有内容真的变了（或首次启动）才会重新全量写入内容表。
--
-- 注：这里只记录内容来源的元信息，user_* / review_* / sessions 等用户数据表完全不参与导入。

CREATE TABLE content_meta (
  key TEXT PRIMARY KEY,        -- 目前只有 'content'（为将来其它可导入内容预留）
  hash TEXT NOT NULL,          -- 内容源 sha256（相对路径 + 原始字节）
  imported_at TEXT NOT NULL    -- 最近一次成功导入的时间（ISO8601 UTC）
);
