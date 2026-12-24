import type { GeoPoiAuditStatus, GeoPoiPlatform } from '@lingshu/shared';
import type { WebSearchResultItem } from '../search/web-search.port.js';

export interface GeoPoiStoreFacts {
  readonly storeName: string;
  readonly city?: string;
  readonly address?: string;
  readonly contactPhone?: string;
  readonly businessHours?: string;
  readonly mainBusiness?: string;
}

export interface GeoPoiDiffItem {
  readonly field: string;
  readonly expected: string;
  readonly observed: string;
}

export interface GeoPoiAuditDecision {
  readonly auditStatus: GeoPoiAuditStatus;
  readonly diffItemsJson: GeoPoiDiffItem[];
  readonly fixCopyPack: string;
}

const PLATFORM_QUERY: Record<GeoPoiPlatform, string> = {
  AMAP: '高德地图',
  BAIDU_MAP: '百度地图',
  DIANPING: '大众点评',
  DOUYIN_POI: '抖音门店',
};

const PLATFORM_HOST: Record<GeoPoiPlatform, readonly string[]> = {
  AMAP: ['amap.com', 'gaode.com'],
  BAIDU_MAP: ['map.baidu.com', 'baidu.com'],
  DIANPING: ['dianping.com'],
  DOUYIN_POI: ['douyin.com', 'iesdouyin.com'],
};

/** 去掉公司后缀和空白，便于同名门店比对 */
export function normalizePoiText(value: string | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/有限责任公司|股份有限公司|有限公司|（总店）|\(总店\)/g, '')
    .replace(/[\s·,，.。\-_/]/g, '');
}

export function buildPoiSearchQuery(platform: GeoPoiPlatform, facts: GeoPoiStoreFacts): string {
  return [facts.city, facts.storeName, facts.address, PLATFORM_QUERY[platform]].filter(Boolean).join(' ');
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function hitText(item: WebSearchResultItem): string {
  return `${item.title} ${item.snippet} ${item.siteName}`;
}

function nameMatches(text: string, storeName: string): boolean {
  const needle = normalizePoiText(storeName);
  return needle.length >= 2 && normalizePoiText(text).includes(needle);
}

/** 优先取对应平台域名且店名命中的结果；同名多家时再看城市或地址 */
export function pickBestPoiHit(
  platform: GeoPoiPlatform,
  items: readonly WebSearchResultItem[],
  facts: GeoPoiStoreFacts,
): WebSearchResultItem | null {
  const hosts = PLATFORM_HOST[platform];
  const named = items.filter((item) => nameMatches(hitText(item), facts.storeName));
  if (!named.length) return null;
  const onPlatform = named.filter((item) => hosts.some((host) => hostOf(item.url).includes(host)));
  const pool = onPlatform.length ? onPlatform : named;
  const city = normalizePoiText(facts.city);
  const address = normalizePoiText(facts.address);
  return (
    pool.find((item) => address && normalizePoiText(hitText(item)).includes(address)) ??
    pool.find((item) => city && normalizePoiText(hitText(item)).includes(city)) ??
    pool[0] ??
    null
  );
}

function extractPhone(text: string): string | undefined {
  const match = text.match(/(?:\+?86[-\s]?)?(1\d{10}|0\d{2,3}-?\d{7,8})/);
  return match?.[1];
}

function extractHours(text: string): string | undefined {
  const match = text.match(/(\d{1,2}[:：]\d{2}\s*[-~至到]\s*\d{1,2}[:：]\d{2})/);
  return match?.[1]?.replace('：', ':');
}

function extractAddress(text: string, city?: string): string | undefined {
  const cityPart = city ? `${city}市?` : '[\\u4e00-\\u9fa5]{2,8}市?';
  const match = text.match(new RegExp(`${cityPart}[\\u4e00-\\u9fa50-9]{2,40}(?:路|街|道|巷|号|广场|中心)`));
  return match?.[0];
}

function similar(a: string, b: string): boolean {
  const left = normalizePoiText(a);
  const right = normalizePoiText(b);
  return Boolean(left && right && (left.includes(right) || right.includes(left)));
}

/** 公开摘要里已经出现本店原文时，视为一致，避免截断抽取把「路 18 号」误判成冲突 */
function presentInText(text: string, expected?: string): boolean {
  const needle = normalizePoiText(expected);
  return needle.length >= 2 && normalizePoiText(text).includes(needle);
}

function pushDiff(diffs: GeoPoiDiffItem[], field: string, expected?: string, observed?: string) {
  if (!expected?.trim() || !observed?.trim()) return;
  if (!similar(expected, observed)) diffs.push({ field, expected: expected.trim(), observed: observed.trim() });
}

export function buildPoiFixCopy(facts: GeoPoiStoreFacts, diffs: readonly GeoPoiDiffItem[]): string {
  const lines = [
    `门店名称：${facts.storeName}`,
    facts.city ? `所在城市：${facts.city}` : '',
    facts.address ? `详细地址：${facts.address}` : '',
    facts.contactPhone ? `联系电话：${facts.contactPhone}` : '',
    facts.businessHours ? `营业时间：${facts.businessHours}` : '',
    facts.mainBusiness ? `主营业务：${facts.mainBusiness}` : '',
  ].filter(Boolean);
  if (diffs.length) {
    lines.push('请按以上本店资料，到对应平台后台更正不一致的展示信息。');
  }
  return lines.join('\n');
}

/** 根据公开检索摘要判定未找到、不一致或一致；摘要缺字段时不把缺失当成冲突 */
export function decidePoiAudit(
  facts: GeoPoiStoreFacts,
  hit: WebSearchResultItem | null,
): GeoPoiAuditDecision {
  if (!hit) {
    return {
      auditStatus: 'NOT_FOUND',
      diffItemsJson: [{ field: '门店收录', expected: facts.storeName, observed: '未在该平台公开结果中找到这家店' }],
      fixCopyPack: buildPoiFixCopy(facts, []),
    };
  }
  const text = hitText(hit);
  const diffs: GeoPoiDiffItem[] = [];
  if (!presentInText(text, facts.storeName)) pushDiff(diffs, '门店名称', facts.storeName, hit.title);
  if (!presentInText(text, facts.address)) pushDiff(diffs, '详细地址', facts.address, extractAddress(text, facts.city));
  if (!presentInText(text, facts.contactPhone)) pushDiff(diffs, '联系电话', facts.contactPhone, extractPhone(text));
  if (!presentInText(text, facts.businessHours)) pushDiff(diffs, '营业时间', facts.businessHours, extractHours(text));
  return {
    auditStatus: diffs.length ? 'MISMATCH' : 'CONSISTENT',
    diffItemsJson: diffs,
    fixCopyPack: buildPoiFixCopy(facts, diffs),
  };
}
