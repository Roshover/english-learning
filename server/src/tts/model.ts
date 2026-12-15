/**
 * 本地模型文件检查（只做文件存在性判断，绝不加载模型）。
 *
 * 与 KokoroEngine 用同一份清单：config/tokenizer + q8 ONNX 权重。
 * 声音 `.bin` 由 kokoro-js 包自带的 voices/ 读取，不在模型目录里，故不在此列。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 相对模型目录必须存在的文件（缺任意一个都视为模型不可用）。 */
export const REQUIRED_MODEL_FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_quantized.onnx',
] as const;

/** 返回缺失的必需文件列表（相对模型目录）；全部存在时返回空数组。 */
export function findMissingModelFiles(modelDir: string): string[] {
  const missing: string[] = [];
  for (const rel of REQUIRED_MODEL_FILES) {
    try {
      if (!fs.statSync(path.join(modelDir, rel)).isFile()) {
        missing.push(rel);
      }
    } catch {
      missing.push(rel);
    }
  }
  return missing;
}

/** 模型所需文件是否齐全（同步 stat，不加载模型、不联网）。 */
export function isModelAvailable(modelDir: string): boolean {
  return findMissingModelFiles(modelDir).length === 0;
}

/** 转成 transformers.js 期望的正斜杠路径（Windows 下也稳定）。 */
export function toPosixPath(value: string): string {
  return value.replace(/\\/g, '/');
}
