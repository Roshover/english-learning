/**
 * SM-2 纯函数测试：只验证数学与边界，不碰数据库。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INITIAL_SRS_STATE, reviewOnce } from './lib/srs.js';
import type { SrsState } from './lib/srs.js';

const NOW = Date.parse('2026-11-14T00:00:00.000Z');
const DAY = 86_400_000;

function initialState(): SrsState {
  return { ...INITIAL_SRS_STATE };
}

function close(actual: number, expected: number, message?: string): void {
  assert.ok(
    Math.abs(actual - expected) < 1e-9,
    `${message ?? '数值不相等'}：actual=${actual} expected=${expected}`
  );
}

test('初始状态连续 4 次 rating=5 → 间隔 1/6/16/45，ease 2.6/2.7/2.8/2.9', () => {
  let state = initialState();
  const intervals: number[] = [];
  const eases: number[] = [];
  const dueAts: string[] = [];

  for (let step = 0; step < 4; step += 1) {
    const result = reviewOnce(state, 5, NOW);
    intervals.push(result.intervalDays);
    eases.push(result.ease);
    dueAts.push(result.dueAt);
    state = result;
  }

  assert.deepEqual(intervals, [1, 6, 16, 45]);
  assert.deepEqual(
    eases.map((ease) => Math.round(ease * 10) / 10),
    [2.6, 2.7, 2.8, 2.9]
  );
  assert.deepEqual(
    dueAts,
    intervals.map((days) => new Date(NOW + days * DAY).toISOString())
  );
});

test('连续答对后 rating=2 → reps 归零、intervalDays=1、lapses+1', () => {
  const before: SrsState = { ease: 2.6, intervalDays: 6, reps: 2, lapses: 0 };
  const result = reviewOnce(before, 2, NOW);

  assert.equal(result.reps, 0);
  assert.equal(result.intervalDays, 1);
  assert.equal(result.lapses, 1);
  // 2.6 + (0.1 - 3 * (0.08 + 3 * 0.02)) = 2.6 - 0.32 = 2.28
  close(result.ease, 2.28);
  assert.equal(result.dueAt, new Date(NOW + DAY).toISOString());
});

test('rating=0 与 rating=5 对 ease 的影响不同，0 下降更多', () => {
  const bad = reviewOnce(initialState(), 0, NOW);
  const good = reviewOnce(initialState(), 5, NOW);

  close(bad.ease, 1.7);
  close(good.ease, 2.6);
  assert.ok(bad.ease < good.ease);
  assert.equal(bad.reps, 0);
  assert.equal(bad.lapses, 1);
  assert.equal(good.reps, 1);
  assert.equal(good.lapses, 0);
});

test('rating=3 时 ease 轻微下降 0.14，间隔用旧 ease 计算', () => {
  const result = reviewOnce({ ease: 2.5, intervalDays: 10, reps: 3, lapses: 0 }, 3, NOW);

  close(result.ease, 2.36);
  assert.equal(result.intervalDays, 25); // round(10 * 2.5)
  assert.equal(result.reps, 4);
  assert.equal(result.lapses, 0);
});

test('ease 有下限 1.3：反复 rating=0 也不会更低', () => {
  let state = initialState();
  for (let step = 0; step < 10; step += 1) {
    state = reviewOnce(state, 0, NOW);
  }

  close(state.ease, 1.3);
  assert.equal(state.lapses, 10);
  assert.equal(state.reps, 0);
});

test('非法 rating（6 / -1 / 2.5 / "x" / NaN）一律抛错', () => {
  const badRatings: unknown[] = [6, -1, 2.5, 'x', NaN, null, undefined];

  for (const rating of badRatings) {
    assert.throws(
      () => reviewOnce(initialState(), rating as unknown as number, NOW),
      `rating=${String(rating)} 应该抛错`
    );
  }
});

test('dueAt 与 nowMs + intervalDays * 86400000 精确对应', () => {
  const first = reviewOnce(initialState(), 5, NOW);
  assert.equal(first.dueAt, new Date(NOW + first.intervalDays * DAY).toISOString());

  const later = reviewOnce({ ease: 2.5, intervalDays: 10, reps: 3, lapses: 0 }, 5, NOW);
  assert.equal(later.intervalDays, 25);
  assert.equal(later.dueAt, new Date(NOW + 25 * DAY).toISOString());
  assert.equal(later.dueAt, '2026-12-09T00:00:00.000Z');
});
