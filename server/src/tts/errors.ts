/**
 * TTS 模块统一错误类型。
 *
 * 路由层只把 `code` / `message` / `status` 拼进既有 JSON 错误信封；
 * 内部细节（模型路径、堆栈、底层异常）只写服务端日志，不出现在响应里。
 */

export type TtsErrorCode = 'VALIDATION_ERROR' | 'TTS_UNAVAILABLE' | 'TTS_BUSY' | 'TTS_FAILED';

export class TtsError extends Error {
  readonly code: TtsErrorCode;
  readonly status: number;

  constructor(code: TtsErrorCode, status: number, message: string) {
    super(message);
    this.name = 'TtsError';
    this.code = code;
    this.status = status;
  }
}
