import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import {
  IdFactory,
  type CommentActionStatus,
  type CommentBatchStatus,
  type CommentLeadItemId,
  type CommentReplyMode,
  type CommentScanBatchId,
  type CommentScanMode,
  type DesktopExecutionId,
  type DesktopSlotId,
  type LeadId,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  commentLeadItems,
  commentMiningPreferences,
  commentScanBatches,
  type CommentLeadItemRow,
  type CommentMiningPrefRow,
  type CommentScanBatchRow,
  type NewCommentLeadItemRow,
  type NewCommentScanBatchRow,
} from '../schema/comment-mining.js';

export type {
  CommentLeadItemRow,
  CommentMiningPrefRow,
  CommentScanBatchRow,
  NewCommentLeadItemRow,
  NewCommentScanBatchRow,
};

/**
 * Feature 924：公域评论区高意向线索挖掘仓储（强制显式 tenantId + createTenantScope）
 */
export const commentMiningRepository = {
  async insertBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<NewCommentScanBatchRow, 'tenantId'>,
  ): Promise<CommentScanBatchRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.insert(commentScanBatches, input).returning();
    return row!;
  },

  async findBatchById(
    tx: AnyDbTx,
    tenantId: TenantId,
    batchId: CommentScanBatchId,
  ): Promise<CommentScanBatchRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(commentScanBatches, eq(commentScanBatches.id, batchId)).limit(1);
    return rows[0] ?? null;
  },

  async findBatchByDesktopExecutionId(
    tx: AnyDbTx,
    tenantId: TenantId,
    desktopExecutionId: DesktopExecutionId,
  ): Promise<CommentScanBatchRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(commentScanBatches, eq(commentScanBatches.desktopExecutionId, desktopExecutionId))
      .limit(1);
    return rows[0] ?? null;
  },

  async listBatchesByRoutineRunId(
    tx: AnyDbTx,
    tenantId: TenantId,
    routineRunId: ProactiveRoutineRunId,
  ): Promise<CommentScanBatchRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(commentScanBatches, eq(commentScanBatches.routineRunId, routineRunId))
      .orderBy(desc(commentScanBatches.createdAt));
  },

  async listRecentRoutineBatches(
    tx: AnyDbTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    limit: number,
  ): Promise<CommentScanBatchRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(commentScanBatches, eq(commentScanBatches.routineId, routineId))
      .orderBy(desc(commentScanBatches.createdAt))
      .limit(limit);
  },

  /** 统计配额已用次数（明确排除 FAILED，保留 RUNNING / COMPLETED / PARTIAL_RISK） */
  async countQuotaUsage(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter: {
      readonly mode: CommentScanMode;
      readonly sinceUtc: Date | null;
      readonly triggerSource?: 'MANUAL' | 'ROUTINE';
    },
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const conds: SQL[] = [
      eq(commentScanBatches.mode, filter.mode),
      ne(commentScanBatches.status, 'FAILED'),
    ];
    if (filter.triggerSource) {
      conds.push(eq(commentScanBatches.triggerSource, filter.triggerSource));
    }
    if (filter.sinceUtc) {
      conds.push(gte(commentScanBatches.createdAt, filter.sinceUtc));
    }
    const [row] = await scope.tx
      .select({ cnt: sql<number>`count(*)::int` })
      .from(commentScanBatches)
      .where(scope.where(commentScanBatches, ...conds));
    return row?.cnt ?? 0;
  },

  async updateBatchSettlement(
    tx: TenantTx,
    tenantId: TenantId,
    batchId: CommentScanBatchId,
    patch: {
      readonly status: CommentBatchStatus;
      readonly workId?: string | null;
      readonly workTitle?: string;
      readonly workAuthorName?: string | null;
      readonly totalScanned: number;
      readonly newDedupedCount: number;
      readonly highIntentCount: number;
      readonly localHighCount: number;
      readonly mediumIntentCount: number;
      readonly lockedCount: number;
      readonly riskCircuitOpen: boolean;
      readonly atmosphereSummary?: string | null;
      readonly hookSuggestion?: string | null;
    },
  ): Promise<CommentScanBatchRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        commentScanBatches,
        {
          ...patch,
          updatedAt: new Date(),
        },
        eq(commentScanBatches.id, batchId),
      )
      .returning();
    return row ?? null;
  },

  /** 平台级守护任务：查找超过超时阈值仍处于 RUNNING 的僵死巡检批次（跨租户 PlatformTx） */
  async listTimedOutRunningBatchesPlatform(
    tx: PlatformTx,
    cutoff: Date,
    limit = 50,
    afterId?: CommentScanBatchId,
  ): Promise<CommentScanBatchRow[]> {
    const conds = [eq(commentScanBatches.status, 'RUNNING'), lt(commentScanBatches.createdAt, cutoff)];
    if (afterId) conds.push(gt(commentScanBatches.id, afterId));
    return tx
      .select()
      .from(commentScanBatches)
      .where(and(...conds))
      .orderBy(asc(commentScanBatches.id))
      .limit(limit);
  },

  /** 批量查询已存在的去重指纹集合 */
  async findExistingFingerprints(
    tx: AnyDbTx,
    tenantId: TenantId,
    fingerprints: readonly string[],
  ): Promise<Set<string>> {
    if (fingerprints.length === 0) return new Set();
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .select({ fp: commentLeadItems.dedupFingerprint })
      .from(commentLeadItems)
      .where(scope.where(commentLeadItems, inArray(commentLeadItems.dedupFingerprint, [...fingerprints])));
    return new Set(rows.map((r) => r.fp));
  },

  /** 批量幂等写入评论线索明细（并发唯一索引冲突时跳过） */
  async insertItemsIgnoreConflict(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly Omit<NewCommentLeadItemRow, 'tenantId'>[],
  ): Promise<CommentLeadItemRow[]> {
    if (items.length === 0) return [];
    const withTenant = items.map((item) => ({ ...item, tenantId }));
    return tx
      .insert(commentLeadItems)
      .values(withTenant)
      .onConflictDoNothing({ target: [commentLeadItems.tenantId, commentLeadItems.dedupFingerprint] })
      .returning();
  },

  async listItemsByBatchId(
    tx: AnyDbTx,
    tenantId: TenantId,
    batchId: CommentScanBatchId,
  ): Promise<CommentLeadItemRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(commentLeadItems, eq(commentLeadItems.batchId, batchId))
      .orderBy(desc(commentLeadItems.isLocalMatch), desc(commentLeadItems.likeCount), desc(commentLeadItems.createdAt));
  },

  async findItemsByIds(
    tx: AnyDbTx,
    tenantId: TenantId,
    itemIds: readonly CommentLeadItemId[],
  ): Promise<CommentLeadItemRow[]> {
    if (itemIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(commentLeadItems, inArray(commentLeadItems.id, [...itemIds]));
  },

  async findItemById(
    tx: AnyDbTx,
    tenantId: TenantId,
    itemId: CommentLeadItemId,
  ): Promise<CommentLeadItemRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(commentLeadItems, eq(commentLeadItems.id, itemId)).limit(1);
    return rows[0] ?? null;
  },

  async bindLeadId(
    tx: TenantTx,
    tenantId: TenantId,
    itemId: CommentLeadItemId,
    leadId: LeadId,
  ): Promise<CommentLeadItemRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(commentLeadItems, { leadId, updatedAt: new Date() }, eq(commentLeadItems.id, itemId))
      .returning();
    return row ?? null;
  },

  async updateItemActionStatus(
    tx: TenantTx,
    tenantId: TenantId,
    itemId: CommentLeadItemId,
    actionStatus: CommentActionStatus,
    repliedAt?: Date | null,
  ): Promise<CommentLeadItemRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        commentLeadItems,
        {
          actionStatus,
          ...(repliedAt !== undefined ? { repliedAt } : {}),
          updatedAt: new Date(),
        },
        eq(commentLeadItems.id, itemId),
      )
      .returning();
    return row ?? null;
  },

  async updateItemEditedReply(
    tx: TenantTx,
    tenantId: TenantId,
    itemId: CommentLeadItemId,
    editedReplyText: string,
    compliancePassed: boolean,
  ): Promise<CommentLeadItemRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        commentLeadItems,
        {
          editedReplyText,
          compliancePassed,
          updatedAt: new Date(),
        },
        eq(commentLeadItems.id, itemId),
      )
      .returning();
    return row ?? null;
  },

  /** 检索近 N 天内已回复且尚未合并企微归因的评论线索（供 7 天昵称软归因匹配） */
  async listRepliedUnmergedSince(
    tx: AnyDbTx,
    tenantId: TenantId,
    sinceUtc: Date,
    limit = 200,
  ): Promise<CommentLeadItemRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        commentLeadItems,
        eq(commentLeadItems.actionStatus, 'REPLIED'),
        gte(commentLeadItems.repliedAt, sinceUtc),
        isNull(commentLeadItems.mergedWecomLeadId),
      )
      .orderBy(desc(commentLeadItems.repliedAt))
      .limit(limit);
  },

  async markMergedWecomLead(
    tx: TenantTx,
    tenantId: TenantId,
    itemId: CommentLeadItemId,
    targetLeadId: LeadId,
  ): Promise<CommentLeadItemRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        commentLeadItems,
        { mergedWecomLeadId: targetLeadId, updatedAt: new Date() },
        eq(commentLeadItems.id, itemId),
      )
      .returning();
    return row ?? null;
  },

  async getPreferences(tx: AnyDbTx, tenantId: TenantId): Promise<CommentMiningPrefRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(commentMiningPreferences).limit(1);
    return rows[0] ?? null;
  },

  async upsertReplyMode(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly replyMode: CommentReplyMode;
      readonly riskAckedAt?: Date;
      readonly riskAckedByUserId?: UserId;
    },
  ): Promise<CommentMiningPrefRow> {
    const existing = await this.getPreferences(tx, tenantId);
    const now = new Date();
    if (!existing) {
      const scope = createTenantScope(tx, tenantId);
      const [inserted] = await scope.tx
        .insert(commentMiningPreferences)
        .values({
          id: IdFactory.commentMiningPref(),
          tenantId,
          replyMode: input.replyMode,
          prefillRiskAckedAt: input.riskAckedAt ?? null,
          prefillRiskAckedByUserId: input.riskAckedByUserId ?? null,
          patrolSlotIdsJson: [],
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return inserted!;
    }
    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(
        commentMiningPreferences,
        {
          replyMode: input.replyMode,
          ...(input.riskAckedAt ? { prefillRiskAckedAt: input.riskAckedAt } : {}),
          ...(input.riskAckedByUserId ? { prefillRiskAckedByUserId: input.riskAckedByUserId } : {}),
          updatedAt: now,
        },
        eq(commentMiningPreferences.id, existing.id),
      )
      .returning();
    return updated!;
  },

  async upsertPatrolSlotIds(
    tx: TenantTx,
    tenantId: TenantId,
    slotIds: readonly DesktopSlotId[],
  ): Promise<CommentMiningPrefRow> {
    const existing = await this.getPreferences(tx, tenantId);
    const now = new Date();
    if (!existing) {
      const scope = createTenantScope(tx, tenantId);
      const [inserted] = await scope.tx
        .insert(commentMiningPreferences)
        .values({
          id: IdFactory.commentMiningPref(),
          tenantId,
          replyMode: 'LIGHT_COPY',
          patrolSlotIdsJson: [...slotIds],
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return inserted!;
    }
    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(
        commentMiningPreferences,
        {
          patrolSlotIdsJson: [...slotIds],
          updatedAt: now,
        },
        eq(commentMiningPreferences.id, existing.id),
      )
      .returning();
    return updated!;
  },
};
