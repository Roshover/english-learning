/**
 * 统一 JSON 响应格式。
 *
 * 成功：{ "ok": true, "data": ... }
 * 失败：{ "ok": false, "error": { "code": "...", "message": "..." } }
 *
 * 所有路由都走这两个函数，客户端就只需要处理一种结构。
 */

import type { Response } from 'express';

export interface ApiSuccessBody<T> {
  ok: true;
  data: T;
}

export interface ApiErrorBody {
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

/** 成功响应（HTTP 200）。 */
export function sendOk<T>(res: Response, data: T): void {
  const body: ApiSuccessBody<T> = { ok: true, data };
  res.status(200).json(body);
}

/** 创建成功响应（HTTP 201）。 */
export function sendCreated<T>(res: Response, data: T): void {
  const body: ApiSuccessBody<T> = { ok: true, data };
  res.status(201).json(body);
}

/** 失败响应（HTTP 状态码由调用方决定，code 用大写下划线风格）。 */
export function sendError(res: Response, status: number, code: string, message: string): void {
  const body: ApiErrorBody = { ok: false, error: { code, message } };
  res.status(status).json(body);
}
