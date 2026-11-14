/**
 * 密码哈希：Node 内置 crypto.scryptSync（不引入 bcrypt 等原生依赖）。
 *
 * 存储格式：scrypt$N$r$p$<salt_base64>$<hash_base64>
 * 参数：N=16384, r=8, p=1，salt 16 字节随机，派生密钥 64 字节。
 *
 * 校验时用 timingSafeEqual 做定长比较，避免按字节提前返回造成的时序泄露。
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;
const SCHEME = 'scrypt';

/** 生成密码哈希字符串（每次调用都会用新的随机 salt）。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES);
  const derived = scryptSync(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return [
    SCHEME,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString('base64'),
    derived.toString('base64'),
  ].join('$');
}

/** 校验明文密码是否匹配存储的哈希；任何格式异常都返回 false，不抛错。 */
export function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6) {
      return false;
    }

    const scheme = parts[0];
    const nRaw = parts[1];
    const rRaw = parts[2];
    const pRaw = parts[3];
    const saltRaw = parts[4];
    const hashRaw = parts[5];

    if (
      scheme !== SCHEME ||
      nRaw === undefined ||
      rRaw === undefined ||
      pRaw === undefined ||
      saltRaw === undefined ||
      hashRaw === undefined
    ) {
      return false;
    }

    const salt = Buffer.from(saltRaw, 'base64');
    const expected = Buffer.from(hashRaw, 'base64');
    const n = Number(nRaw);
    const r = Number(rRaw);
    const p = Number(pRaw);

    if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) {
      return false;
    }
    if (salt.length === 0 || expected.length === 0) {
      return false;
    }

    const actual = scryptSync(password, salt, expected.length, { N: n, r, p });
    // 长度不同时 timingSafeEqual 会抛错，所以先比长度（长度本身不是秘密）。
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
