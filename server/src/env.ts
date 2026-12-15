/**
 * 环境配置。
 *
 * 所有环境变量都在这里集中读取和校验，其它模块只 import `config`，
 * 不再直接访问 process.env，这样配置来源只有一处，排查问题更方便。
 */

// .env 是可选的：本地开发时存在就读，不存在（比如生产环境只注入环境变量）也不报错。
// 注意：process.loadEnvFile 读取的是「当前工作目录」下的 .env。
try {
  process.loadEnvFile('.env');
} catch {
  // .env 可选，缺失不报错
}

import path from 'node:path';

const DEFAULT_PORT = 3000;
const DEFAULT_DB_PATH = './data/app.db';

/**
 * server/ 目录（src/env.ts 与 build 后的 dist/env.ts 都向上一级）。
 * TTS 的模型/缓存目录不依赖启动 cwd，统一相对 server/ 解析。
 */
const SERVER_ROOT = path.resolve(import.meta.dirname, '..');

const DEFAULT_TTS_MODEL_DIR = 'models/kokoro-v1.0-en';
const DEFAULT_TTS_CACHE_DIR = 'data/tts-cache';

/** 读取目录类环境变量：空值用默认；相对路径相对 server/ 解析，绝对路径原样规范化。 */
function resolveServerDir(raw: string | undefined, fallback: string): string {
  const value = raw === undefined || raw.trim() === '' ? fallback : raw.trim();
  return path.isAbsolute(value) ? path.normalize(value) : path.resolve(SERVER_ROOT, value);
}

/**
 * 把字符串解析成合法端口号（1~65535 的整数）。
 * 未设置或为空时用默认端口；其余非法值直接抛错，让问题在启动时就暴露。
 */
function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PORT;
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT 配置非法：期望 1~65535 之间的整数，实际收到 "${raw}"`);
  }

  return port;
}

export interface Config {
  /** HTTP 监听端口，默认 3000 */
  port: number;
  /** SQLite 数据库文件路径，默认 ./data/app.db（Stage 0 尚未使用） */
  dbPath: string;
  /** JWT 签名密钥，Stage 0 允许为空（尚未做鉴权） */
  jwtSecret: string | undefined;
  /** 本地 Kokoro 模型目录，默认 server/models/kokoro-v1.0-en（KOKORO_MODEL_DIR 可覆盖） */
  ttsModelDir: string;
  /** TTS 磁盘缓存目录，默认 server/data/tts-cache（TTS_CACHE_DIR 可覆盖，已 gitignore） */
  ttsCacheDir: string;
}

export const config: Config = {
  port: parsePort(process.env.PORT),
  dbPath: process.env.DB_PATH ?? DEFAULT_DB_PATH,
  jwtSecret: process.env.JWT_SECRET,
  ttsModelDir: resolveServerDir(process.env.KOKORO_MODEL_DIR, DEFAULT_TTS_MODEL_DIR),
  ttsCacheDir: resolveServerDir(process.env.TTS_CACHE_DIR, DEFAULT_TTS_CACHE_DIR),
};
