/**
 * TTS 预热脚本：`npm run tts:warm`。
 *
 * 读取 content/*.json（不依赖数据库、不改 content/ 与 DB），对所有场景里
 * 带英文台词的对话行，用与 /api/v1/tts 完全相同的 TtsService（相同缓存 key）
 * 逐个声音生成音频并写入 server/data/tts-cache/。
 *
 * 用法：
 *   npm run tts:warm                          # 默认预热全部 3 个声音
 *   npm run tts:warm -- --voices=af_heart     # 只预热指定声音（逗号分隔）
 *   npm run tts:warm -- --help
 *
 * 已命中缓存的条目会被跳过（不重新合成）；失败的条目会继续处理并在最后汇总，
 * 只要有失败条目则以退出码 1 结束。
 */

import fs from 'node:fs';
import { ContentValidationError, formatContentIssue, loadContent } from '../content/loader.js';
import { TtsError } from '../tts/errors.js';
import { TtsService } from '../tts/service.js';
import { findTtsVoice, TTS_MAX_TEXT_LENGTH, TTS_VOICES } from '../tts/voices.js';
import type { TtsVoiceInfo } from '../tts/voices.js';

interface WarmLine {
  sceneId: string;
  index: number;
  text: string;
}

interface VoiceStats {
  voice: string;
  requests: number;
  synthesized: number;
  cacheHits: number;
  failed: number;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatMiB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
}

function usage(): string {
  return [
    '用法：npm run tts:warm -- [--voices=id1,id2] [--help]',
    'PowerShell 若未把 `--` 后的参数传给脚本，可直接运行 `npx tsx src/scripts/warm-tts.ts --voices=id1,id2`，',
    '或先设置环境变量 TTS_WARM_VOICES=id1,id2 再 `npm run tts:warm`。',
    `可选声音：${TTS_VOICES.map((v) => `${v.id}（${v.name}/${v.gender}）`).join('、')}`,
    '默认预热全部 3 个声音；已命中缓存的文本跳过。',
  ].join('\n');
}

/** 解析 `--voices=a,b` / `--voices a,b`；未指定返回全部白名单声音。 */
function parseVoices(argv: string[]): TtsVoiceInfo[] | null {
  let raw: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') {
      console.log(usage());
      return null;
    }
    if (arg === '--voices') {
      raw = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--voices=')) {
      raw = arg.slice('--voices='.length);
    } else if (arg !== '') {
      throw new Error(`未知参数：${arg}\n${usage()}`);
    }
  }
  // 兼容 PowerShell 5.1：`npm run tts:warm -- --voices=...` 有时不会把 `--` 后的参数
  // 传给脚本（npm 会把它当配置）；此时可从 npm 配置环境变量或显式环境变量读取。
  if (raw === undefined) {
    raw = process.env.TTS_WARM_VOICES ?? process.env.npm_config_voices;
  }
  if (raw === undefined || raw.trim() === '') return [...TTS_VOICES];

  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (ids.length === 0) {
    throw new Error(`--voices 不能为空\n${usage()}`);
  }
  const voices: TtsVoiceInfo[] = [];
  for (const id of ids) {
    const voice = findTtsVoice(id);
    if (!voice) {
      throw new Error(`不认识的声音：${id}\n${usage()}`);
    }
    if (!voices.some((v) => v.id === voice.id)) voices.push(voice);
  }
  return voices;
}

/** 收集所有场景带英文台词的对话行（divider 与空 en 跳过）。 */
function collectDialogueLines(): { lines: WarmLine[]; sceneCount: number } {
  const content = loadContent();
  const lines: WarmLine[] = [];
  for (const { scene } of content.scenes) {
    scene.dialogue.forEach((item, index) => {
      if ('divider' in item) return;
      const text = item.en.trim();
      if (text === '') return;
      lines.push({ sceneId: scene.id, index, text });
    });
  }
  return { lines, sceneCount: content.scenes.length };
}

function cacheSummary(cacheDir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith('.wav')) continue;
      try {
        const stat = fs.statSync(`${cacheDir}/${name}`);
        if (!stat.isFile()) continue;
        files += 1;
        bytes += stat.size;
      } catch {
        // 文件可能在并发删除，忽略
      }
    }
  } catch {
    // 缓存目录还不存在
  }
  return { files, bytes };
}

async function main(): Promise<void> {
  let voices: TtsVoiceInfo[] | null;
  try {
    voices = parseVoices(process.argv.slice(2));
  } catch (error) {
    console.error(`[warm] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }
  if (voices === null) return;

  let lines: WarmLine[];
  let sceneCount: number;
  try {
    const collected = collectDialogueLines();
    lines = collected.lines;
    sceneCount = collected.sceneCount;
  } catch (error) {
    if (error instanceof ContentValidationError) {
      console.error(`[warm] 内容校验失败，共 ${error.errors.length} 个错误；未生成任何音频。`);
      for (const issue of error.errors) console.error('  ' + formatContentIssue(issue, 'error'));
    } else {
      console.error('[warm] 读取内容失败：', error);
    }
    process.exitCode = 1;
    return;
  }

  // 多行重复文本只合成一次（缓存 key 本就按文本+声音去重）
  const uniqueTexts: string[] = [];
  const seen = new Set<string>();
  for (const line of lines) {
    if (!seen.has(line.text)) {
      seen.add(line.text);
      uniqueTexts.push(line.text);
    }
  }

  const tooLong = uniqueTexts.filter((text) => text.length > TTS_MAX_TEXT_LENGTH);
  if (tooLong.length > 0) {
    console.warn(
      `[warm] 有 ${tooLong.length} 条文本超过接口上限 ${TTS_MAX_TEXT_LENGTH} 字符，接口不会生成它们：`
    );
    for (const text of tooLong) {
      console.warn(`  - ${text.slice(0, 80)}…`);
    }
  }

  const service = new TtsService();
  console.log(
    `[warm] 场景 ${sceneCount} 个 / 对话行 ${lines.length} 条 / 去重文本 ${uniqueTexts.length} 条`
  );
  console.log(`[warm] 声音：${voices.map((v) => v.id).join(', ')}`);
  console.log(`[warm] 模型目录：${service.modelDir}（available=${service.isAvailable()}）`);
  console.log(`[warm] 缓存目录：${service.cacheDir}`);
  if (!service.isAvailable()) {
    console.error('[warm] 模型文件不完整，无法预热；请检查 KOKORO_MODEL_DIR / server/models。');
    process.exitCode = 1;
    return;
  }

  const startedAt = Date.now();
  const stats: VoiceStats[] = voices.map((voice) => ({
    voice: voice.id,
    requests: 0,
    synthesized: 0,
    cacheHits: 0,
    failed: 0,
  }));
  const failures: string[] = [];
  const totalRequests = voices.length * uniqueTexts.length;
  let done = 0;

  for (const voice of voices) {
    const voiceStats = stats.find((s) => s.voice === voice.id);
    if (!voiceStats) continue;
    for (let i = 0; i < uniqueTexts.length; i += 1) {
      const text = uniqueTexts[i] ?? '';
      done += 1;
      const label = `[warm] ${done}/${totalRequests} ${voice.id} ${i + 1}/${uniqueTexts.length}`;
      const t0 = Date.now();
      try {
        const result = await service.synthesize(voice.id, text);
        const ms = Date.now() - t0;
        voiceStats.requests += 1;
        if (result.cached) voiceStats.cacheHits += 1;
        else voiceStats.synthesized += 1;
        console.log(
          `${label} ${result.cached ? '缓存命中' : `已合成 ${formatSeconds(ms)}`}  ${JSON.stringify(
            text.length > 48 ? `${text.slice(0, 48)}…` : text
          )}`
        );
      } catch (error) {
        voiceStats.requests += 1;
        voiceStats.failed += 1;
        const message =
          error instanceof TtsError ? `${error.code}: ${error.message}` : String(error);
        failures.push(`${voice.id} / ${text.slice(0, 60)} → ${message}`);
        console.error(`${label} 失败：${message}`);
      }
    }
  }

  const elapsed = Date.now() - startedAt;
  const synthesized = stats.reduce((sum, s) => sum + s.synthesized, 0);
  const cacheHits = stats.reduce((sum, s) => sum + s.cacheHits, 0);
  const failed = stats.reduce((sum, s) => sum + s.failed, 0);
  const cache = cacheSummary(service.cacheDir);

  console.log('');
  console.log('[warm] 预热完成');
  for (const s of stats) {
    console.log(
      `[warm]   ${s.voice}: 请求 ${s.requests}，新合成 ${s.synthesized}，缓存命中 ${s.cacheHits}，失败 ${s.failed}`
    );
  }
  console.log(
    `[warm] 合计：请求 ${done}（文本 ${uniqueTexts.length} × 声音 ${voices.length}），新合成 ${synthesized}，缓存命中 ${cacheHits}，失败 ${failed}，总耗时 ${formatSeconds(elapsed)}`
  );
  console.log(`[warm] 缓存目录现有 ${cache.files} 个 WAV，共 ${formatMiB(cache.bytes)}`);
  if (tooLong.length > 0) {
    console.log(`[warm] 注：${tooLong.length} 条超长文本未被接口接受，未计入失败（见上方警告）。`);
  }
  if (failures.length > 0) {
    console.error(`[warm] 失败条目（${failures.length}）：`);
    for (const line of failures) console.error(`  - ${line}`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error('[warm] 未处理的异常：', error);
  process.exitCode = 1;
});
