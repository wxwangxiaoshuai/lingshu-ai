import { and, desc, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import {
  IdFactory,
  type LeadActivityActorType,
  type LeadActivityType,
  type LeadId,
  type LeadIntentLevel,
  type LeadStatus,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { leadActivities, leads, leadTouchpoints } from '../schema/lead.js';

export interface SilentWecomLeadRow {
  readonly leadId: LeadId;
  readonly storeId: StoreId;
  readonly customerName: string;
  readonly wecomExternalUserId: string;
  readonly intentLevel: LeadIntentLevel;
  readonly intentTag: string | null;
  readonly status: LeadStatus;
  readonly lastTouchAt: Date;
  readonly lastFollowedAt: Date | null;
  readonly contactNote: string | null;
}

/** 944 面向 928 私域养熟与反哺的批量只读与活动写入仓储（强制显式 tenantId，禁 N+1） */
export const leadNurtureRepository = {
  /** 批量按 wecomExternalUserId 查重（存量同步单页 <=100 人，一次性 IN 查询） */
  async findByWecomExternalUserIds(
    tx: TenantTx,
    tenantId: TenantId,
    externalUserIds: readonly string[],
  ): Promise<Map<string, { readonly id: LeadId; readonly storeId: StoreId }>> {
    const map = new Map<string, { readonly id: LeadId; readonly storeId: StoreId }>();
    if (externalUserIds.length === 0) return map;
    const rows = await tx
      .select({
        id: leads.id,
        storeId: leads.storeId,
        wecomExternalUserId: leads.wecomExternalUserId,
      })
      .from(leads)
      .where(
        tenantWhere(
          leads,
          tenantId,
          inArray(leads.wecomExternalUserId, [...externalUserIds]),
          isNull(leads.deletedAt),
        ),
      );
    for (const r of rows) {
      if (r.wecomExternalUserId) {
        map.set(r.wecomExternalUserId, { id: r.id as LeadId, storeId: r.storeId as StoreId });
      }
    }
    return map;
  },

  /** 批量插入新同步线索与触点（autoHandoff=false，单页 <=100 人仅 2 条 INSERT） */
  async insertSyncedLeadsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly storeId: StoreId;
      readonly customerName: string;
      readonly wecomExternalUserId: string;
      readonly idempotencyKey: string;
      readonly sourceChannel: string;
      readonly intentTag?: string | null;
      readonly touchedAt: Date;
    }[],
  ): Promise<Map<string, LeadId>> {
    const map = new Map<string, LeadId>();
    if (items.length === 0) return map;
    const now = new Date();
    const leadValues = items.map((item) => {
      const id = IdFactory.lead();
      map.set(item.wecomExternalUserId, id);
      return {
        id,
        tenantId,
        storeId: item.storeId,
        customerName: item.customerName || '微信客户',
        wecomExternalUserId: item.wecomExternalUserId,
        status: 'NEW' as const,
        intentLevel: 'B' as const,
        firstTouchChannel: item.sourceChannel,
        firstTouchAttributionMode: 'DIRECT' as const,
        firstTouchIntentTag: item.intentTag ?? null,
        firstTouchAt: item.touchedAt,
        lastTouchChannel: item.sourceChannel,
        lastTouchAttributionMode: 'DIRECT' as const,
        lastTouchIntentTag: item.intentTag ?? null,
        touchpointCount: 1,
        lastTouchAt: item.touchedAt,
        handoffState: 'NONE' as const,
        createdAt: now,
        updatedAt: now,
      };
    });
    await tx.insert(leads).values(leadValues);
    await tx
      .insert(leadTouchpoints)
      .values(
        items.map((item) => ({
          id: IdFactory.leadTouchpoint(),
          tenantId,
          leadId: map.get(item.wecomExternalUserId)!,
          storeId: item.storeId,
          idempotencyKey: item.idempotencyKey,
          sourceChannel: item.sourceChannel,
          attributionMode: 'DIRECT' as const,
          intentTag: item.intentTag ?? null,
          touchedAt: item.touchedAt,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();
    return map;
  },

  /** 查询静默企微线索（状态为 NEW/CONTACTING/QUALIFIED 且最后互动早于 cutoff） */
  async listSilentWecomLeads(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly intentLevels?: readonly LeadIntentLevel[];
      readonly silentBefore: Date;
      readonly limit?: number;
    },
  ): Promise<SilentWecomLeadRow[]> {
    const conds = [
      isNull(leads.deletedAt),
      isNotNull(leads.wecomExternalUserId),
      inArray(leads.status, ['NEW', 'CONTACTING', 'QUALIFIED']),
      lte(leads.lastTouchAt, input.silentBefore),
    ];
    if (input.storeId) conds.push(eq(leads.storeId, input.storeId));
    if (input.intentLevels && input.intentLevels.length > 0) {
      conds.push(inArray(leads.intentLevel, [...input.intentLevels]));
    }
    const rows = await tx
      .select({
        id: leads.id,
        storeId: leads.storeId,
        customerName: leads.customerName,
        wecomExternalUserId: leads.wecomExternalUserId,
        intentLevel: leads.intentLevel,
        lastTouchIntentTag: leads.lastTouchIntentTag,
        status: leads.status,
        lastTouchAt: leads.lastTouchAt,
        lastFollowedAt: leads.lastFollowedAt,
        contactNote: leads.contactNote,
      })
      .from(leads)
      .where(tenantWhere(leads, tenantId, ...conds))
      .orderBy(desc(leads.lastTouchAt))
      .limit(input.limit ?? 500);
    return rows.map((r) => ({
      leadId: r.id as LeadId,
      storeId: r.storeId as StoreId,
      customerName: r.customerName,
      wecomExternalUserId: r.wecomExternalUserId!,
      intentLevel: r.intentLevel,
      intentTag: r.lastTouchIntentTag,
      status: r.status,
      lastTouchAt: r.lastTouchAt,
      lastFollowedAt: r.lastFollowedAt,
      contactNote: r.contactNote,
    }));
  },

  /** 批量写入 928 养熟活动到 /crm 线索时间轴 */
  async insertActivitiesBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly leadId: LeadId;
      readonly activityType: LeadActivityType;
      readonly actorType: LeadActivityActorType;
      readonly actorId: string;
      readonly actorName: string;
      readonly summary: string;
      readonly payloadJson?: Record<string, unknown>;
    }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const now = new Date();
    await tx.insert(leadActivities).values(
      items.map((item) => ({
        id: IdFactory.leadActivity(),
        tenantId,
        leadId: item.leadId,
        activityType: item.activityType,
        actorType: item.actorType,
        actorId: item.actorId,
        actorName: item.actorName,
        summary: item.summary,
        payloadJson: item.payloadJson ?? {},
        createdAt: now,
      })),
    );
  },

  /** 批量查指定线索在某时间点后是否发生状态前移或新互动（用于 72h 唤醒归因） */
  async listLeadActivitiesAfterBatch(
    tx: TenantTx,
    tenantId: TenantId,
    leadIds: readonly LeadId[],
    since: Date,
  ): Promise<readonly { readonly leadId: LeadId; readonly activityType: LeadActivityType; readonly createdAt: Date }[]> {
    if (leadIds.length === 0) return [];
    const rows = await tx
      .select({
        leadId: leadActivities.leadId,
        activityType: leadActivities.activityType,
        createdAt: leadActivities.createdAt,
      })
      .from(leadActivities)
      .where(
        tenantWhere(
          leadActivities,
          tenantId,
          inArray(leadActivities.leadId, [...leadIds]),
          gte(leadActivities.createdAt, since),
        ),
      );
    return rows.map((r) => ({
      leadId: r.leadId as LeadId,
      activityType: r.activityType,
      createdAt: r.createdAt,
    }));
  },

  /** 查询近 N 天 LOST 线索抗拒原因与备注（用于 928 私域盲区与抗拒点聚类） */
  async listLostLeadsForFeedback(
    tx: TenantTx,
    tenantId: TenantId,
    since: Date,
    limit = 200,
  ): Promise<
    readonly {
      readonly leadId: LeadId;
      readonly storeId: StoreId;
      readonly lostReason: string | null;
      readonly closeNote: string | null;
      readonly updatedAt: Date;
    }[]
  > {
    const rows = await tx
      .select({
        id: leads.id,
        storeId: leads.storeId,
        lostReason: leads.lostReason,
        closeNote: leads.closeNote,
        updatedAt: leads.updatedAt,
      })
      .from(leads)
      .where(
        tenantWhere(
          leads,
          tenantId,
          eq(leads.status, 'LOST'),
          isNull(leads.deletedAt),
          gte(leads.updatedAt, since),
        ),
      )
      .orderBy(desc(leads.updatedAt))
      .limit(limit);
    return rows.map((r) => ({
      leadId: r.id as LeadId,
      storeId: r.storeId as StoreId,
      lostReason: r.lostReason,
      closeNote: r.closeNote,
      updatedAt: r.updatedAt,
    }));
  },
};
