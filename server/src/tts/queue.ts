/**
 * TTS 合成队列：CPU 推理很重，同一进程内一次只跑一条，其余排队。
 *
 * - 正在合成的 1 条 + 最多 `maxPending` 条排队；
 * - 队列已满时立刻拒绝为 `TtsError('TTS_BUSY', 503, ...)`，不积压请求；
 * - 任务失败不会卡住队列（finally 里总会推进下一条）。
 */

import { TtsError } from './errors.js';

interface QueueItem {
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

export class TtsQueue {
  private running = false;
  private readonly pending: QueueItem[] = [];

  constructor(readonly maxPending: number) {}

  /** 当前排队数（不含正在执行的那条），用于诊断/测试。 */
  get pendingCount(): number {
    return this.pending.length;
  }

  /** 运行任务；队列满时以 TTS_BUSY 拒绝。 */
  run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.running) {
      this.running = true;
      return this.execute(task);
    }
    if (this.pending.length >= this.maxPending) {
      return Promise.reject(new TtsError('TTS_BUSY', 503, '本地语音合成排队已满，请稍后再试'));
    }
    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        run: task,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }

  private async execute<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } finally {
      const next = this.pending.shift();
      if (next) {
        // 队列继续推进；下一条任务自己的错误由它自己的调用方处理
        void this.execute(next.run).then(next.resolve, next.reject);
      } else {
        this.running = false;
      }
    }
  }
}
