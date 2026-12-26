import type { StoreId } from '@lingshu/shared';

const IP_PREFIX_RE = /^(?:ip\s*属地\s*[:：]?\s*|来自\s*)/i;
const REGION_SUFFIX_RE = /(?:特别行政区|壮族自治区|回族自治区|维吾尔自治区|自治区|自治州|地区|省|市|区|县)$/u;

/** 规范化公开 IP 属地或门店城市/省份名称 */
export function normalizeIpLocation(raw?: string | null): string {
  if (!raw) return '';
  let text = raw.normalize('NFKC').trim().replace(IP_PREFIX_RE, '').trim();
  // 处理「浙江杭州」或「中国·广东·深圳」格式，取非“中国”片段做标准化
  text = text.replace(/^中国[·\s/-]*/u, '').trim();
  let prev = '';
  while (text && text !== prev) {
    prev = text;
    text = text.replace(REGION_SUFFIX_RE, '').trim();
  }
  return text.toLowerCase();
}

/** 判断评论 IP 属地是否命中目标门店的城市或省份（支持省市任一粒度匹配） */
export function isLocalIpMatch(
  ipLocation: string | null | undefined,
  storeLocation: { readonly city?: string | null; readonly province?: string | null },
): boolean {
  const normIp = normalizeIpLocation(ipLocation);
  if (!normIp || normIp.length < 2) return false;

  const candidates = [normalizeIpLocation(storeLocation.city), normalizeIpLocation(storeLocation.province)].filter(
    (c) => c.length >= 2,
  );
  if (candidates.length === 0) return false;

  return candidates.some((c) => normIp === c || normIp.includes(c) || c.includes(normIp));
}

export interface ActiveStoreGeoCandidate {
  readonly storeId: StoreId;
  readonly city?: string | null;
  readonly province?: string | null;
}

/** 企业版多店场景：根据评论 IP 属地匹配当前租户活跃门店，未命中返回 null 由上层回落默认门店 */
export function matchStoreByIpLocation(
  ipLocation: string | null | undefined,
  activeStores: readonly ActiveStoreGeoCandidate[],
): StoreId | null {
  if (!ipLocation || activeStores.length === 0) return null;
  const hit = activeStores.find((s) => isLocalIpMatch(ipLocation, s));
  return hit?.storeId ?? null;
}
