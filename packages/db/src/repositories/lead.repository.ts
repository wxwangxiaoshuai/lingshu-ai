import { and, asc, desc, eq, gt, gte, ilike, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  IdFactory,
  type HandoffId,
  type LeadActivityActorType,
  type LeadActivityId,
  type LeadActivityType,
  type LeadAttributionMode,
  type LeadAttributionRuleId,
  type LeadHandoffDegradedCode,
  type LeadHandoffState,
  type LeadId,
  type LeadIntentLevel,
  type LeadInvalidReason,
  type LeadLostReason,
  type LeadStatus,
  type LeadTouchpointId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { escapeLikePattern } from './agent-session-visibility.js';
import {
  leadActivities,
  leadRoutingConfigs,
  leads,
  leadTouchpoints,
  type LeadActivityRow,
  type LeadInsert,
  type LeadRow,
  type LeadTouchpointRow,
} from '../schema/lead.js';

export type { LeadActivityRow, LeadInsert, LeadRow, LeadTouchpointRow };

export interface LeadListFilter {
  readonly storeIds?: readonly StoreId[];
  readonly status?: LeadStatus;
  readonly statuses?: readonly LeadStatus[];
  readonly intentLevel?: LeadIntentLevel;
  readonly sourceChannel?: string;
  readonly viewFilter?: 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT' | 'MAP_PROSPECT';
  readonly handoffState?: LeadHandoffState;
  readonly assigneeUserId?: UserId;
  readonly dateFrom?: Date | null;
  readonly overdueOnly?: boolean;
  readonly needsAttentionOnly?: boolean;
  readonly keyword?: string;
  readonly phoneHashExact?: string | null;
  readonly page: number;
  readonly pageSize: number;
}

export interface CreateLeadTouchpointInput {
  readonly id?: LeadTouchpointId;
  readonly leadId: LeadId;
  readonly storeId: StoreId;
  readonly idempotencyKey: string;
  readonly sourceChannel: string;
  readonly attributionMode: LeadAttributionMode;
  readonly matchedRuleId?: LeadAttributionRuleId | null;
  readonly rawCodeOrParam?: string | null;
  readonly sourceObjectType?: string | null;
  readonly sourceObjectId?: string | null;
  readonly sourceObjectName?: string | null;
  readonly sourceEngine?: string | null;
  readonly intentTag?: string | null;
  readonly promisedOffer?: string | null;
  readonly metadataJson?: Record<string, unknown>;
  readonly touchedAt?: Date;
}

export interface CreateLeadActivityInput {
  readonly id?: LeadActivityId;
  readonly leadId: LeadId;
  readonly activityType: LeadActivityType;
  readonly actorType: LeadActivityActorType;
  readonly actorId: string;
  readonly actorName: string;
  readonly fromStatus?: LeadStatus | null;
  readonly toStatus?: LeadStatus | null;
  readonly amountCents?: number | null;
  readonly handoffId?: HandoffId | null;
  readonly summary: string;
  readonly payloadJson?: Record<string, unknown>;
  readonly createdAt?: Date;
}

/** 统一线索、触点与活动流水仓储（租户侧强制显式 tenantId + TenantTx） */
export interface LeadAttributionGroupAggregateRow {
  readonly groupKey: string;
  readonly groupLabel: string | null;
  readonly totalCount: number;
  readonly validCount: number;
  readonly qualifiedCount: number;
  readonly wonCount: number;
  readonly pricedWonCount: number;
  readonly totalDealAmountCents: number;
  readonly degradedCount: number;
  readonly overdueCount: number;
  readonly needsAttentionCount: number;
}

export interface LeadAttributionReasonCountRow {
  readonly reason: string;
  readonly count: number;
}

export interface LeadAttributionAggregateResult {
  readonly groups: readonly LeadAttributionGroupAggregateRow[];
  readonly lostReasons: readonly LeadAttributionReasonCountRow[];
  readonly invalidReasons: readonly LeadAttributionReasonCountRow[];
}

// 两段扫描都先排除未到期线索，避免普通线索占满限额，挤掉更晚入池的高意向客户。
function slaDue(now: Date): SQL {
  const cfg = leadRoutingConfigs;
  return sql`${leads.firstTouchAt} <= ${now.toISOString()}::timestamptz - interval '1 minute' * COALESCE(
    (SELECT CASE WHEN ${leads.intentLevel} = 'A' THEN ${cfg.highIntentSlaMinutes} ELSE ${cfg.normalSlaMinutes} END
       FROM ${cfg}
      WHERE ${cfg.tenantId} = ${leads.tenantId}
        AND (${cfg.storeId} = ${leads.storeId} OR ${cfg.storeId} IS NULL)
      ORDER BY ${cfg.storeId} NULLS LAST LIMIT 1),
    CASE WHEN ${leads.intentLevel} = 'A' THEN 15 ELSE 120 END)`;
}

export const leadRepository = {
  async findById(tx: TenantTx, tenantId: TenantId, leadId: LeadId): Promise<LeadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(leads, eq(leads.id, leadId), isNull(leads.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdate(tx: TenantTx, tenantId: TenantId, leadId: LeadId): Promise<LeadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(leads, eq(leads.id, leadId), isNull(leads.deletedAt))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按身份优先级查找已有未删除线索（phoneHash > wecomExternalUserId > platform+accountId） */
  async findByIdentity(
    tx: TenantTx,
    tenantId: TenantId,
    identity: {
      readonly phoneHash?: string | null;
      readonly wecomExternalUserId?: string | null;
      readonly externalPlatform?: string | null;
      readonly externalAccountId?: string | null;
    },
  ): Promise<LeadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    if (identity.phoneHash) {
      const rows = await scope
        .selectFrom(leads, eq(leads.phoneHash, identity.phoneHash), isNull(leads.deletedAt))
        .limit(1);
      if (rows[0]) return rows[0];
    }
    if (identity.wecomExternalUserId) {
      const rows = await scope
        .selectFrom(
          leads,
          eq(leads.wecomExternalUserId, identity.wecomExternalUserId),
          isNull(leads.deletedAt),
        )
        .limit(1);
      if (rows[0]) return rows[0];
    }
    if (identity.externalPlatform && identity.externalAccountId) {
      const rows = await scope
        .selectFrom(
          leads,
          eq(leads.externalPlatform, identity.externalPlatform),
          eq(leads.externalAccountId, identity.externalAccountId),
          isNull(leads.deletedAt),
        )
        .limit(1);
      if (rows[0]) return rows[0];
    }
    return null;
  },

  /** 923 批量防撞单：单次 SQL 批量命中 phone_hash 与 lower(customer_name)，不扫全表不解密 */
  async findExistingDedupeMatches(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly phoneHashes: readonly string[];
      readonly normalizedNames: readonly string[];
    },
  ): Promise<{ readonly matchedPhoneHashes: Set<string>; readonly matchedLowerNames: Set<string> }> {
    const matchedPhoneHashes = new Set<string>();
    const matchedLowerNames = new Set<string>();
    const hashes = input.phoneHashes.filter((h) => h.length > 0);
    const names = input.normalizedNames.filter((n) => n.length > 0);
    if (hashes.length === 0 && names.length === 0) {
      return { matchedPhoneHashes, matchedLowerNames };
    }
    const scope = createTenantScope(tx, tenantId);
    const orConds: SQL[] = [];
    if (hashes.length > 0) {
      orConds.push(inArray(leads.phoneHash, hashes));
    }
    if (names.length > 0) {
      orConds.push(inArray(sql`lower(${leads.customerName})`, names));
    }
    const rows = await scope.tx
      .select({
        phoneHash: leads.phoneHash,
        customerName: leads.customerName,
      })
      .from(leads)
      .where(and(eq(leads.tenantId, tenantId), isNull(leads.deletedAt), or(...orConds)!));
    for (const row of rows) {
      if (row.phoneHash) matchedPhoneHashes.add(row.phoneHash);
      if (row.customerName) matchedLowerNames.add(row.customerName.trim().toLowerCase());
    }
    return { matchedPhoneHashes, matchedLowerNames };
  },

  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<LeadInsert, 'tenantId'>,
  ): Promise<LeadRow> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .insert(leads)
      .values({ ...input, tenantId })
      .returning();
    return rows[0]!;
  },

  async updateById(
    tx: TenantTx,
    tenantId: TenantId,
    leadId: LeadId,
    patch: Partial<Omit<LeadInsert, 'id' | 'tenantId'>>,
  ): Promise<LeadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        leads,
        { ...patch, updatedAt: patch.updatedAt ?? new Date() },
        eq(leads.id, leadId),
        isNull(leads.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter: LeadListFilter,
  ): Promise<{ readonly items: LeadRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds: SQL[] = [isNull(leads.deletedAt)];
    if (filter.storeIds && filter.storeIds.length > 0) {
      conds.push(inArray(leads.storeId, [...filter.storeIds]));
    }
    if (filter.status) conds.push(eq(leads.status, filter.status));
    if (filter.statuses && filter.statuses.length > 0) {
      conds.push(inArray(leads.status, [...filter.statuses]));
    }
    if (filter.dateFrom) {
      conds.push(gte(leads.firstTouchAt, filter.dateFrom));
    }
    if (filter.overdueOnly) {
      const now = new Date();
      conds.push(inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']));
      conds.push(isNotNull(leads.nextFollowUpAt));
      conds.push(lte(leads.nextFollowUpAt, now));
    }
    if (filter.needsAttentionOnly) {
      const now = new Date();
      conds.push(
        or(
          eq(leads.handoffState, 'DEGRADED'),
          and(
            inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']),
            isNotNull(leads.nextFollowUpAt),
            lte(leads.nextFollowUpAt, now),
          ),
        )!,
      );
    }
    if (filter.intentLevel) conds.push(eq(leads.intentLevel, filter.intentLevel));
    if (filter.sourceChannel) {
      conds.push(
        or(
          eq(leads.firstTouchChannel, filter.sourceChannel),
          eq(leads.lastTouchChannel, filter.sourceChannel),
        )!,
      );
    }
    if (filter.viewFilter === 'SOCIAL_COMMENT') {
      conds.push(eq(leads.firstTouchChannel, 'SOCIAL_COMMENT'));
    } else if (filter.viewFilter === 'MAP_PROSPECT') {
      conds.push(
        or(
          eq(leads.firstTouchChannel, 'MAP_PROSPECT'),
          eq(leads.lastTouchChannel, 'MAP_PROSPECT'),
        )!,
      );
    } else if (filter.viewFilter === 'WITH_CONTACT') {
      conds.push(or(isNotNull(leads.phoneHash), isNotNull(leads.wecomExternalUserId))!);
    }
    if (filter.handoffState) conds.push(eq(leads.handoffState, filter.handoffState));
    if (filter.assigneeUserId) conds.push(eq(leads.assigneeUserId, filter.assigneeUserId));
    const kw = filter.keyword?.trim();
    if (kw) {
      const pattern = `%${escapeLikePattern(kw)}%`;
      const kwOr: SQL[] = [
        ilike(leads.customerName, pattern),
        ilike(leads.phoneMasked, pattern),
        ilike(leads.firstTouchIntentTag, pattern),
        ilike(leads.lastTouchIntentTag, pattern),
        ilike(leads.firstTouchObjectName, pattern),
      ];
      if (filter.phoneHashExact) {
        kwOr.push(eq(leads.phoneHash, filter.phoneHashExact));
      }
      conds.push(or(...kwOr)!);
    }

    const offset = (filter.page - 1) * filter.pageSize;
    const [totalRes, items] = await Promise.all([
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(leads)
        .where(and(eq(leads.tenantId, tenantId), ...conds)),
      scope
        .selectFrom(leads, ...conds)
        .orderBy(desc(leads.lastTouchAt), desc(leads.id))
        .limit(filter.pageSize)
        .offset(offset),
    ]);
    const total = Number(totalRes[0]?.cnt ?? 0);
    return { items, total };
  },

  async findTouchpointByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<LeadTouchpointRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(leadTouchpoints, eq(leadTouchpoints.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async createTouchpoint(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateLeadTouchpointInput,
  ): Promise<LeadTouchpointRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.touchedAt ?? new Date();
    const rows = await scope.tx
      .insert(leadTouchpoints)
      .values({
        id: input.id ?? IdFactory.leadTouchpoint(),
        tenantId,
        leadId: input.leadId,
        storeId: input.storeId,
        idempotencyKey: input.idempotencyKey,
        sourceChannel: input.sourceChannel,
        attributionMode: input.attributionMode,
        matchedRuleId: input.matchedRuleId ?? null,
        rawCodeOrParam: input.rawCodeOrParam ?? null,
        sourceObjectType: input.sourceObjectType ?? null,
        sourceObjectId: input.sourceObjectId ?? null,
        sourceObjectName: input.sourceObjectName ?? null,
        sourceEngine: input.sourceEngine ?? null,
        intentTag: input.intentTag ?? null,
        promisedOffer: input.promisedOffer ?? null,
        metadataJson: input.metadataJson ?? {},
        touchedAt: now,
        createdAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async listTouchpoints(
    tx: TenantTx,
    tenantId: TenantId,
    leadId: LeadId,
    limit = 50,
  ): Promise<LeadTouchpointRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(leadTouchpoints, eq(leadTouchpoints.leadId, leadId))
      .orderBy(desc(leadTouchpoints.touchedAt))
      .limit(limit);
  },

  async createActivity(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateLeadActivityInput,
  ): Promise<LeadActivityRow> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .insert(leadActivities)
      .values({
        id: input.id ?? IdFactory.leadActivity(),
        tenantId,
        leadId: input.leadId,
        activityType: input.activityType,
        actorType: input.actorType,
        actorId: input.actorId,
        actorName: input.actorName,
        fromStatus: input.fromStatus ?? null,
        toStatus: input.toStatus ?? null,
        amountCents: input.amountCents ?? null,
        handoffId: input.handoffId ?? null,
        summary: input.summary,
        payloadJson: input.payloadJson ?? {},
        createdAt: input.createdAt ?? new Date(),
      })
      .returning();
    return rows[0]!;
  },

  async listActivities(
    tx: TenantTx,
    tenantId: TenantId,
    leadId: LeadId,
    limit = 100,
  ): Promise<LeadActivityRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(leadActivities, eq(leadActivities.leadId, leadId))
      .orderBy(desc(leadActivities.createdAt), desc(leadActivities.id))
      .limit(limit);
  },

  /** 取当前租户最近已成交记录去重前 3 笔金额（整数分，供 WON 快捷客单价胶囊） */
  async listRecentDealAmounts(
    tx: TenantTx,
    tenantId: TenantId,
    limit = 3,
  ): Promise<number[]> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .select({ amountCents: leadActivities.amountCents })
      .from(leadActivities)
      .where(
        and(
          eq(leadActivities.tenantId, tenantId),
          eq(leadActivities.activityType, 'DEAL_RECORDED'),
          isNotNull(leadActivities.amountCents),
        ),
      )
      .orderBy(desc(leadActivities.createdAt))
      .limit(30);
    const seen = new Set<number>();
    const result: number[] = [];
    for (const r of rows) {
      if (typeof r.amountCents === 'number' && r.amountCents > 0 && !seen.has(r.amountCents)) {
        seen.add(r.amountCents);
        result.push(r.amountCents);
        if (result.length >= limit) break;
      }
    }
    return result;
  },

  /** 聚合用：PostgreSQL 侧 GROUP BY + FILTER 下推聚合，满足 10 万级 P95 < 300ms（NFR-02） */
  async aggregateAttributionSummary(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly storeIds?: readonly StoreId[];
      readonly dateFrom?: Date | null;
      readonly dateTo?: Date | null;
      readonly attributionModel: 'FIRST_TOUCH' | 'LAST_TOUCH';
      readonly groupBy: 'sourceChannel' | 'sourceObject' | 'sourceEngine' | 'intentTag' | 'storeId';
      readonly sourceChannels?: readonly string[];
    },
  ): Promise<LeadAttributionAggregateResult> {
    const isLast = filter.attributionModel === 'LAST_TOUCH';
    const timeCol = isLast ? leads.lastTouchAt : leads.firstTouchAt;
    const channelCol = isLast ? leads.lastTouchChannel : leads.firstTouchChannel;
    const baseConds: SQL[] = [eq(leads.tenantId, tenantId), isNull(leads.deletedAt)];
    if (filter.storeIds && filter.storeIds.length > 0) {
      baseConds.push(inArray(leads.storeId, [...filter.storeIds]));
    }
    if (filter.sourceChannels && filter.sourceChannels.length > 0) {
      baseConds.push(inArray(channelCol, [...filter.sourceChannels]));
    }
    if (filter.dateFrom) baseConds.push(gte(timeCol, filter.dateFrom));
    if (filter.dateTo) baseConds.push(lte(timeCol, filter.dateTo));

    let groupKeyExpr: SQL<string>;
    let groupLabelExpr: SQL<string | null>;
    if (filter.groupBy === 'sourceChannel') {
      const col = isLast ? leads.lastTouchChannel : leads.firstTouchChannel;
      groupKeyExpr = sql<string>`${col}`;
      groupLabelExpr = sql<string | null>`NULL`;
    } else if (filter.groupBy === 'sourceObject') {
      const typeCol = isLast ? leads.lastTouchObjectType : leads.firstTouchObjectType;
      const idCol = isLast ? leads.lastTouchObjectId : leads.firstTouchObjectId;
      const nameCol = isLast ? leads.lastTouchObjectName : leads.firstTouchObjectName;
      groupKeyExpr = sql<string>`CASE WHEN ${idCol} IS NULL AND ${nameCol} IS NULL THEN 'UNSPECIFIED' ELSE COALESCE(${typeCol}, 'OBJ') || ':' || COALESCE(${idCol}, ${nameCol}) END`;
      groupLabelExpr = sql<string | null>`MAX(CASE WHEN ${idCol} IS NULL AND ${nameCol} IS NULL THEN '未关联具体对象' ELSE COALESCE(NULLIF(${nameCol}, ''), ${idCol}, '未命名对象') END)`;
    } else if (filter.groupBy === 'sourceEngine') {
      const col = isLast ? leads.lastTouchEngine : leads.firstTouchEngine;
      groupKeyExpr = sql<string>`COALESCE(NULLIF(BTRIM(${col}), ''), 'UNSPECIFIED')`;
      groupLabelExpr = sql<string | null>`NULL`;
    } else if (filter.groupBy === 'intentTag') {
      const col = isLast ? leads.lastTouchIntentTag : leads.firstTouchIntentTag;
      groupKeyExpr = sql<string>`COALESCE(NULLIF(BTRIM(${col}), ''), 'UNSPECIFIED')`;
      groupLabelExpr = sql<string | null>`NULL`;
    } else {
      groupKeyExpr = sql<string>`${leads.storeId}`;
      groupLabelExpr = sql<string | null>`NULL`;
    }

    const [groupRows, lostRows, invalidRows] = await Promise.all([
      tx
        .select({
          groupKey: groupKeyExpr,
          groupLabel: groupLabelExpr,
          totalCount: sql<number>`COUNT(*)::int`,
          validCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} <> 'INVALID')::int`,
          qualifiedCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} IN ('QUALIFIED', 'WON'))::int`,
          wonCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON')::int`,
          pricedWonCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON' AND ${leads.dealAmountCents} IS NOT NULL AND ${leads.dealAmountCents} > 0)::int`,
          totalDealAmountCents: sql<string>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON' AND ${leads.dealAmountCents} IS NOT NULL AND ${leads.dealAmountCents} > 0), 0)::bigint`,
          degradedCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.handoffState} = 'DEGRADED')::int`,
          overdueCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} IN ('NEW', 'CONTACTING', 'QUALIFIED') AND ${leads.nextFollowUpAt} IS NOT NULL AND ${leads.nextFollowUpAt} <= NOW())::int`,
          needsAttentionCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.handoffState} = 'DEGRADED' OR (${leads.status} IN ('NEW', 'CONTACTING', 'QUALIFIED') AND ${leads.nextFollowUpAt} IS NOT NULL AND ${leads.nextFollowUpAt} <= NOW()))::int`,
        })
        .from(leads)
        .where(and(...baseConds))
        .groupBy(groupKeyExpr),
      tx
        .select({
          reason: leads.lostReason,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(leads)
        .where(and(...baseConds, eq(leads.status, 'LOST'), isNotNull(leads.lostReason)))
        .groupBy(leads.lostReason)
        .orderBy(sql`COUNT(*) DESC`),
      tx
        .select({
          reason: leads.invalidReason,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(leads)
        .where(and(...baseConds, eq(leads.status, 'INVALID'), isNotNull(leads.invalidReason)))
        .groupBy(leads.invalidReason)
        .orderBy(sql`COUNT(*) DESC`),
    ]);

    return {
      groups: groupRows.map((r) => ({
        groupKey: r.groupKey,
        groupLabel: r.groupLabel,
        totalCount: Number(r.totalCount),
        validCount: Number(r.validCount),
        qualifiedCount: Number(r.qualifiedCount),
        wonCount: Number(r.wonCount),
        pricedWonCount: Number(r.pricedWonCount),
        totalDealAmountCents: Number(r.totalDealAmountCents ?? 0),
        degradedCount: Number(r.degradedCount),
        overdueCount: Number(r.overdueCount),
        needsAttentionCount: Number(r.needsAttentionCount),
      })),
      lostReasons: lostRows.flatMap((r) => (r.reason ? [{ reason: r.reason, count: Number(r.count) }] : [])),
      invalidReasons: invalidRows.flatMap((r) => (r.reason ? [{ reason: r.reason, count: Number(r.count) }] : [])),
    };
  },

  /** 租户内：拉取待 SLA 未首响与预约到期的候选线索（SQL 层直接过滤 24h 冷却期并按时间升序避免饥饿） */
  async listSlaAndFollowUpCandidates(
    tx: TenantTx,
    tenantId: TenantId,
    now: Date,
    limit = 200,
    cooldownMs = 24 * 60 * 60 * 1000,
  ): Promise<{ readonly unfollowedNew: LeadRow[]; readonly dueFollowUp: LeadRow[] }> {
    const scope = createTenantScope(tx, tenantId);
    const cooldownBefore = new Date(now.getTime() - cooldownMs);
    const [unfollowedNew, dueFollowUp] = await Promise.all([
      scope
        .selectFrom(
          leads,
          isNull(leads.deletedAt),
          eq(leads.status, 'NEW'),
          isNull(leads.lastFollowedAt),
          slaDue(now),
          or(isNull(leads.slaAlertedAt), lte(leads.slaAlertedAt, cooldownBefore))!,
        )
        .orderBy(asc(leads.firstTouchAt))
        .limit(limit),
      scope
        .selectFrom(
          leads,
          isNull(leads.deletedAt),
          inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']),
          isNotNull(leads.nextFollowUpAt),
          lte(leads.nextFollowUpAt, now),
          or(isNull(leads.followupAlertedAt), lte(leads.followupAlertedAt, cooldownBefore))!,
        )
        .orderBy(asc(leads.nextFollowUpAt))
        .limit(limit),
    ]);
    return { unfollowedNew, dueFollowUp };
  },

  /** job-worker 两段式扫描第一段：拉取存在待巡检线索的租户 ID 列表（PlatformTx，过滤 24h 冷却期避免饥饿） */
  async listSlaCandidateTenantsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 200,
    cooldownMs = 24 * 60 * 60 * 1000,
    afterTenantId?: TenantId,
  ): Promise<TenantId[]> {
    const cooldownBefore = new Date(now.getTime() - cooldownMs);
    const slaConds = [
      isNull(leads.deletedAt),
      eq(leads.status, 'NEW'),
      isNull(leads.lastFollowedAt),
      slaDue(now),
      or(isNull(leads.slaAlertedAt), lte(leads.slaAlertedAt, cooldownBefore)),
    ];
    const followConds = [
      isNull(leads.deletedAt),
      inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']),
      isNotNull(leads.nextFollowUpAt),
      lte(leads.nextFollowUpAt, now),
      or(isNull(leads.followupAlertedAt), lte(leads.followupAlertedAt, cooldownBefore)),
    ];
    if (afterTenantId) {
      slaConds.push(gt(leads.tenantId, afterTenantId));
      followConds.push(gt(leads.tenantId, afterTenantId));
    }
    const [slaRows, followRows] = await Promise.all([
      tx
        .selectDistinct({ tenantId: leads.tenantId })
        .from(leads)
        .where(and(...slaConds))
        .orderBy(asc(leads.tenantId))
        .limit(limit),
      tx
        .selectDistinct({ tenantId: leads.tenantId })
        .from(leads)
        .where(and(...followConds))
        .orderBy(asc(leads.tenantId))
        .limit(limit),
    ]);
    const set = new Set<TenantId>();
    for (const r of slaRows) set.add(r.tenantId as TenantId);
    for (const r of followRows) set.add(r.tenantId as TenantId);
    return Array.from(set).sort().slice(0, limit);
  },

  /** 批量更新防漏单播报冷却时间 */
  async markAlertedBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly slaLeadIds?: readonly LeadId[];
      readonly followUpLeadIds?: readonly LeadId[];
      readonly now: Date;
    },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    if (input.slaLeadIds && input.slaLeadIds.length > 0) {
      await scope.update(
        leads,
        { slaAlertedAt: input.now, updatedAt: input.now },
        inArray(leads.id, [...input.slaLeadIds]),
      );
    }
    if (input.followUpLeadIds && input.followUpLeadIds.length > 0) {
      await scope.update(
        leads,
        { followupAlertedAt: input.now, updatedAt: input.now },
        inArray(leads.id, [...input.followUpLeadIds]),
      );
    }
  },

  /**
   * 931 追爆作品级批量归因聚合查询（单次查询杜绝 N+1）：
   * - 保留 qualifiedCount（status IN ('QUALIFIED','WON')），新增 intentACount（intentLevel = 'A' 独立去重）
   * - 仅统计同门店、30 天左闭右开、成交前末次有效触达独占归属（首次 WON 后不迁移）
   */
  async queryViralAttributionMetricsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly sourceObjectIds: readonly string[];
      readonly publishedWindows?: ReadonlyArray<{
        readonly sourceObjectId: string;
        readonly publishedAt: Date;
      }>;
    },
  ): Promise<
    Array<{
      readonly sourceObjectId: string;
      readonly leadCount: number;
      readonly qualifiedCount: number;
      readonly intentACount: number;
      readonly wonDealCount: number;
      readonly wonAmountCents: number | null;
    }>
  > {
    const uniqueIds = [...new Set(input.sourceObjectIds.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const windowMap = new Map<string, Date>();
    for (const w of input.publishedWindows ?? []) {
      if (w.sourceObjectId) windowMap.set(w.sourceObjectId, w.publishedAt);
    }

    const conds: SQL[] = [
      eq(leads.tenantId, tenantId),
      isNull(leads.deletedAt),
      eq(leads.lastTouchObjectType, 'VIRAL_WORK'),
      sql`${leads.status} <> 'INVALID'`,
    ];
    if (input.storeId) {
      conds.push(eq(leads.storeId, input.storeId));
    }

    // AC-21/23：按作品发布时间执行 [publishedAt, publishedAt + 30d) 左闭右开窗口过滤线索、高意向与成交
    if (windowMap.size > 0) {
      const perObjectConds: SQL[] = uniqueIds.map((id) => {
        const pubAt = windowMap.get(id);
        if (!pubAt) return eq(leads.lastTouchObjectId, id);
        const endAt = new Date(pubAt.getTime() + 30 * 86_400_000);
        return and(
          eq(leads.lastTouchObjectId, id),
          gte(leads.lastTouchAt, pubAt),
          lt(leads.lastTouchAt, endAt),
        )!;
      });
      conds.push(or(...perObjectConds)!);
    } else {
      conds.push(inArray(leads.lastTouchObjectId, uniqueIds));
    }

    // R2-P1-6 / AC-23：成交 30 天左闭右开窗必须按作品 publishedAt 判断（[publishedAt, publishedAt + 30d)）
    const wonWindowCond: SQL =
      windowMap.size > 0
        ? or(
            ...uniqueIds.map((id) => {
              const pubAt = windowMap.get(id);
              if (!pubAt) {
                return and(
                  eq(leads.lastTouchObjectId, id),
                  sql`(${leads.wonAt} IS NULL OR ${leads.wonAt} < ${leads.lastTouchAt} + interval '30 days')`,
                )!;
              }
              const endAt = new Date(pubAt.getTime() + 30 * 86_400_000);
              return and(
                eq(leads.lastTouchObjectId, id),
                sql`(${leads.wonAt} IS NULL OR (${leads.wonAt} >= ${pubAt} AND ${leads.wonAt} < ${endAt}))`,
              )!;
            }),
          )!
        : sql`(${leads.wonAt} IS NULL OR ${leads.wonAt} < ${leads.lastTouchAt} + interval '30 days')`;

    const rows = await tx
      .select({
        sourceObjectId: leads.lastTouchObjectId,
        leadCount: sql<number>`COUNT(*)::int`,
        qualifiedCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} IN ('QUALIFIED', 'WON'))::int`,
        intentACount: sql<number>`COUNT(*) FILTER (WHERE ${leads.intentLevel} = 'A')::int`,
        wonDealCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON' AND ${wonWindowCond})::int`,
        pricedWonCount: sql<number>`COUNT(*) FILTER (WHERE ${leads.status} = 'WON' AND ${leads.dealAmountCents} IS NOT NULL AND ${leads.dealAmountCents} > 0 AND ${wonWindowCond})::int`,
        wonAmountCents: sql<string>`COALESCE(SUM(${leads.dealAmountCents}) FILTER (WHERE ${leads.status} = 'WON' AND ${leads.dealAmountCents} IS NOT NULL AND ${leads.dealAmountCents} > 0 AND ${wonWindowCond}), 0)::bigint`,
      })
      .from(leads)
      .where(and(...conds))
      .groupBy(leads.lastTouchObjectId);

    return rows
      .filter((r) => Boolean(r.sourceObjectId))
      .map((r) => ({
        sourceObjectId: r.sourceObjectId!,
        leadCount: Number(r.leadCount),
        qualifiedCount: Number(r.qualifiedCount),
        intentACount: Number(r.intentACount),
        wonDealCount: Number(r.wonDealCount),
        wonAmountCents: Number(r.pricedWonCount) > 0 ? Number(r.wonAmountCents ?? 0) : null,
      }));
  },
};
