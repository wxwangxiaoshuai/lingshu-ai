import { eq, inArray } from 'drizzle-orm';
import {
  type TenantId,
  type WecomCampaignStatus,
  type WecomConnectionId,
  type WecomMomentsTaskId,
  type WecomRecipientReceiptStatus,
  type WecomWakeupCampaignId,
  type WecomWakeupDispatchId,
  type WecomWakeupDispatchStatus,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomContactIdentities, wecomMessages, wecomSessions } from '../schema/wecom.js';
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

/** 企微养熟与欢迎语写操作专用仓储（确保 core-domains 零 drizzle-orm 直接引用，遵守门禁 T1/T2） */
export const wecomNurtureWriteRepository = {
  async listIdentitiesByExternalIds(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    externalUserIds: readonly string[],
  ) {
    if (externalUserIds.length === 0) return [];
    return tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          inArray(wecomContactIdentities.contactExternalUserId, [...externalUserIds]),
        ),
      );
  },

  async markIdentitiesDeletedByCustomer(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    externalUserIds: readonly string[],
    isDeleted: boolean,
    now: Date = new Date(),
  ): Promise<void> {
    if (externalUserIds.length === 0) return;
    await tx
      .update(wecomContactIdentities)
      .set({ isDeletedByCustomer: isDeleted, updatedAt: now })
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          inArray(wecomContactIdentities.contactExternalUserId, [...externalUserIds]),
        ),
      );
  },

  async insertCampaign(
    tx: TenantTx,
    tenantId: TenantId,
    values: typeof wecomWakeupCampaigns.$inferInsert,
  ): Promise<WecomWakeupCampaignRow> {
    const [row] = await tx.insert(wecomWakeupCampaigns).values({ ...values, tenantId }).returning();
    return row!;
  },

  async updateCampaignFields(
    tx: TenantTx,
    tenantId: TenantId,
    campaignId: WecomWakeupCampaignId,
    patch: Partial<typeof wecomWakeupCampaigns.$inferInsert>,
  ): Promise<WecomWakeupCampaignRow | null> {
    const [row] = await tx
      .update(wecomWakeupCampaigns)
      .set({ ...patch, updatedAt: patch.updatedAt ?? new Date() })
      .where(tenantWhere(wecomWakeupCampaigns, tenantId, eq(wecomWakeupCampaigns.id, campaignId)))
      .returning();
    return row ?? null;
  },

  async insertDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    values: typeof wecomWakeupDispatches.$inferInsert,
  ): Promise<WecomWakeupDispatchRow> {
    const [row] = await tx.insert(wecomWakeupDispatches).values({ ...values, tenantId }).returning();
    return row!;
  },

  async insertRecipientsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    values: readonly (typeof wecomWakeupRecipients.$inferInsert)[],
  ): Promise<void> {
    if (values.length === 0) return;
    await tx.insert(wecomWakeupRecipients).values(values.map((v) => ({ ...v, tenantId })));
  },

  async findDispatchById(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomWakeupDispatchId,
  ): Promise<WecomWakeupDispatchRow | null> {
    const [row] = await tx
      .select()
      .from(wecomWakeupDispatches)
      .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.id, dispatchId)))
      .limit(1);
    return row ?? null;
  },

  async lockDispatchForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomWakeupDispatchId,
  ): Promise<WecomWakeupDispatchRow | null> {
    const [row] = await tx
      .select()
      .from(wecomWakeupDispatches)
      .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.id, dispatchId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async listRecipientsByDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomWakeupDispatchId,
  ): Promise<WecomWakeupRecipientRow[]> {
    return tx
      .select()
      .from(wecomWakeupRecipients)
      .where(tenantWhere(wecomWakeupRecipients, tenantId, eq(wecomWakeupRecipients.dispatchId, dispatchId)));
  },

  async updateDispatchFields(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomWakeupDispatchId,
    patch: Partial<typeof wecomWakeupDispatches.$inferInsert>,
  ): Promise<void> {
    await tx
      .update(wecomWakeupDispatches)
      .set({ ...patch, updatedAt: patch.updatedAt ?? new Date() })
      .where(tenantWhere(wecomWakeupDispatches, tenantId, eq(wecomWakeupDispatches.id, dispatchId)));
  },

  async updateRecipientStatus(
    tx: TenantTx,
    tenantId: TenantId,
    recipientId: WecomWakeupRecipientRow['id'],
    receiptStatus: WecomRecipientReceiptStatus,
    rejectReasonText?: string | null,
    now: Date = new Date(),
  ): Promise<void> {
    await tx
      .update(wecomWakeupRecipients)
      .set({
        receiptStatus,
        ...(rejectReasonText !== undefined ? { rejectReasonText } : {}),
        updatedAt: now,
      })
      .where(tenantWhere(wecomWakeupRecipients, tenantId, eq(wecomWakeupRecipients.id, recipientId)));
  },

  async updateRecipientsStatusBatch(
    tx: TenantTx,
    tenantId: TenantId,
    recipientIds: readonly WecomWakeupRecipientRow['id'][],
    receiptStatus: WecomRecipientReceiptStatus,
    rejectReasonText?: string | null,
    now: Date = new Date(),
  ): Promise<void> {
    if (recipientIds.length === 0) return;
    await tx
      .update(wecomWakeupRecipients)
      .set({
        receiptStatus,
        ...(rejectReasonText !== undefined ? { rejectReasonText } : {}),
        updatedAt: now,
      })
      .where(tenantWhere(wecomWakeupRecipients, tenantId, inArray(wecomWakeupRecipients.id, [...recipientIds])));
  },

  async insertMomentsTaskIdempotent(
    tx: TenantTx,
    tenantId: TenantId,
    values: typeof wecomMomentsTasks.$inferInsert,
  ): Promise<WecomMomentsTaskRow | null> {
    const [row] = await tx.insert(wecomMomentsTasks).values({ ...values, tenantId }).onConflictDoNothing().returning();
    return row ?? null;
  },

  async updateMomentsTaskFields(
    tx: TenantTx,
    tenantId: TenantId,
    taskId: WecomMomentsTaskId,
    patch: Partial<typeof wecomMomentsTasks.$inferInsert>,
  ): Promise<WecomMomentsTaskRow | null> {
    const [row] = await tx
      .update(wecomMomentsTasks)
      .set({ ...patch, updatedAt: patch.updatedAt ?? new Date() })
      .where(tenantWhere(wecomMomentsTasks, tenantId, eq(wecomMomentsTasks.id, taskId)))
      .returning();
    return row ?? null;
  },

  /** WELCOME 与 INGEST 并发乱序回写：按确定性 welcome_receipt:${baseKey} 幂等更新已落库消息正文与会话预览（P1-4B） */
  async updateWelcomeMessageContentByWecomMsgId(
    tx: TenantTx,
    tenantId: TenantId,
    wecomMsgId: string,
    contentText: string,
    syncBadgesJson?: string[],
  ): Promise<boolean> {
    const [msg] = await tx
      .update(wecomMessages)
      .set({
        contentText,
        ...(syncBadgesJson ? { syncBadgesJson } : {}),
      })
      .where(tenantWhere(wecomMessages, tenantId, eq(wecomMessages.wecomMsgId, wecomMsgId)))
      .returning({ sessionId: wecomMessages.sessionId });
    if (!msg) return false;
    await tx
      .update(wecomSessions)
      .set({ lastMessagePreview: contentText.slice(0, 120), updatedAt: new Date() })
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, msg.sessionId)));
    return true;
  },
};
