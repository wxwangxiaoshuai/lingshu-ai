import type { ViralSensitivity } from '@lingshu/shared';

/** 放大 10 倍的灵敏度整数系数：1.5x -> 15, 2.0x -> 20, 3.0x -> 30（消除浮点精度误差） */
export const SENSITIVITY_MULTIPLIER_X10: Readonly<Record<ViralSensitivity, number>> = {
  LOOSE: 15,
  STANDARD: 20,
  STRICT: 30,
};

const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;

export interface EngagementSample {
  readonly workId: string;
  readonly authorId: string | null;
  readonly publishedAtMs: number;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
}

export function isCompleteNonAnonymous(s: EngagementSample): boolean {
  return (
    Boolean(s.authorId && s.authorId.trim()) &&
    s.likes !== null &&
    s.likes >= 0 &&
    s.collects !== null &&
    s.collects >= 0 &&
    s.comments !== null &&
    s.comments >= 0
  );
}

/** BR-13 / AC-24：精准对标账号高潜判定（候选发布前 7 天内同账号其他非匿名完整样本 ≥5 条、和 >0、整数乘法比较） */
export function evaluateBenchmarkHighPotential(
  candidate: EngagementSample,
  peers: readonly EngagementSample[],
  sensitivity: ViralSensitivity,
): { readonly isHighPotential: boolean; readonly ratio: number | null; readonly reason: string } {
  if (!isCompleteNonAnonymous(candidate)) {
    return { isHighPotential: false, ratio: null, reason: '候选作品匿名或互动指标缺失' };
  }
  const windowStartMs = candidate.publishedAtMs - SEVEN_DAYS_MS;
  const validPeers = peers.filter(
    (p) =>
      p.workId !== candidate.workId &&
      p.authorId === candidate.authorId &&
      p.publishedAtMs >= windowStartMs &&
      p.publishedAtMs < candidate.publishedAtMs &&
      isCompleteNonAnonymous(p),
  );
  if (validPeers.length < 5) {
    return { isHighPotential: false, ratio: null, reason: '近 7 天同账号完整样本不足 5 条' };
  }
  const sum = validPeers.reduce((acc, p) => acc + p.likes! + p.collects! + p.comments!, 0);
  if (sum <= 0) {
    return { isHighPotential: false, ratio: null, reason: '近 7 天互动基线均值为零' };
  }
  const candScore = candidate.likes! + candidate.collects! + candidate.comments!;
  const mulX10 = SENSITIVITY_MULTIPLIER_X10[sensitivity];
  const passed = candScore * validPeers.length * 10 >= sum * mulX10;
  const ratio = Number(((candScore * validPeers.length) / sum).toFixed(2));
  return passed
    ? { isHighPotential: true, ratio, reason: `互动达均值 ${ratio} 倍` }
    : { isHighPotential: false, ratio, reason: `未达 ${mulX10 / 10} 倍阈值` };
}

/** BR-17 / AC-31：行业词高潜判定（近 7 天可核验 + 行业匹配 + 关键词命中 + 热榜或 ≥2 独立来源印证） */
export function evaluateKeywordHighPotential(input: {
  readonly hasVerifiableUrlAndTime: boolean;
  readonly publishedWithin7d: boolean;
  readonly industryMatched: boolean;
  readonly keywordMatched: boolean;
  readonly onPublicHotList: boolean;
  readonly distinctIndependentOrigins: number;
}): { readonly isHighPotential: boolean; readonly reason: string } {
  if (
    !input.hasVerifiableUrlAndTime ||
    !input.publishedWithin7d ||
    !input.industryMatched ||
    !input.keywordMatched
  ) {
    return { isHighPotential: false, reason: '不满足近 7 天可核验、行业及关键词匹配条件' };
  }
  if (input.onPublicHotList) {
    return { isHighPotential: true, reason: '近 7 天平台公开热榜在榜' };
  }
  if (input.distinctIndependentOrigins >= 2) {
    return { isHighPotential: true, reason: `${input.distinctIndependentOrigins} 家独立来源印证` };
  }
  return { isHighPotential: false, reason: '仅单一来源或同源转载' };
}
