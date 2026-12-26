import { computeGeoDistanceMeters } from '@lingshu/shared';
import { normalizeLeadPhone } from '../../lead/domain/lead-identity.domain.js';
import type { LeadDedupeMatchResult } from '../../lead/ports.js';
import type { NormalizedPoiRecord } from '../ports.js';

/**
 * 923 B2B 地图找客智能清洗纯函数（零 I/O）
 * 1) 多源去重（标准化店名 + 80m 空间距离合并，优先保留有公开电话与评分的记录）
 * 2) 强连锁识别（全国高频强连锁前缀 + 同城结果频次 >= 5 家）
 * 3) 944 防撞单（命中 LeadDedupePort 返回的 HMAC phoneHash 或店名即剔除）
 * 4) 无公开电话保留（noPublicPhone = true，适合顺路登门）
 */

const NATIONAL_CHAIN_PREFIXES = [
  '肯德基',
  '麦当劳',
  '星巴克',
  '瑞幸咖啡',
  '蜜雪冰城',
  '喜茶',
  '奈雪的茶',
  '海底捞',
  '西贝莜面村',
  '拜博口腔',
  '瑞尔齿科',
  '美年大健康',
  '爱康国宾',
  '链家',
  '贝壳找房',
  '屈臣氏',
  '名创优品',
  '途虎养车',
  '京东养车',
] as const;

export interface CleanedPoiCandidate {
  readonly poiFingerprint: string;
  readonly poi: NormalizedPoiRecord;
  readonly noPublicPhone: boolean;
  readonly isSuspectedChain: boolean;
}

export function normalizeBrandRoot(storeName: string): string {
  return storeName
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s·\-_.,，。]/g, '')
    .toLowerCase();
}

export function buildPoiFingerprint(city: string, name: string, address: string): string {
  const root = normalizeBrandRoot(name);
  const addrKey = address.replace(/[\s,，。]/g, '').slice(0, 18).toLowerCase();
  return `${city.trim().toLowerCase()}|${root}|${addrKey}`;
}

function deduplicateNearbyPois(rawPois: readonly NormalizedPoiRecord[]): NormalizedPoiRecord[] {
  const result: NormalizedPoiRecord[] = [];
  for (const poi of rawPois) {
    const root = normalizeBrandRoot(poi.name);
    const existingIdx = result.findIndex(
      (item) =>
        normalizeBrandRoot(item.name) === root &&
        computeGeoDistanceMeters({ lat: item.lat, lng: item.lng }, { lat: poi.lat, lng: poi.lng }) < 80,
    );
    if (existingIdx < 0) {
      result.push(poi);
      continue;
    }
    const prev = result[existingIdx]!;
    // 优先保留含公开电话或高评分记录
    const prevScore = (prev.publicPhone ? 2 : 0) + (prev.rating !== null ? 1 : 0);
    const currScore = (poi.publicPhone ? 2 : 0) + (poi.rating !== null ? 1 : 0);
    if (currScore > prevScore) {
      result[existingIdx] = poi;
    }
  }
  return result;
}

export function cleanProspectPois(input: {
  readonly rawPois: readonly NormalizedPoiRecord[];
  readonly dedupeMatches: LeadDedupeMatchResult;
  readonly includeChains: boolean;
  readonly includeNoPhone: boolean;
  readonly maxItems: number;
}): {
  readonly candidates: readonly CleanedPoiCandidate[];
  readonly stats: {
    readonly totalRaw: number;
    readonly chainFiltered: number;
    readonly existingFiltered: number;
    readonly noPhoneCount: number;
  };
} {
  const deduped = deduplicateNearbyPois(input.rawPois);

  // 同城品牌主名频次统计（>=5 家判定疑似连锁）
  const brandFreq = new Map<string, number>();
  for (const poi of deduped) {
    const root = normalizeBrandRoot(poi.name);
    brandFreq.set(root, (brandFreq.get(root) ?? 0) + 1);
  }

  let chainFiltered = 0;
  let existingFiltered = 0;
  let noPhoneCount = 0;
  const seenKeys = new Set<string>();
  const candidates: CleanedPoiCandidate[] = [];

  for (const poi of deduped) {
    const fp = buildPoiFingerprint(poi.city, poi.name, poi.address);
    if (seenKeys.has(fp)) continue;
    seenKeys.add(fp);

    const normalizedPhone = normalizeLeadPhone(poi.publicPhone);
    const root = normalizeBrandRoot(poi.name);
    const lowerName = poi.name.trim().toLowerCase();
    const hitExisting =
      (normalizedPhone !== null && input.dedupeMatches.matchedNormalizedPhones.has(normalizedPhone)) ||
      input.dedupeMatches.matchedNormalizedNames.has(root) ||
      input.dedupeMatches.matchedNormalizedNames.has(lowerName);
    if (hitExisting) {
      existingFiltered += 1;
      continue;
    }

    const isSuspectedChain =
      NATIONAL_CHAIN_PREFIXES.some((prefix) => root.startsWith(prefix.toLowerCase())) ||
      (brandFreq.get(root) ?? 0) >= 5;
    if (isSuspectedChain && !input.includeChains) {
      chainFiltered += 1;
      continue;
    }

    const noPublicPhone = normalizedPhone === null;
    if (noPublicPhone) noPhoneCount += 1;
    if (noPublicPhone && !input.includeNoPhone) continue;

    candidates.push({
      poiFingerprint: fp,
      poi,
      noPublicPhone,
      isSuspectedChain,
    });
    if (candidates.length >= input.maxItems) break;
  }

  return {
    candidates,
    stats: {
      totalRaw: input.rawPois.length,
      chainFiltered,
      existingFiltered,
      noPhoneCount,
    },
  };
}
