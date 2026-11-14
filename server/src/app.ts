/**
 * Express 应用装配。
 *
 * `createApp(db)` 只负责「把 app 造出来」，不负责 listen，也不负责打开数据库。
 * 这样测试可以直接拿一个临时库 + 随机端口启动，index.ts 负责真正的进程启动。
 *
 * 中间件顺序很关键：
 *   JSON 解析 → 健康检查 → /api/v1 接口 → 私有路径拦截 → 静态前端 → 404 → 错误处理
 */

import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendError } from './lib/response.js';
import { createContentRouter } from './routes/content.js';

/**
 * 前端静态资源根目录 = 仓库根（index.html / css / js / data 所在的地方）。
 * 开发时是 server/src，构建后是 server/dist，往上一级都是 server，再上一级就是仓库根。
 */
const WEB_ROOT = path.resolve(import.meta.dirname, '../..');

export function createApp(db: DatabaseSync): express.Express {
  const app = express();

  // 解析 JSON 请求体；1mb 上限够用，也避免超大请求打满内存。
  app.use(express.json({ limit: '1mb' }));

  // 健康检查：给部署平台 / 反向代理探活用，body 必须恰好是 {"ok":true}
  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  // 业务接口
  app.use('/api/v1', createContentRouter(db));

  // 静态托管之前先挡掉不该公开的路径（见 isPrivatePath 的说明）。
  app.use(blockPrivatePaths);

  // 托管前端 SPA 的静态文件：/ 直接命中 index.html，不需要 SPA fallback（本项目是 hash 路由）。
  app.use(
    express.static(WEB_ROOT, {
      index: 'index.html',
      // 点文件（.git/.env 等）即便前面漏掉，这里也不返回内容。
      dotfiles: 'deny',
    })
  );

  // 兜底 404：返回 JSON 而不是 Express 默认的 HTML 错误页，
  // 这样客户端始终只需处理一种响应格式。
  app.use((req: Request, res: Response) => {
    sendError(res, 404, 'NOT_FOUND', `未找到路由：${req.method} ${req.originalUrl}`);
  });

  // 统一错误处理：Express 靠「4 个参数」识别错误中间件，所以 next 必须保留。
  // 细节只写进服务端日志，返回给客户端的永远是同一句安全文案。
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    console.error('[error] 未处理的异常：', err);

    // 响应头已经发出时交给 Express 默认处理器收尾，避免重复写响应头。
    if (res.headersSent) {
      next(err);
      return;
    }

    sendError(res, 500, 'INTERNAL', '服务器内部错误');
  });

  return app;
}

/**
 * 只允许访问「前端静态资源」，其余一律当 404 处理（不提示文件是否存在）。
 *
 * 仓库根同时也放着后端的源码、依赖和数据库，必须挡住：
 *   - server/        后端源码、package-lock.json、数据库文件
 *   - node_modules/
 *   - 任何点文件/点目录（.git/、.env、.github/ ...）
 *   - 路径穿越（..）
 *   - *.db / *.db-wal / *.db-shm / *.sqlite 等数据库文件
 */
function blockPrivatePaths(req: Request, res: Response, next: NextFunction): void {
  if (!isPrivatePath(req.path)) {
    next();
    return;
  }
  sendError(res, 404, 'NOT_FOUND', `未找到路由：${req.method} ${req.originalUrl}`);
}

function isPrivatePath(rawPath: string): boolean {
  let pathname: string;
  try {
    // req.path 是不带 query 的原始路径，这里先解码，防止 %2e%2e / %2e 之类的绕过。
    pathname = decodeURIComponent(rawPath);
  } catch {
    return true;
  }

  const segments = pathname
    .toLowerCase()
    .split('/')
    .filter((segment) => segment !== '');

  if (segments.some((segment) => segment === '..')) {
    return true;
  }

  // 点文件 / 点目录（.git、.env、.github、.vscode ...）
  if (segments.some((segment) => segment.startsWith('.'))) {
    return true;
  }

  // 后端目录与依赖目录
  if (segments[0] === 'server' || segments[0] === 'node_modules') {
    return true;
  }

  // 数据库文件及其侧车文件
  const lastSegment = segments[segments.length - 1] ?? '';
  return /\.(db|db-wal|db-shm|sqlite|sqlite3)$/.test(lastSegment);
}
