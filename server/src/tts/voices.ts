/**
 * 本地 Kokoro TTS 的固定白名单与常量。
 *
 * 只暴露应用实际使用的 3 个英文声音（其余 25 个 kokoro-js 声音暂不对前端开放）；
 * 白名单同时是接口校验与缓存 key 的唯一来源，新增声音时改这里即可。
 */

export const TTS_PROVIDER = 'kokoro';

/** 模型仓库目录名（server/models/kokoro-v1.0-en）。 */
export const TTS_MODEL_ID = 'kokoro-v1.0-en';

/** 采用 q8 量化模型（onnx/model_quantized.onnx），CPU 推理。 */
export const TTS_DTYPE = 'q8';

export const TTS_DEVICE = 'cpu';

/** 合成语速固定 1（前端播放时再用 <audio>.playbackRate 调整）。 */
export const TTS_SPEED = 1;

/**
 * 单次请求允许的最大文本长度（按 JS 字符串长度计）。
 * kokoro-js 在 510 token 处截断，这里给英文长句留足余量，也限制单次 CPU 推理时长。
 */
export const TTS_MAX_TEXT_LENGTH = 400;

export type TtsVoiceGender = 'female' | 'male';

export interface TtsVoiceInfo {
  /** kokoro-js 的声音 id，也是 `/api/v1/tts?voice=` 接受的值 */
  id: string;
  /** 声音展示名（英文，例如 Heart / Michael / Puck） */
  name: string;
  gender: TtsVoiceGender;
  lang: string;
}

export const TTS_VOICES: readonly TtsVoiceInfo[] = Object.freeze([
  { id: 'af_heart', name: 'Heart', gender: 'female', lang: 'en-US' },
  { id: 'am_michael', name: 'Michael', gender: 'male', lang: 'en-US' },
  { id: 'am_puck', name: 'Puck', gender: 'male', lang: 'en-US' },
]);

const VOICE_MAP = new Map(TTS_VOICES.map((voice) => [voice.id, voice]));

export function findTtsVoice(id: string): TtsVoiceInfo | undefined {
  return VOICE_MAP.get(id);
}
