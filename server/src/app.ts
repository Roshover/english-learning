/**
 * Express 应用装配。
 *
 * `createApp(db)` 只负责「把 app 造出来」，不负责 listen，也不负责打开数据库。
 * 这样测试可以直接拿一个临时库 + 随机端口启动，index.ts 负责真正的进程启动。
 *
 * 中间件顺序很关键：
 *   JSON 解析 → 健康检查 → /api/v1 接口 → 私有路径拦截 → 静态前端 → 404 → 错误处理
 */

import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { sendError } from './lib/response.js';
import { createAuthRouter } from './routes/auth.js';
import { createContentRouter } from './routes/content.js';
import { createDictionaryRouter } from './routes/dictionary.js';
import { createReviewRouter } from './routes/review.js';
import { createTtsRouter } from './routes/tts.js';
import { createUserDataRouter } from './routes/userData.js';
import { TtsService } from './tts/service.js';

/**
 * 前端静态资源根目录 = 仓库根（index.html / css / js / data 所在的地方）。
 * 开发时是 server/src，构建后是 server/dist，往上一级都是 server，再上一级就是仓库根。
 */
const WEB_ROOT = path.resolve(import.meta.dirname, '../..');

export interface CreateAppOptions {
  /** 可替换的 TTS 服务（测试注入 fake 引擎/临时目录）；省略时用默认配置 */
  ttsService?: TtsService;
}

export function createApp(db: DatabaseSync, options: CreateAppOptions = {}): express.Express {
  const app = express();

  // TTS 服务构造不会加载模型；模型直到首次真正合成时才懒加载。
  const ttsService = options.ttsService ?? new TtsService();

  // 解析 JSON 请求体；1mb 上限够用，也避免超大请求打满内存。
  app.use(express.json({ limit: '1mb' }));

  // 健康检查：给部署平台 / 反向代理探活用，body 必须恰好是 {"ok":true}
  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  // 业务接口
  app.use('/api/v1', createContentRouter(db));
  app.use('/api/v1', createDictionaryRouter(db));
  app.use('/api/v1', createAuthRouter(db));
  app.use('/api/v1', createUserDataRouter(db));
  app.use('/api/v1', createReviewRouter(db));
  app.use('/api/v1', createTtsRouter(ttsService));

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
 *   - 任何形式的反斜杠（Windows 上 '\' 也是目录分隔符，见 isPrivatePath 的说明）
 */
function blockPrivatePaths(req: Request, res: Response, next: NextFunction): void {
  if (!isPrivatePath(req.path)) {
    next();
    return;
  }
  sendError(res, 404, 'NOT_FOUND', `未找到路由：${req.method} ${req.originalUrl}`);
}

/**
 * 判断一个请求路径是否属于「不能公开」的路径。
 *
 * 这里刻意做了两层检查，任一层命中就拒绝：
 *   第一层：字符串规则（反斜杠、空字节、路径穿越、点文件、server/、node_modules/、*.db ...）
 *   第二层：把最终要读取的绝对路径算出来，确认它确实在 WEB_ROOT 内，
 *           并且（存在时）用 realpath 复核，防止 8.3 短名、符号链接、结尾的点被系统忽略等花招。
 *
 * 为什么要专门管反斜杠：express.static 内部会用 path.join 拼路径，
 * 而 Windows 上 '\' 与 '/' 等价，所以 `/server%5cpackage.json` 会被解析成 server\package.json
 * 并直接返回文件内容。只按 '/' 切段是不够的。
 */
function isPrivatePath(rawPath: string): boolean {
  // 1) 原始路径里出现反斜杠（含裸 0x5C）→ 一律拒绝。
  if (rawPath.includes('\\')) {
    return true;
  }

  // 2) URL 解码；非法的 %xx 直接视为可疑请求。
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }

  // 解码后再查一次反斜杠、空字节，以及二次编码的分隔符（%5c / %2f / %00 一个字面量都不放过）。
  if (decoded.includes('\\') || decoded.includes('\0')) {
    return true;
  }
  if (/%5c|%2f|%00/i.test(decoded)) {
    return true;
  }

  // 3) 按两种分隔符切段（此时 '\' 已被拒绝，保留 /[\\/]/ 是为了这段逻辑自身不依赖上一步）。
  const segments = decoded.split(/[\\/]/).filter((segment) => segment !== '');

  for (const segment of segments) {
    // Windows 会忽略文件名结尾的点和空格（"server." 实际就是 "server"），先规整再比较。
    const normalized = segment.replace(/[. ]+$/, '').toLowerCase();

    if (segment === '..' || normalized === '..') {
      return true; // 路径穿越
    }
    if (segment.includes(':')) {
      return true; // NTFS 数据流（file::$DATA）/ 盘符
    }
    if (segment.startsWith('.')) {
      return true; // 点文件 / 点目录
    }
    if (normalized === '' || normalized === '.') {
      return true;
    }
    if (normalized === 'server' || normalized === 'node_modules') {
      return true; // 后端目录与依赖目录
    }
  }

  // 4) 数据库文件及其侧车文件（结尾的点同样先去掉再判断）
  const lastSegment = segments[segments.length - 1] ?? '';
  if (/\.(db|db-wal|db-shm|sqlite|sqlite3)$/i.test(lastSegment.replace(/[. ]+$/, ''))) {
    return true;
  }

  // 5) 兜底：按最终绝对路径复核一次（与上面的字符串判断是双保险）。
  return !isInsidePublicRoot(decoded);
}

/** 把 URL 路径映射成磁盘路径，并确认它真的落在 WEB_ROOT 内、且不在私有子目录下。 */
function isInsidePublicRoot(urlPath: string): boolean {
  const relativePath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
  // 用 './' 前缀保证 path.resolve 是「相对 WEB_ROOT」解析，而不是直接拼出绝对路径。
  const candidate = path.resolve(WEB_ROOT, `.${relativePath}`);

  if (!isInside(candidate, WEB_ROOT) || isPrivateTopLevel(candidate)) {
    return false;
  }

  // 文件真实存在时再 realpath 复核：符号链接、8.3 短名、结尾点等最终都会落到真实路径上。
  let realPath: string;
  try {
    realPath = fs.realpathSync(candidate);
  } catch {
    return true; // 文件不存在；交给 express.static 去 404 就行
  }

  return isInside(realPath, WEB_ROOT) && !isPrivateTopLevel(realPath);
}

/** target 是否等于 root 或位于 root 内部。 */
function isInside(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** 绝对路径的第一段是否是私有目录（server / node_modules / 点目录）。 */
function isPrivateTopLevel(target: string): boolean {
  const relative = path.relative(WEB_ROOT, target);
  const first = (relative.split(/[\\/]/)[0] ?? '').replace(/[. ]+$/, '').toLowerCase();
  return first === 'server' || first === 'node_modules' || first.startsWith('.');
}
