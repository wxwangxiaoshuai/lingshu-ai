import type { JevScoreNormalization } from '@lingshu/shared';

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

/**
 * BR-02 & BR-05：专用轻量裁决小模型原始分值归一化与温度校准。
 * - normalization = 'auto' 时，若所有分值均在 [0, 1] 区间视为概率，否则视为 Logits 经 Sigmoid 映射；
 * - 使用 Math.floor 向下取整并将余数补至最大权重项，保证整数万分比总和严格等于 10000 且无负值。
 */
export function calibrateFromRawScores<K extends string>(
  keys: readonly K[],
  rawScores: readonly number[],
  options?: {
    readonly normalization?: JevScoreNormalization;
    readonly temperatureBps?: number;
  },
): CalibratedDistribution {
  if (keys.length === 0 || keys.length !== rawScores.length) {
    throw new RangeError('候选键与原始分值数组长度必须一致且非空');
  }
  const mode = options?.normalization ?? 'auto';
  const temp = Math.max(0.1, (options?.temperatureBps ?? 10_000) / 10_000);

  // BR-05：auto 模式判定所有分值是否均在 [0, 1]
  const allInUnitInterval = rawScores.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const effectiveMode: 'sigmoid' | 'probability' =
    mode === 'auto' ? (allInUnitInterval ? 'probability' : 'sigmoid') : mode;

  // 转换为正权重向量（保证无 NaN / 溢出）
  let weights: number[];
  if (effectiveMode === 'probability') {
    const clamped = rawScores.map((v) => (Number.isFinite(v) ? Math.max(0, v) : 0));
    const sum = clamped.reduce((a, b) => a + b, 0);
    if (sum <= 0) {
      weights = keys.map(() => 1);
    } else if (Math.abs(temp - 1.0) < 1e-6) {
      weights = clamped;
    } else {
      const logScaled = clamped.map((p) => Math.log(Math.max(p / sum, 1e-12)) / temp);
      const maxL = Math.max(...logScaled);
      weights = logScaled.map((v) => Math.exp(v - maxL));
    }
  } else {
    // sigmoid 映射后按温度做归一化
    const probs = rawScores.map((x) => {
      const safeX = Number.isFinite(x) ? Math.max(-40, Math.min(40, x)) : 0;
      return 1 / (1 + Math.exp(-safeX));
    });
    if (Math.abs(temp - 1.0) < 1e-6) {
      weights = probs;
    } else {
      const logScaled = probs.map((p) => Math.log(Math.max(p, 1e-12)) / temp);
      const maxL = Math.max(...logScaled);
      weights = logScaled.map((v) => Math.exp(v - maxL));
    }
  }

  // 整数万分比守恒分配（非负整数，总和严格等于 10000，余数补至最大项）
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const bpsList = weights.map((w) => Math.max(0, Math.floor((w / weightSum) * 10_000)));
  const assigned = bpsList.reduce((a, b) => a + b, 0);
  let winnerIdx = 0;
  for (let i = 1; i < weights.length; i++) {
    if (weights[i]! > weights[winnerIdx]!) winnerIdx = i;
  }
  bpsList[winnerIdx] = bpsList[winnerIdx]! + (10_000 - assigned);

  const probabilities = {} as Record<string, number>;
  keys.forEach((k, idx) => {
    probabilities[k] = bpsList[idx]!;
  });

  return {
    probabilities,
    winnerKey: keys[winnerIdx]!,
    confidenceBps: Math.min(10_000, Math.max(0, bpsList[winnerIdx]!)),
    calibrated: true,
  };
}
