/**
 * srs.ts — SM-2 复习调度算法（纯函数，不碰数据库）
 *
 * 规则（顺序很重要）：
 *   1. rating 必须是 0~5 的整数，越界抛错；
 *   2. rating >= 3（答对）：reps 为 0 → 1 天，reps 为 1 → 6 天，
 *      再往后 → round(旧 intervalDays * 旧 ease)；reps += 1；
 *   3. rating < 3（答错）：reps 归零，intervalDays = 1，lapses += 1；
 *   4. 用「旧的 ease」算完间隔之后，再按公式更新 ease，并夹到下限 1.3；
 *   5. dueAt = now + intervalDays 天。
 *
 * 注意第 4 步的顺序：间隔用旧 ease，ease 后更新——这是 SM-2 的原始行为，
 * 也是本文件单测里「连续 4 次 rating=5 得到 1/6/16/45」的来源。
 */

export interface SrsState {
  ease: number;
  intervalDays: number;
  reps: number;
  lapses: number;
}

export interface SrsResult extends SrsState {
  /** 下次复习时间（ISO8601 UTC） */
  dueAt: string;
}

/** 新词的初始状态。 */
export const INITIAL_SRS_STATE: SrsState = { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0 };

export const MIN_EASE = 1.3;
export const DAY_MS = 86_400_000;

/** rating 必须是 0~5 的整数（typescript 里 string / 小数 / NaN 都要挡掉）。 */
export function isValidRating(rating: unknown): rating is number {
  return typeof rating === 'number' && Number.isInteger(rating) && rating >= 0 && rating <= 5;
}

/**
 * 根据上一次的复习状态和本次评分，算出新的复习状态。
 * 纯函数：不读时间、不写库；nowMs 只用于计算 dueAt。
 */
export function reviewOnce(state: SrsState, rating: number, nowMs: number = Date.now()): SrsResult {
  if (!isValidRating(rating)) {
    throw new Error('rating 必须是 0~5 的整数');
  }

  let { ease, intervalDays, reps, lapses } = state;

  if (rating >= 3) {
    // 答对：按当前 reps 决定间隔（用旧 ease 计算）
    if (reps === 0) {
      intervalDays = 1;
    } else if (reps === 1) {
      intervalDays = 6;
    } else {
      intervalDays = Math.round(intervalDays * ease);
    }
    reps += 1;
  } else {
    // 答错：重新开始
    reps = 0;
    intervalDays = 1;
    lapses += 1;
  }

  // 间隔算完之后再更新 EF
  ease = ease + (0.1 - (5 - rating) * (0.08 + (5 - rating) * 0.02));
  if (ease < MIN_EASE) {
    ease = MIN_EASE;
  }

  return {
    ease,
    intervalDays,
    reps,
    lapses,
    dueAt: new Date(nowMs + intervalDays * DAY_MS).toISOString(),
  };
}
