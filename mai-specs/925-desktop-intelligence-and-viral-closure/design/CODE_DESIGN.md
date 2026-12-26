# 925 供评审代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 需求来源：[spec/PRD.md](../spec/PRD.md) | 验证状态：**设计示意代码（未写入生产源码、未运行编译/测试）**

本附录仅保留决定正确性、安全性与架构边界的核心类型、接口与代表性逻辑，外围样板代码省略。

---

## 1. 隐形自动选槽引擎（`DesktopSlotSelector`）

- **拟新增文件**：`packages/core-domains/src/agent-ops/desktop-slot-selector.ts`
- **关联修改文件**：
  - `packages/db/src/repositories/desktop.repo.ts`（新增 `listActiveExecutionSlotIds(tx, tenantId)`）
  - `packages/core-domains/src/agent-ops/desktop-hands-store.adapter.ts`（修复 `effectiveStoreId === null` 租户共享设备被非 owner 误拒，并扩展 `findExecutionByLedgerId` 返回 `argsJson`）
  - `packages/core-domains/src/viral/adapters.ts`（`dispatchBenchmarkSweep` 复用 `selectSlot(..., { allowOffline: true })` 并补传 `allowOfflineQueue: true`）
- **需要 Review 的问题**：
  1. 门店隔离与多店老板钉死门店（929）优先级是否无越权漏洞？
  2. 单次事务 + 批量 `redis.mget`（含空数组早退保护）是否彻底消除 N+1？
  3. `allowOffline: true` 离线回退选槽是否严格复用相同的门店隔离与非暂停/非冷却规则？
  4. 无可用槽位时 `gapReason` 归因顺序是否最利于前端引导修复？

```ts
// [设计示意] packages/core-domains/src/agent-ops/desktop-slot-selector.ts
import { desktopRepository, storeRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import {
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_PLATFORM_LABELS,
  RedisKeys,
  type DesktopDeviceId,
  type DesktopPlatform,
  type DesktopSlotId,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';

export type SlotSelectionPurpose = 'content_search' | 'content_inspect' | 'geo_probe' | 'viral_sweep' | 'general';

export type SlotGapReason =
  | 'STORE_FROZEN'
  | 'NO_DEVICE'
  | 'ALL_OFFLINE'
  | 'ALL_PAUSED'
  | 'NO_PLATFORM_SLOT'
  | 'LOGIN_EXPIRED'
  | 'ALL_BUSY_OR_COOLDOWN';

export interface SelectedSlotMatch {
  readonly matched: true;
  readonly slotId: DesktopSlotId;
  readonly deviceId: DesktopDeviceId;
  readonly deviceName: string;
  readonly accountLabel: string;
  readonly platform: DesktopPlatform;
  readonly effectiveStoreId: StoreId | null;
  readonly storeName?: string;
  /** 当 allowOffline=true 回退选中离线设备槽位时为 false，供上层走 24h 离线待领队列 */
  readonly online: boolean;
  /** 同作用域内其余已在线且健康空闲的公域采集平台，供情报卡「再看看其他平台」使用 */
  readonly otherOnlinePlatforms: readonly DesktopPlatform[];
}

export interface UnmatchedSlotResult {
  readonly matched: false;
  readonly gapReason: SlotGapReason;
  readonly messageZh: string;
}

export type SlotSelectionResult = SelectedSlotMatch | UnmatchedSlotResult;

export interface EnrichedDesktopSlotView {
  readonly slotId: DesktopSlotId;
  readonly deviceId: DesktopDeviceId;
  readonly deviceName: string;
  readonly storeId: StoreId | null;
  readonly storeName?: string;
  readonly platform: DesktopPlatform;
  readonly platformLabel: string;
  readonly accountLabel: string;
  readonly purpose: string;
  readonly health: string;
  readonly online: boolean;
  readonly paused: boolean;
  readonly busy: boolean;
  readonly cooldownUntilIso: string | null;
}

function isTenantWideRole(role: TenantContext['role']): boolean {
  return role === 'tenant_owner' || role === 'platform_admin';
}

/** 校验调用者是否可访问指定设备/槽位（effectiveStoreId === null 代表租户共享设备） */
export function canAccessStoreScopedSlot(
  ctx: TenantContext,
  effectiveStoreId: StoreId | null,
): boolean {
  if (isTenantWideRole(ctx.role)) return true;
  if (!ctx.storeId) return false;
  return effectiveStoreId === null || effectiveStoreId === ctx.storeId;
}

export function createDesktopSlotSelector(deps: {
  readonly db: LingShuDb;
  readonly redis: { mget(...keys: string[]): Promise<Array<string | null>> };
}) {
  /** 一次性拉取当前调用者可见的全部槽位，并聚合 Redis 实时在线态 + 活跃占用态 + 风控冷却态 */
  async function listEnrichedSlots(
    ctx: TenantContext,
    filter?: { readonly platform?: DesktopPlatform; readonly purpose?: string },
  ): Promise<{ readonly storeFrozen: boolean; readonly deviceCount: number; readonly slots: readonly EnrichedDesktopSlotView[] }> {
    const snapshot = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      // 1. 若有当前门店上下文，先校验是否冻结（BR-01 早退）
      if (ctx.storeId) {
        const currentStore = await storeRepository.findById(tx, ctx.tenantId, ctx.storeId);
        if (!currentStore || currentStore.deletedAt || currentStore.status !== 'ACTIVE') {
          return { storeFrozen: true as const, devices: [], slots: [], activeSlotIds: new Set<string>(), storeMap: new Map<string, string>() };
        }
      }
      const [devices, slots, activeSlotIds, stores] = await Promise.all([
        desktopRepository.listDevices(tx, ctx.tenantId, { includeRevoked: false }),
        desktopRepository.listSlots(tx, ctx.tenantId, { platform: filter?.platform, purpose: filter?.purpose }),
        desktopRepository.listActiveExecutionSlotIds(tx, ctx.tenantId), // 查 status IN ('DISPATCHED','RUNNING','NEED_HUMAN')
        storeRepository.listActiveByTenant(tx, ctx.tenantId),
      ]);
      const storeMap = new Map(stores.map((s) => [s.id, s.name]));
      return { storeFrozen: false as const, devices, slots, activeSlotIds, storeMap };
    });

    if (snapshot.storeFrozen) {
      return { storeFrozen: true, deviceCount: 0, slots: [] };
    }

    const activeDevices = snapshot.devices.filter((d) => {
      if (d.status !== 'ACTIVE') return false;
      const devStore = (d.storeId as StoreId | null) ?? null;
      return canAccessStoreScopedSlot(ctx, devStore);
    });
    if (activeDevices.length === 0) {
      return { storeFrozen: false, deviceCount: 0, slots: [] };
    }

    const devById = new Map(activeDevices.map((d) => [d.id, d]));
    const visibleSlots = snapshot.slots.filter((s) => {
      const dev = devById.get(s.deviceId);
      if (!dev) return false;
      const effStore = ((s.storeId ?? dev.storeId) as StoreId | null) ?? null;
      // 若槽位归属某门店，须保证该门店仍为 ACTIVE（未冻结）
      if (effStore && !snapshot.storeMap.has(effStore)) return false;
      return canAccessStoreScopedSlot(ctx, effStore);
    });

    // 2. 单次批量 Redis MGET 聚合设备在线态与槽位冷却态（零 N+1；空数组早退防 ioredis 抛错）
    const onlineKeys = activeDevices.map((d) => RedisKeys.desktopOnline(ctx.tenantId, d.id));
    const cooldownKeys = visibleSlots.map((s) => RedisKeys.desktopSlotCooldown(ctx.tenantId, s.id));
    const allKeys = [...onlineKeys, ...cooldownKeys];
    const mgetRes = allKeys.length > 0 ? await deps.redis.mget(...allKeys) : [];

    const onlineDeviceIds = new Set<string>();
    activeDevices.forEach((d, idx) => {
      if (mgetRes[idx]) onlineDeviceIds.add(d.id);
    });

    const enriched: EnrichedDesktopSlotView[] = visibleSlots.map((s, idx) => {
      const dev = devById.get(s.deviceId)!;
      const effStore = ((s.storeId ?? dev.storeId) as StoreId | null) ?? null;
      const cdRaw = mgetRes[activeDevices.length + idx];
      let cooldownUntilIso: string | null = null;
      if (cdRaw) {
        try {
          cooldownUntilIso = (JSON.parse(cdRaw) as { untilIso?: string }).untilIso ?? null;
        } catch {
          cooldownUntilIso = new Date(Date.now() + 60_000).toISOString();
        }
      }
      const platform = s.platform as DesktopPlatform;
      return {
        slotId: s.id as DesktopSlotId,
        deviceId: dev.id as DesktopDeviceId,
        deviceName: dev.deviceName,
        storeId: effStore,
        storeName: effStore ? snapshot.storeMap.get(effStore) : undefined,
        platform,
        platformLabel: DESKTOP_PLATFORM_LABELS[platform] ?? platform,
        accountLabel: s.accountLabel,
        purpose: s.purpose,
        health: s.health,
        online: onlineDeviceIds.has(dev.id),
        paused: Boolean(dev.paused),
        busy: snapshot.activeSlotIds.has(s.id),
        cooldownUntilIso,
      };
    });

    return { storeFrozen: false, deviceCount: activeDevices.length, slots: enriched };
  }

  /** 按业务用途自动选出最优槽位（allowOffline=true 时允许回退选出离线 ACTIVE 设备槽位入 24h 队列） */
  async function selectSlot(
    ctx: TenantContext,
    input: {
      readonly purpose: SlotSelectionPurpose;
      readonly preferredPlatform?: DesktopPlatform;
      readonly explicitSlotId?: DesktopSlotId;
      readonly allowOffline?: boolean;
    },
  ): Promise<SlotSelectionResult> {
    const { storeFrozen, deviceCount, slots } = await listEnrichedSlots(ctx);
    if (storeFrozen) {
      return { matched: false, gapReason: 'STORE_FROZEN', messageZh: '当前门店已停用，无法调度桌面执行端' };
    }
    if (deviceCount === 0) {
      return { matched: false, gapReason: 'NO_DEVICE', messageZh: '尚未绑定可用的桌面执行端' };
    }

    // 显式指定 slotId 时仅校验该槽位
    const scopePool = input.explicitSlotId ? slots.filter((s) => s.slotId === input.explicitSlotId) : slots;
    const isUsableOnline = (s: EnrichedDesktopSlotView) =>
      s.online && !s.paused && s.health === 'READY' && !s.busy && !s.cooldownUntilIso;
    // 离线队列模式：允许设备离线，但仍严格受租户/门店/平台隔离、未暂停、健康就绪与未冷却约束
    const isUsableOffline = (s: EnrichedDesktopSlotView) =>
      !s.online && !s.paused && s.health === 'READY' && !s.cooldownUntilIso;

    // 门店亲和度排序：当前门店专属槽位 > 租户共享槽位 > 其他门店（仅 owner 可见）
    const rankStoreAffinity = (s: EnrichedDesktopSlotView): number => {
      if (ctx.storeId && s.storeId === ctx.storeId) return 0;
      if (s.storeId === null) return 1;
      return 2;
    };

    const pickBest = (candidates: readonly EnrichedDesktopSlotView[]): EnrichedDesktopSlotView | null => {
      const onlineHit = candidates.filter(isUsableOnline).sort((a, b) => rankStoreAffinity(a) - rankStoreAffinity(b))[0];
      if (onlineHit) return onlineHit;
      if (!input.allowOffline) return null;
      return candidates.filter(isUsableOffline).sort((a, b) => rankStoreAffinity(a) - rankStoreAffinity(b))[0] ?? null;
    };

    let chosen: EnrichedDesktopSlotView | null = null;
    let platformPool: readonly EnrichedDesktopSlotView[] = scopePool;

    if (input.purpose === 'geo_probe') {
      // BR-01：优先 generic 槽位，无可用则兜底同作用域任意在线健康空闲槽位
      chosen = pickBest(scopePool.filter((s) => s.platform === 'generic')) ?? pickBest(scopePool);
    } else if (input.preferredPlatform) {
      platformPool = scopePool.filter((s) => s.platform === input.preferredPlatform);
      chosen = pickBest(platformPool);
    } else if (input.purpose === 'content_search') {
      // BR-01：未指定平台时按「抖音 > 小红书 > 知乎」择一在线健康空闲平台
      for (const p of CONTENT_INTEL_PLATFORMS) {
        const hit = pickBest(scopePool.filter((s) => s.platform === p));
        if (hit) {
          chosen = hit;
          break;
        }
      }
      platformPool = scopePool.filter((s) => (CONTENT_INTEL_PLATFORMS as readonly string[]).includes(s.platform));
    } else {
      chosen = pickBest(scopePool);
    }

    if (chosen) {
      const otherOnlinePlatforms = CONTENT_INTEL_PLATFORMS.filter(
        (p) => p !== chosen!.platform && slots.some((s) => s.platform === p && isUsableOnline(s)),
      );
      return {
        matched: true,
        slotId: chosen.slotId,
        deviceId: chosen.deviceId,
        deviceName: chosen.deviceName,
        accountLabel: chosen.accountLabel,
        platform: chosen.platform,
        effectiveStoreId: chosen.storeId,
        storeName: chosen.storeName,
        online: chosen.online,
        otherOnlinePlatforms,
      };
    }

    // 精准归因缺口，供上层平滑降级或中文引导
    if (scopePool.every((s) => !s.online)) {
      return { matched: false, gapReason: 'ALL_OFFLINE', messageZh: '已绑定的桌面电脑当前均离线' };
    }
    if (scopePool.filter((s) => s.online).every((s) => s.paused)) {
      return { matched: false, gapReason: 'ALL_PAUSED', messageZh: '在线电脑已开启暂停接单' };
    }
    if (platformPool.length === 0) {
      return { matched: false, gapReason: 'NO_PLATFORM_SLOT', messageZh: '尚未配置对应平台的账号槽位' };
    }
    if (platformPool.some((s) => s.online && !s.paused && s.health !== 'READY')) {
      return { matched: false, gapReason: 'LOGIN_EXPIRED', messageZh: '对应平台账号登录已过期，请先在桌面端重新登录' };
    }
    return { matched: false, gapReason: 'ALL_BUSY_OR_COOLDOWN', messageZh: '当前账号槽位正忙或处于安全冷却中，请稍后再试' };
  }

  return { listEnrichedSlots, selectSlot };
}
```

---

## 2. `open_desktop` 工具扩展与频控降级

- **拟修改文件**：
  - `apps/agent-worker/src/infra/web-search/index.ts`
  - `apps/agent-worker/src/system-packs/open-desktop.pack.ts`
  - `apps/agent-worker/src/adapters/desktop-pack-dispatcher.adapter.ts`
- **需要 Review 的问题**：
  1. `resolveWebSearchProvider` 是否彻底杜绝开发/生产态 mock？
  2. `desktop_geo_probe` 频控预检是否在选槽与派发之前最前置执行，且离线/失败时准确回补？
  3. `desktop_content_search` 降级走真实 `open_web` 时是否遵循既有博查计费规则（`tool.web_search.bocha`）且逾额预检最前置？

```ts
// [设计示意] apps/agent-worker/src/infra/web-search/index.ts
export interface ResolveWebSearchProviderInput {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly provider?: 'bocha' | 'disabled';
  readonly bochaApiKey?: string;
  readonly bochaApiBaseUrl?: string;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

/** 启动期装配：彻底移除开发缺省 mock 假数据兜底，未配置真实搜索源一律返回 null */
export function resolveWebSearchProvider(input: ResolveWebSearchProviderInput): WebSearchProviderPort | null {
  const mode = input.provider ?? 'disabled';
  if (mode === 'disabled') return null;
  if (!input.bochaApiKey?.trim()) {
    throw new Error('WEB_SEARCH_PROVIDER=bocha 时必须配置 BOCHA_API_KEY');
  }
  return createBochaWebSearchAdapter({
    apiKey: input.bochaApiKey.trim(),
    baseUrl: input.bochaApiBaseUrl,
    timeoutMs: input.timeoutMs,
    logger: input.logger,
  });
}
```

```ts
// [设计示意] apps/agent-worker/src/system-packs/open-desktop.pack.ts 权限边界与同步返卡（ToolA2uiResultMarker）
// 1. 包级 requiredPermissions 降为 ['workspace.chat']，各工具独立声明 requiredPermission：
//    - desktop_content_search / desktop_present_inspect_card -> 'workspace.chat'
//    - desktop_content_inspect / desktop_geo_probe / desktop_web_probe / desktop_zhihu_article -> 'desktop.operate'
// 2. desktop_content_search 权限感知降级：
const canOperateDesktop = ROLE_PERMISSIONS[ctx.role]?.includes('desktop.operate') ?? false;
const selected = canOperateDesktop
  ? await deps.slotSelector.selectSlot(ctx, { purpose: 'content_search', preferredPlatform, explicitSlotId })
  : null;
if (!selected?.matched) {
  // 降级走真实 open_web（先过 billingPrecheck）或返回诚实兜底卡，经 ToolA2uiResultMarker 受信任通道发卡
  return {
    __a2uiSurfaces: [buildPublicContentIntelCardMessage({ ..., showBindDesktopCta: canOperateDesktop })],
    data: { mode: hasWebSearch ? 'DEGRADED_OPEN_WEB' : 'UNAVAILABLE', count: items.length },
  } satisfies ToolA2uiResultMarker;
}
```

```ts
// [设计示意] 即兴 AI 搜店实测套餐频控（BR-03，Redis 原子预占与失败回补；按 Asia/Shanghai 自然日切分）
const GEO_PROBE_QUOTA_BY_PLAN = {
  TRIAL: { mode: 'TRIAL_TOTAL', limit: 3 },
  LITE: { mode: 'DAILY', limit: 10 },
  PRO: { mode: 'DAILY', limit: 30 },
  ENTERPRISE: { mode: 'DAILY', limit: 100 },
} as const;

function formatShanghaiYmd(now: Date): string {
  // 北京时间自然日 YYYY-MM-DD（避免 UTC 00:00 导致北京时间 08:00 重置）
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export async function reserveRealtimeGeoProbeQuota(
  redis: RedisHandle['client'],
  tenantId: TenantId,
  rawPlanCode?: PlanCode,
  now: Date = new Date(),
): Promise<{ readonly allowed: true; readonly key: string } | { readonly allowed: false; readonly limit: number; readonly isTrial: boolean }> {
  const planCode = rawPlanCode ?? 'TRIAL';
  const rule = GEO_PROBE_QUOTA_BY_PLAN[planCode];
  const ymd = formatShanghaiYmd(now);
  const key =
    rule.mode === 'TRIAL_TOTAL'
      ? RedisKeys.desktopGeoProbeTrialQuota(tenantId)
      : RedisKeys.desktopGeoProbeDailyQuota(tenantId, ymd);
  const ttlSec = rule.mode === 'TRIAL_TOTAL' ? 90 * 86400 : 48 * 3600;

  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, ttlSec);
  if (used > rule.limit) {
    await redis.decr(key);
    return { allowed: false, limit: rule.limit, isTrial: rule.mode === 'TRIAL_TOTAL' };
  }
  return { allowed: true, key };
}

// desktop_geo_probe 执行流程要点：
// 1. 最前置调用 reserveRealtimeGeoProbeQuota(redis, ctx.tenantId, ctx.entitlements?.planCode)
//    -> 超限直接通过 ToolA2uiResultMarker 返回 QUOTA_EXCEEDED 态 geo_realtime_probe_card（不调桌面端、不扣积分）；
// 2. 调用 slotSelector.selectSlot(ctx, { purpose: 'geo_probe' })；
//    - 未命中：调用 redis.decr(quota.key) 回补，经 ToolA2uiResultMarker 返回离线引导态 geo_realtime_probe_card (COPY-06)；
// 3. 命中：下发 geo.probe.batch (ASYNC_HANDS)，若 sendDispatch 失败则回补 quota.key。
```

---

## 3. 多引擎聚合 GEO 探针与抗脆采集骨架

- **拟新增/修改文件**：
  - `apps/desktop-agent/src/drivers/types.ts` & `src/main/slot-manager.ts`
  - `apps/desktop-agent/src/drivers/intel-capture-kit.ts`（新增）
  - `apps/desktop-agent/src/drivers/geo-probe-batch.driver.ts`（新增）
  - `apps/desktop-agent/src/drivers/content-search.driver.ts` / `content-inspect.driver.ts`（新增）
  - `apps/desktop-agent/src/drivers/viral-benchmark-sweep.driver.ts` / `viral-metrics-collect.driver.ts`（重构）
- **需要 Review 的问题**：
  1. `onResponse` 监听是否在 `try / finally` 中 100% 解绑，且限制单响应体积（≤ 2MB）与最大缓冲条数（≤ 30）防 OOM？
  2. 登录/滑块（`NEED_HUMAN`）与强风控（`RISK_CIRCUIT_OPEN`）是否严格区分，强风控不死循环重试？

```ts
// [设计示意] apps/desktop-agent/src/drivers/types.ts 扩展片段
export interface DesktopNetworkResponseLike {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  json(): Promise<unknown>;
}

export interface DesktopBrowserPageLike {
  // ...保留既有全部方法...
  onResponse?(handler: (res: DesktopNetworkResponseLike) => void | Promise<void>): () => void;
  waitForTimeout?(ms: number): Promise<void>;
  scrollBy?(deltaY: number): Promise<void>;
}
```

```ts
// [设计示意] apps/desktop-agent/src/drivers/intel-capture-kit.ts 核心片段
export interface CapturedJsonPacket {
  readonly url: string;
  readonly data: unknown;
}

const MAX_CAPTURED_PACKETS = 30;
const LOGIN_OR_CAPTCHA_RE = /请先登录|扫码登录|安全验证|拖动滑块|人机验证|captcha/i;
const STRONG_RISK_RE = /访问过于频繁|操作太频繁|账号存在异常|请求受限|已触发保护/i;

export function createJsonCaptureBuffer(
  page: DesktopBrowserPageLike,
  urlMatchers: readonly RegExp[],
): { readonly getPackets: () => readonly CapturedJsonPacket[]; readonly dispose: () => void } {
  const packets: CapturedJsonPacket[] = [];
  if (!page.onResponse) {
    return { getPackets: () => packets, dispose: () => {} };
  }
  const unsubscribe = page.onResponse(async (res) => {
    if (packets.length >= MAX_CAPTURED_PACKETS) return;
    if (res.status < 200 || res.status >= 300) return;
    if (!/json/i.test(res.contentType)) return;
    if (!urlMatchers.some((re) => re.test(res.url))) return;
    try {
      const data = await res.json();
      packets.push({ url: res.url, data });
    } catch {
      // 非法或被截断的 JSON 响应忽略
    }
  });
  return { getPackets: () => packets, dispose: unsubscribe };
}

export async function guardLoginOrRisk(
  ctx: DesktopDriverContext,
  page: DesktopBrowserPageLike,
  platformName: string,
): Promise<'OK' | 'RISK_CIRCUIT_OPEN'> {
  const html = page.content ? await page.content() : '';
  if (STRONG_RISK_RE.test(html)) {
    return 'RISK_CIRCUIT_OPEN';
  }
  if (/login|signin|passport/i.test(page.url()) || LOGIN_OR_CAPTCHA_RE.test(html)) {
    const isLogin = /login|signin|passport|登录/i.test(page.url() + html.slice(0, 2000));
    const reason = isLogin ? 'LOGIN_EXPIRED' : 'CAPTCHA_REQUIRED';
    const hint = `${platformName}需要您在本地电脑完成${isLogin ? '账号登录' : '安全验证'}，处理后将自动继续采集。`;
    const decision = await ctx.requestHumanTakeover(reason, hint);
    if (decision !== 'RESUMED') {
      throw new Error(`DESKTOP_TAKEOVER_${decision}`);
    }
  }
  return 'OK';
}
```

```ts
// [设计示意] apps/desktop-agent/src/drivers/geo-probe-batch.driver.ts
export interface GeoProbeBatchArgs {
  readonly keyword: string;
  readonly engines: ReadonlyArray<'DOUBAO' | 'DEEPSEEK' | 'YUANBAO'>;
}

const SINGLE_ENGINE_TIMEOUT_MS = 45_000;

/** 包装单引擎执行：支持 45s 独立超时，遇 NEED_HUMAN 人工接管期间暂停计时 */
async function executeWithPausableTimeout<T>(
  ctx: DesktopDriverContext,
  timeoutMs: number,
  run: (wrappedCtx: DesktopDriverContext) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(ctx.signal.reason);
  ctx.signal.addEventListener('abort', onParentAbort, { once: true });

  let remainingMs = timeoutMs;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(
    () => controller.abort(new Error('ENGINE_SUB_TIMEOUT')),
    remainingMs,
  );
  const pauseTimer = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    remainingMs = Math.max(1_000, remainingMs - (Date.now() - startedAt));
  };
  const resumeTimer = () => {
    if (controller.signal.aborted || timer) return;
    startedAt = Date.now();
    timer = setTimeout(() => controller.abort(new Error('ENGINE_SUB_TIMEOUT')), remainingMs);
  };

  const wrappedCtx: DesktopDriverContext = {
    ...ctx,
    signal: controller.signal,
    async requestHumanTakeover(reason, hint) {
      pauseTimer();
      try {
        return await ctx.requestHumanTakeover(reason, hint);
      } finally {
        resumeTimer();
      }
    },
  };

  try {
    return await run(wrappedCtx);
  } finally {
    if (timer) clearTimeout(timer);
    ctx.signal.removeEventListener('abort', onParentAbort);
  }
}

export const geoProbeBatchDriver: DesktopActionDriver<GeoProbeBatchArgs, {
  readonly keyword: string;
  readonly items: ReadonlyArray<GeoProbeDriverOutput & { readonly evidenceFileId?: string; readonly errorZh?: string }>;
}> = {
  actionCode: 'geo.probe.batch',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    const engines = args.engines.slice(0, 3);
    const items: Array<GeoProbeDriverOutput & { readonly evidenceFileId?: string; readonly errorZh?: string }> = [];
    const allEvidenceIds: string[] = [];

    for (let i = 0; i < engines.length; i += 1) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const engine = engines[i]!;
      const driver =
        engine === 'DOUBAO' ? geoProbeDoubaoDriver : engine === 'DEEPSEEK' ? geoProbeDeepSeekDriver : geoProbeYuanbaoDriver;
      await ctx.reportProgress('RUNNING', `正在实测 ${engine}（${i + 1}/${engines.length}）`);
      try {
        // 切换引擎前重置页面状态，避免上一引擎弹窗/路由残留
        if (i > 0 && ctx.page) {
          await ctx.page.goto('about:blank', { timeout: 5_000 }).catch(() => {});
        }
        const res = await executeWithPausableTimeout(ctx, SINGLE_ENGINE_TIMEOUT_MS, (subCtx) =>
          driver.execute(subCtx, { keyword: args.keyword }),
        );
        const fileId = res.evidenceFileIds[0];
        if (fileId) allEvidenceIds.push(fileId);
        items.push({ ...res.data, ...(fileId ? { evidenceFileId: fileId } : {}) });
      } catch (err) {
        // 单引擎失败不阻断其余引擎，保留诚实中文原因
        items.push({
          engine,
          keyword: args.keyword,
          answerSummary: '',
          citedDomains: [],
          citedUrls: [],
          errorZh: err instanceof Error && /TAKEOVER_/.test(err.message) ? '人工验证未完成，已跳过该引擎' : '该引擎响应超时或页面异常，请稍后重试',
        });
      }
    }
    return {
      summary: `已完成 ${engines.length} 个 AI 引擎实测：${args.keyword}`,
      data: { keyword: args.keyword, items },
      evidenceFileIds: allEvidenceIds,
    };
  },
};
```

---

## 4. 931 追爆终态分流结算

- **拟修改文件**：
  - `apps/api/src/modules/desktop/desktop-wss-handlers.ts`（`markExecutionTerminalResult` 落盘 `resultJson: { ok, output, ...(parsedOut ? { data: parsedOut } : {}) }`，入队透传 `actionCode`、`storeId`、`platform`、`monitorId`、`windowType`）
  - `packages/core-domains/src/agent-ops/desktop-hands-store.adapter.ts`（`findExecutionByLedgerId` 补返 `argsJson`）
  - `apps/job-worker/src/worker-app.ts`（`VIRAL_DESKTOP_EXEC_SETTLED`）
  - `packages/core-domains/src/viral/services/viral-roi.service.ts`
- **需要 Review 的问题**：
  1. `extractDesktopResultData` 是否同时兼容 `{ ok, output, data }` 与旧版 `{ ok, output }` 信封？
  2. `evaluateBenchmarkHighPotential` 是否复用真实 7 天同账号 `peers` + `sensitivity`，且 `claimRadarBroadcast` 在循环外单次批量调用？
  3. `viral.metrics_collect` 返回 `UNAVAILABLE` 时是否彻底清空后续衰减窗口，缺失字段是否保留 `null`？

```ts
// [设计示意] apps/job-worker/src/worker-app.ts -> VIRAL_DESKTOP_EXEC_SETTLED 处理器分流
/** 统一解包 desktop_executions.resultJson（兼容新版 resultJson.data 与旧版 output JSON 信封） */
function extractDesktopResultData<T>(resultJson: Record<string, unknown> | null | undefined): T | null {
  if (!resultJson) return null;
  if (resultJson.data && typeof resultJson.data === 'object') {
    return resultJson.data as T;
  }
  if (typeof resultJson.output === 'string' && resultJson.output.trim().startsWith('{')) {
    try {
      const env = JSON.parse(resultJson.output) as { data?: unknown };
      if (env && typeof env.data === 'object' && env.data !== null) return env.data as T;
      return env as unknown as T;
    } catch {
      return null;
    }
  }
  return null;
}

async function handleViralDesktopExecSettled(payload: {
  readonly tenantId: TenantId;
  readonly desktopExecutionId: string;
  readonly actionCode?: string;
  readonly storeId?: StoreId;
  readonly platform?: ViralPlatform;
  readonly publishItemId?: string;
  readonly monitorId?: string;
  readonly windowType?: ViralMetricsWindow;
  readonly outcome: 'PUBLISHED' | 'PRE_SUBMIT_ABORTED' | 'PLATFORM_REJECTED' | 'TIMEOUT_OR_DISCONNECTED';
  // ...既有发布字段
}) {
  if (payload.actionCode === 'viral.benchmark_sweep') {
    const exec = await desktopHandsStore.findExecutionByLedgerId(payload.tenantId, payload.desktopExecutionId);
    const data = extractDesktopResultData<ViralBenchmarkSweepOutput>(exec?.resultJson);
    if (!exec || !data || data.degraded || !Array.isArray(data.items)) return { skipped: true };

    const storeId = (payload.storeId ?? exec.storeId) as StoreId;
    const platform = (payload.platform ?? String(exec.argsJson?.['platform'] ?? 'douyin')) as ViralPlatform;
    const highPotentialIds: ViralRadarItemId[] = [];
    let newlyHighPotentialCount = 0;

    await withTenantTransaction(db, payload.tenantId, async (tx) => {
      // 读取监控灵敏度与近 7 天同监控/同账号历史样本，与本批采集样本合并作为 peers
      const monitor = payload.monitorId
        ? await viralRepository.findMonitorById(tx, payload.tenantId, payload.monitorId as ViralMonitorId)
        : null;
      const sensitivity: ViralSensitivity = (monitor?.sensitivity as ViralSensitivity | undefined) ?? 'STANDARD';
      const batchSamples: EngagementSample[] = data.items.map((item) => ({
        workId: item.workId,
        authorId: item.authorId ?? null,
        publishedAtMs: item.publishedAtIso ? Date.parse(item.publishedAtIso) : Date.now(),
        likes: item.likes ?? null,
        collects: item.collects ?? null,
        comments: item.comments ?? null,
      }));
      const historySamples = await viralRepository.listRecentBenchmarkSamples(tx, payload.tenantId, storeId, platform);
      const allPeers = [...historySamples, ...batchSamples];

      for (let i = 0; i < data.items.length; i += 1) {
        const item = data.items[i]!;
        const sample = batchSamples[i]!;
        const dedupKey = `${platform}:${item.workId}`;
        const scored = evaluateBenchmarkHighPotential(sample, allPeers, sensitivity);
        const saved = await viralRepository.upsertRadarItem(tx, payload.tenantId, {
          id: IdFactory.viralRadarItem(),
          tenantId: payload.tenantId,
          storeId,
          platform,
          sourceType: 'RADAR_BENCHMARK',
          sourceExternalId: item.workId,
          canonicalDedupKey: dedupKey,
          sourceUrl: item.url,
          title: item.title.slice(0, 120),
          metricsJson: { likes: item.likes, collects: item.collects, comments: item.comments },
          isHighPotential: scored.isHighPotential,
          highPotentialReason: scored.reason,
          status: 'NEW',
        });
        if (scored.isHighPotential) {
          highPotentialIds.push(saved.id as ViralRadarItemId);
        }
      }
      // 单次批量原子抢占首次高潜播报权（符合真实 claimRadarBroadcast(tx, tenantId, ids[]) 签名，零 N+1）
      newlyHighPotentialCount = await viralRepository.claimRadarBroadcast(tx, payload.tenantId, highPotentialIds);
    });
    return { ok: true, actionCode: 'viral.benchmark_sweep', inserted: data.items.length, newlyHighPotentialCount };
  }

  if (payload.actionCode === 'viral.metrics_collect' && payload.publishItemId) {
    const exec = await desktopHandsStore.findExecutionByLedgerId(payload.tenantId, payload.desktopExecutionId);
    const data = extractDesktopResultData<ViralMetricsCollectOutput>(exec?.resultJson);
    if (!data) return { skipped: true };

    await viralRoiService.ingestMetricsSnapshot(payload.tenantId, {
      publishItemId: payload.publishItemId as ViralPublishItemId,
      windowType: payload.windowType ?? 'MANUAL',
      revision: 1,
      collectedAt: new Date(),
      status: data.visibility === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'COLLECTED',
      impressions: data.impressions ?? null,
      plays: data.plays ?? null,
      likes: data.likes ?? null,
      collects: data.collects ?? null,
      comments: data.comments ?? null,
      shares: data.shares ?? null,
    });
    return { ok: true, actionCode: 'viral.metrics_collect', visibility: data.visibility };
  }

  // 既有发布动作码（douyin.video / wechat_channels.video）走原有结算逻辑
  return settleViralPublishExecution(payload);
}
```

---

## 5. A2UI 三张业务卡与执行卡折叠契约（`packages/shared` & `packages/ui`）

- **拟修改文件**：
  - `packages/shared/src/a2ui-catalog.ts`
  - `packages/shared/src/agent-durable.ts`（`DesktopExecutionCardPatch` 补 `collapsedWhenCompleted?: boolean`、`safetyHint?: string`）
  - `packages/ui/src/ai/a2ui-renderer.tsx`（`A2UIBusinessCardRenderContext` 补 `canGenerate?: boolean` 透传）
- **需要 Review 的问题**：
  1. 所有外链字段是否均过 `isSafeExternalHttpUrl` 校验，前端统一用 `<a href={safeUrl} target="_blank" rel="noopener noreferrer">`（严禁 `window.open`）？
  2. 三张卡的全部交互是否 100% 收口在 `LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` 内，无新增动作类与 `DIRECT_API`？
  3. 写动作按钮是否受 `canGenerate && !readonlyMode` 控制，缺失互动指标是否允许 `null` 确保前端展示 `—` 而非 `0`？

```ts
// [设计示意] packages/shared/src/a2ui-catalog.ts 新增 3 张 lingshu.business 卡片 Schema
const SafeHttpUrlSchema = z.string().refine(isSafeExternalHttpUrl, '仅允许安全的 http/https 链接');

/** 1. 公域爆款情报卡（UI-01） */
export const PublicContentIntelItemSchema = z.object({
  workId: z.string().min(1).max(128),
  title: z.string().min(1).max(200),
  url: SafeHttpUrlSchema,
  authorName: z.string().min(1).max(80),
  authorProfileUrl: SafeHttpUrlSchema.optional(),
  publishedAtLabel: z.string().max(40).optional(),
  likes: z.number().int().nonnegative().nullable(),
  collects: z.number().int().nonnegative().nullable(),
  comments: z.number().int().nonnegative().nullable(),
  plays: z.number().int().nonnegative().nullable().optional(),
  tagLabel: z.string().max(24).optional(),
}).strict();

export const PublicContentIntelCardPropsSchema = z.object({
  mode: z.enum(['DESKTOP_VERIFIED', 'DEGRADED_OPEN_WEB', 'UNAVAILABLE']),
  keyword: z.string().min(1).max(120),
  platform: z.enum(['douyin', 'xiaohongshu', 'zhihu']).optional(),
  platformLabel: z.string().max(32).optional(),
  accountLabel: z.string().max(80).optional(),
  items: z.array(PublicContentIntelItemSchema).max(12),
  otherOnlinePlatforms: z.array(z.enum(['douyin', 'xiaohongshu', 'zhihu'])).max(3).optional(),
  degradedNotice: z.string().max(300).optional(),
  showBindDesktopCta: z.boolean().optional(),
}).strict();

/** 2. 单条爆款深挖卡（UI-02） */
export const ContentInspectCardPropsSchema = z.object({
  status: z.enum(['READY', 'UNAVAILABLE']),
  platform: z.enum(['douyin', 'xiaohongshu', 'zhihu']),
  platformLabel: z.string().max(32),
  title: z.string().min(1).max(200),
  url: SafeHttpUrlSchema,
  authorName: z.string().min(1).max(80),
  authorProfileUrl: SafeHttpUrlSchema.optional(),
  publishedAtLabel: z.string().max(40).optional(),
  metrics: z.object({
    plays: z.number().int().nonnegative().nullable(),
    likes: z.number().int().nonnegative().nullable(),
    collects: z.number().int().nonnegative().nullable(),
    comments: z.number().int().nonnegative().nullable(),
  }).strict(),
  hookSummary: z.string().max(400).optional(),
  structureSummary: z.string().max(800).optional(),
  commentPainPoints: z.array(z.string().max(80)).max(8).optional(),
  bodyText: z.string().max(4000).optional(),
  unavailableReason: z.string().max(200).optional(),
}).strict();

/** 3. AI 搜店实测卡（UI-03） */
export const GeoRealtimeEngineResultSchema = z.object({
  engine: z.enum(['DOUBAO', 'DEEPSEEK', 'YUANBAO']),
  engineLabel: z.string().max(32),
  status: z.enum(['MENTIONED', 'NOT_MENTIONED', 'FAILED']),
  rankPosition: z.number().int().positive().nullable().optional(),
  answerSummary: z.string().max(2000),
  competitorNames: z.array(z.string().max(80)).max(12),
  citedDomains: z.array(z.string().max(120)).max(12),
  evidenceFileId: FileIdSchema.optional(),
  errorMessage: z.string().max(200).optional(),
}).strict();

export const GeoRealtimeProbeCardPropsSchema = z.object({
  mode: z.enum(['VERIFIED', 'DESKTOP_OFFLINE', 'QUOTA_EXCEEDED']),
  keyword: z.string().min(1).max(120),
  results: z.array(GeoRealtimeEngineResultSchema).max(3),
  noticeMessage: z.string().max(300).optional(),
  showBindDesktopCta: z.boolean().optional(),
  showCloudQuickCheckCta: z.boolean().optional(),
}).strict();
```
