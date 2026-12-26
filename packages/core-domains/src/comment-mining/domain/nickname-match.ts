/** 去除 Emoji、空白与标点，保留中文/字母/数字供 7 天软归因匹配 */
export function normalizeNickname(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .trim();
}

/**
 * 计算两个昵称的 Bigram Dice 相似度（[0, 1]）：
 * - 规范化后完全相等返回 1；
 * - 任一规范化后长度 < 2 返回 0（防单字误碰撞）；
 * - 其余按 Bigram 重叠率计算。
 */
export function computeNicknameSimilarity(aRaw: string, bRaw: string): number {
  const a = normalizeNickname(aRaw);
  const b = normalizeNickname(bRaw);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const buildBigrams = (s: string) => {
    const map = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i += 1) {
      const g = s.slice(i, i + 2);
      map.set(g, (map.get(g) ?? 0) + 1);
    }
    return map;
  };

  const mapA = buildBigrams(a);
  const mapB = buildBigrams(b);
  let overlap = 0;
  for (const [g, countA] of mapA.entries()) {
    const countB = mapB.get(g) ?? 0;
    overlap += Math.min(countA, countB);
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export const SOFT_ATTRIBUTION_SIMILARITY_THRESHOLD = 0.75;

/** 判断是否达到 927/944 7 天昵称软归因候选提示阈值（≥ 0.75） */
export function isSoftAttributionMatch(aRaw: string, bRaw: string): boolean {
  return computeNicknameSimilarity(aRaw, bRaw) >= SOFT_ATTRIBUTION_SIMILARITY_THRESHOLD;
}
