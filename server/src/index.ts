/**
 * 进程入口：打开数据库 → 同步内容（校验 + 按需导入）→ 创建 app → 监听端口 → 处理优雅关闭。
 * 只做「启动/停止」这一件事，业务逻辑一律不写在这里。
 */

import type { Server } from 'node:http';
import { createApp } from './app.js';
import { ContentValidationError, formatContentIssue } from './content/loader.js';
import { closeDb, openDb } from './db.js';
import { config } from './env.js';
import { ensureContentFresh } from './scripts/import-content.js';

// 打开数据库时会自动建目录、执行未应用的迁移。
const db = openDb();

// 内容源是 content/*.json：先完整校验，再按内容 hash 决定是否重新导入。
// 校验失败时不启动监听，数据库里的内容表与用户数据表都保持原样。
let content;
try {
  content = ensureContentFresh(db);
} catch (error) {
  if (error instanceof ContentValidationError) {
    console.error(
      `[content] 内容校验失败，共 ${error.errors.length} 个错误；数据库内容未改动，服务不启动。`
    );
    for (const issue of error.errors) {
      console.error('  ' + formatContentIssue(issue, 'error'));
    }
    for (const warning of error.warnings) {
      console.warn('  ' + formatContentIssue(warning, 'warning'));
    }
  } else {
    console.error('[content] 加载内容失败，数据库内容未改动，服务不启动：', error);
  }
  closeDb(db);
  process.exit(1);
}

for (const warning of content.warnings) {
  console.warn('[content] ' + formatContentIssue(warning, 'warning'));
}
if (content.imported) {
  console.log(
    `[content] 已导入内容（hash ${content.hash.slice(0, 12)}，` +
      `${content.stats?.categories ?? 0} 个分类 / ${content.stats?.scenes ?? 0} 个场景）`
  );
} else {
  console.log(`[content] 内容未变化，跳过导入（hash ${content.hash.slice(0, 12)}）`);
}

const app = createApp(db);

const server: Server = app.listen(config.port, () => {
  console.log(`[server] 已启动，监听端口 ${config.port}（http://localhost:${config.port}）`);
  console.log(`[server] 数据库：${config.dbPath}`);
});

/** 关闭顺序：先停止接收新连接，再等已有连接结束，最后关数据库、退出进程。 */
function shutdown(signal: string): void {
  console.log(`[server] 收到 ${signal}，开始优雅关闭...`);

  server.close((err) => {
    closeDb(db);

    if (err) {
      console.error('[server] 关闭时出错：', err);
      process.exit(1);
    }

    console.log('[server] 已关闭');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
