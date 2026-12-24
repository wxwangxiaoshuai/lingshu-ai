import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LeadId,
  type StoreId,
  type TenantId,
  type WecomChannelEntryId,
  type WecomConnectionId,
  type WecomContactIdentityId,
  type WecomKfAccountId,
  type WecomSessionHostState,
  type WecomSessionId,
  type WecomSessionKind,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import {
  wecomContactIdentities,
  wecomKfAccounts,
  wecomSessions,
  type WecomSessionRow,
} from '../schema/wecom.js';

export interface MuteSweepTargetRow {
  readonly id: WecomSessionId;
  readonly tenantId: TenantId;
  readonly connectionId: WecomConnectionId;
  readonly muteVersion: number;
  readonly mutedUntil: Date;
  readonly assignedServicerWecomUserId: string | null;
  readonly openKfId: string | null;
  readonly kfExternalUserId: string | null;
  readonly customerNickname: string;
}

/** 私域实时托管会话仓储（支持乐观锁 mute_version、48h/5 条原子窗口与跨租户 LIMIT 100 扫描） */
export const wecomSessionRepository = {
  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
  ): Promise<WecomSessionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomSessions)
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, sessionId)))
      .limit(1);
    return row ?? null;
  },

  async lockById(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
  ): Promise<WecomSessionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomSessions)
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, sessionId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async findKfSession(
    tx: TenantTx,
    tenantId: TenantId,
    kfAccountId: WecomKfAccountId,
    contactIdentityId: WecomContactIdentityId,
  ): Promise<WecomSessionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomSessions)
      .where(
        tenantWhere(
          wecomSessions,
          tenantId,
          eq(wecomSessions.sessionKind, 'KF_CHAT'),
          eq(wecomSessions.kfAccountId, kfAccountId),
          eq(wecomSessions.contactIdentityId, contactIdentityId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly sessionKind: WecomSessionKind;
      readonly kfAccountId?: WecomKfAccountId | null;
      readonly channelEntryId?: WecomChannelEntryId | null;
      readonly contactIdentityId: WecomContactIdentityId;
      readonly leadId?: LeadId | null;
      readonly storeId: StoreId;
      readonly hostState?: WecomSessionHostState;
      readonly lastMessagePreview?: string;
    },
  ): Promise<WecomSessionRow> {
    const [row] = await tx
      .insert(wecomSessions)
      .values({
        id: IdFactory.wecomSession(),
        tenantId,
        connectionId: input.connectionId,
        sessionKind: input.sessionKind,
        kfAccountId: input.kfAccountId ?? null,
        channelEntryId: input.channelEntryId ?? null,
        contactIdentityId: input.contactIdentityId,
        leadId: input.leadId ?? null,
        storeId: input.storeId,
        hostState: input.hostState ?? 'AI_HOSTED',
        lastMessagePreview: input.lastMessagePreview ?? '',
      })
      .returning();
    return row!;
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly filter:
        | 'ALL'
        | 'PENDING_HUMAN'
        | 'AI_HOSTED'
        | 'HUMAN_ACTIVE'
        | 'CONTACT_WELCOME'
        | 'WINDOW_LIMITED'
        | 'CLOSED';
      readonly storeIds?: readonly StoreId[];
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: WecomSessionRow[]; readonly total: number }> {
    const conds = [];
    if (filter.storeIds && filter.storeIds.length > 0) {
      conds.push(inArray(wecomSessions.storeId, [...filter.storeIds]));
    }
    if (filter.filter === 'CONTACT_WELCOME') {
      conds.push(eq(wecomSessions.sessionKind, 'CONTACT_WELCOME'));
    } else if (filter.filter !== 'ALL') {
      // 好友欢迎语记录固定为 CLOSED，客服状态筛选必须排除，避免混入「已结束」
      conds.push(eq(wecomSessions.sessionKind, 'KF_CHAT'));
      conds.push(eq(wecomSessions.hostState, filter.filter));
    }
    const whereClause = tenantWhere(wecomSessions, tenantId, ...conds);
    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomSessions)
      .where(whereClause);

    const items = await tx
      .select()
      .from(wecomSessions)
      .where(whereClause)
      .orderBy(
        sql`CASE WHEN ${wecomSessions.hostState} = 'PENDING_HUMAN' THEN 0 ELSE 1 END`,
        desc(wecomSessions.lastMessageAt),
      )
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);

    return { items, total: countRow?.count ?? 0 };
  },

  async countByHostState(
    tx: TenantTx,
    tenantId: TenantId,
    storeIds?: readonly StoreId[],
  ): Promise<{ readonly aiHosted: number; readonly pendingHuman: number; readonly humanActive: number }> {
    const conds = [
      eq(wecomSessions.sessionKind, 'KF_CHAT'),
      ...(storeIds && storeIds.length > 0 ? [inArray(wecomSessions.storeId, [...storeIds])] : []),
    ];
    const rows = await tx
      .select({
        hostState: wecomSessions.hostState,
        count: sql<number>`count(*)::int`,
      })
      .from(wecomSessions)
      .where(tenantWhere(wecomSessions, tenantId, ...conds))
      .groupBy(wecomSessions.hostState);

    let aiHosted = 0;
    let pendingHuman = 0;
    let humanActive = 0;
    for (const r of rows) {
      if (r.hostState === 'AI_HOSTED') aiHosted = r.count;
      if (r.hostState === 'PENDING_HUMAN') pendingHuman = r.count;
      if (r.hostState === 'HUMAN_ACTIVE') humanActive = r.count;
    }
    return { aiHosted, pendingHuman, humanActive };
  },

  /** 统计当日企微私域已入池的去重线索数（用于总管家每日战报，避免用会话数冒充） */
  async countTodayLeads(
    tx: TenantTx,
    tenantId: TenantId,
    since: Date,
    storeIds?: readonly StoreId[],
  ): Promise<number> {
    const conds = [
      isNotNull(wecomSessions.leadId),
      sql`${wecomSessions.createdAt} >= ${since}`,
      ...(storeIds && storeIds.length > 0 ? [inArray(wecomSessions.storeId, [...storeIds])] : []),
    ];
    const [row] = await tx
      .select({ count: sql<number>`count(distinct ${wecomSessions.leadId})::int` })
      .from(wecomSessions)
      .where(tenantWhere(wecomSessions, tenantId, ...conds));
    return row?.count ?? 0;
  },

  /** 刷新客户入站 48 小时回复窗口、清零已发计数并原子恢复非静音 WINDOW_LIMITED/CLOSED 为 AI_HOSTED */
  async refreshCustomerWindow(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
    now: Date,
    preview: string,
    leadId?: LeadId | null,
  ): Promise<WecomSessionRow | null> {
    const expiresAt = new Date(now.getTime() + 48 * 60 * 60_000);
    const [updated] = await tx
      .update(wecomSessions)
      .set({
        windowExpiresAt: expiresAt,
        windowSentCount: 0,
        hostState: sql<WecomSessionHostState>`CASE
          WHEN ${wecomSessions.hostState} IN ('WINDOW_LIMITED', 'CLOSED')
            AND (${wecomSessions.mutedUntil} IS NULL OR ${wecomSessions.mutedUntil} <= ${now})
          THEN 'AI_HOSTED'
          ELSE ${wecomSessions.hostState}
        END`,
        lastMessagePreview: preview.slice(0, 120),
        lastMessageAt: now,
        ...(leadId ? { leadId } : {}),
        updatedAt: now,
      })
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, sessionId)))
      .returning();
    return updated ?? null;
  },

  /** 原子扣减 5 条窗口配额并标记已披露（第 5 条发出后自动切 WINDOW_LIMITED，严守 48h/5 条硬上限与 muteVersion 防抢话） */
  async recordAiOutboundAtomically(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: WecomSessionId;
      readonly expectedMuteVersion: number;
      readonly preview: string;
      readonly now: Date;
    },
  ): Promise<boolean> {
    const rows = await tx
      .update(wecomSessions)
      .set({
        windowSentCount: sql`${wecomSessions.windowSentCount} + 1`,
        hostState: sql<WecomSessionHostState>`CASE
          WHEN ${wecomSessions.windowSentCount} + 1 >= 5 THEN 'WINDOW_LIMITED'
          ELSE ${wecomSessions.hostState}
        END`,
        aiDisclosureSent: true,
        lastMessagePreview: input.preview.slice(0, 120),
        lastMessageAt: input.now,
        updatedAt: input.now,
      })
      .where(
        tenantWhere(
          wecomSessions,
          tenantId,
          eq(wecomSessions.id, input.sessionId),
          eq(wecomSessions.hostState, 'AI_HOSTED'),
          eq(wecomSessions.muteVersion, input.expectedMuteVersion),
          sql`${wecomSessions.windowSentCount} < 5`,
        ),
      )
      .returning({ id: wecomSessions.id });
    return rows.length > 0;
  },

  /** 切换转人工/人工接管并顺延 2 小时静音（递增 mute_version） */
  async applyHumanMute(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: WecomSessionId;
      readonly hostState: 'PENDING_HUMAN' | 'HUMAN_ACTIVE';
      readonly mutedUntil: Date;
      readonly muteReason: string;
      readonly assignedServicerWecomUserId?: string | null;
      readonly officialServiceState?: number;
      readonly officialSyncPending?: boolean;
      readonly suggestedReplyText?: string | null;
    },
  ): Promise<WecomSessionRow | null> {
    const [row] = await tx
      .update(wecomSessions)
      .set({
        hostState: input.hostState,
        mutedUntil: input.mutedUntil,
        muteReason: input.muteReason,
        muteRemindSentAt: null,
        muteVersion: sql`${wecomSessions.muteVersion} + 1`,
        ...(input.assignedServicerWecomUserId !== undefined
          ? { assignedServicerWecomUserId: input.assignedServicerWecomUserId }
          : {}),
        ...(input.officialServiceState !== undefined
          ? { officialServiceState: input.officialServiceState }
          : {}),
        ...(input.officialSyncPending !== undefined
          ? { officialSyncPending: input.officialSyncPending }
          : {}),
        ...(input.suggestedReplyText !== undefined
          ? { suggestedReplyText: input.suggestedReplyText }
          : {}),
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, input.sessionId)))
      .returning();
    return row ?? null;
  },

  async markOfficialSyncPending(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
    pending: boolean,
    officialServiceState?: number,
  ): Promise<void> {
    await tx
      .update(wecomSessions)
      .set({
        officialSyncPending: pending,
        ...(officialServiceState !== undefined ? { officialServiceState } : {}),
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, sessionId)));
  },

  /** 静音到期或人工交回 AI 托管的乐观锁状态跃迁 */
  async applyMuteExpiryTransition(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly sessionId: WecomSessionId;
      readonly expectedMuteVersion: number;
      readonly nextHostState: WecomSessionHostState;
      readonly officialServiceState: number;
    },
  ): Promise<boolean> {
    const rows = await tx
      .update(wecomSessions)
      .set({
        hostState: input.nextHostState,
        officialServiceState: input.officialServiceState,
        officialSyncPending: false,
        mutedUntil: null,
        muteReason: null,
        muteRemindSentAt: null,
        muteVersion: sql`${wecomSessions.muteVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(
        tenantWhere(
          wecomSessions,
          tenantId,
          eq(wecomSessions.id, input.sessionId),
          eq(wecomSessions.muteVersion, input.expectedMuteVersion),
        ),
      )
      .returning({ id: wecomSessions.id });
    return rows.length > 0;
  },

  async markMuteRemindSentAtomically(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: WecomSessionId,
    expectedMuteVersion: number,
    now: Date,
  ): Promise<boolean> {
    const rows = await tx
      .update(wecomSessions)
      .set({ muteRemindSentAt: now, updatedAt: now })
      .where(
        tenantWhere(
          wecomSessions,
          tenantId,
          eq(wecomSessions.id, sessionId),
          eq(wecomSessions.muteVersion, expectedMuteVersion),
          isNull(wecomSessions.muteRemindSentAt),
        ),
      )
      .returning({ id: wecomSessions.id });
    return rows.length > 0;
  },

  /** 跨租户分页扫描：15 分钟内即将到期且未提醒的静音会话（强制 PlatformTx，LIMIT 100） */
  async listPendingMuteRemindersPlatform(
    tx: PlatformTx,
    now: Date,
    leadTimeMs: number,
    limit = 100,
  ): Promise<MuteSweepTargetRow[]> {
    const horizon = new Date(now.getTime() + leadTimeMs);
    const rows = await tx
      .select({
        id: wecomSessions.id,
        tenantId: wecomSessions.tenantId,
        connectionId: wecomSessions.connectionId,
        muteVersion: wecomSessions.muteVersion,
        mutedUntil: wecomSessions.mutedUntil,
        assignedServicerWecomUserId: wecomSessions.assignedServicerWecomUserId,
        openKfId: wecomKfAccounts.openKfId,
        kfExternalUserId: wecomContactIdentities.kfExternalUserId,
        customerNickname: wecomContactIdentities.nickname,
      })
      .from(wecomSessions)
      .leftJoin(
        wecomKfAccounts,
        and(
          eq(wecomKfAccounts.tenantId, wecomSessions.tenantId),
          eq(wecomKfAccounts.id, wecomSessions.kfAccountId),
        ),
      )
      .innerJoin(
        wecomContactIdentities,
        and(
          eq(wecomContactIdentities.tenantId, wecomSessions.tenantId),
          eq(wecomContactIdentities.id, wecomSessions.contactIdentityId),
        ),
      )
      .where(
        and(
          isNotNull(wecomSessions.mutedUntil),
          gt(wecomSessions.mutedUntil, now),
          lte(wecomSessions.mutedUntil, horizon),
          isNull(wecomSessions.muteRemindSentAt),
        ),
      )
      .orderBy(asc(wecomSessions.mutedUntil), asc(wecomSessions.id))
      .limit(limit);

    return rows.filter((r): r is MuteSweepTargetRow => r.mutedUntil !== null);
  },

  /** 跨租户分页扫描：已到期静音会话（强制 PlatformTx，前导列 muted_until + id，LIMIT 100） */
  async listExpiredMutedSessionsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 100,
  ): Promise<MuteSweepTargetRow[]> {
    const rows = await tx
      .select({
        id: wecomSessions.id,
        tenantId: wecomSessions.tenantId,
        connectionId: wecomSessions.connectionId,
        muteVersion: wecomSessions.muteVersion,
        mutedUntil: wecomSessions.mutedUntil,
        assignedServicerWecomUserId: wecomSessions.assignedServicerWecomUserId,
        openKfId: wecomKfAccounts.openKfId,
        kfExternalUserId: wecomContactIdentities.kfExternalUserId,
        customerNickname: wecomContactIdentities.nickname,
      })
      .from(wecomSessions)
      .leftJoin(
        wecomKfAccounts,
        and(
          eq(wecomKfAccounts.tenantId, wecomSessions.tenantId),
          eq(wecomKfAccounts.id, wecomSessions.kfAccountId),
        ),
      )
      .innerJoin(
        wecomContactIdentities,
        and(
          eq(wecomContactIdentities.tenantId, wecomSessions.tenantId),
          eq(wecomContactIdentities.id, wecomSessions.contactIdentityId),
        ),
      )
      .where(and(isNotNull(wecomSessions.mutedUntil), lte(wecomSessions.mutedUntil, now)))
      .orderBy(asc(wecomSessions.mutedUntil), asc(wecomSessions.id))
      .limit(limit);

    return rows.filter((r): r is MuteSweepTargetRow => r.mutedUntil !== null);
  },
};
