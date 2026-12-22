import type { AssetId } from '@lingshu/shared';

interface Candidate {
  id: AssetId;
  keyword: number | null;
  distance: number | null;
  lastAccountUse: Date | null;
  order: number;
}

/** 只按原始得分划分并列组，保留第 100 名的全部同分候选。 */
function ranks(items: readonly Candidate[], field: 'keyword' | 'distance') {
  const sorted = items.filter(x => x[field] !== null && Number.isFinite(x[field]))
    .sort((a,b) => (a[field]! - b[field]!) * (field === 'keyword' ? -1 : 1));
  const result = new Map<AssetId, number>();
  let rank = 0;
  for (const [index, item] of sorted.entries()) {
    if (sorted[index - 1]?.[field] !== item[field]) rank = index + 1;
    if (rank > 100) break;
    result.set(item.id, 60 + rank);
  }
  return result;
}

/** 分母至多 160，整数交叉相乘在安全范围内。账号使用时间由查询按平台和账号过滤。 */
export function rankAssets<T extends Candidate>(items: readonly T[], asOf: Date) {
  const keywords = ranks(items, 'keyword');
  const vectors = ranks(items, 'distance');
  const cutoff = asOf.getTime() - 7 * 86400000;
  return items.filter(x => keywords.has(x.id) || vectors.has(x.id)).map(item => {
    const a = keywords.get(item.id);
    const b = vectors.get(item.id);
    const numerator = a && b ? a + b : 1;
    const denominator = (a ?? 1) * (b ?? 1);
    const cooling = Number(item.lastAccountUse !== null && item.lastAccountUse.getTime() > cutoff);
    return { item, numerator, denominator, cooling };
  }).sort((a,b) => b.numerator * a.denominator - a.numerator * b.denominator
    || a.cooling - b.cooling || b.item.order - a.item.order
    || (a.item.id < b.item.id ? -1 : Number(a.item.id > b.item.id)));
}

/** 分摊顺序独立于消息到达顺序，重复素材只计一次。 */
export function distributeAssetMetrics(ids: readonly AssetId[], count: number, mode: 'FULL' | 'EQUAL') {
  if (!Number.isSafeInteger(count) || count < 0 || !ids.length) throw new RangeError('无效素材归因');
  const unique = [...new Set(ids)].sort();
  const share = Math.floor(count / unique.length);
  return unique.map((assetId, i) => ({
    assetId, count: mode === 'FULL' ? count : share + Number(i < count % unique.length),
  }));
}
