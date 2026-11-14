/**
 * Express 应用装配。
 *
 * `createApp()` 只负责「把 app 造出来」，不负责 listen。
 * 这样测试可以直接拿到 app 在随机端口上启动，index.ts 负责真正的进程启动。
 */

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

export function createApp(): express.Express {
  const app = express();

  // 解析 JSON 请求体；1mb 上限够用，也避免超大请求打满内存。
  app.use(express.json({ limit: '1mb' }));

  // 健康检查：给部署平台 / 反向代理探活用，body 必须恰好是 {"ok":true}
  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  // 兜底 404：放在所有路由之后。返回 JSON 而不是 Express 默认的 HTML 错误页，
  // 这样客户端始终只需处理一种响应格式。
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      ok: false,
      error: {
        code: 'NOT_FOUND',
        message: `未找到路由：${req.method} ${req.originalUrl}`,
      },
    });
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

    res.status(500).json({
      ok: false,
      error: {
        code: 'INTERNAL',
        message: '服务器内部错误',
      },
    });
  });

  return app;
}
