import { getDesktopAssetSyncPlanEntitlements, resolveTenantQuota } from '@lingshu/billing';
import {
  diagnoseAssetGrowthOpportunities,
  type StoreGrowthGapContext,
  type SyncedAssetSignal,
} from '@lingshu/core-domains/assets';
import {
  assetDetail,
  desktopAssetSyncRepo,
  proactiveBroadcastRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  PROACTIVE_ROUTINE_LIMITS,
  RedisKeys,
  type AssetId,
  type BrandAnchorSlot,
  type DesktopAssetSyncBatchId,
  type JobQueuePort,
  type Logger,
  type ProactiveBriefProps,
  type ProactiveBroadcastItemId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';

export interface DesktopAssetSyncOpportunityPayload {
  readonly tenantId: TenantId;
  readonly storeKey: string;
  readonly storeId: StoreId | null;
  readonly generation: number;
  readonly isMorningFlush?: boolean;
}

export interface DesktopAssetOpportunityDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly logger: Logger;
  readonly queue?: JobQueuePort;
  readonly now?: () => Date;
  readonly pollIntervalMs?: number;
  readonly maxWaitMs?: number;
  readonly resolveGapContext?: (tenantId: TenantId, storeId: StoreId | null) => Promise<StoreGrowthGapContext>;
}

const DAILY_BRIEF_LIMIT = 2;
const DAILY_TTL_SEC = 36 * 3600;
const DEFAULT_POLL_MS = 15_000;
const DEFAULT_MAX_WAIT_MS = 5 * 60_000;
const DEFAULT_ANCHOR_SLOTS: readonly BrandAnchorSlot[] = ['STORE_ENV', 'HERO_PRODUCT', 'CREDENTIAL_PROOF'];

function getShanghaiClock(now: Date): {
  readonly yyyymmdd: string;
  readonly target0830Yyyymmdd: string;
  readonly minuteOfDay: number;
  readonly hm: string;
  readonly msUntilNext0830: number;
} {
  const cst = new Date(now.getTime() + 8 * 3600_000);
  const y = cst.getUTCFullYear();
  const m = String(cst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cst.getUTCDate()).padStart(2, '0');
  const hh = cst.getUTCHours();
  const mm = cst.getUTCMinutes();
  const minuteOfDay = hh * 60 + mm;
  const target0830 = new Date(Date.UTC(y, cst.getUTCMonth(), cst.getUTCDate(), 0, 30, 0) + (minuteOfDay >= 510 ? 86_400_000 : 0));
  const targetCst = new Date(target0830.getTime() + 8 * 3600_000);
  const ty = targetCst.getUTCFullYear();
  const tm = String(targetCst.getUTCMonth() + 1).padStart(2, '0');
  const td = String(targetCst.getUTCDate()).padStart(2, '0');
  return {
    yyyymmdd: `${y}${m}${d}`,
    target0830Yyyymmdd: `${ty}${tm}${td}`,
    minuteOfDay,
    hm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    msUntilNext0830: Math.max(60_000, target0830.getTime() - now.getTime()),
  };
}

function isQuietHours(minuteOfDay: number): boolean {
  return (
    minuteOfDay < PROACTIVE_ROUTINE_LIMITS.DEFAULT_REACH_START_MINUTE ||
    minuteOfDay >= PROACTIVE_ROUTINE_LIMITS.DEFAULT_REACH_END_MINUTE
  );
}

async function loadAssetSignalsWithWait(
  deps: DesktopAssetOpportunityDeps,
  tenantId: TenantId,
  assetIds: readonly AssetId[],
): Promise<SyncedAssetSignal[]> {
  const pollMs = deps.pollIntervalMs ?? DEFAULT_POLL_MS;
  const maxWaitMs = deps.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const deadline = Date.now() + maxWaitMs;

  while (true) {
    const rows = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      const out: Array<{ signal: SyncedAssetSignal; pending: boolean }> = [];
      for (const id of assetIds.slice(0, 50)) {
        const item = await assetDetail(tx, tenantId, undefined, id, true, '').catch(() => null);
        if (!item) continue;
        out.push({
          signal: {
            assetId: item.id,
            mediaType: item.mediaType,
            shotRole: item.shotRole,
            light: item.light,
            semanticTags: item.semanticTags,
            tags: item.tags,
          },
          pending: item.analysis === 'QUEUED' || item.analysis === 'PROCESSING',
        });
      }
      return out;
    });
    if (rows.every((r) => !r.pending) || Date.now() >= deadline || pollMs <= 0) {
      return rows.map((r) => r.signal);
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(10, deadline - Date.now()))));
  }
}

/** 922 3 分钟静默聚合、商业机会确定性诊断与 946 管家播报处理器 */
export function createDesktopAssetOpportunityHandler(deps: DesktopAssetOpportunityDeps) {
  return async (payload: DesktopAssetSyncOpportunityPayload): Promise<{ readonly outcome: string }> => {
    const now = (deps.now ?? (() => new Date()))();
    const clock = getShanghaiClock(now);
    const aggKey = RedisKeys.desktopAssetSyncAgg(payload.tenantId, payload.storeKey);
    const rawAgg = await deps.redis.get(aggKey);
    if (!rawAgg) return { outcome: 'AGG_EMPTY' };

    const agg = JSON.parse(rawAgg) as { generation: number; batchIds: string[]; assetIds: string[] };
    if (!payload.isMorningFlush && agg.generation !== payload.generation) {
      return { outcome: 'SUPERSEDED_BY_NEWER_BATCH' };
    }

    // 夜间静默窗口：延长聚合键 TTL 至次晨 08:30 后 1 小时，并使用目标次晨日期合并键防一整晚多发（P0-2）
    if (isQuietHours(clock.minuteOfDay) && !payload.isMorningFlush && deps.queue) {
      await deps.redis.expire(aggKey, Math.ceil(clock.msUntilNext0830 / 1000) + 3600);
      const morningKey = `desktop_sync_morning:${payload.tenantId}:${payload.storeKey}:${clock.target0830Yyyymmdd}`;
      await deps.queue.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.DESKTOP_ASSET_SYNC_OPPORTUNITY,
        {
          traceId: IdFactory.trace(),
          tenantId: payload.tenantId,
          idempotencyKey: morningKey,
          deliveryId: morningKey,
          triggerSource: 'event',
          payload: { ...payload, isMorningFlush: true },
        },
        { delayMs: clock.msUntilNext0830 },
      );
      return { outcome: 'DEFERRED_TO_MORNING' };
    }

    // 原子校验 generation 并消费删除，防止 GET 与 DEL 之间并发写入的新批次被静默清除（D-09）
    const CONSUME_AGG_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return nil end
local obj = cjson.decode(raw)
if ARGV[2] ~= '1' and tonumber(obj.generation or 0) ~= tonumber(ARGV[1]) then
  return 'SUPERSEDED'
end
redis.call('DEL', KEYS[1])
return raw
`;
    const consumedRaw =
      typeof (deps.redis as { eval?: (...args: unknown[]) => Promise<unknown> }).eval === 'function'
        ? await (deps.redis as { eval: (...args: unknown[]) => Promise<unknown> }).eval(
            CONSUME_AGG_LUA,
            1,
            aggKey,
            String(payload.generation),
            payload.isMorningFlush ? '1' : '0',
          )
        : (await deps.redis.del(aggKey), rawAgg);
    if (!consumedRaw) return { outcome: 'AGG_EMPTY' };
    if (consumedRaw === 'SUPERSEDED') return { outcome: 'SUPERSEDED_BY_NEWER_BATCH' };
    const finalAgg = JSON.parse(String(consumedRaw)) as { generation: number; batchIds: string[]; assetIds: string[] };
    const batchIds = finalAgg.batchIds as DesktopAssetSyncBatchId[];
    const assetIds = finalAgg.assetIds as AssetId[];
    if (assetIds.length === 0) {
      await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
        desktopAssetSyncRepo.markBatchesBroadcastStatus(tx, payload.tenantId, batchIds, 'SKIPPED_EMPTY', null, now),
      );
      return { outcome: 'SKIPPED_EMPTY' };
    }

    const { broadcastMode, planCode, recipients } = await withTenantTransaction(deps.db, payload.tenantId, async (tx) => {
      const tenant = await tenantRepository.findById(tx, payload.tenantId);
      const quota = resolveTenantQuota(tenant?.entitlementsSnapshot ?? {});
      const ent = getDesktopAssetSyncPlanEntitlements(quota.planCode);
      const allUsers = await userRepository.listByTenant(tx, payload.tenantId);
      const rec = new Set<UserId>();
      for (const u of allUsers) {
        if (u.status !== 'ACTIVE') continue;
        if (u.role === 'tenant_owner') rec.add(u.id as UserId);
        if (payload.storeId && u.role === 'store_manager' && u.storeId === payload.storeId) {
          rec.add(u.id as UserId);
        }
      }
      return { broadcastMode: ent.broadcastMode, planCode: quota.planCode, recipients: [...rec] };
    });

    if (broadcastMode === 'NONE' || recipients.length === 0) {
      await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
        desktopAssetSyncRepo.markBatchesBroadcastStatus(tx, payload.tenantId, batchIds, 'SKIPPED_PLAN', null, now),
      );
      return { outcome: 'SKIPPED_PLAN' };
    }

    const dailyKey = RedisKeys.desktopAssetSyncBriefDaily(payload.tenantId, payload.storeKey, clock.yyyymmdd);
    const dailyCount = await deps.redis.incr(dailyKey);
    if (dailyCount === 1) await deps.redis.expire(dailyKey, DAILY_TTL_SEC);
    if (dailyCount > DAILY_BRIEF_LIMIT) {
      await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
        desktopAssetSyncRepo.markBatchesBroadcastStatus(tx, payload.tenantId, batchIds, 'SKIPPED_RATE_LIMIT', null, now),
      );
      return { outcome: 'SKIPPED_RATE_LIMIT' };
    }

    const signals = await loadAssetSignalsWithWait(deps, payload.tenantId, assetIds);
    const blockedCount = signals.filter((s) => s.light === 'BLOCKED').length;
    const passCount = signals.filter((s) => s.light === 'PASS').length;
    const gap: StoreGrowthGapContext = deps.resolveGapContext
      ? await deps.resolveGapContext(payload.tenantId, payload.storeId)
      : {
          missingAnchorSlots: DEFAULT_ANCHOR_SLOTS,
          geoEnabled: planCode !== 'TRIAL',
          viralEnabled: true,
          wecomBound: false,
        };

    const opportunities =
      broadcastMode === 'OPPORTUNITY' ? diagnoseAssetGrowthOpportunities(signals, gap) : [];
    const top1 = opportunities[0];
    const bullets: string[] = [];
    for (const opp of opportunities.slice(1)) {
      bullets.push(`${opp.titleZh}：${opp.reasonZh}`);
    }
    if (blockedCount > 0) {
      bullets.push(`合规避坑提示：本批有 ${blockedCount} 份素材未通过广告法合规体检，已自动排除在扩客推荐外。`);
    }

    const title = top1
      ? `新同步 ${signals.length} 份实拍：${top1.titleZh}`
      : `电脑新同步 ${signals.length} 份门店实拍已入素材库`;
    const summaryText = top1
      ? `${top1.reasonZh}（共入库 ${signals.length} 份，合规可用 ${passCount} 份）。`
      : `本次共入库 ${signals.length} 份门店实拍，可直接前往创意素材库查看或唤起总管家创作。`;

    const cardPayload: ProactiveBriefProps = {
      broadcastKind: 'BRIEF',
      routineId: null,
      title,
      timestampLabel: clock.hm,
      metaHint: '桌面素材箱同步',
      tone: blockedCount > 0 ? 'warning' : 'brand',
      summaryText,
      ...(bullets.length > 0 ? { bullets } : {}),
      primaryNavPath: '/assets?source=DESKTOP_SYNC',
      primaryNavLabel: '查看同步素材',
      allowDraftChat: Boolean(top1),
      ...(top1 ? { draftChatLabel: top1.ctaLabel, draftPrompt: top1.draftPrompt } : {}),
    };

    const inserted = await withTenantTransaction(deps.db, payload.tenantId, async (tx) => {
      const rows = await proactiveBroadcastRepository.insertMany(
        tx,
        payload.tenantId,
        recipients.map((userId) => ({
          userId,
          routineId: null,
          broadcastKind: 'BRIEF',
          title,
          cardPayload,
        })),
      );
      const firstId = (rows[0]?.id as ProactiveBroadcastItemId | undefined) ?? null;
      await desktopAssetSyncRepo.markBatchesBroadcastStatus(tx, payload.tenantId, batchIds, 'EMITTED', firstId, now);
      return rows;
    });

    deps.logger.info(
      { tenantId: payload.tenantId, storeKey: payload.storeKey, recipients: inserted.length, opportunities: opportunities.length },
      '922 桌面素材同步聚合播报已投递',
    );
    return { outcome: 'EMITTED' };
  };
}
