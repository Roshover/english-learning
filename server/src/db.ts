/**
 * 数据库连接与迁移。
 *
 * 用 Node 22 内置的 node:sqlite（不需要任何第三方原生依赖）。
 * 迁移靠 SQLite 自带的 PRAGMA user_version 记录「已经应用到第几版」，
 * 启动时把还没应用的 migrations/*.sql 按文件名顺序补齐，所以重复启动是安全的。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './env.js';

/** migrations/ 目录：开发时是 src/migrations，构建后是 dist/migrations（由 build 脚本复制）。 */
const MIGRATIONS_DIR = path.resolve(import.meta.dirname, 'migrations');

/** 迁移文件名形如 001_init.sql，前缀数字就是版本号。 */
const MIGRATION_FILE = /^(\d{3})_[\w-]+\.sql$/;

const MEMORY_DB = ':memory:';

/**
 * 打开数据库并保证表结构是最新的。
 * 传 ':memory:' 可以开一个内存库，测试常用。
 */
export function openDb(dbPath: string = config.dbPath): DatabaseSync {
  // 目录可能还不存在（比如第一次运行时的 ./data/），先建出来。
  if (dbPath !== MEMORY_DB) {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);

  // WAL：读写并发更好，崩溃恢复也更稳。
  db.exec('PRAGMA journal_mode = WAL');
  // 外键约束默认是关的，必须每个连接手动打开，否则 ON DELETE CASCADE 不生效。
  db.exec('PRAGMA foreign_keys = ON');

  migrate(db);
  return db;
}

/** 关闭连接。所有用完数据库的地方（进程退出、测试结束）都应该调用。 */
export function closeDb(db: DatabaseSync): void {
  db.close();
}

/** 执行尚未应用的迁移，返回当前 schema 版本号。 */
export function migrate(db: DatabaseSync): number {
  const currentVersion = readUserVersion(db);

  for (const file of listMigrationFiles()) {
    const version = parseVersion(file);
    if (version <= currentVersion) {
      continue;
    }
    applyMigration(db, file, version);
  }

  return readUserVersion(db);
}

/** 读当前 schema 版本；空库（user_version = 0）表示一版都没应用过。 */
function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get();
  const value = row?.['user_version'];
  return typeof value === 'number' ? value : 0;
}

/** 列出 migrations/ 下的 SQL 文件并按版本号升序排列。 */
function listMigrationFiles(): string[] {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error(`找不到迁移目录：${MIGRATIONS_DIR}`);
  }

  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => MIGRATION_FILE.test(file))
    .sort((a, b) => parseVersion(a) - parseVersion(b));
}

function parseVersion(file: string): number {
  const match = MIGRATION_FILE.exec(file);
  if (!match?.[1]) {
    throw new Error(`迁移文件名不合法（应形如 001_init.sql）：${file}`);
  }
  return Number(match[1]);
}

/**
 * 应用单个迁移文件：整个文件 + 版本号更新放在一个事务里，失败就整体回滚。
 * node:sqlite 没有事务辅助函数，所以手写 BEGIN / COMMIT / ROLLBACK。
 */
function applyMigration(db: DatabaseSync, file: string, version: number): void {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');

  db.exec('BEGIN');
  try {
    db.exec(sql);
    // PRAGMA 不支持参数绑定；version 来自上面用正则校验过的文件名，是纯数字。
    db.exec(`PRAGMA user_version = ${version}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
