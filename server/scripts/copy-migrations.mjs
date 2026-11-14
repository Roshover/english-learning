// 构建后把 src/migrations/*.sql 复制到 dist/migrations/。
// 原因：tsc 只编译 .ts，不会搬运 .sql 文件，而 dist/index.js 运行时需要读迁移目录。
import fs from 'node:fs';
import path from 'node:path';

const serverRoot = path.resolve(import.meta.dirname, '..');
const sourceDir = path.join(serverRoot, 'src', 'migrations');
const targetDir = path.join(serverRoot, 'dist', 'migrations');

fs.mkdirSync(targetDir, { recursive: true });

for (const file of fs.readdirSync(sourceDir)) {
  if (file.endsWith('.sql')) {
    fs.copyFileSync(path.join(sourceDir, file), path.join(targetDir, file));
  }
}
