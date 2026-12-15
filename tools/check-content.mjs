/**
 * check-content.mjs — 内容自检的薄包装
 *
 * 真正的校验规则只有一套：server/src/content/loader.ts
 * （与启动自动导入、npm run import 使用的是同一个 checkContent/loadContent）。
 * 这里只负责用 server 自己的 tsx 跑 server/src/scripts/check-content.ts，并把退出码透传出去。
 *
 * 用法（在仓库根目录）：
 *   node tools/check-content.mjs
 * 或者直接：
 *   cd server && npm run check:content
 *
 * 退出码：0 = 通过；1 = 有错误（或环境不完整）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const CHECK_SCRIPT = path.join(SERVER_DIR, 'src', 'scripts', 'check-content.ts');

if (!fs.existsSync(CHECK_SCRIPT)) {
  console.error(`✗ 找不到内容校验脚本：${CHECK_SCRIPT}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(SERVER_DIR, 'node_modules', 'tsx'))) {
  console.error('✗ 未找到 server/node_modules/tsx，请先在 server/ 下执行 npm install');
  process.exit(1);
}

// 用当前 Node 的 --import tsx 直接跑 TS，避免 Windows 下 npm.cmd / 全局 tsx 的 shell 问题。
const result = spawnSync(process.execPath, ['--import', 'tsx', CHECK_SCRIPT], {
  cwd: SERVER_DIR,
  env: process.env,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`✗ 无法启动内容校验：${result.error.message}`);
  process.exit(1);
}

process.exit(result.status === null ? 1 : result.status);
