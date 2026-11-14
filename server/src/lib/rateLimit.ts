/**
 * 登录失败限流（内存计数器，不引依赖）。
 *
 * 规则：同一 email 在 15 分钟窗口内失败 5 次后，后续登录直接 429；
 * 登录成功清零。进程重启后计数归零——对本项目这种单实例部署足够。
 */

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_BUCKETS = 5000;

interface Bucket {
  failures: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();

function isExpired(bucket: Bucket, now: number): boolean {
  return now - bucket.windowStart > WINDOW_MS;
}

/** 该 email 是否已被限流。 */
export function isLoginBlocked(email: string, now: number = Date.now()): boolean {
  const bucket = buckets.get(email);
  if (bucket === undefined) {
    return false;
  }
  if (isExpired(bucket, now)) {
    buckets.delete(email);
    return false;
  }
  return bucket.failures >= MAX_FAILURES;
}

/** 记录一次登录失败。 */
export function recordLoginFailure(email: string, now: number = Date.now()): void {
  const bucket = buckets.get(email);
  if (bucket === undefined || isExpired(bucket, now)) {
    buckets.set(email, { failures: 1, windowStart: now });
  } else {
    bucket.failures += 1;
  }

  // 简单防内存膨胀：桶太多时清理过期项
  if (buckets.size > MAX_BUCKETS) {
    for (const [key, value] of buckets) {
      if (isExpired(value, now)) {
        buckets.delete(key);
      }
    }
  }
}

/** 登录成功后清零。 */
export function clearLoginFailures(email: string): void {
  buckets.delete(email);
}

/** 测试用：清空所有计数。 */
export function resetLoginRateLimit(): void {
  buckets.clear();
}
