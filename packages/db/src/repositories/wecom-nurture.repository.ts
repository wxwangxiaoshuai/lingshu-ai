import { asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  type HitlApprovalId,
  type StoreId,
  type TenantId,
  type WecomCampaignStatus,
  type WecomMomentsTaskId,
  type WecomRecipientReceiptStatus,
  type WecomWakeupCampaignId,
  type WecomWakeupDispatchId,
  type WecomWakeupDispatchStatus,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import {
  wecomMomentsTasks,
  wecomWakeupCampaigns,
  wecomWakeupDispatches,
  wecomWakeupRecipients,
  type WecomMomentsTaskRow,
  type WecomWakeupCampaignRow,
  type WecomWakeupDispatchRow,
  type WecomWakeupRecipientRow,
} from '../schema/wecom-nurture.js';

/** 朋友圈列表查询显式投影：排除大字段 staff_results_json（P2-4E） */
const MOMENTS_LIST_COLUMNS = {
  id: wecomMomentsTasks.id,
  tenantId: wecomMomentsTasks.tenantId,
  connectionId: wecomMomentsTasks.connectionId,
  storeId: wecomMomentsTasks.storeId,
  batchKey: wecomMomentsTasks.batchKey,
  triggerSource: wecomMomentsTasks.triggerSource,
  rhythm: wecomMomentsTasks.rhythm,
  scheduledDate: wecomMomentsTasks.scheduledDate,
  dispatchedDateKey: wecomMomentsTasks.dispatchedDateKey,
  contentText: wecomMomentsTasks.contentText,
  assetIdsJson: wecomMomentsTasks.assetIdsJson,
  targetWecomUserIdsJson: wecomMomentsTasks.targetWecomUserIdsJson,
  visibleTagIdsJson: wecomMomentsTasks.visibleTagIdsJson,
  complianceStatus: wecomMomentsTasks.complianceStatus,
  complianceSummary: wecomMomentsTasks.complianceSummary,
  status: wecomMomentsTasks.status,
  approvalId: wecomMomentsTasks.approvalId,
  claimId: wecomMomentsTasks.claimId,
  wecomJobId: wecomMomentsTasks.wecomJobId,
  wecomMomentId: wecomMomentsTasks.wecomMomentId,
  quotaConsumed: wecomMomentsTasks.quotaConsumed,
  quotaMonthKey: wecomMomentsTasks.quotaMonthKey,
  totalStaffCount: wecomMomentsTasks.totalStaffCount,
  publishedStaffCount: wecomMomentsTasks.publishedStaffCount,
  visibleCustomerCount: wecomMomentsTasks.visibleCustomerCount,
  dispatchedAt: wecomMomentsTasks.dispatchedAt,
  lastReceiptSyncedAt: wecomMomentsTasks.lastReceiptSyncedAt,
  createdByUserId: wecomMomentsTasks.createdByUserId,
  approvedByUserId: wecomMomentsTasks.approvedByUserId,
  idempotencyKey: wecomMomentsTasks.idempotencyKey,
  createdAt: wecomMomentsTasks.createdAt,
  updatedAt: wecomMomentsTasks.updatedAt,
} as const;

export type WecomMomentsTaskListRow = Omit<WecomMomentsTaskRow, 'staffResultsJson'>;

/** 企微沉默唤醒与合规朋友圈仓储（强制显式 tenantId，支撑部分索引频控、双入口审批联动与平台只读回采） */
export const wecomNurtureRepository = {
  async findCampaignById(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
  ): Promise<WecomWakeupCampaignRow | null> {
    const [row] = await tx
      .select()
      .from(wecomWakeupCampaigns)
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, eq(wecomWakeupCampaigns.id, campaignId)))
      .limit(1);
    return row ?? null;
  },

  async findCampaignByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<WecomWakeupCampaignRow | null> {
    const [row] = await tx
      .select()
      .from(wecomWakeupCampaigns)
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, eq(wecomWakeupCampaigns.idempotencyKey, idempotencyKey)))
      .limit(1);
    return row ?? null;
  },

  async lockCampaignForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
  ): Promise<WecomWakeupCampaignRow | null> {
    const [row] = await tx
      .select()
      .from(wecomWakeupCampaigns)
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, eq(wecomWakeupCampaigns.id, campaignId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async listCampaigns(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly storeId?: StoreId; readonly status?: WecomCampaignStatus; readonly limit?: number },
  ): Promise<WecomWakeupCampaignRow[]> {
    const conds = [];
    if (filter.storeId) conds.push(eq(wecomWakeupCampaigns.storeId, filter.storeId));
    if (filter.status) conds.push(eq(wecomWakeupCampaigns.status, filter.status));
    return tx
      .select()
      .from(wecomWakeupCampaigns)
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, ...conds))
      .orderBy(desc(wecomWakeupCampaigns.createdAt))
      .limit(filter.limit ?? 30);
  },

  async countMonthlyWakeupQuotaUsed(tx: TenantTx, tenantId: TenantId, monthKey: string): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomWakeupCampaigns)
      .where(
        tenantWhere(
          wecomWakeupCampaigns,
          tenantId,
          eq(wecomWakeupCampaigns.quotaMonthKey, monthKey),
          eq(wecomWakeupCampaigns.quotaConsumed, true),
        ),
      );
    return row?.count ?? 0;
  },

  /** 一次批量查近窗口触达记录（命中部分索引 idx_wecom_wakeup_recipients_freq，同时覆盖日1/月4/跨月3天冷却） */
  async listRecentTouchesByExternalUserIds(
    tx: TenantTx,
    tenantId: TenantId,
    externalUserIds: readonly string[],
    since: Date,
  ): Promise<readonly Pick<WecomWakeupRecipientRow, 'externalUserId' | 'sentMonthKey' | 'sentDateKey' | 'touchedAt'>[]> {
    if (externalUserIds.length === 0) return [];
    return tx
      .select({
        externalUserId: wecomWakeupRecipients.externalUserId,
        sentMonthKey: wecomWakeupRecipients.sentMonthKey,
        sentDateKey: wecomWakeupRecipients.sentDateKey,
        touchedAt: wecomWakeupRecipients.touchedAt,
      })
      .from(wecomWakeupRecipients)
      .where(
        tenantWhere(
          wecomWakeupRecipients,
          tenantId,
          inArray(wecomWakeupRecipients.externalUserId, [...externalUserIds]),
          gte(wecomWakeupRecipients.touchedAt, since),
          inArray(wecomWakeupRecipients.receiptStatus, ['QUEUED', 'DELIVERED']),
        ),
      );
  },

  async listDispatchesByCampaign(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
  ): Promise<WecomWakeupDispatchRow[]> {
    return tx
      .select()
      .from(wecomWakeupDispatches)
      .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.campaignId, campaignId)))
      .orderBy(asc(wecomWakeupDispatches.createdAt));
  },

  async listRecipientsByCampaign(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
  ): Promise<WecomWakeupRecipientRow[]> {
    return tx
      .select()
      .from(wecomWakeupRecipients)
      .where(tenantWhere(wecomWakeupRecipients, tenantId, eq(wecomWakeupRecipients.campaignId, campaignId)));
  },

  async markDispatchAndRecipientsStatusInTx(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomWakeupDispatchId,
    dispatchStatus: WecomWakeupDispatchStatus,
    recipientStatus: WecomRecipientReceiptStatus,
    rejectReasonText?: string | null,
  ): Promise<void> {
    const now = new Date();
    await tx
      .update(wecomWakeupDispatches)
      .set({ dispatchStatus, updatedAt: now })
      .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.id, dispatchId)));
    await tx
      .update(wecomWakeupRecipients)
      .set({
        receiptStatus: recipientStatus,
        ...(rejectReasonText !== undefined ? { rejectReasonText } : {}),
        updatedAt: now,
      })
      .where(tenantWhere(wecomWakeupRecipients, tenantId, eq(wecomWakeupRecipients.dispatchId, dispatchId)));
  },

  /** 朋友圈任务查询与锁 */
  async findMomentsTaskById(
    tx: TenantTx,
    tenantId: TenantId,
    taskId: WecomMomentsTaskId,
  ): Promise<WecomMomentsTaskRow | null> {
    const [row] = await tx
      .select()
      .from(wecomMomentsTasks)
      .where(tenantWhere(wecomMomentsTasks, tenantId, eq(wecomMomentsTasks.id, taskId)))
      .limit(1);
    return row ?? null;
  },

  /** 按批次键或首条幂等键查询已落库朋友圈任务，支撑 draftMoments 入口零 LLM 幂等短路（P1-05） */
  async listMomentsTasksByDraftKey(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly mode: 'SINGLE' | 'WEEKLY'; readonly idempotencyKey: string },
  ): Promise<WecomMomentsTaskRow[]> {
    const cond =
      input.mode === 'WEEKLY'
        ? eq(wecomMomentsTasks.batchKey, `wmbatch_${input.idempotencyKey}`)
        : eq(wecomMomentsTasks.idempotencyKey, `${input.idempotencyKey}:0`);
    return tx
      .select()
      .from(wecomMomentsTasks)
      .where(tenantWhere(wecomMomentsTasks, tenantId, cond))
      .orderBy(asc(wecomMomentsTasks.scheduledDate), asc(wecomMomentsTasks.createdAt));
  },

  async lockMomentsTaskForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    taskId: WecomMomentsTaskId,
  ): Promise<WecomMomentsTaskRow | null> {
    const [row] = await tx
      .select()
      .from(wecomMomentsTasks)
      .where(tenantWhere(wecomMomentsTasks, tenantId, eq(wecomMomentsTasks.id, taskId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async listMomentsTasks(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly storeId?: StoreId; readonly status?: WecomCampaignStatus; readonly limit?: number },
  ): Promise<WecomMomentsTaskListRow[]> {
    const conds = [];
    if (filter.storeId) conds.push(eq(wecomMomentsTasks.storeId, filter.storeId));
    if (filter.status) conds.push(eq(wecomMomentsTasks.status, filter.status));
    return tx
      .select(MOMENTS_LIST_COLUMNS)
      .from(wecomMomentsTasks)
      .where(tenantWhere(wecomMomentsTasks, tenantId, ...conds))
      .orderBy(desc(wecomMomentsTasks.scheduledDate), desc(wecomMomentsTasks.createdAt))
      .limit(filter.limit ?? 40);
  },

  async countMonthlyMomentsQuotaUsed(tx: TenantTx, tenantId: TenantId, monthKey: string): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomMomentsTasks)
      .where(
        tenantWhere(
          wecomMomentsTasks,
          tenantId,
          eq(wecomMomentsTasks.quotaMonthKey, monthKey),
          eq(wecomMomentsTasks.quotaConsumed, true),
        ),
      );
    return row?.count ?? 0;
  },

  async listActiveMomentsByDispatchedDateInTx(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchedDateKey: string,
  ): Promise<readonly Pick<WecomMomentsTaskRow, 'id' | 'targetWecomUserIdsJson'>[]> {
    return tx
      .select({ id: wecomMomentsTasks.id, targetWecomUserIdsJson: wecomMomentsTasks.targetWecomUserIdsJson })
      .from(wecomMomentsTasks)
      .where(
        tenantWhere(
          wecomMomentsTasks,
          tenantId,
          eq(wecomMomentsTasks.dispatchedDateKey, dispatchedDateKey),
          inArray(wecomMomentsTasks.status, ['DISPATCHING', 'SENT', 'PARTIAL_FAILED', 'UNKNOWN']),
        ),
      );
  },

  /** 双入口审批联动（P0-5A / P1-5A / P1-5B / P2-6B）：同事务按 approvalIds 批量作废 PENDING_APPROVAL 草稿 */
  async cancelPendingDraftsByApprovalIdsInTx(
    tx: TenantTx,
    tenantId: TenantId,
    approvalIds: readonly HitlApprovalId[],
    now: Date = new Date(),
  ): Promise<{ readonly cancelledCampaigns: number; readonly cancelledMoments: number }> {
    if (approvalIds.length === 0) return { cancelledCampaigns: 0, cancelledMoments: 0 };
    const campRows = await tx
      .update(wecomWakeupCampaigns)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(
        tenantWhere(
          wecomWakeupCampaigns,
          tenantId,
          inArray(wecomWakeupCampaigns.approvalId, [...approvalIds]),
          eq(wecomWakeupCampaigns.status, 'PENDING_APPROVAL'),
        ),
      )
      .returning({ id: wecomWakeupCampaigns.id });
    const momRows = await tx
      .update(wecomMomentsTasks)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(
        tenantWhere(
          wecomMomentsTasks,
          tenantId,
          inArray(wecomMomentsTasks.approvalId, [...approvalIds]),
          eq(wecomMomentsTasks.status, 'PENDING_APPROVAL'),
        ),
      )
      .returning({ id: wecomMomentsTasks.id });
    return { cancelledCampaigns: campRows.length, cancelledMoments: momRows.length };
  },

  /** 事务内原子回填 approvalId 至草稿表（P1-5A） */
  async bindApprovalIdToWakeupInTx(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
    approvalId: HitlApprovalId,
    now: Date = new Date(),
  ): Promise<void> {
    await tx
      .update(wecomWakeupCampaigns)
      .set({ approvalId, status: 'PENDING_APPROVAL', updatedAt: now })
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, eq(wecomWakeupCampaigns.id, campaignId)));
  },

  async bindApprovalIdToMomentsInTx(
    tx: TenantTx,
    tenantId: TenantId,
    taskId: WecomMomentsTaskId,
    approvalId: HitlApprovalId,
    now: Date = new Date(),
  ): Promise<void> {
    await tx
      .update(wecomMomentsTasks)
      .set({ approvalId, status: 'PENDING_APPROVAL', updatedAt: now })
      .where(tenantWhere(wecomMomentsTasks, tenantId, eq(wecomMomentsTasks.id, taskId)));
  },

  /** 平台只读滞留恢复独立查询（不与 last_synced_at ASC 混用防 NULLS LAST 饿死，P1-R4 / P2-N3） */
  async listStuckPendingDispatchesPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    limit = 200,
  ): Promise<readonly Pick<WecomWakeupDispatchRow, 'id' | 'tenantId' | 'campaignId' | 'claimId' | 'updatedAt'>[]> {
    return tx
      .select({
        id: wecomWakeupDispatches.id,
        tenantId: wecomWakeupDispatches.tenantId,
        campaignId: wecomWakeupDispatches.campaignId,
        claimId: wecomWakeupDispatches.claimId,
        updatedAt: wecomWakeupDispatches.updatedAt,
      })
      .from(wecomWakeupDispatches)
      .where(sql`${wecomWakeupDispatches.dispatchStatus} = 'PENDING' AND ${wecomWakeupDispatches.updatedAt} < ${staleBefore}`)
      .orderBy(asc(wecomWakeupDispatches.updatedAt), asc(wecomWakeupDispatches.id))
      .limit(limit);
  },

  async listStuckDispatchingMomentsPlatform(
    tx: PlatformTx,
    staleBefore: Date,
    limit = 200,
  ): Promise<readonly Pick<WecomMomentsTaskRow, 'id' | 'tenantId' | 'claimId' | 'updatedAt'>[]> {
    return tx
      .select({
        id: wecomMomentsTasks.id,
        tenantId: wecomMomentsTasks.tenantId,
        claimId: wecomMomentsTasks.claimId,
        updatedAt: wecomMomentsTasks.updatedAt,
      })
      .from(wecomMomentsTasks)
      .where(sql`${wecomMomentsTasks.status} = 'DISPATCHING' AND ${wecomMomentsTasks.updatedAt} < ${staleBefore}`)
      .orderBy(asc(wecomMomentsTasks.updatedAt), asc(wecomMomentsTasks.id))
      .limit(limit);
  },

  /** 平台只读枚举 72h 内待回采回执的唤醒派发与朋友圈任务 */
  async listActiveDispatchesForPollPlatform(
    tx: PlatformTx,
    since: Date,
    limit = 200,
  ): Promise<readonly Pick<WecomWakeupDispatchRow, 'id' | 'tenantId' | 'campaignId' | 'connectionId' | 'wecomMsgId' | 'wecomUserId'>[]> {
    return tx
      .select({
        id: wecomWakeupDispatches.id,
        tenantId: wecomWakeupDispatches.tenantId,
        campaignId: wecomWakeupDispatches.campaignId,
        connectionId: wecomWakeupDispatches.connectionId,
        wecomMsgId: wecomWakeupDispatches.wecomMsgId,
        wecomUserId: wecomWakeupDispatches.wecomUserId,
      })
      .from(wecomWakeupDispatches)
      .where(
        sql`${wecomWakeupDispatches.dispatchStatus} = 'DISPATCHED' AND ${wecomWakeupDispatches.wecomMsgId} IS NOT NULL AND ${wecomWakeupDispatches.createdAt} >= ${since}`,
      )
      .orderBy(sql`${wecomWakeupDispatches.lastSyncedAt} ASC NULLS FIRST`, asc(wecomWakeupDispatches.id))
      .limit(limit);
  },

  async listActiveMomentsForPollPlatform(
    tx: PlatformTx,
    since: Date,
    limit = 200,
  ): Promise<readonly Pick<WecomMomentsTaskRow, 'id' | 'tenantId' | 'connectionId' | 'wecomJobId' | 'wecomMomentId'>[]> {
    return tx
      .select({
        id: wecomMomentsTasks.id,
        tenantId: wecomMomentsTasks.tenantId,
        connectionId: wecomMomentsTasks.connectionId,
        wecomJobId: wecomMomentsTasks.wecomJobId,
        wecomMomentId: wecomMomentsTasks.wecomMomentId,
      })
      .from(wecomMomentsTasks)
      .where(
        sql`${wecomMomentsTasks.status} IN ('SENT', 'PARTIAL_FAILED') AND (${wecomMomentsTasks.wecomJobId} IS NOT NULL OR ${wecomMomentsTasks.wecomMomentId} IS NOT NULL) AND ${wecomMomentsTasks.createdAt} >= ${since}`,
      )
      .orderBy(sql`${wecomMomentsTasks.lastReceiptSyncedAt} ASC NULLS FIRST`, asc(wecomMomentsTasks.id))
      .limit(limit);
  },
};
