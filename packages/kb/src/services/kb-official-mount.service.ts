import {
  IdFactory,
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  type KbId,
  type KbMountId,
  type Logger,
  type TenantId,
  type TenantIndustry,
  type UserId,
} from '@lingshu/shared';
import {
  kbRepository,
  tenantAgentBindingRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type KnowledgeBaseRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';

export interface AutoMountOfficialKbsResult {
  readonly mountedKbIds: readonly KbId[];
  readonly skippedByManualUnmount: number;
}

export interface SyncIndustryOfficialKbsResult {
  readonly unmountedKbIds: readonly KbId[];
  readonly mountedKbIds: readonly KbId[];
}

export interface BackfillOfficialKbMountsResult {
  readonly scannedTenants: number;
  readonly totalMounted: number;
  readonly totalSkippedByManualUnmount: number;
}

/**
 * 官方知识库自动挂载、行业切换平滑同步与存量离线批量补齐服务（BR-02 / BR-03 / FR-03 / FR-09）：
 * - 单条查询最新挂载态 + 单条 INSERT ... ON CONFLICT DO NOTHING 批量挂载，杜绝 N+1 与并发 23505；
 * - 区分老板手动卸载（USER_MANUAL 触发防回挂）与系统切行业卸载（SYSTEM_INDUSTRY_SWITCH 切回可恢复）；
 * - 行业切换收口于单次 TenantTx 内原子执行，消除旧库已卸新库未挂的半完成态。
 */
export function createOfficialKbMountService(deps: {
  readonly db: LingShuDb;
  readonly logger: Logger;
}) {
  async function loadPublishedOfficialKbs(): Promise<readonly KnowledgeBaseRow[]> {
    return withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
        scope: 'PLATFORM_SHARED',
        status: 'PUBLISHED',
      }),
    );
  }

  async function autoMountForTenantInTx(
    tx: TenantTx,
    tenantId: TenantId,
    industry: TenantIndustry,
    preloadedPlatformKbs: readonly KnowledgeBaseRow[],
  ): Promise<AutoMountOfficialKbsResult> {
    const targetKbs = preloadedPlatformKbs.filter((kb) => kb.industry === null || kb.industry === industry);
    if (targetKbs.length === 0) return { mountedKbIds: [], skippedByManualUnmount: 0 };

    const targetIds = targetKbs.map((k) => k.id as KbId);
    const latestByKb = await kbRepository.listLatestMountStatesByKbIds(tx, tenantId, targetIds);
    const toMount: Array<{
      readonly id: KbMountId;
      readonly kbId: KbId;
      readonly mountedBy: UserId;
      readonly mountSource: 'SYSTEM_AUTO';
    }> = [];
    let skippedByManualUnmount = 0;

    for (const kbId of targetIds) {
      const latest = latestByKb.get(kbId);
      if (latest && latest.deletedAt === null) continue;
      if (latest && latest.unmountReason === 'USER_MANUAL') {
        skippedByManualUnmount += 1;
        continue;
      }
      toMount.push({
        id: IdFactory.kbMount(),
        kbId,
        mountedBy: SYSTEM_KB_SEED_ACTOR_ID,
        mountSource: 'SYSTEM_AUTO',
      });
    }

    if (toMount.length === 0) return { mountedKbIds: [], skippedByManualUnmount };
    const mountedKbIds = await kbRepository.mountPlatformKbsBatch(tx, tenantId, toMount);
    return { mountedKbIds, skippedByManualUnmount };
  }

  async function autoMountForTenant(
    tenantId: TenantId,
    industry: TenantIndustry,
    opts?: { readonly preloadedPlatformKbs?: readonly KnowledgeBaseRow[] },
  ): Promise<AutoMountOfficialKbsResult> {
    const allPublished = opts?.preloadedPlatformKbs ?? (await loadPublishedOfficialKbs());
    if (allPublished.length === 0) return { mountedKbIds: [], skippedByManualUnmount: 0 };
    return withTenantTransaction(deps.db, tenantId, (tx) =>
      autoMountForTenantInTx(tx, tenantId, industry, allPublished),
    );
  }

  async function syncOnIndustryChangeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly oldIndustry: TenantIndustry;
      readonly newIndustry: TenantIndustry;
      readonly actorUserId: UserId;
    },
    preloadedPlatformKbs: readonly KnowledgeBaseRow[],
  ): Promise<SyncIndustryOfficialKbsResult> {
    if (input.oldIndustry === input.newIndustry) {
      return { unmountedKbIds: [], mountedKbIds: [] };
    }
    const oldIndustryKbIds = preloadedPlatformKbs
      .filter((kb) => kb.industry === input.oldIndustry)
      .map((kb) => kb.id as KbId);

    const unmountedKbIds: KbId[] = [];
    if (oldIndustryKbIds.length > 0) {
      const removed = await kbRepository.unmountSystemAutoKbs(
        tx,
        tenantId,
        oldIndustryKbIds,
        'SYSTEM_INDUSTRY_SWITCH',
      );
      for (const kbId of removed) {
        await tenantAgentBindingRepository.removeKbIdReferences(tx, tenantId, kbId, input.actorUserId);
        unmountedKbIds.push(kbId);
      }
    }

    const { mountedKbIds } = await autoMountForTenantInTx(
      tx,
      tenantId,
      input.newIndustry,
      preloadedPlatformKbs,
    );
    return { unmountedKbIds, mountedKbIds };
  }

  async function syncOnIndustryChange(
    tenantId: TenantId,
    input: {
      readonly oldIndustry: TenantIndustry;
      readonly newIndustry: TenantIndustry;
      readonly actorUserId: UserId;
    },
  ): Promise<SyncIndustryOfficialKbsResult> {
    if (input.oldIndustry === input.newIndustry) {
      return { unmountedKbIds: [], mountedKbIds: [] };
    }
    const allPublished = await loadPublishedOfficialKbs();
    return withTenantTransaction(deps.db, tenantId, (tx) =>
      syncOnIndustryChangeInTx(tx, tenantId, input, allPublished),
    );
  }

  /** 存量租户离线幂等批量补齐：单次加载全部已发布平台库，按 batchSize 分页逐租户短事务提交 */
  async function backfillAllTenantsOfficialKbMounts(opts?: {
    readonly batchSize?: number;
  }): Promise<BackfillOfficialKbMountsResult> {
    const batchSize = Math.max(1, Math.min(500, opts?.batchSize ?? 100));
    const allPublished = await loadPublishedOfficialKbs();
    if (allPublished.length === 0) {
      deps.logger.info({}, '当前无已发布平台官方知识库，跳过存量租户补齐');
      return { scannedTenants: 0, totalMounted: 0, totalSkippedByManualUnmount: 0 };
    }

    let offset = 0;
    let scannedTenants = 0;
    let totalMounted = 0;
    let totalSkippedByManualUnmount = 0;

    while (true) {
      const batch = await withPlatformAdminTransaction(deps.db, (tx) =>
        kbRepository.listTenantsForOfficialMountBackfillPlatform(tx, {
          platformTenantId: PLATFORM_TENANT_ID,
          limit: batchSize,
          offset,
        }),
      );
      if (batch.length === 0) break;

      for (const t of batch) {
        scannedTenants += 1;
        const res = await autoMountForTenant(t.id, t.industry, { preloadedPlatformKbs: allPublished });
        totalMounted += res.mountedKbIds.length;
        totalSkippedByManualUnmount += res.skippedByManualUnmount;
      }

      if (batch.length < batchSize) break;
      offset += batch.length;
    }

    deps.logger.info(
      { scannedTenants, totalMounted, totalSkippedByManualUnmount },
      '存量租户官方知识库批量补齐完成',
    );
    return { scannedTenants, totalMounted, totalSkippedByManualUnmount };
  }

  return {
    loadPublishedOfficialKbs,
    autoMountForTenantInTx,
    autoMountForTenant,
    syncOnIndustryChangeInTx,
    syncOnIndustryChange,
    backfillAllTenantsOfficialKbMounts,
  };
}

export type OfficialKbMountService = ReturnType<typeof createOfficialKbMountService>;
