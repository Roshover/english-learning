/**
 * 进程入口：创建 app、监听端口、处理优雅关闭。
 * 只做「启动/停止」这一件事，业务逻辑一律不写在这里。
 */

import type { Server } from 'node:http';
import { createApp } from './app.js';
import { config } from './env.js';

const app = createApp();

const server: Server = app.listen(config.port, () => {
  console.log(`[server] 已启动，监听端口 ${config.port}（http://localhost:${config.port}）`);
});

/** 关闭顺序：先停止接收新连接，再等已有连接结束，最后退出进程。 */
function shutdown(signal: string): void {
  console.log(`[server] 收到 ${signal}，开始优雅关闭...`);

  server.close((err) => {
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
