import { and, count, desc, eq, gt, gte, inArray, isNull, lt, lte, or, sql, type AnyColumn } from 'drizzle-orm';
import type { ProactiveBriefProps, StoreId, TenantId, UserId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { hitlApprovals } from '../schema/agent.js';
import { desktopDevices, desktopSlots } from '../schema/desktop.js';
import { geoSyndicateContents } from '../schema/geo.js';
import { leads } from '../schema/lead.js';
import { legalContractLedgers, legalDisputeCases, legalLedgerNodes } from '../schema/legal.js';
import { proactiveBroadcastItems, proactiveRoutines } from '../schema/proactive-routine.js';
import { stores } from '../schema/tenant.js';
import { viralDrafts, viralPublishItems, viralRenderJobs } from '../schema/viral.js';
import { wecomConnections, wecomSessions } from '../schema/wecom.js';
import { addDaysToDateKey } from './legal-ledger.repo.js';

export interface DashboardAlertProbeRaw {
  readonly creditLowThreshold: number;
  readonly totalActiveDevices: number;
  readonly onlineDevices: number;
  readonly offlineDeviceNames: readonly string[];
  readonly unhealthySlotsCount: number;
  readonly errorWecomConnections: readonly string[];
  readonly humanTakeoverSessions: number;
  readonly overdueTotalLeads: number;
  readonly overdueHighIntentLeads: number;
  readonly overdueStoreNames: readonly string[];
  readonly pendingApprovals: number;
  readonly pendingApprovalsOver24h: number;
  readonly failedPublishOrRenderCount: number;
  readonly complianceBlockedCount: number;
  /** 903 新增法务异常探针读数（store_operator 物理不查表恒为 0） */
  readonly legalExpiringTotal: number;
  readonly legalExpiringCritical: number;
  readonly legalEscalatedOpenCount: number;
  readonly legalEscalatedOver24hCount: number;
  readonly legalEscalatedLatestId: string | null;
}

export interface DashboardAlertProbeOptions {
  /** 是否允许探测法务合同与高危客诉（store_operator 传 false 物理不查表） */
  readonly includeLegalProbes?: boolean;
  /** 当前访问者是否为 tenant_owner（仅老板全店视角包含总部级 store_id IS NULL） */
  readonly isOwner?: boolean;
  /** 当前是否筛选了部分门店（如选中单店） */
  readonly isPartialStoreScope?: boolean;
}

function formatShanghaiDateKey(d: Date): string {
  const cst = new Date(d.getTime() + 8 * 60 * 60_000);
  return cst.toISOString().slice(0, 10);
}

export interface DashboardOnboardingRaw {
  readonly hasConnectedChannel: boolean;
  readonly hasLeadOrContent: boolean;
  readonly hasActiveBriefRoutine: boolean;
}

export interface DashboardLatestBriefRaw {
  readonly id: string;
  readonly title: string;
  readonly broadcastKind: string;
  readonly cardPayloadJson: ProactiveBriefProps;
  readonly createdAt: Date;
  readonly unreadCount: number;
}

const DEFAULT_CREDIT_LOW_THRESHOLD = 100;
const DEVICE_ONLINE_WINDOW_MS = 5 * 60_000;

/** 可空 store_id 表的授权门店过滤（空门店范围时仅匹配租户全局行） */
function nullableStoreCond(col: AnyColumn, storeList: readonly StoreId[]) {
  return storeList.length > 0 ? or(isNull(col), inArray(col, [...storeList])) : isNull(col);
}

/**
 * 商家经营驾驶舱异常雷达、冷启动状态与最新早报只读探测仓储
 * 严禁返回裸 ID 给前端文案，所有门店/设备名称直接在本仓储 JOIN 查出
 */
export const dashboardAlertsRepository = {
  /** 查询租户可见有效门店列表 */
  async listActiveStores(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<Array<{ id: StoreId; name: string }>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({ id: stores.id, name: stores.name })
      .from(stores)
      .where(scope.where(stores, isNull(stores.deletedAt), eq(stores.status, 'ACTIVE')))
      .orderBy(stores.createdAt);
    return rows.map((r) => ({ id: r.id as StoreId, name: r.name }));
  },

  /** 顺序探测 8 类核心异常原始读数（含 903 新增 2 类法务异常探针，按授权门店严格隔离） */
  async probeAlerts(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    now: Date,
    opts: DashboardAlertProbeOptions = {},
  ): Promise<DashboardAlertProbeRaw> {
    const scope = createTenantScope(tx, tenantId);
    const onlineCutoff = new Date(now.getTime() - DEVICE_ONLINE_WINDOW_MS);
    const approval24hCutoff = new Date(now.getTime() - 24 * 60 * 60_000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60_000);
    const storeList = [...storeIds];

    const creditRoutineRows = await tx
      .select({ thresholdConfigJson: proactiveRoutines.thresholdConfigJson })
      .from(proactiveRoutines)
      .where(
        scope.where(
          proactiveRoutines,
          isNull(proactiveRoutines.deletedAt),
          eq(proactiveRoutines.status, 'ACTIVE'),
          eq(proactiveRoutines.routineType, 'CREDIT_LOW_ALERT'),
        ),
      )
      .limit(1);

    const deviceRows = await tx
      .select({
        deviceName: desktopDevices.deviceName,
        paused: desktopDevices.paused,
        lastSeenAt: desktopDevices.lastSeenAt,
      })
      .from(desktopDevices)
      .where(
        scope.where(
          desktopDevices,
          isNull(desktopDevices.deletedAt),
          eq(desktopDevices.status, 'ACTIVE'),
          nullableStoreCond(desktopDevices.storeId, storeList),
        ),
      );

    const [slotUnhealthyRow] = await tx
      .select({ total: count() })
      .from(desktopSlots)
      .where(
        scope.where(
          desktopSlots,
          isNull(desktopSlots.deletedAt),
          inArray(desktopSlots.health, ['LOGIN_EXPIRED', 'NEED_HUMAN']),
          nullableStoreCond(desktopSlots.storeId, storeList),
        ),
      );

    const wecomErrorRows = await tx
      .select({ corpName: wecomConnections.corpName })
      .from(wecomConnections)
      .where(
        scope.where(
          wecomConnections,
          isNull(wecomConnections.deletedAt),
          eq(wecomConnections.status, 'ERROR'),
        ),
      );

    const [takeoverRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(wecomSessions)
            .where(
              scope.where(
                wecomSessions,
                inArray(wecomSessions.storeId, storeList),
                eq(wecomSessions.hostState, 'PENDING_HUMAN'),
              ),
            );

    const overdueRows =
      storeList.length === 0
        ? []
        : await tx
            .select({
              storeName: stores.name,
              totalCount: sql<number>`COUNT(*)::int`,
              highIntentCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.intentLevel} = 'A')::int`,
            })
            .from(leads)
            .innerJoin(stores, and(eq(stores.tenantId, tenantId), eq(stores.id, leads.storeId)))
            .where(
              scope.where(
                leads,
                isNull(leads.deletedAt),
                inArray(leads.storeId, storeList),
                lt(leads.nextFollowUpAt, now),
                sql`${leads.status} NOT IN ('WON', 'LOST', 'INVALID')`,
              ),
            )
            .groupBy(stores.name);

    const [approvalRow] = await tx
      .select({
        total: sql<number>`COUNT(*)::int`,
        over24h: sql<number>`COUNT(*) FILTER (WHERE ${hitlApprovals.createdAt} < ${approval24hCutoff})::int`,
      })
      .from(hitlApprovals)
      .where(
        scope.where(
          hitlApprovals,
          eq(hitlApprovals.status, 'PENDING'),
          gt(hitlApprovals.expiresAt, now),
          nullableStoreCond(hitlApprovals.storeId, storeList),
        ),
      );

    const [viralPubFailRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(viralPublishItems)
            .where(
              scope.where(
                viralPublishItems,
                inArray(viralPublishItems.storeId, storeList),
                eq(viralPublishItems.status, 'FAILED'),
                gte(viralPublishItems.updatedAt, sevenDaysAgo),
              ),
            );

    const [viralRenderFailRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(viralRenderJobs)
            .where(
              scope.where(
                viralRenderJobs,
                inArray(viralRenderJobs.storeId, storeList),
                eq(viralRenderJobs.status, 'FAILED'),
                gte(viralRenderJobs.createdAt, sevenDaysAgo),
              ),
            );

    const [viralBlockRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(viralDrafts)
            .where(
              scope.where(
                viralDrafts,
                inArray(viralDrafts.storeId, storeList),
                eq(viralDrafts.complianceStatus, 'BLOCKED'),
                gte(viralDrafts.updatedAt, sevenDaysAgo),
              ),
            );

    const [geoBlockRow] = await tx
      .select({ total: count() })
      .from(geoSyndicateContents)
      .where(
        scope.where(
          geoSyndicateContents,
          isNull(geoSyndicateContents.deletedAt),
          eq(geoSyndicateContents.complianceState, 'BLOCKED'),
          gte(geoSyndicateContents.updatedAt, sevenDaysAgo),
        ),
      );

    const configuredMin = creditRoutineRows[0]?.thresholdConfigJson?.thresholdValue;
    const creditLowThreshold =
      typeof configuredMin === 'number' && configuredMin > 0
        ? configuredMin
        : DEFAULT_CREDIT_LOW_THRESHOLD;

    const onlineDevices = deviceRows.filter(
      (d) => !d.paused && d.lastSeenAt !== null && d.lastSeenAt >= onlineCutoff,
    ).length;
    const offlineDeviceNames = deviceRows
      .filter((d) => d.paused || d.lastSeenAt === null || d.lastSeenAt < onlineCutoff)
      .map((d) => d.deviceName)
      .slice(0, 3);

    let overdueTotalLeads = 0;
    let overdueHighIntentLeads = 0;
    const overdueStoreNames: string[] = [];
    for (const r of overdueRows) {
      overdueTotalLeads += Number(r.totalCount);
      overdueHighIntentLeads += Number(r.highIntentCount);
      if (overdueStoreNames.length < 3) overdueStoreNames.push(r.storeName);
    }

    let legalExpiringTotal = 0;
    let legalExpiringCritical = 0;
    let legalEscalatedOpenCount = 0;
    let legalEscalatedOver24hCount = 0;
    let legalEscalatedLatestId: string | null = null;

    if (opts.includeLegalProbes) {
      // 老板全店视角包含总部级(storeId IS NULL)，店长或单店筛选仅严格匹配 storeList
      const legalStoreFilter =
        opts.isOwner && !opts.isPartialStoreScope
          ? undefined
          : storeList.length > 0
            ? inArray(legalContractLedgers.storeId, storeList)
            : sql`FALSE`;

      const todayCn = formatShanghaiDateKey(now);
      const cutoff15d = addDaysToDateKey(todayCn, 15);
      const cutoff7d = addDaysToDateKey(todayCn, 7);

      const [expRow] = await tx
        .select({
          total: sql<number>`COUNT(DISTINCT ${legalContractLedgers.id})::int`,
          critical: sql<number>`COUNT(DISTINCT ${legalContractLedgers.id}) FILTER (WHERE ${legalLedgerNodes.dueDate} <= ${cutoff7d})::int`,
        })
        .from(legalLedgerNodes)
        .innerJoin(
          legalContractLedgers,
          and(eq(legalContractLedgers.tenantId, tenantId), eq(legalContractLedgers.id, legalLedgerNodes.ledgerId)),
        )
        .where(
          scope.where(
            legalLedgerNodes,
            eq(legalLedgerNodes.status, 'PENDING'),
            lte(legalLedgerNodes.dueDate, cutoff15d),
            isNull(legalContractLedgers.deletedAt),
            inArray(legalContractLedgers.status, ['ACTIVE', 'EXPIRING_SOON']),
            ...(legalStoreFilter ? [legalStoreFilter] : []),
          ),
        );
      legalExpiringTotal = Number(expRow?.total ?? 0);
      legalExpiringCritical = Number(expRow?.critical ?? 0);

      const disputeStoreFilter =
        opts.isOwner && !opts.isPartialStoreScope
          ? undefined
          : storeList.length > 0
            ? inArray(legalDisputeCases.storeId, storeList)
            : sql`FALSE`;

      const [dispRow] = await tx
        .select({
          total: sql<number>`COUNT(*)::int`,
          over24h: sql<number>`COUNT(*) FILTER (WHERE ${legalDisputeCases.createdAt} < ${approval24hCutoff})::int`,
          latestId: sql<string | null>`(ARRAY_AGG(${legalDisputeCases.id} ORDER BY ${legalDisputeCases.createdAt} DESC))[1]`,
        })
        .from(legalDisputeCases)
        .where(
          scope.where(
            legalDisputeCases,
            isNull(legalDisputeCases.deletedAt),
            eq(legalDisputeCases.caseType, 'COMPLAINT_12315'),
            eq(legalDisputeCases.sourceChannel, 'WECOM_SIDEBAR'),
            eq(legalDisputeCases.status, 'OPEN'),
            ...(disputeStoreFilter ? [disputeStoreFilter] : []),
          ),
        );
      legalEscalatedOpenCount = Number(dispRow?.total ?? 0);
      legalEscalatedOver24hCount = Number(dispRow?.over24h ?? 0);
      legalEscalatedLatestId = dispRow?.latestId ?? null;
    }

    return {
      creditLowThreshold,
      totalActiveDevices: deviceRows.length,
      onlineDevices,
      offlineDeviceNames,
      unhealthySlotsCount: Number(slotUnhealthyRow?.total ?? 0),
      errorWecomConnections: wecomErrorRows.map((r) => r.corpName).slice(0, 3),
      humanTakeoverSessions: Number(takeoverRow?.total ?? 0),
      overdueTotalLeads,
      overdueHighIntentLeads,
      overdueStoreNames,
      pendingApprovals: Number(approvalRow?.total ?? 0),
      pendingApprovalsOver24h: Number(approvalRow?.over24h ?? 0),
      failedPublishOrRenderCount:
        Number(viralPubFailRow?.total ?? 0) + Number(viralRenderFailRow?.total ?? 0),
      complianceBlockedCount: Number(viralBlockRow?.total ?? 0) + Number(geoBlockRow?.total ?? 0),
      legalExpiringTotal,
      legalExpiringCritical,
      legalEscalatedOpenCount,
      legalEscalatedOver24hCount,
      legalEscalatedLatestId,
    };
  },

  /** 探测冷启动 3 步点亮进度（单事务内顺序执行） */
  async probeOnboardingState(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
  ): Promise<DashboardOnboardingRaw> {
    const scope = createTenantScope(tx, tenantId);
    const storeList = [...storeIds];

    const [deviceRow] = await tx
      .select({ total: count() })
      .from(desktopDevices)
      .where(
        scope.where(
          desktopDevices,
          isNull(desktopDevices.deletedAt),
          eq(desktopDevices.status, 'ACTIVE'),
          nullableStoreCond(desktopDevices.storeId, storeList),
        ),
      );

    const [wecomRow] = await tx
      .select({ total: count() })
      .from(wecomConnections)
      .where(scope.where(wecomConnections, isNull(wecomConnections.deletedAt)));

    const [leadRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(leads)
            .where(scope.where(leads, isNull(leads.deletedAt), inArray(leads.storeId, storeList)));

    const [draftRow] =
      storeList.length === 0
        ? [{ total: 0 }]
        : await tx
            .select({ total: count() })
            .from(viralDrafts)
            .where(scope.where(viralDrafts, inArray(viralDrafts.storeId, storeList)));

    const [routineRow] = await tx
      .select({ total: count() })
      .from(proactiveRoutines)
      .where(
        scope.where(
          proactiveRoutines,
          isNull(proactiveRoutines.deletedAt),
          eq(proactiveRoutines.status, 'ACTIVE'),
          eq(proactiveRoutines.kind, 'SCHEDULED'),
        ),
      );

    return {
      hasConnectedChannel: Number(deviceRow?.total ?? 0) > 0 || Number(wecomRow?.total ?? 0) > 0,
      hasLeadOrContent: Number(leadRow?.total ?? 0) > 0 || Number(draftRow?.total ?? 0) > 0,
      hasActiveBriefRoutine: Number(routineRow?.total ?? 0) > 0,
    };
  },

  /** 查询当前用户最近一期 946 早报/播报摘要与未读数（单事务内顺序执行） */
  async getLatestBriefForUser(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<DashboardLatestBriefRaw | null> {
    const scope = createTenantScope(tx, tenantId);
    const latestRows = await tx
      .select({
        id: proactiveBroadcastItems.id,
        title: proactiveBroadcastItems.title,
        broadcastKind: proactiveBroadcastItems.broadcastKind,
        cardPayloadJson: proactiveBroadcastItems.cardPayloadJson,
        createdAt: proactiveBroadcastItems.createdAt,
      })
      .from(proactiveBroadcastItems)
      .where(scope.where(proactiveBroadcastItems, eq(proactiveBroadcastItems.userId, userId)))
      .orderBy(desc(proactiveBroadcastItems.createdAt))
      .limit(1);

    const [unreadRow] = await tx
      .select({ total: count() })
      .from(proactiveBroadcastItems)
      .where(
        scope.where(
          proactiveBroadcastItems,
          eq(proactiveBroadcastItems.userId, userId),
          isNull(proactiveBroadcastItems.readAt),
        ),
      );

    const item = latestRows[0];
    if (!item) return null;
    return {
      id: item.id,
      title: item.title,
      broadcastKind: item.broadcastKind,
      cardPayloadJson: item.cardPayloadJson,
      createdAt: item.createdAt,
      unreadCount: Number(unreadRow?.total ?? 0),
    };
  },
};
