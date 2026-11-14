/**
 * 用户与会话仓库：所有 users / sessions 相关的 SQL 都写在这里。
 * 路由层只调用这里的函数，不做 SQL。
 */

import type { DatabaseSync } from 'node:sqlite';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface PublicUser {
  id: number;
  email: string;
  displayName?: string;
  createdAt: string;
}

export interface SessionRow {
  token_hash: string;
  user_id: number;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
}

type Row = Record<string, unknown>;

function text(row: Row, column: string): string | null {
  const value = row[column];
  return typeof value === 'string' ? value : null;
}

function number(row: Row, column: string): number | null {
  const value = row[column];
  return typeof value === 'number' ? value : null;
}

function toUserRow(row: Row): UserRow {
  return {
    id: number(row, 'id') ?? 0,
    email: text(row, 'email') ?? '',
    password_hash: text(row, 'password_hash') ?? '',
    display_name: text(row, 'display_name'),
    created_at: text(row, 'created_at') ?? '',
    updated_at: text(row, 'updated_at') ?? '',
  };
}

/** 对外暴露的用户信息（永远不含 password_hash）。 */
export function toPublicUser(row: UserRow): PublicUser {
  const user: PublicUser = { id: row.id, email: row.email, createdAt: row.created_at };
  if (row.display_name !== null) {
    user.displayName = row.display_name;
  }
  return user;
}

/** 创建用户，返回完整行（含 password_hash，只在服务端内部使用）。 */
export function createUser(
  db: DatabaseSync,
  input: {
    email: string;
    passwordHash: string;
    displayName: string | null;
    now: string;
  }
): UserRow {
  const result = db
    .prepare(
      `INSERT INTO users (email, password_hash, display_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(input.email, input.passwordHash, input.displayName, input.now, input.now);

  const row = findUserById(db, Number(result.lastInsertRowid));
  if (row === undefined) {
    throw new Error('创建用户后回读失败');
  }
  return row;
}

export function findUserById(db: DatabaseSync, id: number): UserRow | undefined {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  return row === undefined ? undefined : toUserRow(row);
}

export function findUserByEmail(db: DatabaseSync, email: string): UserRow | undefined {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  return row === undefined ? undefined : toUserRow(row);
}

export function createSession(
  db: DatabaseSync,
  input: {
    tokenHash: string;
    userId: number;
    createdAt: string;
    expiresAt: string;
  }
): void {
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_used_at)
     VALUES (?, ?, ?, ?, NULL)`
  ).run(input.tokenHash, input.userId, input.createdAt, input.expiresAt);
}

export function findSessionByTokenHash(
  db: DatabaseSync,
  tokenHash: string
): SessionRow | undefined {
  const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash);
  if (row === undefined) {
    return undefined;
  }
  return {
    token_hash: text(row, 'token_hash') ?? '',
    user_id: number(row, 'user_id') ?? 0,
    created_at: text(row, 'created_at') ?? '',
    expires_at: text(row, 'expires_at') ?? '',
    last_used_at: text(row, 'last_used_at'),
  };
}

export function touchSession(db: DatabaseSync, tokenHash: string, at: string): void {
  db.prepare('UPDATE sessions SET last_used_at = ? WHERE token_hash = ?').run(at, tokenHash);
}

export function deleteSessionByTokenHash(db: DatabaseSync, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

/** 清理已经过期的会话（登录时顺手调用，避免表无限增长）。 */
export function deleteExpiredSessions(db: DatabaseSync, now: string): number {
  const result = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  return Number(result.changes);
}
