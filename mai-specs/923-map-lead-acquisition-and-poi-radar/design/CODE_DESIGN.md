# 923 地图拓客全闭环 — 供评审的代码设计附录（CODE_DESIGN）

> 返回主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：**设计示意（未写入生产源码，未运行测试）** | 修订说明：已按 [design_review.md](../review/design_review.md) 修复 P0-1~P0-3、P1-1~P1-4 及 P2-1 载荷裁剪

本附录展示 Feature 923 中涉及核心架构边界、配额原子预占、加密防撞单、跨租户隔离、路径规划算法与 A2UI 状态回放契约的代表性骨架与关键分支，供方案评审直接核验正确性。

---

## 1. 500m 网格缓存键与三段式图商路由

- **目标文件**：`packages/shared/src/tenant.ts`、`packages/core-domains/src/map-radar/ports.ts`、`domain/grid-cache-key.ts`、`adapters/map-provider-router.ts`
- **审查重点**：
  1. 缓存键统一收口 `RedisKeys.mapGridCache`，含 `providerGroup` 与精确离散半径档位（`1000 | 2000 | 3000 | 5000`），绝不包含 `tenantId` 或私有状态，避免 `<3000m` 命中 3km 脏结果；
  2. `MapProviderPort` 透传 `signal?: AbortSignal`，路由层使用 `AbortSignal.timeout(8000)` 真正中止底层 `fetch`，无 `setTimeout` 泄漏；
  3. 仅对超时/网络抖动/429/5xx 执行 1 次短退避（250ms）重试后再切备源；4xx 参数错误立即抛出。

```ts
// 设计示意：packages/core-domains/src/map-radar/domain/grid-cache-key.ts
import { createHash } from 'node:crypto';
import { RedisKeys, type MapProviderCode } from '@lingshu/shared';

/** 0.0045° 纬度 ≈ 500m，将附近检索归一化到同一脱敏网格 */
const GRID_STEP_DEG = 0.0045;

export type MapRadiusBucket = 1000 | 2000 | 3000 | 5000;

/** 将请求半径向上贴合至最小离散档位，检索返回后再按精确请求半径二次过滤 */
export function resolveMapRadiusBucket(radiusMeters: number): MapRadiusBucket {
  if (radiusMeters <= 1000) return 1000;
  if (radiusMeters <= 2000) return 2000;
  if (radiusMeters <= 3000) return 3000;
  return 5000;
}

export function buildMapGridCacheKey(input: {
  readonly providerGroup: MapProviderCode;
  readonly city: string;
  readonly centerLat: number;
  readonly centerLng: number;
  readonly radiusMeters: number;
  readonly industryKeyword: string;
}): string {
  const normCity = input.city.trim().toLowerCase();
  const gridLat = Math.round(input.centerLat / GRID_STEP_DEG);
  const gridLng = Math.round(input.centerLng / GRID_STEP_DEG);
  const radiusBucket = resolveMapRadiusBucket(input.radiusMeters);
  const kwHash = createHash('sha256')
    .update(input.industryKeyword.trim().toLowerCase())
    .digest('hex')
    .slice(0, 12);
  // 统一经 RedisKeys.mapGridCache 构造 ls:sys:map:grid:{providerGroup}:{city}:{gridLat}_{gridLng}:{radiusBucket}:{kwHash}
  return RedisKeys.mapGridCache({
    providerGroup: input.providerGroup,
    city: normCity,
    gridLat,
    gridLng,
    radiusBucket,
    keywordHash: kwHash,
  });
}
```

```ts
// 设计示意：packages/core-domains/src/map-radar/ports.ts & adapters/map-provider-router.ts
import type { MapProviderCode } from '@lingshu/shared';

export interface NormalizedPoiRecord {
  readonly providerCode: MapProviderCode;
  readonly providerPoiId: string;
  readonly name: string;
  readonly city: string;
  readonly district: string;
  readonly address: string;
  /** 统一归一化为 GCJ-02 坐标系（百度 BD-09 在适配器层转换） */
  readonly lat: number;
  readonly lng: number;
  /** 仅允许官方开放平台返回的公开服务电话/座机，严禁非公开个人手机号 */
  readonly publicPhone: string | null;
  readonly category: string;
  readonly rating: number | null;
  readonly businessHours: string | null;
}

export class MapProviderHttpError extends Error {
  constructor(
    readonly providerCode: MapProviderCode,
    readonly httpStatus: number,
    message: string,
  ) {
    super(message);
  }
}

export interface MapProviderPort {
  readonly providerCode: MapProviderCode;
  geocode(
    input: { readonly address: string; readonly city?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly lat: number; readonly lng: number } | null>;
  searchAround(
    input: {
      readonly city: string;
      readonly lat: number;
      readonly lng: number;
      readonly radiusMeters: number;
      readonly keyword: string;
      readonly limit: number;
    },
    signal?: AbortSignal,
  ): Promise<readonly NormalizedPoiRecord[]>;
  searchText(
    input: { readonly city: string; readonly keyword: string; readonly limit: number },
    signal?: AbortSignal,
  ): Promise<readonly NormalizedPoiRecord[]>;
}

function isRetryableProviderError(err: unknown): boolean {
  if (err instanceof MapProviderHttpError) {
    return err.httpStatus === 429 || err.httpStatus >= 500;
  }
  if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  // 网络层错误（ECONNRESET / ETIMEDOUT / fetch failed）允许重试
  return err instanceof TypeError || (err instanceof Error && /timeout|network|fetch/i.test(err.message));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 路由策略：AbortSignal.timeout(8s) + 可重试错误单次短退避重试 + 主备平滑切换 */
export function createMapProviderRouter(deps: {
  readonly primary: MapProviderPort;
  readonly fallback?: MapProviderPort;
  readonly timeoutMs?: number;
  readonly retryBackoffMs?: number;
}): MapProviderPort {
  const timeoutMs = deps.timeoutMs ?? 8_000;
  const retryBackoffMs = deps.retryBackoffMs ?? 250;

  async function callOnce<T>(
    provider: MapProviderPort,
    fn: (p: MapProviderPort, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return fn(provider, AbortSignal.timeout(timeoutMs));
  }

  async function withResilience<T>(fn: (p: MapProviderPort, signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await callOnce(deps.primary, fn);
    } catch (firstErr) {
      if (!isRetryableProviderError(firstErr)) throw firstErr;
      // 可重试故障：短退避后单次重试主源
      await sleep(retryBackoffMs);
      try {
        return await callOnce(deps.primary, fn);
      } catch (retryErr) {
        if (!deps.fallback || !isRetryableProviderError(retryErr)) throw retryErr;
        return callOnce(deps.fallback, fn);
      }
    }
  }

  return {
    providerCode: deps.primary.providerCode,
    geocode: (input) => withResilience((p, signal) => p.geocode(input, signal)),
    searchAround: (input) => withResilience((p, signal) => p.searchAround(input, signal)),
    searchText: (input) => withResilience((p, signal) => p.searchText(input, signal)),
  };
}
```

---

## 2. 逾额最前置预占与失败/0结果配额释放

- **目标文件**：`packages/db/src/repositories/map-radar.repository.ts`、`packages/core-domains/src/map-radar/services/map-lead-prospect.service.ts`
- **审查重点**：
  1. 参照 `geo_monthly_quotas` 先例引入 `reserved_count`：积分余额只读预检最前置，紧接着原子 `reserveQuota(1)`（行锁校验 `used_count + reserved_count < limit`），彻底封死同租户并发穿透；
  2. 事务外执行图商/缓存/清洗/话术全部受 `try / finally` 保护；上游异常或清洗后 0 家有效结果时自动 `releaseQuota(1)`，确保绝对零白扣；
  3. 最终成功落盘与 `commitQuota(used+1, reserved-1)` 在同一 `withTenantTransaction` 中原子完成。

```ts
// 设计示意：packages/core-domains/src/map-radar/services/map-lead-prospect.service.ts（核心片段）
export async function executeMapProspectSearch(
  deps: MapLeadProspectDeps,
  ctx: TenantContext,
  input: MapProspectSearchInput,
): Promise<MapProspectSearchResult> {
  // 1. 最前置预检：积分余额只读快筛 + 配额账本原子预占 1 次（防同租户并发穿透）
  const planCode = await deps.entitlementPort.getActivePlanCode(ctx.tenantId);
  const entitlements = getMapRadarPlanEntitlements(planCode);
  const periodKey = planCode === 'TRIAL' ? 'TRIAL_LIFETIME' : formatShanghaiYearMonth(new Date());

  await deps.creditPrecheck.assertSufficientPoints(ctx.tenantId, MAP_PROSPECT_MIN_POINTS);

  const reserved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const ledger = await deps.repo.lockOrCreateQuotaLedger(tx, ctx.tenantId, periodKey);
    const effectiveLimit = ledger.customLimitOverride ?? entitlements.monthlySearchLimit;
    if (ledger.usedCount + ledger.reservedCount >= effectiveLimit) {
      return false;
    }
    await deps.repo.reserveQuota(tx, ctx.tenantId, periodKey, 1);
    return true;
  });

  if (!reserved) {
    throw new AppError({
      code: 'MAP_QUOTA_EXHAUSTED',
      httpStatus: 403,
      message: planCode === 'TRIAL'
        ? '体验版 2 次免费商圈首探已用完，升级套餐后解锁每月高频地图拓客'
        : `本月地图检索配额已用完`,
    });
  }

  let committed = false;
  try {
    // 2. 事务外执行：24h 脱敏网格缓存 → 未命中则调 MapProviderPort（超时/异常直接进 finally 释放预占）
    const { rawPois, cacheHit, providerCode } = await fetchPoisWithGridCache(deps, resolvedQuery);

    // 3. 事务外：经 944 公开 LeadDedupePort 以租户加盐 HMAC phoneHash 批量查重（≤50 条，不扫全表不解密）
    const dedupeMatches = await deps.leadDedupePort.findExistingMatches(ctx, {
      phones: rawPois.map((p) => p.publicPhone).filter((p): p is string => Boolean(p)),
      normalizedCustomerNames: rawPois.map((p) => normalizeBrandRoot(p.name)),
    });

    const cleaned = cleanProspectPois({
      rawPois,
      dedupeMatches,
      includeChains: input.includeChains ?? false,
      includeNoPhone: input.includeNoPhone ?? true,
      maxItems: entitlements.maxB2bResultCount,
    });

    // 0 家有效结果：直接返回空态引导（如扩大至 5km），finally 自动释放预占，绝不消耗配额
    if (cleaned.candidates.length === 0) {
      return { kind: 'EMPTY', stats: cleaned.stats, quotaConsumed: false };
    }

    // 4. 事务外：AI 批量生成双场景破冰话术 + 980 合规闸门复检
    const enrichedItems = await generateCompliantScripts(deps, ctx, cleaned.candidates, profile);

    // 5. 单事务原子提交：reserved-1 且 used+1 + 落盘批次快照
    const batch = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      await deps.repo.commitReservedQuota(tx, ctx.tenantId, periodKey, 1);
      return deps.repo.createProspectBatch(tx, ctx.tenantId, {
        storeId: resolvedStoreId,
        createdByUserId: ctx.userId,
        providerCode,
        cacheHit,
        stats: cleaned.stats,
        items: enrichedItems,
      });
    });
    committed = true;

    return { kind: 'READY', batch, cardProps: buildMapLeadRadarCardProps(batch, planCode, entitlements) };
  } finally {
    // 任何失败、超时或 0 结果分支均原子释放预占，保障零白扣
    if (!committed) {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        deps.repo.releaseReservedQuota(tx, ctx.tenantId, periodKey, 1),
      ).catch((releaseErr) => {
        deps.logger.error({ err: releaseErr, tenantId: ctx.tenantId, periodKey }, 'map.quota.release_failed');
      });
    }
  }
}
```

---

## 3. B2B 连锁过滤、944 防撞单与无电话保留纯函数

- **目标文件**：`packages/core-domains/src/lead/ports.ts`、`packages/core-domains/src/map-radar/domain/lead-cleaner.ts`
- **审查重点**：
  1. 944 防撞单经 `LeadDedupePort.findExistingMatches` 在 944 领域内复用 `normalizeLeadPhone` + `hashLeadPhone` 单次 SQL 命中 `phone_hash` 与 `lower(customer_name)`，严禁全表解密明文电话或跨域直查 `leads` 表；
  2. 同城同名频次 ≥ 5 家或命中强连锁清单标 `isSuspectedChain = true` 并默认过滤；
  3. 无公开电话门店强制保留并标 `noPublicPhone = true`。

```ts
// 设计示意：packages/core-domains/src/lead/ports.ts（新增公开窄端口）
export interface LeadDedupeMatchResult {
  /** 本批入参 phones 中已存在于本租户 944 活跃线索的归一化号码集合 */
  readonly matchedNormalizedPhones: ReadonlySet<string>;
  /** 本批入参 normalizedCustomerNames 中已存在于本租户 944 活跃线索的归一化店名集合 */
  readonly matchedNormalizedNames: ReadonlySet<string>;
}

export interface LeadDedupePort {
  findExistingMatches(
    ctx: TenantContext,
    input: {
      readonly phones: readonly string[];
      readonly normalizedCustomerNames: readonly string[];
    },
  ): Promise<LeadDedupeMatchResult>;
}
```

```ts
// 设计示意：packages/core-domains/src/map-radar/domain/lead-cleaner.ts
import { normalizeLeadPhone } from '../../lead/domain/lead-identity.domain.js';
import type { LeadDedupeMatchResult } from '../../lead/ports.js';

const NATIONAL_CHAIN_PREFIXES = [
  '肯德基', '麦当劳', '星巴克', '瑞幸咖啡', '蜜雪冰城', '喜茶', '奈雪的茶',
  '海底捞', '西贝莜面村', '拜博口腔', '瑞尔齿科', '美年大健康', '爱康国宾',
  '链家', '贝壳找房', '屈臣氏', '名创优品', '途虎养车', '京东养车',
] as const;

export function normalizeBrandRoot(storeName: string): string {
  // 去除括号分店名（如「XX口腔(三里屯店)」→「xx口腔」）与空白标点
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

export function cleanProspectPois(input: {
  readonly rawPois: readonly NormalizedPoiRecord[];
  readonly dedupeMatches: LeadDedupeMatchResult;
  readonly includeChains: boolean;
  readonly includeNoPhone: boolean;
  readonly maxItems: number;
}) {
  // 1) 同城品牌主名频次统计（≥5 家判定为疑似连锁）
  const brandFreq = new Map<string, number>();
  for (const poi of input.rawPois) {
    const root = normalizeBrandRoot(poi.name);
    brandFreq.set(root, (brandFreq.get(root) ?? 0) + 1);
  }

  let chainFiltered = 0;
  let existingFiltered = 0;
  let noPhoneCount = 0;
  const seenKeys = new Set<string>();
  const candidates: Array<CleanedPoiCandidate> = [];

  for (const poi of input.rawPois) {
    const fp = buildPoiFingerprint(poi.city, poi.name, poi.address);
    if (seenKeys.has(fp)) continue;
    seenKeys.add(fp);

    const normalizedPhone = normalizeLeadPhone(poi.publicPhone);
    const root = normalizeBrandRoot(poi.name);
    const hitExisting =
      (normalizedPhone !== null && input.dedupeMatches.matchedNormalizedPhones.has(normalizedPhone)) ||
      input.dedupeMatches.matchedNormalizedNames.has(root);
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
```

---

## 4. 纯函数扫街路线规划（贪心 + 2-opt + 片区聚类）

- **目标文件**：`packages/shared/src/map-route-planner.ts`
- **审查重点**：
  1. 置于 `@lingshu/shared`，前后端同构复用；
  2. 20~50 家商户下执行时间 < 2ms，满足弹窗内「跳过此店」≤ 100ms 重排要求（NFR-01）；
  3. 仅依赖数学公式，零外部地图 SDK 依赖。

```ts
// 设计示意：packages/shared/src/map-route-planner.ts
import type { MapRouteTravelMode } from './map-radar.js';

export interface RouteStopInput {
  readonly poiFingerprint: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
}

export interface PlannedRouteResult {
  readonly orderedStops: ReadonlyArray<{
    readonly order: number;
    readonly poiFingerprint: string;
    readonly legDistanceMeters: number;
    readonly clusterIndex: number;
  }>;
  readonly totalDistanceMeters: number;
  readonly estimatedDurationMinutes: number;
}

/** Haversine 球面距离（米）乘以城市路网折算系数 1.32 */
export function estimateRoadDistanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)) * 1.32);
}

/** 贪心最近邻 + 2-opt 消除折返交叉，输出不走回头路的扫街顺序 */
export function planMapSweepRoute(input: {
  readonly origin: { readonly lat: number; readonly lng: number };
  readonly stops: readonly RouteStopInput[];
  readonly travelMode: MapRouteTravelMode;
}): PlannedRouteResult {
  if (input.stops.length === 0) {
    return { orderedStops: [], totalDistanceMeters: 0, estimatedDurationMinutes: 0 };
  }

  // 1) Nearest-Neighbor 构造初始路径
  const remaining = [...input.stops];
  const path: RouteStopInput[] = [];
  let cursor = input.origin;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = estimateRoadDistanceMeters(cursor, remaining[i]!);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const next = remaining.splice(bestIdx, 1)[0]!;
    path.push(next);
    cursor = next;
  }

  // 2) 2-opt 局部交换消除回头路（固定起点，最多 40 轮防退化）
  for (let iter = 0; iter < 40 && path.length >= 4; iter++) {
    let improved = false;
    for (let i = 0; i < path.length - 2; i++) {
      for (let j = i + 2; j < path.length; j++) {
        const prev = i === 0 ? input.origin : path[i - 1]!;
        const currDist =
          estimateRoadDistanceMeters(prev, path[i]!) +
          (j + 1 < path.length ? estimateRoadDistanceMeters(path[j]!, path[j + 1]!) : 0);
        const swapDist =
          estimateRoadDistanceMeters(prev, path[j]!) +
          (j + 1 < path.length ? estimateRoadDistanceMeters(path[i]!, path[j + 1]!) : 0);
        if (swapDist + 10 < currDist) {
          const reversed = path.slice(i, j + 1).reverse();
          path.splice(i, j - i + 1, ...reversed);
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  // 3) 汇总里程、按 >800m 断点划分聚类片区、估算耗时（含单站 12min 拜访停留）
  let totalDistanceMeters = 0;
  let clusterIndex = 0;
  const orderedStops = path.map((stop, idx) => {
    const prev = idx === 0 ? input.origin : path[idx - 1]!;
    const legDistanceMeters = estimateRoadDistanceMeters(prev, stop);
    totalDistanceMeters += legDistanceMeters;
    if (idx > 0 && legDistanceMeters > 800) clusterIndex += 1;
    return { order: idx + 1, poiFingerprint: stop.poiFingerprint, legDistanceMeters, clusterIndex };
  });

  const speedMetersPerMin = input.travelMode === 'DRIVING' ? 366 : 75; // 22km/h vs 4.5km/h
  const travelMinutes = Math.ceil(totalDistanceMeters / speedMetersPerMin);
  const estimatedDurationMinutes = travelMinutes + path.length * 12;

  return { orderedStops, totalDistanceMeters, estimatedDurationMinutes };
}
```

---

## 5. A2UI 双卡 Props Schema、状态回放补丁与 944 元数据契约

- **目标文件**：`packages/shared/src/map-radar.ts`、`packages/shared/src/lead.ts`
- **审查重点**：
  1. `map_lead_radar` 内联 `items` 上限 20 家且单条预览话术 ≤200 字（完整 ≤50 家由弹窗按需加载），避免单条 `agent_events` 溢出 COS 转存；
  2. `card/state_updated` 覆盖 B2B 批量入池（`mapLeadRadarPatch`）与 C 端桌面异步增强回执（`mapPoiRadarPatch`），保障刷新工作台终态一致；
  3. 944 `LeadMapProspectSummaryDto` / `LeadMapProspectDetailDto` 采用严格白名单字段透出，严禁裸透出 `metadataJson`。

```ts
// 设计示意：packages/shared/src/map-radar.ts（核心 A2UI Schema 与状态补丁片段）
import { z } from 'zod';
import { MapPoiRadarSnapshotIdSchema, MapSearchBatchIdSchema, StoreIdSchema } from './ids.js';

export const MAP_PROVIDER_CODES = ['AMAP', 'BAIDU_MAP', 'PAYG_LBS'] as const;
export const MapProviderCodeSchema = z.enum(MAP_PROVIDER_CODES);
export type MapProviderCode = z.infer<typeof MapProviderCodeSchema>;

export const MAP_ROUTE_TRAVEL_MODES = ['WALKING', 'DRIVING'] as const;
export const MapRouteTravelModeSchema = z.enum(MAP_ROUTE_TRAVEL_MODES);
export type MapRouteTravelMode = z.infer<typeof MapRouteTravelModeSchema>;

export const MAP_DESKTOP_ENHANCEMENT_STATUSES = ['NONE', 'PENDING', 'COMPLETED', 'DEGRADED'] as const;
export const MapDesktopEnhancementStatusSchema = z.enum(MAP_DESKTOP_ENHANCEMENT_STATUSES);
export type MapDesktopEnhancementStatus = z.infer<typeof MapDesktopEnhancementStatusSchema>;

export const MapLeadRadarCardPropsSchema = z.object({
  batchId: MapSearchBatchIdSchema,
  city: z.string().min(1).max(64),
  districtLabel: z.string().min(1).max(120),
  industryKeyword: z.string().min(1).max(80),
  radiusMeters: z.number().int().positive(),
  batchTag: z.string().min(1).max(120),
  /** 本批总有效商户数（可能大于卡片内联预览上限 20 家，弹窗按 batchId 加载全量） */
  totalCount: z.number().int().nonnegative(),
  stats: z.object({
    totalRaw: z.number().int().nonnegative(),
    chainFiltered: z.number().int().nonnegative(),
    existingFiltered: z.number().int().nonnegative(),
    noPhoneCount: z.number().int().nonnegative(),
  }),
  items: z.array(
    z.object({
      poiFingerprint: z.string().min(1),
      name: z.string().min(1).max(120),
      address: z.string().max(240),
      distanceMeters: z.number().int().nonnegative(),
      publicPhone: z.string().nullable(),
      noPublicPhone: z.boolean(),
      isSuspectedChain: z.boolean(),
      rating: z.number().nullable(),
      callScriptPreview: z.string().max(200),
      visitScriptPreview: z.string().max(200),
      locked: z.boolean(),
    }),
  ).max(20),
  isTrialPlan: z.boolean(),
  lockedCount: z.number().int().nonnegative(),
  importedPoiKeys: z.array(z.string()).default([]),
}).strict();

export const MapPoiCompetitorRadarCardPropsSchema = z.object({
  snapshotId: MapPoiRadarSnapshotIdSchema,
  storeId: StoreIdSchema,
  storeName: z.string().min(1).max(120),
  storeAddress: z.string().max(240),
  healthScore: z.number().int().min(0).max(100),
  actualRadiusMeters: z.number().int().positive(),
  expandedTo5km: z.boolean(),
  desktopEnhanced: z.boolean(),
  enhancementStatus: MapDesktopEnhancementStatusSchema,
  canEnablePatrol: z.boolean(),
  ownPoiItems: z.array(
    z.object({
      platform: z.enum(['AMAP', 'BAIDU_MAP', 'DIANPING', 'DOUYIN_POI']),
      platformLabel: z.string(),
      auditStatus: z.enum(['CONSISTENT', 'MISMATCH', 'NOT_FOUND']),
      diffSummary: z.string().max(240).optional(),
      fixCopyPack: z.string().max(600).optional(),
      claimSteps: z.array(z.string()).max(4).optional(),
    }),
  ),
  competitors: z.array(
    z.object({
      name: z.string().min(1).max(120),
      distanceMeters: z.number().int().nonnegative(),
      rating: z.number().nullable(),
      painPoints: z.array(
        z.object({
          weakness: z.string().min(1).max(160),
          counterAngle: z.string().min(1).max(200),
        }),
      ).max(3),
      locked: z.boolean(),
    }),
  ),
}).strict();

/** card/state_updated 持久化事件补丁（会话快照投影与前端 SSE reducer 共享） */
export const MapLeadRadarCardPatchSchema = z.object({
  importedPoiKeys: z.array(z.string()),
}).strict();

export const MapPoiRadarCardPatchSchema = z.object({
  desktopEnhanced: z.boolean(),
  enhancementStatus: MapDesktopEnhancementStatusSchema,
  healthScore: z.number().int().min(0).max(100).optional(),
  ownPoiItems: MapPoiCompetitorRadarCardPropsSchema.shape.ownPoiItems.optional(),
  competitors: MapPoiCompetitorRadarCardPropsSchema.shape.competitors.optional(),
}).strict();
```

```ts
// 设计示意：packages/shared/src/lead.ts（新增受控地图拓客元数据白名单 DTO）
export interface LeadMapProspectSummaryDto {
  readonly districtLabel: string;
  readonly distanceMeters: number | null;
  readonly lat: number | null;
  readonly lng: number | null;
  readonly noPublicPhone: boolean;
}

export interface LeadMapProspectDetailDto extends LeadMapProspectSummaryDto {
  readonly callScript: string | null;
  readonly visitScript: string | null;
}
// LeadListItemDto 新增：readonly mapProspectMeta?: LeadMapProspectSummaryDto | null;
// LeadDetailDto   覆写：readonly mapProspectMeta?: LeadMapProspectDetailDto | null;
```
