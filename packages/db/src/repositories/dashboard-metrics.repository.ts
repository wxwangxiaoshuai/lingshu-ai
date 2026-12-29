import { and, count, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { DashboardAiRoiActionsDto, StoreId, TenantId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { creditAccounts, creditLedger } from '../schema/credit.js';
import { geoProbeResults, geoSyndicateContents } from '../schema/geo.js';
import { leads } from '../schema/lead.js';
import { stores } from '../schema/tenant.js';
import {
  viralDrafts,
  viralMetricsSnapshots,
  viralPublishItems,
} from '../schema/viral.js';
import { wecomMessages, wecomSessions } from '../schema/wecom.js';
import { wecomMomentsTasks, wecomWakeupDispatches } from '../schema/wecom-nurture.js';

export interface LeadFunnelCounts {
  readonly newLeads: number;
  readonly contacted: number;
  readonly highIntent: number;
  readonly won: number;
  readonly dealAmountCents: number;
}

export interface LeadFunnelPair {
  readonly current: LeadFunnelCounts;
  readonly previous: LeadFunnelCounts;
}

export interface DashboardAiRoiActionsRaw extends DashboardAiRoiActionsDto {
  readonly viralContentGenerated: number;
  readonly geoContentGenerated: number;
}

export interface ChannelRankRow {
  readonly channel: string;
  readonly leadsCount: number;
  readonly highIntentCount: number;
  readonly wonCount: number;
  readonly dealAmountCents: number;
}

export interface StoreRankRow {
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly leadsCount: number;
  readonly wonCount: number;
  readonly dealAmountCents: number;
}

export interface DailyChannelTrendRow {
  readonly dayKey: string;
  readonly leadsCount: number;
  readonly contactedCount: number;
}

export interface PublicVoiceRaw {
  readonly viralImpressions: number;
  readonly viralSnapshotCount: number;
  readonly geoTotalProbes: number;
  readonly geoMentionedProbes: number;
  readonly publishedContents: number;
}

export interface CreditAccountSnapshotRaw {
  readonly status: 'ACTIVE' | 'FROZEN';
  readonly totalRemainingPoints: number;
  readonly heldPoints: number;
  readonly availablePoints: number;
}

export interface CreditDomainConsumptionRow {
  readonly sourceDomain: string;
  readonly consumedPoints: number;
}

/** 构造 leads 周期与授权门店公共过滤条件（按 first_touch_at 命中既有复合索引） */
function buildLeadPeriodConds(
  storeIds: readonly StoreId[],
  startAt: Date,
  endAt: Date,
  channelFilter?: string,
) {
  const conds = [
    isNull(leads.deletedAt),
    inArray(leads.storeId, [...storeIds]),
    gte(leads.firstTouchAt, startAt),
    lt(leads.firstTouchAt, endAt),
  ];
  if (channelFilter) {
    conds.push(eq(leads.firstTouchChannel, channelFilter));
  }
  return conds;
}

/**
 * 商家经营驾驶舱只读指标聚合仓储
 * 严禁任何物理写操作；所有查询强制显式传入 tenantId 与 createTenantScope
 */
export const dashboardMetricsRepository = {
  /** 实时直读租户积分账户（严禁缓存，用于余额展示、异常雷达与问数最前置只读预检） */
  async getCreditAccountSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<CreditAccountSnapshotRaw | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await tx
      .select({
        status: creditAccounts.status,
        totalRemainingPoints: creditAccounts.totalRemainingPoints,
        heldPoints: creditAccounts.heldPoints,
      })
      .from(creditAccounts)
      .where(scope.where(creditAccounts));

    if (!row) return null;
    const totalRemainingPoints = Number(row.totalRemainingPoints ?? 0);
    const heldPoints = Number(row.heldPoints ?? 0);
    return {
      status: row.status,
      totalRemainingPoints,
      heldPoints,
      availablePoints: Math.max(0, totalRemainingPoints - heldPoints),
    };
  },

  /** 单源 4 阶同源单调漏斗（数学保证 newLeads >= contacted >= highIntent >= won） */
  async queryMonotonicLeadFunnel(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
    channelFilter?: string,
  ): Promise<LeadFunnelCounts> {
    if (storeIds.length === 0) {
      return { newLeads: 0, contacted: 0, highIntent: 0, won: 0, dealAmountCents: 0 };
    }
    const scope = createTenantScope(tx, tenantId);
    const [row] = await tx
      .select({
        newLeads: sql<number>`COUNT(*)::int`,
        contacted: sql<number>`COUNT(*) FILTER (
          WHERE ${leads.wecomExternalUserId} IS NOT NULL
             OR ${leads.lastFollowedAt} IS NOT NULL
             OR ${leads.status} <> 'NEW'
        )::int`,
        highIntent: sql<number>`COUNT(*) FILTER (
          WHERE (${leads.wecomExternalUserId} IS NOT NULL
                 OR ${leads.lastFollowedAt} IS NOT NULL
                 OR ${leads.status} <> 'NEW')
            AND (${leads.intentLevel} = 'A' OR ${leads.status} IN ('QUALIFIED', 'WON'))
        )::int`,
        won: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON')::int`,
        dealAmountCents: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON'), 0)::bigint`,
      })
      .from(leads)
      .where(scope.where(leads, ...buildLeadPeriodConds(storeIds, startAt, endAt, channelFilter)));

    return {
      newLeads: Number(row?.newLeads ?? 0),
      contacted: Number(row?.contacted ?? 0),
      highIntent: Number(row?.highIntent ?? 0),
      won: Number(row?.won ?? 0),
      dealAmountCents: Number(row?.dealAmountCents ?? 0),
    };
  },

  /** 单条 SQL 同时聚合当期与环比 4 阶单调漏斗（减少往返且避免单事务并发查询） */
  async queryMonotonicLeadFunnelPair(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
    prevStartAt: Date,
    prevEndAt: Date,
  ): Promise<LeadFunnelPair> {
    const empty: LeadFunnelCounts = { newLeads: 0, contacted: 0, highIntent: 0, won: 0, dealAmountCents: 0 };
    if (storeIds.length === 0) return { current: empty, previous: empty };
    const scope = createTenantScope(tx, tenantId);
    const minStart = prevStartAt < startAt ? prevStartAt : startAt;
    const maxEnd = endAt > prevEndAt ? endAt : prevEndAt;
    const inCurr = sql`${leads.firstTouchAt} >= ${startAt} AND ${leads.firstTouchAt} < ${endAt}`;
    const inPrev = sql`${leads.firstTouchAt} >= ${prevStartAt} AND ${leads.firstTouchAt} < ${prevEndAt}`;
    const isContacted = sql`(${leads.wecomExternalUserId} IS NOT NULL OR ${leads.lastFollowedAt} IS NOT NULL OR ${leads.status} <> 'NEW')`;
    const isHighIntent = sql`(${isContacted} AND (${leads.intentLevel} = 'A' OR ${leads.status} IN ('QUALIFIED', 'WON')))`;

    const [row] = await tx
      .select({
        currNew: sql<number>`COUNT(*) FILTER (WHERE ${inCurr})::int`,
        currContacted: sql<number>`COUNT(*) FILTER (WHERE ${inCurr} AND ${isContacted})::int`,
        currHighIntent: sql<number>`COUNT(*) FILTER (WHERE ${inCurr} AND ${isHighIntent})::int`,
        currWon: sql<number>`COUNT(*) FILTER (WHERE ${inCurr} AND ${leads.status} = 'WON')::int`,
        currDeal: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${inCurr} AND ${leads.status} = 'WON'), 0)::bigint`,
        prevNew: sql<number>`COUNT(*) FILTER (WHERE ${inPrev})::int`,
        prevContacted: sql<number>`COUNT(*) FILTER (WHERE ${inPrev} AND ${isContacted})::int`,
        prevHighIntent: sql<number>`COUNT(*) FILTER (WHERE ${inPrev} AND ${isHighIntent})::int`,
        prevWon: sql<number>`COUNT(*) FILTER (WHERE ${inPrev} AND ${leads.status} = 'WON')::int`,
        prevDeal: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${inPrev} AND ${leads.status} = 'WON'), 0)::bigint`,
      })
      .from(leads)
      .where(
        scope.where(
          leads,
          isNull(leads.deletedAt),
          inArray(leads.storeId, [...storeIds]),
          gte(leads.firstTouchAt, minStart),
          lt(leads.firstTouchAt, maxEnd),
        ),
      );

    return {
      current: {
        newLeads: Number(row?.currNew ?? 0),
        contacted: Number(row?.currContacted ?? 0),
        highIntent: Number(row?.currHighIntent ?? 0),
        won: Number(row?.currWon ?? 0),
        dealAmountCents: Number(row?.currDeal ?? 0),
      },
      previous: {
        newLeads: Number(row?.prevNew ?? 0),
        contacted: Number(row?.prevContacted ?? 0),
        highIntent: Number(row?.prevHighIntent ?? 0),
        won: Number(row?.prevWon ?? 0),
        dealAmountCents: Number(row?.prevDeal ?? 0),
      },
    };
  },

  /** 渠道线索与成交排行（同源 leads 表） */
  async queryChannelRanking(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
    limit = 8,
  ): Promise<ChannelRankRow[]> {
    if (storeIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({
        channel: leads.firstTouchChannel,
        leadsCount: sql<number>`COUNT(*)::int`,
        highIntentCount: sql<number>`COUNT(*) FILTER (
          WHERE ${leads.intentLevel} = 'A' OR ${leads.status} IN ('QUALIFIED', 'WON')
        )::int`,
        wonCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON')::int`,
        dealAmountCents: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON'), 0)::bigint`,
      })
      .from(leads)
      .where(scope.where(leads, ...buildLeadPeriodConds(storeIds, startAt, endAt)))
      .groupBy(leads.firstTouchChannel)
      .orderBy(desc(sql`COUNT(*)`))
      .limit(limit);

    return rows.map((r) => ({
      channel: r.channel,
      leadsCount: Number(r.leadsCount),
      highIntentCount: Number(r.highIntentCount),
      wonCount: Number(r.wonCount),
      dealAmountCents: Number(r.dealAmountCents),
    }));
  },

  /** 多门店效能对比排行（按东八区同源 leads 聚合，仅企业版老板调用） */
  async queryStoreComparison(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
    limit = 10,
  ): Promise<StoreRankRow[]> {
    if (storeIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({
        storeId: stores.id,
        storeName: stores.name,
        leadsCount: sql<number>`COUNT(${leads.id})::int`,
        wonCount: sql<number>`COUNT(${leads.id}) FILTER (WHERE ${leads.status} = 'WON')::int`,
        dealAmountCents: sql<number>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON'), 0)::bigint`,
      })
      .from(stores)
      .leftJoin(
        leads,
        and(
          eq(leads.tenantId, tenantId),
          eq(leads.storeId, stores.id),
          isNull(leads.deletedAt),
          gte(leads.firstTouchAt, startAt),
          lt(leads.firstTouchAt, endAt),
        ),
      )
      .where(scope.where(stores, isNull(stores.deletedAt), inArray(stores.id, [...storeIds])))
      .groupBy(stores.id, stores.name)
      .orderBy(desc(sql`COUNT(${leads.id})`))
      .limit(limit);

    return rows.map((r) => ({
      storeId: r.storeId as StoreId,
      storeName: r.storeName,
      leadsCount: Number(r.leadsCount),
      wonCount: Number(r.wonCount),
      dealAmountCents: Number(r.dealAmountCents),
    }));
  },

  /** 按东八区自然日聚合线索与已触达趋势（用于问数 query_channel_trend） */
  async queryDailyLeadTrend(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
    channelFilter?: string,
  ): Promise<DailyChannelTrendRow[]> {
    if (storeIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    const dayExpr = sql<string>`to_char(${leads.firstTouchAt} AT TIME ZONE 'Asia/Shanghai', 'MM-DD')`;
    const rows = await tx
      .select({
        dayKey: dayExpr,
        leadsCount: sql<number>`COUNT(*)::int`,
        contactedCount: sql<number>`COUNT(*) FILTER (
          WHERE ${leads.wecomExternalUserId} IS NOT NULL
             OR ${leads.lastFollowedAt} IS NOT NULL
             OR ${leads.status} <> 'NEW'
        )::int`,
      })
      .from(leads)
      .where(scope.where(leads, ...buildLeadPeriodConds(storeIds, startAt, endAt, channelFilter)))
      .groupBy(dayExpr)
      .orderBy(dayExpr);

    return rows.map((r) => ({
      dayKey: r.dayKey,
      leadsCount: Number(r.leadsCount),
      contactedCount: Number(r.contactedCount),
    }));
  },

  /** 私域企微承接会话数（周期内新增或有互动的私域会话） */
  async countScrmAcceptedSessions(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
  ): Promise<number> {
    if (storeIds.length === 0) return 0;
    const scope = createTenantScope(tx, tenantId);
    const [row] = await tx
      .select({ total: count() })
      .from(wecomSessions)
      .where(
        scope.where(
          wecomSessions,
          inArray(wecomSessions.storeId, [...storeIds]),
          gte(wecomSessions.lastMessageAt, startAt),
          lt(wecomSessions.lastMessageAt, endAt),
        ),
      );
    return Number(row?.total ?? 0);
  },

  /** AI 省人 ROI 5 类已完成业务动作计数（严格对齐 BR-01，单事务内顺序执行避免 PoolClient 重叠查询） */
  async queryAiRoiActions(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
  ): Promise<DashboardAiRoiActionsRaw> {
    if (storeIds.length === 0) {
      return {
        wecomAutoReply: 0,
        contentGenerated: 0,
        viralContentGenerated: 0,
        geoContentGenerated: 0,
        matrixPublished: 0,
        publicLeadMined: 0,
        nurtureTriggered: 0,
      };
    }
    const scope = createTenantScope(tx, tenantId);
    const storeList = [...storeIds];

    const [wecomReplyRow] = await tx
      .select({ total: count() })
      .from(wecomMessages)
      .innerJoin(
        wecomSessions,
        and(
          eq(wecomSessions.tenantId, tenantId),
          eq(wecomSessions.id, wecomMessages.sessionId),
          inArray(wecomSessions.storeId, storeList),
        ),
      )
      .where(
        scope.where(
          wecomMessages,
          eq(wecomMessages.direction, 'OUTBOUND'),
          gte(wecomMessages.sentAt, startAt),
          lt(wecomMessages.sentAt, endAt),
        ),
      );

    const [viralDraftRow] = await tx
      .select({ total: count() })
      .from(viralDrafts)
      .where(
        scope.where(
          viralDrafts,
          inArray(viralDrafts.storeId, storeList),
          gte(viralDrafts.createdAt, startAt),
          lt(viralDrafts.createdAt, endAt),
        ),
      );

    const [geoDraftRow] = await tx
      .select({ total: count() })
      .from(geoSyndicateContents)
      .where(
        scope.where(
          geoSyndicateContents,
          isNull(geoSyndicateContents.deletedAt),
          gte(geoSyndicateContents.createdAt, startAt),
          lt(geoSyndicateContents.createdAt, endAt),
        ),
      );

    const [viralPubRow] = await tx
      .select({ total: count() })
      .from(viralPublishItems)
      .where(
        scope.where(
          viralPublishItems,
          inArray(viralPublishItems.storeId, storeList),
          eq(viralPublishItems.status, 'PUBLISHED'),
          gte(viralPublishItems.publishedAt, startAt),
          lt(viralPublishItems.publishedAt, endAt),
        ),
      );

    const [publicLeadRow] = await tx
      .select({ total: count() })
      .from(leads)
      .where(
        scope.where(
          leads,
          isNull(leads.deletedAt),
          inArray(leads.storeId, storeList),
          gte(leads.firstTouchAt, startAt),
          lt(leads.firstTouchAt, endAt),
          sql`lower(${leads.firstTouchChannel}) IN ('comment', 'comment_mining', 'map', 'map_radar', 'geo', 'geo_card')`,
        ),
      );

    const [wakeupRow] = await tx
      .select({ total: count() })
      .from(wecomWakeupDispatches)
      .where(
        scope.where(
          wecomWakeupDispatches,
          inArray(wecomWakeupDispatches.dispatchStatus, ['DISPATCHED', 'CONFIRMED']),
          gte(wecomWakeupDispatches.createdAt, startAt),
          lt(wecomWakeupDispatches.createdAt, endAt),
        ),
      );

    const [momentsRow] = await tx
      .select({ total: count() })
      .from(wecomMomentsTasks)
      .where(
        scope.where(
          wecomMomentsTasks,
          or(isNull(wecomMomentsTasks.storeId), inArray(wecomMomentsTasks.storeId, storeList)),
          eq(wecomMomentsTasks.status, 'SENT'),
          gte(wecomMomentsTasks.createdAt, startAt),
          lt(wecomMomentsTasks.createdAt, endAt),
        ),
      );

    const viralContentGenerated = Number(viralDraftRow?.total ?? 0);
    const geoContentGenerated = Number(geoDraftRow?.total ?? 0);

    return {
      wecomAutoReply: Number(wecomReplyRow?.total ?? 0),
      contentGenerated: viralContentGenerated + geoContentGenerated,
      viralContentGenerated,
      geoContentGenerated,
      matrixPublished: Number(viralPubRow?.total ?? 0),
      publicLeadMined: Number(publicLeadRow?.total ?? 0),
      nurtureTriggered: Number(wakeupRow?.total ?? 0) + Number(momentsRow?.total ?? 0),
    };
  },

  /** 公域声量独立前置条（追爆曝光/播放、GEO 提及率、已发内容数；单事务内顺序执行） */
  async queryPublicVoice(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds: readonly StoreId[],
    startAt: Date,
    endAt: Date,
  ): Promise<PublicVoiceRaw> {
    if (storeIds.length === 0) {
      return {
        viralImpressions: 0,
        viralSnapshotCount: 0,
        geoTotalProbes: 0,
        geoMentionedProbes: 0,
        publishedContents: 0,
      };
    }
    const scope = createTenantScope(tx, tenantId);
    const storeList = [...storeIds];

    const [viralRow] = await tx
      .select({
        snapshotCount: sql<number>`COUNT(*)::int`,
        impressions: sql<number>`COALESCE(SUM(COALESCE(${viralMetricsSnapshots.impressions}, ${viralMetricsSnapshots.plays}, 0)), 0)::bigint`,
      })
      .from(viralMetricsSnapshots)
      .where(
        scope.where(
          viralMetricsSnapshots,
          inArray(viralMetricsSnapshots.storeId, storeList),
          eq(viralMetricsSnapshots.status, 'COLLECTED'),
          gte(viralMetricsSnapshots.collectedAt, startAt),
          lt(viralMetricsSnapshots.collectedAt, endAt),
        ),
      );

    const [geoRow] = await tx
      .select({
        totalProbes: sql<number>`COUNT(*)::int`,
        mentionedProbes: sql<number>`COUNT(*) FILTER (WHERE ${geoProbeResults.brandMentioned} = true)::int`,
      })
      .from(geoProbeResults)
      .where(
        scope.where(
          geoProbeResults,
          eq(geoProbeResults.status, 'SUCCEEDED'),
          gte(geoProbeResults.createdAt, startAt),
          lt(geoProbeResults.createdAt, endAt),
        ),
      );

    const [viralPubRow] = await tx
      .select({ total: count() })
      .from(viralPublishItems)
      .where(
        scope.where(
          viralPublishItems,
          inArray(viralPublishItems.storeId, storeList),
          eq(viralPublishItems.status, 'PUBLISHED'),
          gte(viralPublishItems.publishedAt, startAt),
          lt(viralPublishItems.publishedAt, endAt),
        ),
      );

    const [geoPubRow] = await tx
      .select({ total: count() })
      .from(geoSyndicateContents)
      .where(
        scope.where(
          geoSyndicateContents,
          isNull(geoSyndicateContents.deletedAt),
          eq(geoSyndicateContents.publishStatus, 'PUBLISHED'),
          gte(geoSyndicateContents.updatedAt, startAt),
          lt(geoSyndicateContents.updatedAt, endAt),
        ),
      );

    return {
      viralImpressions: Number(viralRow?.impressions ?? 0),
      viralSnapshotCount: Number(viralRow?.snapshotCount ?? 0),
      geoTotalProbes: Number(geoRow?.totalProbes ?? 0),
      geoMentionedProbes: Number(geoRow?.mentionedProbes ?? 0),
      publishedContents: Number(viralPubRow?.total ?? 0) + Number(geoPubRow?.total ?? 0),
    };
  },

  /** 按 source_domain 聚合周期内积分消耗（用于 5 大数字员工对账与总成本） */
  async queryCreditConsumptionByDomain(
    tx: TenantTx,
    tenantId: TenantId,
    startAt: Date,
    endAt: Date,
    storeIdsFilter?: readonly StoreId[],
  ): Promise<CreditDomainConsumptionRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [
      eq(creditLedger.entryType, 'CONSUME'),
      gte(creditLedger.createdAt, startAt),
      lt(creditLedger.createdAt, endAt),
    ];
    if (storeIdsFilter && storeIdsFilter.length > 0) {
      conds.push(inArray(creditLedger.storeId, [...storeIdsFilter]));
    }
    const rows = await tx
      .select({
        sourceDomain: sql<string>`COALESCE(${creditLedger.sourceDomain}, 'workbench')`,
        consumedPoints: sql<number>`COALESCE(SUM(ABS(${creditLedger.deltaPoints})), 0)::bigint`,
      })
      .from(creditLedger)
      .where(scope.where(creditLedger, ...conds))
      .groupBy(sql`COALESCE(${creditLedger.sourceDomain}, 'workbench')`);

    return rows.map((r) => ({
      sourceDomain: r.sourceDomain,
      consumedPoints: Number(r.consumedPoints),
    }));
  },
};
