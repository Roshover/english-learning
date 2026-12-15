/**
 * WAV 编解码小工具（仅 16-bit PCM 单声道）。
 *
 * Kokoro 输出的是 32-bit float 样本（kokoro-js 的 RawAudio），
 * 浏览器（Chrome / Edge）对 32-bit float WAV 的兼容性不如标准 PCM，
 * 所以这里统一转成最通用的 16-bit PCM WAV，采样率沿用模型实际输出（24kHz）。
 */

/** 由样本生成 16-bit PCM 单声道 WAV 文件数据。 */
export function encodeWav16Mono(samples: Float32Array, sampleRate: number): Buffer {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`非法的采样率：${String(sampleRate)}`);
  }
  const safeRate = Math.round(sampleRate);
  const sampleCount = samples.length;
  if (sampleCount <= 0) {
    throw new Error('音频样本为空');
  }

  const dataSize = sampleCount * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  // RIFF 头
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  // fmt 块（16 字节，PCM）
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // 单声道
  buffer.writeUInt32LE(safeRate, 24);
  buffer.writeUInt32LE(safeRate * 2, 28); // byteRate = sampleRate * blockAlign
  buffer.writeUInt16LE(2, 32); // blockAlign
  buffer.writeUInt16LE(16, 34); // bits per sample
  // data 块
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  // 浮点 [-1, 1] → 有符号 16-bit；超出范围直接钳位，避免回绕成爆音
  for (let i = 0; i < sampleCount; i += 1) {
    const raw = samples[i] ?? 0;
    const clamped = raw > 1 ? 1 : raw < -1 ? -1 : raw;
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    buffer.writeInt16LE(Math.round(value), 44 + i * 2);
  }

  return buffer;
}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  dataBytes: number;
  frames: number;
  durationSeconds: number;
}

/**
 * 校验并解析 WAV 头。
 * 只接受「16-bit PCM、单声道、指定采样率」的完整文件；
 * 任何不合法（截断、非 WAV、格式不对、data 块越界）都返回 null。
 */
export function parseWav16Mono(
  buffer: Buffer,
  expectedSampleRate: number | null = null
): WavInfo | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return null;
  if (buffer.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let format: { audioFormat: number; channels: number; sampleRate: number; bits: number } | null =
    null;
  let dataBytes = -1;

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (id === 'fmt ') {
      if (size < 16 || bodyStart + size > buffer.length) return null;
      format = {
        audioFormat: buffer.readUInt16LE(bodyStart),
        channels: buffer.readUInt16LE(bodyStart + 2),
        sampleRate: buffer.readUInt32LE(bodyStart + 4),
        bits: buffer.readUInt16LE(bodyStart + 14),
      };
    } else if (id === 'data') {
      if (bodyStart + size > buffer.length) return null;
      dataBytes = size;
    }

    // chunk 按 2 字节对齐
    offset = bodyStart + size + (size % 2);
  }

  if (!format || dataBytes < 0) return null;
  if (format.audioFormat !== 1 || format.channels !== 1 || format.bits !== 16) return null;
  if (expectedSampleRate !== null && format.sampleRate !== expectedSampleRate) return null;
  if (dataBytes <= 0 || dataBytes % 2 !== 0) return null;

  const frames = dataBytes / 2;
  return {
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: format.bits,
    dataBytes,
    frames,
    durationSeconds: frames / format.sampleRate,
  };
}
