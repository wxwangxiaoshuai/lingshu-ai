import type { ImageGenModelConfig, VideoGenModelConfig } from '@lingshu/shared';

const BPS_BASE = 10_000n;
const CJK_CHAR_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const SSML_TAG_REGEX = /<[^>]+>/g;

/** 精确 BigInt 向上取整换算等效基准单位，严禁浮点运算（BR-07） */
export function scaleUnitsByMultiplierBps(rawUnits: number, multiplierBps: number): number {
  const safeRaw = BigInt(Math.max(1, Math.ceil(rawUnits)));
  const safeBps = BigInt(Math.max(1, Math.trunc(multiplierBps)));
  const numerator = safeRaw * safeBps;
  const scaled = (numerator + BPS_BASE - 1n) / BPS_BASE;
  return Number(scaled < 1n ? 1n : scaled);
}

/** 图像生成倍率：读取 qualityMultipliers[quality]，缺省回退 standard 或 10000 bps */
export function resolveImageMultiplierBps(
  config: ImageGenModelConfig,
  quality: 'standard' | 'hd' | 'ultra' = 'standard',
): number {
  return config.qualityMultipliers[quality] ?? config.qualityMultipliers.standard ?? 10_000;
}

/** 视频生成复合倍率：round(resolutionBps * (generateAudio ? audioBps : 10000) / 10000) */
export function resolveVideoMultiplierBps(
  config: VideoGenModelConfig,
  resolution: '480p' | '720p' | '1080p',
  generateAudio: boolean,
): number {
  const resBps = BigInt(config.resolutionMultipliers[resolution] ?? 10_000);
  const audioBps = generateAudio ? BigInt(config.audioMultiplier ?? 15_000) : BPS_BASE;
  // 整型四舍五入：(resBps * audioBps + 5000) / 10000
  const combined = (resBps * audioBps + 5_000n) / BPS_BASE;
  return Number(combined < 1_000n ? 1_000n : combined);
}

/** TTS 精确字符统计（剔除 SSML 标签；支持 unicode 1:1 与 cjk_double 汉字×2） */
export function countTtsChars(text: string, mode: 'unicode' | 'cjk_double'): number {
  const stripped = text.replace(SSML_TAG_REGEX, '');
  const codePoints = Array.from(stripped);
  if (mode === 'unicode') return codePoints.length;
  let total = 0;
  for (const ch of codePoints) {
    total += CJK_CHAR_REGEX.test(ch) ? 2 : 1;
  }
  return total;
}

/** TTS 千字符向上取整（985 FLAT_UNIT 单位「千字符」） */
export function toTtsKiloCharUnits(billedChars: number): number {
  return Math.max(1, Math.ceil(Math.max(1, billedChars) / 1000));
}

/** ASR 有效秒数向上取整（至少 1 秒） */
export function toAsrBilledSeconds(durationMs: number): number {
  return Math.max(1, Math.ceil(Math.max(1, durationMs) / 1000));
}
