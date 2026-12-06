/**
 * 双层可进化静态改写库纯领域规则：
 * 1. 词级短语准入过滤（拒绝整句改写与过长表达污染静态库）
 * 2. Wilson 置信下界计算（整型万分比 0..10000 bps，零浮点持久化）
 * 3. 防抖晋升裁决（+1000 bps 即 +10% 领先阈值）
 */

export const EVOLUTION_DEFAULTS = {
  MIN_ACCEPTED_FOR_PROMOTION: 3,
  MIN_WILSON_BPS_FOR_PROMOTION: 6000, // 60%
  HYSTERESIS_LEAD_BPS: 1000, // +10% 防抖阈值
  MAX_CANDIDATE_LENGTH: 24,
  MAX_LENGTH_RATIO: 3,
} as const;

const SENTENCE_PUNCTUATION_RE = /[。！？!?\n\r]/;
const STORE_SPECIFIC_HINT_RE = /(?:本店|我们店|总店|分店|地址在|联系电话|电话\d)/;

/** 校验替换对是否满足词级短语准入条件 */
export function isEligibleWordLevelCandidate(originalWord: string, replacement: string): boolean {
  const orig = originalWord.trim();
  const repl = replacement.trim();
  if (!orig || !repl || orig === repl) return false;
  if (repl.length > EVOLUTION_DEFAULTS.MAX_CANDIDATE_LENGTH) return false;
  if (repl.length > orig.length * EVOLUTION_DEFAULTS.MAX_LENGTH_RATIO + 2) return false;
  if (SENTENCE_PUNCTUATION_RE.test(repl)) return false;
  return true;
}

/** 粗略判断候选短语是否具备跨门店通用性（不含强门店专有词） */
export function isCandidateGenericEnough(replacement: string): boolean {
  return !STORE_SPECIFIC_HINT_RE.test(replacement);
}

/**
 * 计算 Wilson 单侧 90% 置信下界（z = 1.28，返回整型万分比 0..10000 bps）
 * - 3 次全采纳得 6468 bps（达 6000 门槛）；
 * - 2 次全采纳（5497 bps）或 3 采纳 1 拒绝（4329 bps）均不达门槛，防止小样本噪声误晋升。
 */
export function computeWilsonScoreBps(accepted: number, rejected: number): number {
  const n = accepted + rejected;
  if (n <= 0 || accepted <= 0) return 0;
  const p = accepted / n;
  const z = 1.28;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  const lower = Math.max(0, (center - margin) / denom);
  return Math.min(10_000, Math.round(lower * 10_000));
}

/** 判断候选词是否达到触发晋升评估的门槛 */
export function meetsPromotionThreshold(
  acceptedCount: number,
  wilsonScoreBps: number,
  opts: { minAccepted?: number; minWilsonBps?: number } = {},
): boolean {
  const minAcc = opts.minAccepted ?? EVOLUTION_DEFAULTS.MIN_ACCEPTED_FOR_PROMOTION;
  const minWilson = opts.minWilsonBps ?? EVOLUTION_DEFAULTS.MIN_WILSON_BPS_FOR_PROMOTION;
  return acceptedCount >= minAcc && wilsonScoreBps >= minWilson;
}

/** 根据打分结果与防抖阈值判断是否应晋升新候选替代现役词 */
export function shouldPromoteCandidateOverIncumbent(input: {
  readonly winner: 'incumbent' | 'candidate' | 'tie';
  readonly scoreDeltaBps: number;
  readonly leadThresholdBps?: number;
}): boolean {
  const lead = input.leadThresholdBps ?? EVOLUTION_DEFAULTS.HYSTERESIS_LEAD_BPS;
  return input.winner === 'candidate' && input.scoreDeltaBps >= lead;
}
