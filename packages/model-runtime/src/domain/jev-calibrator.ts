export const JEV_UNCALIBRATED_MAX_CONFIDENCE_BPS = 8_000;

export interface CalibratedDistribution {
  readonly probabilities: Record<string, number>; // key -> bps (sum = 10000)
  readonly winnerKey: string;
  readonly confidenceBps: number;
  readonly calibrated: true;
}

/**
 * BR-07：基于首个决策 Token 的 topLogprobs 执行 softmax 归一化与温度校准。
 * 将候选标签映射为单字符字母 ID（'A', 'B', ...）以避免多 Token 拆分偏差。
 */
export function calibrateFromLogprobs(
  labelToLetter: ReadonlyMap<string, string>,
  topLogprobs: ReadonlyArray<{ readonly token: string; readonly logprob: number }>,
  temperature = 1.0,
): CalibratedDistribution | null {
  const letterToLabel = new Map<string, string>();
  for (const [label, letter] of labelToLetter) {
    letterToLabel.set(letter.toUpperCase(), label);
  }

  const matchedLogprobs = new Map<string, number>();
  for (const item of topLogprobs) {
    const cleaned = item.token.trim().toUpperCase();
    const label = letterToLabel.get(cleaned);
    if (label && !matchedLogprobs.has(label)) {
      matchedLogprobs.set(label, item.logprob);
    }
  }
  if (matchedLogprobs.size === 0) return null;

  // 缺失候选给予极小对数概率下界，防止数值溢出
  const floorLogprob = Math.min(...matchedLogprobs.values()) - 10;
  const scaled = new Map<string, number>();
  let maxScaled = -Infinity;
  for (const label of labelToLetter.keys()) {
    const lp = (matchedLogprobs.get(label) ?? floorLogprob) / Math.max(0.1, temperature);
    scaled.set(label, lp);
    if (lp > maxScaled) maxScaled = lp;
  }

  let expSum = 0;
  const exps = new Map<string, number>();
  for (const [label, val] of scaled) {
    const e = Math.exp(val - maxScaled);
    exps.set(label, e);
    expSum += e;
  }

  const probabilities: Record<string, number> = {};
  let winnerKey = '';
  let maxBps = -1;
  let assignedSum = 0;
  const labels = [...labelToLetter.keys()];
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const bps =
      i === labels.length - 1
        ? Math.max(0, 10_000 - assignedSum)
        : Math.round(((exps.get(label) ?? 0) / expSum) * 10_000);
    probabilities[label] = bps;
    assignedSum += bps;
    if (bps > maxBps) {
      maxBps = bps;
      winnerKey = label;
    }
  }

  return {
    probabilities,
    winnerKey,
    confidenceBps: Math.min(10_000, Math.max(0, maxBps)),
    calibrated: true,
  };
}

/** 无 logprobs 降级时强制封顶 <= 8000 bps 并标记 calibrated: false */
export function capUncalibratedConfidence(rawBps: number): number {
  return Math.max(0, Math.min(JEV_UNCALIBRATED_MAX_CONFIDENCE_BPS, Math.trunc(rawBps)));
}
