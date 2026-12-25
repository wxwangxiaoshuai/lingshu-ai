import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LeadId,
  type StoreId,
  type TenantId,
  type UserId,
  type WecomConnectionId,
  type WecomContactSyncRunId,
  type WecomContactSyncStatus,
  type WecomFeedbackInsightId,
  type WecomFeedbackKind,
  type WecomFeedbackStatus,
  type WecomFeedbackTarget,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomContactIdentities } from '../schema/wecom.js';
import {
  wecomContactSyncRuns,
  wecomFeedbackInsights,
  type WecomAppliedFeedbackRecord,
  type WecomContactSyncRunRow,
  type WecomFeedbackInsightRow,
} from '../schema/wecom-nurture.js';

export interface SyncedContactUpsertItem {
  readonly externalUserId: string;
  readonly unionid: string | null;
  readonly nickname: string;
  readonly avatarUrl: string | null;
  readonly followWecomUserId: string;
  readonly corpTagIds: readonly string[];
  readonly leadId?: LeadId | null;
}

/** 企微存量同步与私域盲区洞察仓储（强制显式 tenantId，禁 N+1 逐条循环） */
export const wecomNurtureSyncRepository = {
  async createSyncRun(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly triggerSource: 'MANUAL' | 'DAILY_CRON';
      readonly filterTagIds: readonly string[];
      readonly memberUserIds: readonly string[];
      readonly maxCap?: number;
      readonly createdByUserId?: UserId | null;
    },
  ): Promise<WecomContactSyncRunRow> {
    const now = new Date();
    const [row] = await tx
      .insert(wecomContactSyncRuns)
      .values({
        id: IdFactory.wecomContactSyncRun(),
        tenantId,
        connectionId: input.connectionId,
        triggerSource: input.triggerSource,
        filterTagIdsJson: [...input.filterTagIds],
        status: 'RUNNING',
        memberUserIdsJson: [...input.memberUserIds],
        maxCap: input.maxCap ?? 5000,
        startedAt: now,
        createdByUserId: input.createdByUserId ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async findSyncRunById(
    tx: TenantTx,
    tenantId: TenantId,
    runId: WecomContactSyncRunId,
  ): Promise<WecomContactSyncRunRow | null> {
    const [row] = await tx
      .select()
      .from(wecomContactSyncRuns)
      .where(tenantWhere(wecomContactSyncRuns, tenantId, eq(wecomContactSyncRuns.id, runId)))
      .limit(1);
    return row ?? null;
  },

  async findLatestSyncRun(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId?: WecomConnectionId,
  ): Promise<WecomContactSyncRunRow | null> {
    const conds = connectionId ? [eq(wecomContactSyncRuns.connectionId, connectionId)] : [];
    const [row] = await tx
      .select()
      .from(wecomContactSyncRuns)
      .where(tenantWhere(wecomContactSyncRuns, tenantId, ...conds))
      .orderBy(desc(wecomContactSyncRuns.createdAt))
      .limit(1);
    return row ?? null;
  },

  /** 乐观条件推进游标与计数：仅更新 RUNNING/PAUSED_RATE_LIMIT，防覆写已撤权 CANCELLED（P1-05） */
  async updateSyncProgressIfActive(
    tx: TenantTx,
    tenantId: TenantId,
    runId: WecomContactSyncRunId,
    patch: {
      readonly status?: WecomContactSyncStatus;
      readonly cursorMemberIdx?: number;
      readonly cursorNextPage?: string | null;
      readonly syncedDelta?: number;
      readonly mergedDelta?: number;
      readonly skippedDelta?: number;
      readonly retryCount?: number;
      readonly nextRetryAt?: Date | null;
      readonly lastErrorCode?: string | null;
      readonly finishedAt?: Date | null;
    },
  ): Promise<WecomContactSyncRunRow | null> {
    const now = new Date();
    const [row] = await tx
      .update(wecomContactSyncRuns)
      .set({
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.cursorMemberIdx !== undefined ? { cursorMemberIdx: patch.cursorMemberIdx } : {}),
        ...(patch.cursorNextPage !== undefined ? { cursorNextPage: patch.cursorNextPage } : {}),
        ...(patch.syncedDelta ? { syncedCount: sql`${wecomContactSyncRuns.syncedCount} + ${patch.syncedDelta}` } : {}),
        ...(patch.mergedDelta ? { mergedCount: sql`${wecomContactSyncRuns.mergedCount} + ${patch.mergedDelta}` } : {}),
        ...(patch.skippedDelta ? { skippedCount: sql`${wecomContactSyncRuns.skippedCount} + ${patch.skippedDelta}` } : {}),
        ...(patch.retryCount !== undefined ? { retryCount: patch.retryCount } : {}),
        ...(patch.nextRetryAt !== undefined ? { nextRetryAt: patch.nextRetryAt } : {}),
        ...(patch.lastErrorCode !== undefined ? { lastErrorCode: patch.lastErrorCode } : {}),
        ...(patch.finishedAt !== undefined ? { finishedAt: patch.finishedAt } : {}),
        updatedAt: now,
      })
      .where(
        tenantWhere(
          wecomContactSyncRuns,
          tenantId,
          eq(wecomContactSyncRuns.id, runId),
          inArray(wecomContactSyncRuns.status, ['RUNNING', 'PAUSED_RATE_LIMIT']),
        ),
      )
      .returning();
    return row ?? null;
  },

  /** 解绑/撤权短事务内直接取消全部活跃同步任务 */
  async cancelActiveSyncRunsByConnection(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    now: Date = new Date(),
  ): Promise<number> {
    const rows = await tx
      .update(wecomContactSyncRuns)
      .set({
        status: 'CANCELLED',
        lastErrorCode: 'WECOM_CONNECTION_INACTIVE',
        finishedAt: now,
        updatedAt: now,
      })
      .where(
        tenantWhere(
          wecomContactSyncRuns,
          tenantId,
          eq(wecomContactSyncRuns.connectionId, connectionId),
          inArray(wecomContactSyncRuns.status, ['RUNNING', 'PAUSED_RATE_LIMIT']),
        ),
      )
      .returning({ id: wecomContactSyncRuns.id });
    return rows.length;
  },

  /**
   * 批量写入/更新同步拉取的外部联系人身份（P1-4J 防 N+1：单页 <=100 按 externalUserId 排序，一次性批量 SQL）
   * 同时按 contactExternalUserId 与非空 unionid 查重归并，避免 930 客服老客撞 uq_wecom_identity_tenant_unionid 被丢弃。
   * 同步重置 isDeletedByCustomer = false。
   */
  async upsertSyncedContactsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    items: readonly SyncedContactUpsertItem[],
    now: Date = new Date(),
  ): Promise<Map<string, { readonly id: string; readonly leadId: LeadId | null }>> {
    const result = new Map<string, { readonly id: string; readonly leadId: LeadId | null }>();
    if (items.length === 0) return result;
    // 同页先按 externalUserId 聚合多销售跟进人集合，防止共客覆写
    const dedupMap = new Map<string, SyncedContactUpsertItem & { readonly followUserIds: string[] }>();
    for (const item of items) {
      const prev = dedupMap.get(item.externalUserId);
      if (!prev) {
        dedupMap.set(item.externalUserId, { ...item, followUserIds: [item.followWecomUserId] });
      } else {
        const followSet = new Set([...prev.followUserIds, item.followWecomUserId]);
        const tagSet = new Set([...prev.corpTagIds, ...item.corpTagIds]);
        dedupMap.set(item.externalUserId, {
          ...prev,
          unionid: prev.unionid ?? item.unionid,
          nickname: prev.nickname !== '微信客户' ? prev.nickname : item.nickname,
          avatarUrl: prev.avatarUrl ?? item.avatarUrl,
          corpTagIds: [...tagSet],
          leadId: prev.leadId ?? item.leadId,
          followUserIds: [...followSet],
        });
      }
    }
    const sorted = [...dedupMap.values()].sort((a, b) => a.externalUserId.localeCompare(b.externalUserId));
    const extIds = sorted.map((i) => i.externalUserId);
    const unionids = [...new Set(sorted.map((i) => i.unionid).filter((u): u is string => Boolean(u)))];

    const matchCondition =
      unionids.length > 0
        ? or(
            inArray(wecomContactIdentities.contactExternalUserId, extIds),
            inArray(wecomContactIdentities.unionid, unionids),
          )
        : inArray(wecomContactIdentities.contactExternalUserId, extIds);

    const existingRows = await tx
      .select({
        id: wecomContactIdentities.id,
        contactExternalUserId: wecomContactIdentities.contactExternalUserId,
        unionid: wecomContactIdentities.unionid,
        leadId: wecomContactIdentities.leadId,
        followWecomUserIdsJson: wecomContactIdentities.followWecomUserIdsJson,
      })
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          matchCondition,
        ),
      );
    const existingByExt = new Map<string, (typeof existingRows)[number]>();
    const existingByUnionid = new Map<string, (typeof existingRows)[number]>();
    for (const r of existingRows) {
      if (r.contactExternalUserId) existingByExt.set(r.contactExternalUserId, r);
      if (r.unionid) existingByUnionid.set(r.unionid, r);
    }

    const toInsert: Array<SyncedContactUpsertItem & { readonly followUserIds: string[] }> = [];
    const toUpdate: Array<{
      readonly item: SyncedContactUpsertItem & { readonly followUserIds: string[] };
      readonly existing: (typeof existingRows)[number];
    }> = [];
    const claimedRowIds = new Set<string>();
    for (const item of sorted) {
      const matched =
        existingByExt.get(item.externalUserId) ?? (item.unionid ? existingByUnionid.get(item.unionid) : undefined);
      if (matched && !claimedRowIds.has(matched.id)) {
        claimedRowIds.add(matched.id);
        toUpdate.push({ item, existing: matched });
      } else if (!matched) {
        toInsert.push(item);
      }
    }

    if (toInsert.length > 0) {
      const inserted = await tx
        .insert(wecomContactIdentities)
        .values(
          toInsert.map((i) => ({
            id: IdFactory.wecomContactIdentity(),
            tenantId,
            connectionId,
            unionid: i.unionid,
            contactExternalUserId: i.externalUserId,
            nickname: i.nickname || '微信客户',
            avatarUrl: i.avatarUrl,
            followWecomUserId: i.followWecomUserId,
            followWecomUserIdsJson: i.followUserIds,
            isFriend: true,
            leadId: i.leadId ?? null,
            corpTagIdsJson: [...i.corpTagIds],
            contactSyncedAt: now,
            isDeletedByCustomer: false,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing()
        .returning({
          id: wecomContactIdentities.id,
          contactExternalUserId: wecomContactIdentities.contactExternalUserId,
          leadId: wecomContactIdentities.leadId,
        });
      for (const r of inserted) {
        if (r.contactExternalUserId) {
          result.set(r.contactExternalUserId, { id: r.id, leadId: r.leadId });
        }
      }
    }

    if (toUpdate.length > 0) {
      const valuesSql = sql.join(
        toUpdate.map(({ item: i, existing }) => {
          const unionOwner = i.unionid ? existingByUnionid.get(i.unionid) : undefined;
          const safeUnionid = unionOwner && unionOwner.id !== existing.id ? null : i.unionid;
          const mergedFollows = [...new Set([...(existing.followWecomUserIdsJson ?? []), ...i.followUserIds])];
          return sql`(${existing.id}, ${i.externalUserId}, ${safeUnionid}, ${i.nickname || '微信客户'}, ${i.avatarUrl}, ${i.followWecomUserId}, ${JSON.stringify(mergedFollows)}::jsonb, ${JSON.stringify(i.corpTagIds)}::jsonb, ${i.leadId ?? null})`;
        }),
        sql`, `,
      );
      await tx.execute(sql`
        UPDATE wecom_contact_identities AS t
        SET
          contact_external_userid = COALESCE(v.ext_id, t.contact_external_userid),
          unionid = COALESCE(v.unionid, t.unionid),
          nickname = v.nickname,
          avatar_url = COALESCE(v.avatar_url, t.avatar_url),
          follow_wecom_userid = v.follow_userid,
          follow_wecom_userids_json = v.follow_userids,
          is_friend = true,
          corp_tag_ids_json = v.corp_tags,
          lead_id = COALESCE(v.lead_id, t.lead_id),
          contact_synced_at = ${now},
          is_deleted_by_customer = false,
          updated_at = ${now}
        FROM (VALUES ${valuesSql}) AS v(row_id, ext_id, unionid, nickname, avatar_url, follow_userid, follow_userids, corp_tags, lead_id)
        WHERE t.tenant_id = ${tenantId}
          AND t.connection_id = ${connectionId}
          AND t.id = v.row_id
      `);
      for (const { item, existing } of toUpdate) {
        result.set(item.externalUserId, { id: existing.id, leadId: item.leadId ?? existing.leadId });
      }
    }
    return result;
  },

  /** 平台只读扫描僵尸 RUNNING（>5m）或到期 PAUSED_RATE_LIMIT 同步任务 */
  async listStaleSyncRunsPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    now: Date,
    limit = 100,
  ): Promise<readonly Pick<WecomContactSyncRunRow, 'id' | 'tenantId' | 'connectionId' | 'status' | 'retryCount' | 'nextRetryAt'>[]> {
    return tx
      .select({
        id: wecomContactSyncRuns.id,
        tenantId: wecomContactSyncRuns.tenantId,
        connectionId: wecomContactSyncRuns.connectionId,
        status: wecomContactSyncRuns.status,
        retryCount: wecomContactSyncRuns.retryCount,
        nextRetryAt: wecomContactSyncRuns.nextRetryAt,
      })
      .from(wecomContactSyncRuns)
      .where(
        sql`(
          (${wecomContactSyncRuns.status} = 'RUNNING' AND ${wecomContactSyncRuns.updatedAt} < ${staleBefore})
          OR (${wecomContactSyncRuns.status} = 'PAUSED_RATE_LIMIT' AND (${wecomContactSyncRuns.nextRetryAt} IS NULL OR ${wecomContactSyncRuns.nextRetryAt} <= ${now}))
        )`,
      )
      .orderBy(asc(wecomContactSyncRuns.updatedAt))
      .limit(limit);
  },

  /** 盲区与抗拒点洞察写入/查询/状态收敛 */
  async upsertFeedbackInsightsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly storeId: StoreId | null;
      readonly kind: WecomFeedbackKind;
      readonly clusterFingerprint: string;
      readonly windowStartAt: Date;
      readonly windowEndAt: Date;
      readonly title: string;
      readonly hitCount: number;
      readonly maskedSampleQuotes: readonly string[];
      readonly suggestedTarget: WecomFeedbackTarget;
      readonly suggestedTitle: string;
      readonly suggestedContent: string;
    }[],
  ): Promise<WecomFeedbackInsightRow[]> {
    if (items.length === 0) return [];
    const now = new Date();
    const rows = await tx
      .insert(wecomFeedbackInsights)
      .values(
        items.map((item) => ({
          id: IdFactory.wecomFeedbackInsight(),
          tenantId,
          storeId: item.storeId,
          kind: item.kind,
          clusterFingerprint: item.clusterFingerprint,
          windowStartAt: item.windowStartAt,
          windowEndAt: item.windowEndAt,
          title: item.title,
          hitCount: item.hitCount,
          maskedSampleQuotesJson: [...item.maskedSampleQuotes],
          suggestedTarget: item.suggestedTarget,
          suggestedTitle: item.suggestedTitle,
          suggestedContent: item.suggestedContent,
          status: 'PENDING' as const,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [
          wecomFeedbackInsights.tenantId,
          wecomFeedbackInsights.kind,
          wecomFeedbackInsights.clusterFingerprint,
          wecomFeedbackInsights.windowEndAt,
        ],
        set: {
          title: sql`EXCLUDED.title`,
          hitCount: sql`EXCLUDED.hit_count`,
          maskedSampleQuotesJson: sql`EXCLUDED.masked_sample_quotes_json`,
          suggestedTitle: sql`EXCLUDED.suggested_title`,
          suggestedContent: sql`EXCLUDED.suggested_content`,
          updatedAt: now,
        },
      })
      .returning();
    return rows;
  },

  async listFeedbackInsights(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly windowSince?: Date;
      readonly status?: WecomFeedbackStatus;
      readonly kind?: WecomFeedbackKind;
      readonly storeIds?: readonly StoreId[];
      readonly includePendingSidebarCandidates?: boolean;
      readonly limit?: number;
    },
  ): Promise<WecomFeedbackInsightRow[]> {
    const conds = [];
    if (filter.status) conds.push(eq(wecomFeedbackInsights.status, filter.status));
    if (filter.kind) conds.push(eq(wecomFeedbackInsights.kind, filter.kind));
    if (filter.storeIds && filter.storeIds.length > 0) {
      conds.push(
        or(
          sql`${wecomFeedbackInsights.storeId} IS NULL`,
          inArray(wecomFeedbackInsights.storeId, [...filter.storeIds]),
        )!,
      );
    }
    if (filter.windowSince) {
      if (filter.includePendingSidebarCandidates) {
        // 超 7 天未审侧边栏候选始终不隐藏（R4-P1-8）
        conds.push(
          or(
            sql`${wecomFeedbackInsights.windowEndAt} >= ${filter.windowSince}`,
            and(
              eq(wecomFeedbackInsights.kind, 'SIDEBAR_QA_CANDIDATE'),
              eq(wecomFeedbackInsights.status, 'PENDING'),
            ),
          )!,
        );
      } else {
        conds.push(sql`${wecomFeedbackInsights.windowEndAt} >= ${filter.windowSince}`);
      }
    }
    return tx
      .select()
      .from(wecomFeedbackInsights)
      .where(tenantWhere(wecomFeedbackInsights, tenantId, ...conds))
      .orderBy(desc(wecomFeedbackInsights.hitCount), desc(wecomFeedbackInsights.createdAt))
      .limit(filter.limit ?? 50);
  },

  /** 单独列出待审侧边栏候选（命中稀疏部分索引，防 LITE 或大租户被 hitCount DESC 截断，R4-P1-8） */
  async listPendingSidebarCandidates(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: { readonly storeIds?: readonly StoreId[]; readonly limit?: number },
  ): Promise<WecomFeedbackInsightRow[]> {
    const conds = [
      eq(wecomFeedbackInsights.kind, 'SIDEBAR_QA_CANDIDATE'),
      eq(wecomFeedbackInsights.status, 'PENDING'),
    ];
    if (filter?.storeIds && filter.storeIds.length > 0) {
      conds.push(
        or(
          sql`${wecomFeedbackInsights.storeId} IS NULL`,
          inArray(wecomFeedbackInsights.storeId, [...filter.storeIds]),
        )!,
      );
    }
    return tx
      .select()
      .from(wecomFeedbackInsights)
      .where(tenantWhere(wecomFeedbackInsights, tenantId, ...conds))
      .orderBy(desc(wecomFeedbackInsights.createdAt))
      .limit(filter?.limit ?? 50);
  },

  async createSidebarQaCandidate(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId | null;
      readonly clusterFingerprint: string;
      readonly title: string;
      readonly maskedSampleQuotes: readonly string[];
      readonly suggestedTitle: string;
      readonly suggestedContent: string;
      readonly submittedByWecomMemberId: string;
      readonly submittedByName: string;
      readonly now?: Date;
    },
  ): Promise<WecomFeedbackInsightRow> {
    const now = input.now ?? new Date();
    const [row] = await tx
      .insert(wecomFeedbackInsights)
      .values({
        id: IdFactory.wecomFeedbackInsight(),
        tenantId,
        storeId: input.storeId,
        kind: 'SIDEBAR_QA_CANDIDATE',
        clusterFingerprint: input.clusterFingerprint,
        windowStartAt: now,
        windowEndAt: now,
        title: input.title,
        hitCount: 1,
        maskedSampleQuotesJson: [...input.maskedSampleQuotes],
        suggestedTarget: 'KB_QA',
        suggestedTitle: input.suggestedTitle,
        suggestedContent: input.suggestedContent,
        status: 'PENDING',
        submittedByWecomMemberId: input.submittedByWecomMemberId,
        submittedByName: input.submittedByName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async findFeedbackInsightById(
    tx: TenantTx,
    tenantId: TenantId,
    insightId: WecomFeedbackInsightId,
  ): Promise<WecomFeedbackInsightRow | null> {
    const [row] = await tx
      .select()
      .from(wecomFeedbackInsights)
      .where(tenantWhere(wecomFeedbackInsights, tenantId, eq(wecomFeedbackInsights.id, insightId)))
      .limit(1);
    return row ?? null;
  },

  async recordFeedbackApplied(
    tx: TenantTx,
    tenantId: TenantId,
    insightId: WecomFeedbackInsightId,
    target: WecomFeedbackTarget,
    record: WecomAppliedFeedbackRecord,
  ): Promise<WecomFeedbackInsightRow | null> {
    const existing = await this.findFeedbackInsightById(tx, tenantId, insightId);
    if (!existing) return null;
    const merged: Partial<Record<WecomFeedbackTarget, WecomAppliedFeedbackRecord>> = {
      ...existing.appliedTargetsJson,
      [target]: record,
    };
    const [row] = await tx
      .update(wecomFeedbackInsights)
      .set({
        status: 'FEEDBACK_APPLIED',
        appliedTargetsJson: merged,
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomFeedbackInsights, tenantId, eq(wecomFeedbackInsights.id, insightId)))
      .returning();
    return row ?? null;
  },

  async markFeedbackIgnored(
    tx: TenantTx,
    tenantId: TenantId,
    insightId: WecomFeedbackInsightId,
  ): Promise<WecomFeedbackInsightRow | null> {
    const now = new Date();
    const [row] = await tx
      .update(wecomFeedbackInsights)
      .set({ status: 'IGNORED', ignoredAt: now, updatedAt: now })
      .where(tenantWhere(wecomFeedbackInsights, tenantId, eq(wecomFeedbackInsights.id, insightId)))
      .returning();
    return row ?? null;
  },
};
