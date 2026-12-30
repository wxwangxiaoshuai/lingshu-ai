import { and, desc, eq, gte, isNull, lt, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LeadActivityId,
  type LeadId,
  type StoreId,
  type TenantId,
  type UserId,
  type WecomConnectionId,
  type WecomMemberId,
  type WecomSidebarAiUsageId,
  type WecomSidebarEventKind,
} from '@lingshu/shared';

export type SidebarAiUsageKind = 'REPLY' | 'POLISH' | 'NOTE' | 'COMPLAINT_AID';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomConnections } from '../schema/wecom.js';
import {
  wecomDomainVerifications,
  wecomSidebarAiUsageMonthly,
  wecomSidebarEvents,
  type WecomDomainVerificationRow,
  type WecomSidebarAiUsageMonthlyRow,
  type WecomSidebarEventRow,
} from '../schema/wecom-sidebar-groups.js';

/** 企微侧边栏域名校验文件、月度 AI 用量账本与助攻事件仓储 */
export const wecomSidebarRepository = {
  /** 根路径免登查询校验文件（联查 wecom_connections 强保连接处于 ACTIVE） */
  async findActiveVerifyFileByNamePlatform(
    tx: PlatformTx,
    fileName: string,
  ): Promise<{ readonly fileContent: string; readonly tenantId: TenantId } | null> {
    const [row] = await tx
      .select({
        fileContent: wecomDomainVerifications.fileContent,
        tenantId: wecomDomainVerifications.tenantId,
      })
      .from(wecomDomainVerifications)
      .innerJoin(
        wecomConnections,
        and(
          eq(wecomConnections.id, wecomDomainVerifications.connectionId),
          eq(wecomConnections.tenantId, wecomDomainVerifications.tenantId),
          eq(wecomConnections.status, 'ACTIVE'),
          isNull(wecomConnections.deletedAt),
        ),
      )
      .where(eq(wecomDomainVerifications.fileName, fileName))
      .limit(1);
    return row ?? null;
  },

  async findVerifyFileByConnection(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<WecomDomainVerificationRow | null> {
    const [row] = await tx
      .select()
      .from(wecomDomainVerifications)
      .where(
        tenantWhere(
          wecomDomainVerifications,
          tenantId,
          eq(wecomDomainVerifications.connectionId, connectionId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 单连接原子替换校验文件（撞全局 file_name 唯一索引抛出 23505 由上层转 409） */
  async upsertVerifyFileForConnection(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly fileName: string;
      readonly fileContent: string;
      readonly uploadedByUserId: UserId;
    },
  ): Promise<WecomDomainVerificationRow> {
    const now = new Date();
    const [row] = await tx
      .insert(wecomDomainVerifications)
      .values({
        id: IdFactory.wecomDomainVerification(),
        tenantId,
        connectionId: input.connectionId,
        fileName: input.fileName,
        fileContent: input.fileContent,
        uploadedByUserId: input.uploadedByUserId,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [wecomDomainVerifications.tenantId, wecomDomainVerifications.connectionId],
        set: {
          fileName: input.fileName,
          fileContent: input.fileContent,
          uploadedByUserId: input.uploadedByUserId,
          updatedAt: now,
        },
      })
      .returning();
    return row!;
  },

  async deleteVerifyFileByConnection(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<void> {
    await tx
      .delete(wecomDomainVerifications)
      .where(
        tenantWhere(
          wecomDomainVerifications,
          tenantId,
          eq(wecomDomainVerifications.connectionId, connectionId),
        ),
      );
  },

  async getMonthlyAiUsedCount(
    tx: TenantTx,
    tenantId: TenantId,
    monthKey: string,
  ): Promise<number> {
    const [row] = await tx
      .select({ usedCount: wecomSidebarAiUsageMonthly.usedCount })
      .from(wecomSidebarAiUsageMonthly)
      .where(
        tenantWhere(
          wecomSidebarAiUsageMonthly,
          tenantId,
          eq(wecomSidebarAiUsageMonthly.monthKey, monthKey),
        ),
      )
      .limit(1);
    return row?.usedCount ?? 0;
  },

  /**
   * LITE 套餐条件原子扣次：仅当 used_count < limit 时原子 +1；并发满额返回 null。
   * 绝不提前写 PLG 标记，等待 settleAggregatedCommit 成功后另行认领。
   */
  async incrementMonthlyAiUsageIfUnderLimit(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly monthKey: string;
      readonly limit: number;
      readonly kind: SidebarAiUsageKind;
      readonly now?: Date;
    },
  ): Promise<WecomSidebarAiUsageMonthlyRow | null> {
    const now = input.now ?? new Date();
    const replyInc = input.kind === 'REPLY' ? 1 : 0;
    const polishInc = input.kind === 'POLISH' ? 1 : 0;
    const noteInc = input.kind === 'NOTE' ? 1 : 0;
    const complaintAidInc = input.kind === 'COMPLAINT_AID' ? 1 : 0;

    await tx
      .insert(wecomSidebarAiUsageMonthly)
      .values({
        id: IdFactory.wecomSidebarAiUsage(),
        tenantId,
        monthKey: input.monthKey,
        usedCount: 0,
        replyCount: 0,
        polishCount: 0,
        noteCount: 0,
        complaintAidCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const [updated] = await tx
      .update(wecomSidebarAiUsageMonthly)
      .set({
        usedCount: sql`${wecomSidebarAiUsageMonthly.usedCount} + 1`,
        replyCount: sql`${wecomSidebarAiUsageMonthly.replyCount} + ${replyInc}`,
        polishCount: sql`${wecomSidebarAiUsageMonthly.polishCount} + ${polishInc}`,
        noteCount: sql`${wecomSidebarAiUsageMonthly.noteCount} + ${noteInc}`,
        complaintAidCount: sql`${wecomSidebarAiUsageMonthly.complaintAidCount} + ${complaintAidInc}`,
        updatedAt: now,
      })
      .where(
        tenantWhere(
          wecomSidebarAiUsageMonthly,
          tenantId,
          eq(wecomSidebarAiUsageMonthly.monthKey, input.monthKey),
          lt(wecomSidebarAiUsageMonthly.usedCount, input.limit),
        ),
      )
      .returning();
    return updated ?? null;
  },

  /** settleAggregatedCommit 失败且释冻成功后的精准补偿减次 */
  async decrementMonthlyAiUsageCompensate(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly monthKey: string;
      readonly kind: SidebarAiUsageKind;
      readonly now?: Date;
    },
  ): Promise<void> {
    const now = input.now ?? new Date();
    const replyDec = input.kind === 'REPLY' ? 1 : 0;
    const polishDec = input.kind === 'POLISH' ? 1 : 0;
    const noteDec = input.kind === 'NOTE' ? 1 : 0;
    const complaintAidDec = input.kind === 'COMPLAINT_AID' ? 1 : 0;
    await tx
      .update(wecomSidebarAiUsageMonthly)
      .set({
        usedCount: sql`GREATEST(0, ${wecomSidebarAiUsageMonthly.usedCount} - 1)`,
        replyCount: sql`GREATEST(0, ${wecomSidebarAiUsageMonthly.replyCount} - ${replyDec})`,
        polishCount: sql`GREATEST(0, ${wecomSidebarAiUsageMonthly.polishCount} - ${polishDec})`,
        noteCount: sql`GREATEST(0, ${wecomSidebarAiUsageMonthly.noteCount} - ${noteDec})`,
        complaintAidCount: sql`GREATEST(0, ${wecomSidebarAiUsageMonthly.complaintAidCount} - ${complaintAidDec})`,
        updatedAt: now,
      })
      .where(
        tenantWhere(
          wecomSidebarAiUsageMonthly,
          tenantId,
          eq(wecomSidebarAiUsageMonthly.monthKey, input.monthKey),
        ),
      );
  },

  /** 仅在 commit 成功后原子认领 80%/100% PLG 触达里程碑，防并发重复播报 */
  async claimPlgMilestoneIfDue(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly usageRowId: WecomSidebarAiUsageId;
      readonly usedCount: number;
      readonly limit: number;
      readonly now?: Date;
    },
  ): Promise<'80' | '100' | null> {
    const now = input.now ?? new Date();
    const threshold80 = Math.ceil(input.limit * 0.8);
    if (input.usedCount >= input.limit) {
      const rows = await tx
        .update(wecomSidebarAiUsageMonthly)
        .set({ notified100At: now, updatedAt: now })
        .where(
          tenantWhere(
            wecomSidebarAiUsageMonthly,
            tenantId,
            eq(wecomSidebarAiUsageMonthly.id, input.usageRowId),
            isNull(wecomSidebarAiUsageMonthly.notified100At),
          ),
        )
        .returning({ id: wecomSidebarAiUsageMonthly.id });
      if (rows.length > 0) return '100';
    }
    if (input.usedCount >= threshold80 && input.usedCount < input.limit) {
      const rows = await tx
        .update(wecomSidebarAiUsageMonthly)
        .set({ notified80At: now, updatedAt: now })
        .where(
          tenantWhere(
            wecomSidebarAiUsageMonthly,
            tenantId,
            eq(wecomSidebarAiUsageMonthly.id, input.usageRowId),
            isNull(wecomSidebarAiUsageMonthly.notified80At),
          ),
        )
        .returning({ id: wecomSidebarAiUsageMonthly.id });
      if (rows.length > 0) return '80';
    }
    return null;
  },

  async recordSidebarEvent(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId | null;
      readonly wecomMemberId: WecomMemberId;
      readonly memberName: string;
      readonly eventKind: WecomSidebarEventKind;
      readonly capsuleKey?: string | null;
      readonly leadId?: LeadId | null;
      readonly leadActivityId?: LeadActivityId | null;
      readonly dealAmountCents?: number | null;
      readonly eventDateKey: string;
      readonly now?: Date;
    },
  ): Promise<WecomSidebarEventRow> {
    const [row] = await tx
      .insert(wecomSidebarEvents)
      .values({
        id: IdFactory.wecomSidebarEvent(),
        tenantId,
        storeId: input.storeId,
        wecomMemberId: input.wecomMemberId,
        memberName: input.memberName,
        eventKind: input.eventKind,
        capsuleKey: input.capsuleKey ?? null,
        leadId: input.leadId ?? null,
        leadActivityId: input.leadActivityId ?? null,
        dealAmountCents: input.dealAmountCents ?? null,
        eventDateKey: input.eventDateKey,
        createdAt: input.now ?? new Date(),
      })
      .returning();
    return row!;
  },

  async markEventRevertedByActivityId(
    tx: TenantTx,
    tenantId: TenantId,
    leadActivityId: LeadActivityId,
    now: Date = new Date(),
  ): Promise<void> {
    await tx
      .update(wecomSidebarEvents)
      .set({ revertedAt: now })
      .where(
        tenantWhere(
          wecomSidebarEvents,
          tenantId,
          eq(wecomSidebarEvents.leadActivityId, leadActivityId),
          isNull(wecomSidebarEvents.revertedAt),
        ),
      );
  },

  async listEventsSinceDateKey(
    tx: TenantTx,
    tenantId: TenantId,
    sinceDateKey: string,
    storeId?: StoreId | null,
  ): Promise<WecomSidebarEventRow[]> {
    const conds = [
      gte(wecomSidebarEvents.eventDateKey, sinceDateKey),
      isNull(wecomSidebarEvents.revertedAt),
    ];
    if (storeId) {
      conds.push(eq(wecomSidebarEvents.storeId, storeId));
    }
    return tx
      .select()
      .from(wecomSidebarEvents)
      .where(tenantWhere(wecomSidebarEvents, tenantId, ...conds))
      .orderBy(desc(wecomSidebarEvents.createdAt));
  },

  /** 每日 04:00 清理超 180 天侧边栏历史事件（分批删防锁表，R4-P1-5） */
  async purgeOldSidebarEventsPlatform(
    tx: PlatformTx,
    cutoffDate: Date,
    limit = 1000,
  ): Promise<number> {
    const result = await tx.execute(sql`
      DELETE FROM wecom_sidebar_events
      WHERE id IN (
        SELECT id FROM wecom_sidebar_events
        WHERE created_at < ${cutoffDate}
        LIMIT ${limit}
      )
    `);
    return Number(result.rowCount ?? 0);
  },
};
