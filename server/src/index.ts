/**
 * 进程入口：打开数据库 → 创建 app → 监听端口 → 处理优雅关闭。
 * 只做「启动/停止」这一件事，业务逻辑一律不写在这里。
 */

import type { Server } from 'node:http';
import { createApp } from './app.js';
import { closeDb, openDb } from './db.js';
import { config } from './env.js';

// 打开数据库时会自动建目录、执行未应用的迁移。
const db = openDb();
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
