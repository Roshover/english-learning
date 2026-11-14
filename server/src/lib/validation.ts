/**
 * 请求参数校验的小工具（纯函数，不抛异常）。
 * 约定：返回 null 表示不合法，返回字符串 / 数字表示归一化后的值。
 */

const EMAIL_MAX_LENGTH = 254;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 200;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** email：trim + 小写 + 简单格式校验 + 长度上限。 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > EMAIL_MAX_LENGTH) {
    return null;
  }
  return EMAIL_PATTERN.test(email) ? email : null;
}

/** 密码：只校验长度，不做其它改写（密码必须原样参与哈希）。 */
export function isValidPassword(raw: unknown): raw is string {
  return (
    typeof raw === 'string' &&
    raw.length >= PASSWORD_MIN_LENGTH &&
    raw.length <= PASSWORD_MAX_LENGTH
  );
}

/** 可选字符串：undefined / 空串 → undefined；类型不对或超长 → null。 */
export function optionalString(raw: unknown, maxLength: number): string | undefined | null {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const value = raw.trim();
  if (value === '') {
    return undefined;
  }
  return value.length > maxLength ? null : value;
}

/** 必填字符串：空串或超长返回 null。 */
export function requiredString(raw: unknown, maxLength: number): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const value = raw.trim();
  if (value === '' || value.length > maxLength) {
    return null;
  }
  return value;
}

/** 非负整数（用于笔记的 lineIndex）。 */
export function parseNonNegativeInteger(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 ? raw : null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/** 客户端时间戳（毫秒）→ ISO8601；非法/缺失返回 null。 */
export function timestampToIso(raw: unknown): string | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

/** 当前时间的 ISO8601 UTC 字符串。 */
export function nowIso(): string {
  return new Date().toISOString();
}
