import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type AssetId,
  type HitlApprovalId,
  type StoreId,
  type TenantId,
  type UserId,
  type WecomConnectionId,
  type WecomGroupBroadcastDispatchId,
  type WecomGroupBroadcastDispatchStatus,
  type WecomGroupBroadcastId,
  type WecomGroupBroadcastStatus,
  type WecomGroupBroadcastTargetStatus,
  type WecomGroupHealthStatus,
  type WecomGroupId,
  type WecomGroupWelcomeTemplateId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { escapeLikePattern } from './agent-session-visibility.js';
import {
  wecomGroupBroadcastDispatches,
  wecomGroupBroadcasts,
  wecomGroupBroadcastTargets,
  wecomGroupMembers,
  wecomGroupOwnerDailyStats,
  wecomGroups,
  wecomGroupWelcomeTemplates,
  type WecomGroupBroadcastDispatchRow,
  type WecomGroupBroadcastRow,
  type WecomGroupBroadcastTargetRow,
  type WecomGroupMemberRow,
  type WecomGroupOwnerDailyStatRow,
  type WecomGroupRow,
  type WecomGroupWelcomeAttachment,
  type WecomGroupWelcomeTemplateRow,
} from '../schema/wecom-sidebar-groups.js';

/** 企微客户群、群成员、入群欢迎语、精准群发与群主日统计仓储 */
export const wecomGroupRepository = {
  async findGroupByChatId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    chatId: string,
  ): Promise<WecomGroupRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroups)
      .where(
        tenantWhere(
          wecomGroups,
          tenantId,
          eq(wecomGroups.connectionId, connectionId),
          eq(wecomGroups.chatId, chatId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async listByChatIds(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    chatIds: readonly string[],
  ): Promise<WecomGroupRow[]> {
    if (chatIds.length === 0) return [];
    return tx
      .select()
      .from(wecomGroups)
      .where(
        tenantWhere(
          wecomGroups,
          tenantId,
          eq(wecomGroups.connectionId, connectionId),
          inArray(wecomGroups.chatId, [...chatIds]),
        ),
      );
  },

  async listGroups(
    tx: TenantTx,
    tenantId: TenantId,
    filter: {
      readonly connectionId: WecomConnectionId;
      readonly storeId?: StoreId | null;
      readonly healthStatus?: WecomGroupHealthStatus;
      readonly q?: string;
      readonly page?: number;
      readonly pageSize?: number;
    },
  ): Promise<{ readonly items: WecomGroupRow[]; readonly total: number }> {
    const conds = [eq(wecomGroups.connectionId, filter.connectionId), isNull(wecomGroups.dismissedAt)];
    if (filter.storeId) conds.push(eq(wecomGroups.storeId, filter.storeId));
    if (filter.healthStatus) conds.push(eq(wecomGroups.healthStatus, filter.healthStatus));
    if (filter.q?.trim()) {
      const pat = `%${escapeLikePattern(filter.q.trim())}%`;
      conds.push(or(ilike(wecomGroups.name, pat), ilike(wecomGroups.ownerName, pat))!);
    }
    const whereClause = tenantWhere(wecomGroups, tenantId, ...conds);
    const page = Math.max(1, filter.page ?? 1);
    const pageSize = Math.min(Math.max(1, filter.pageSize ?? 20), 100);
    const [countRow] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomGroups)
      .where(whereClause);
    const items = await tx
      .select()
      .from(wecomGroups)
      .where(whereClause)
      .orderBy(desc(wecomGroups.memberCount), desc(wecomGroups.updatedAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return { items, total: countRow?.count ?? 0 };
  },

  /** 游标翻页列出租户内未解散客户群（供 946 健康巡检使用） */
  async listGroupsCursor(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    afterId: string | null,
    limit = 200,
    storeId?: StoreId | null,
  ): Promise<WecomGroupRow[]> {
    const conds = [eq(wecomGroups.connectionId, connectionId), isNull(wecomGroups.dismissedAt)];
    if (storeId) conds.push(eq(wecomGroups.storeId, storeId));
    if (afterId) conds.push(sql`${wecomGroups.id} > ${afterId}`);
    return tx
      .select()
      .from(wecomGroups)
      .where(tenantWhere(wecomGroups, tenantId, ...conds))
      .orderBy(asc(wecomGroups.id))
      .limit(limit);
  },

  async upsertGroup(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly chatId: string;
      readonly name: string;
      readonly storeId?: StoreId | null;
      readonly ownerWecomUserId: string;
      readonly ownerName: string;
      readonly officialStatus: number;
      readonly memberCount: number;
      readonly externalMemberCount: number;
      readonly joins7dCount?: number;
      readonly leaves7dCount?: number;
      readonly healthStatus?: WecomGroupHealthStatus;
      readonly lastSyncedAt?: Date;
    },
  ): Promise<WecomGroupRow> {
    const now = new Date();
    const [row] = await tx
      .insert(wecomGroups)
      .values({
        id: IdFactory.wecomGroup(),
        tenantId,
        connectionId: input.connectionId,
        chatId: input.chatId,
        name: input.name || '未命名客户群',
        storeId: input.storeId ?? null,
        ownerWecomUserId: input.ownerWecomUserId,
        ownerName: input.ownerName,
        officialStatus: input.officialStatus,
        memberCount: input.memberCount,
        externalMemberCount: input.externalMemberCount,
        joins7dCount: input.joins7dCount ?? 0,
        leaves7dCount: input.leaves7dCount ?? 0,
        healthStatus: input.healthStatus ?? 'HEALTHY',
        lastSyncedAt: input.lastSyncedAt ?? now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [wecomGroups.tenantId, wecomGroups.connectionId, wecomGroups.chatId],
        set: {
          name: input.name || '未命名客户群',
          // 换群主保留既有门店归属；仅当原 storeId 为空时才填入推断门店
          storeId: sql`COALESCE(${wecomGroups.storeId}, ${input.storeId ?? null})`,
          ownerWecomUserId: input.ownerWecomUserId,
          ownerName: input.ownerName,
          officialStatus: input.officialStatus,
          memberCount: input.memberCount,
          externalMemberCount: input.externalMemberCount,
          ...(input.joins7dCount !== undefined ? { joins7dCount: input.joins7dCount } : {}),
          ...(input.leaves7dCount !== undefined ? { leaves7dCount: input.leaves7dCount } : {}),
          ...(input.healthStatus !== undefined ? { healthStatus: input.healthStatus } : {}),
          lastSyncedAt: input.lastSyncedAt ?? now,
          updatedAt: now,
        },
      })
      .returning();
    return row!;
  },

  async updateGroupStore(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    chatId: string,
    storeId: StoreId | null,
  ): Promise<WecomGroupRow | null> {
    const [row] = await tx
      .update(wecomGroups)
      .set({ storeId, updatedAt: new Date() })
      .where(
        tenantWhere(
          wecomGroups,
          tenantId,
          eq(wecomGroups.connectionId, connectionId),
          eq(wecomGroups.chatId, chatId),
        ),
      )
      .returning();
    return row ?? null;
  },

  async updateGroupHealthBatch(
    tx: TenantTx,
    tenantId: TenantId,
    updates: readonly { readonly groupId: WecomGroupId; readonly healthStatus: WecomGroupHealthStatus }[],
  ): Promise<void> {
    if (updates.length === 0) return;
    const now = new Date();
    const valuesSql = sql.join(
      updates.map((u) => sql`(${u.groupId}::text, ${u.healthStatus}::text)`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE wecom_groups AS g
      SET health_status = v.health_status, updated_at = ${now}
      FROM (VALUES ${valuesSql}) AS v(id, health_status)
      WHERE g.tenant_id = ${tenantId} AND g.id = v.id
    `);
  },

  /**
   * 批量 upsert 群成员并标记退群（单 SQL 分片防 N+1；处理退群重入清 left_at 与 activeIds.length===0 边界）
   * 返回本次新增活跃外部成员（用于 diff 归因）
   */
  async syncGroupMembersBatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly groupId: WecomGroupId;
      readonly chatId: string;
      readonly members: readonly {
        readonly memberType: number;
        readonly memberUserId: string;
        readonly unionid?: string | null;
        readonly nickname: string;
        readonly joinScene?: number | null;
        readonly joinTime: Date;
        readonly stateCode?: string | null;
      }[];
      readonly now?: Date;
    },
  ): Promise<{
    readonly newlyAddedExternal: readonly {
      readonly memberUserId: string;
      readonly unionid: string | null;
      readonly nickname: string;
      readonly stateCode: string | null;
    }[];
    readonly joins7dCount: number;
    readonly leaves7dCount: number;
  }> {
    const now = input.now ?? new Date();
    const prevActive = await tx
      .select({ memberUserId: wecomGroupMembers.memberUserId })
      .from(wecomGroupMembers)
      .where(
        tenantWhere(
          wecomGroupMembers,
          tenantId,
          eq(wecomGroupMembers.groupId, input.groupId),
          isNull(wecomGroupMembers.leftAt),
        ),
      );
    const prevActiveSet = new Set(prevActive.map((r) => r.memberUserId));

    const CHUNK = 200;
    for (let i = 0; i < input.members.length; i += CHUNK) {
      const slice = input.members.slice(i, i + CHUNK);
      await tx
        .insert(wecomGroupMembers)
        .values(
          slice.map((m) => ({
            id: IdFactory.wecomGroupMember(),
            tenantId,
            groupId: input.groupId,
            chatId: input.chatId,
            memberType: m.memberType,
            memberUserId: m.memberUserId,
            unionid: m.unionid ?? null,
            nickname: m.nickname || '群成员',
            joinScene: m.joinScene ?? null,
            joinTime: m.joinTime,
            stateCode: m.stateCode ?? null,
            leftAt: null,
            createdAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [wecomGroupMembers.tenantId, wecomGroupMembers.groupId, wecomGroupMembers.memberUserId],
          set: {
            leftAt: null,
            nickname: sql`EXCLUDED.nickname`,
            unionid: sql`COALESCE(EXCLUDED.unionid, ${wecomGroupMembers.unionid})`,
            joinTime: sql`EXCLUDED.join_time`,
            stateCode: sql`COALESCE(EXCLUDED.state_code, ${wecomGroupMembers.stateCode})`,
            updatedAt: now,
          },
        });
    }

    const activeIds = input.members.map((m) => m.memberUserId);
    if (activeIds.length === 0) {
      await tx
        .update(wecomGroupMembers)
        .set({ leftAt: now, updatedAt: now })
        .where(
          tenantWhere(
            wecomGroupMembers,
            tenantId,
            eq(wecomGroupMembers.groupId, input.groupId),
            isNull(wecomGroupMembers.leftAt),
          ),
        );
    } else {
      await tx.execute(sql`
        UPDATE wecom_group_members
        SET left_at = ${now}, updated_at = ${now}
        WHERE tenant_id = ${tenantId}
          AND group_id = ${input.groupId}
          AND left_at IS NULL
          AND member_user_id <> ALL(${sql`ARRAY[${sql.join(activeIds.map((id) => sql`${id}`), sql`, `)}]::text[]`})
      `);
    }

    const since7d = new Date(now.getTime() - 7 * 86400_000);
    const [stats] = await tx
      .select({
        joins7d: sql<number>`count(*) FILTER (WHERE ${wecomGroupMembers.memberType} = 2 AND ${wecomGroupMembers.joinTime} >= ${since7d})::int`,
        leaves7d: sql<number>`count(*) FILTER (WHERE ${wecomGroupMembers.memberType} = 2 AND ${wecomGroupMembers.leftAt} >= ${since7d})::int`,
      })
      .from(wecomGroupMembers)
      .where(tenantWhere(wecomGroupMembers, tenantId, eq(wecomGroupMembers.groupId, input.groupId)));

    const newlyAddedExternal = input.members
      .filter((m) => m.memberType === 2 && !prevActiveSet.has(m.memberUserId))
      .map((m) => ({
        memberUserId: m.memberUserId,
        unionid: m.unionid ?? null,
        nickname: m.nickname,
        stateCode: m.stateCode ?? null,
      }));

    return {
      newlyAddedExternal,
      joins7dCount: stats?.joins7d ?? 0,
      leaves7dCount: stats?.leaves7d ?? 0,
    };
  },

  async listActiveGroupMembers(
    tx: TenantTx,
    tenantId: TenantId,
    chatId: string,
    memberType?: number,
  ): Promise<WecomGroupMemberRow[]> {
    const conds = [eq(wecomGroupMembers.chatId, chatId), isNull(wecomGroupMembers.leftAt)];
    if (memberType !== undefined) conds.push(eq(wecomGroupMembers.memberType, memberType));
    return tx
      .select()
      .from(wecomGroupMembers)
      .where(tenantWhere(wecomGroupMembers, tenantId, ...conds));
  },

  async isActiveMemberInGroup(
    tx: TenantTx,
    tenantId: TenantId,
    chatId: string,
    memberUserId: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: wecomGroupMembers.id })
      .from(wecomGroupMembers)
      .where(
        tenantWhere(
          wecomGroupMembers,
          tenantId,
          eq(wecomGroupMembers.chatId, chatId),
          eq(wecomGroupMembers.memberUserId, memberUserId),
          isNull(wecomGroupMembers.leftAt),
        ),
      )
      .limit(1);
    return Boolean(row);
  },

  // --- 入群欢迎语素材库 ---

  async listWelcomeTemplates(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    storeId?: StoreId | null,
  ): Promise<WecomGroupWelcomeTemplateRow[]> {
    const conds = [eq(wecomGroupWelcomeTemplates.connectionId, connectionId)];
    if (storeId) {
      conds.push(
        or(isNull(wecomGroupWelcomeTemplates.storeId), eq(wecomGroupWelcomeTemplates.storeId, storeId))!,
      );
    }
    return tx
      .select()
      .from(wecomGroupWelcomeTemplates)
      .where(tenantWhere(wecomGroupWelcomeTemplates, tenantId, ...conds))
      .orderBy(desc(wecomGroupWelcomeTemplates.updatedAt));
  },

  async findWelcomeTemplateById(
    tx: TenantTx,
    tenantId: TenantId,
    templateId: WecomGroupWelcomeTemplateId,
  ): Promise<WecomGroupWelcomeTemplateRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroupWelcomeTemplates)
      .where(tenantWhere(wecomGroupWelcomeTemplates, tenantId, eq(wecomGroupWelcomeTemplates.id, templateId)))
      .limit(1);
    return row ?? null;
  },

  async countWelcomeTemplates(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomGroupWelcomeTemplates)
      .where(
        tenantWhere(wecomGroupWelcomeTemplates, tenantId, eq(wecomGroupWelcomeTemplates.connectionId, connectionId)),
      );
    return row?.count ?? 0;
  },

  async createWelcomeTemplate(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly storeId: StoreId | null;
      readonly name: string;
      readonly wecomTemplateId: string | null;
      readonly contentText: string;
      readonly attachmentJson: WecomGroupWelcomeAttachment | null;
      readonly complianceStatus: 'PASS' | 'WARN' | 'BLOCK';
      readonly createdByUserId: UserId;
      readonly lastNotifiedAt?: Date | null;
    },
  ): Promise<WecomGroupWelcomeTemplateRow> {
    const now = new Date();
    const [row] = await tx
      .insert(wecomGroupWelcomeTemplates)
      .values({
        id: IdFactory.wecomGroupWelcomeTemplate(),
        tenantId,
        connectionId: input.connectionId,
        storeId: input.storeId,
        name: input.name,
        wecomTemplateId: input.wecomTemplateId,
        contentText: input.contentText,
        attachmentJson: input.attachmentJson,
        complianceStatus: input.complianceStatus,
        lastNotifiedAt: input.lastNotifiedAt ?? null,
        createdByUserId: input.createdByUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async updateWelcomeTemplate(
    tx: TenantTx,
    tenantId: TenantId,
    templateId: WecomGroupWelcomeTemplateId,
    patch: {
      readonly name?: string;
      readonly contentText?: string;
      readonly attachmentJson?: WecomGroupWelcomeAttachment | null;
      readonly wecomTemplateId?: string | null;
      readonly complianceStatus?: 'PASS' | 'WARN' | 'BLOCK';
      readonly lastNotifiedAt?: Date | null;
    },
  ): Promise<WecomGroupWelcomeTemplateRow | null> {
    const [row] = await tx
      .update(wecomGroupWelcomeTemplates)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(wecomGroupWelcomeTemplates, tenantId, eq(wecomGroupWelcomeTemplates.id, templateId)))
      .returning();
    return row ?? null;
  },

  // --- 客户群精准群发主单 / 派发单 / 单群回执 ---

  async findBroadcastById(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
  ): Promise<WecomGroupBroadcastRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroupBroadcasts)
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.id, broadcastId)))
      .limit(1);
    return row ?? null;
  },

  async lockBroadcastById(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
  ): Promise<WecomGroupBroadcastRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroupBroadcasts)
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.id, broadcastId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async findBroadcastByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<WecomGroupBroadcastRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroupBroadcasts)
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.idempotencyKey, idempotencyKey)))
      .limit(1);
    return row ?? null;
  },

  async listBroadcasts(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: { readonly storeId?: StoreId | null; readonly limit?: number },
  ): Promise<WecomGroupBroadcastRow[]> {
    const conds = [];
    if (filter?.storeId) conds.push(eq(wecomGroupBroadcasts.storeId, filter.storeId));
    return tx
      .select()
      .from(wecomGroupBroadcasts)
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, ...conds))
      .orderBy(desc(wecomGroupBroadcasts.createdAt))
      .limit(filter?.limit ?? 30);
  },

  async countMonthlyConsumedBroadcasts(
    tx: TenantTx,
    tenantId: TenantId,
    monthKey: string,
  ): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomGroupBroadcasts)
      .where(
        tenantWhere(
          wecomGroupBroadcasts,
          tenantId,
          eq(wecomGroupBroadcasts.quotaMonthKey, monthKey),
          eq(wecomGroupBroadcasts.quotaConsumed, true),
        ),
      );
    return row?.count ?? 0;
  },

  async listTodayLockedChatIds(
    tx: TenantTx,
    tenantId: TenantId,
    sentDateKey: string,
    chatIds: readonly string[],
  ): Promise<Set<string>> {
    if (chatIds.length === 0) return new Set();
    const rows = await tx
      .select({ chatId: wecomGroupBroadcastTargets.chatId })
      .from(wecomGroupBroadcastTargets)
      .where(
        tenantWhere(
          wecomGroupBroadcastTargets,
          tenantId,
          eq(wecomGroupBroadcastTargets.sentDateKey, sentDateKey),
          inArray(wecomGroupBroadcastTargets.chatId, [...chatIds]),
          inArray(wecomGroupBroadcastTargets.receiptStatus, ['QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT']),
        ),
      );
    return new Set(rows.map((r) => r.chatId));
  },

  async createBroadcast(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly storeId: StoreId | null;
      readonly title: string;
      readonly triggerSource: 'MANUAL' | 'WORKBENCH';
      readonly contentText: string;
      readonly assetIdsJson: AssetId[];
      readonly targetChatIdsJson: string[];
      readonly skippedSummaryJson: Record<string, number>;
      readonly complianceStatus: 'PASS' | 'WARN' | 'BLOCK';
      readonly status: WecomGroupBroadcastStatus;
      readonly totalGroupCount: number;
      readonly totalOwnerCount: number;
      readonly createdByUserId?: UserId | null;
      readonly idempotencyKey: string;
    },
  ): Promise<WecomGroupBroadcastRow> {
    const now = new Date();
    const [row] = await tx
      .insert(wecomGroupBroadcasts)
      .values({
        id: IdFactory.wecomGroupBroadcast(),
        tenantId,
        connectionId: input.connectionId,
        storeId: input.storeId,
        title: input.title,
        triggerSource: input.triggerSource,
        contentText: input.contentText,
        assetIdsJson: input.assetIdsJson,
        targetChatIdsJson: input.targetChatIdsJson,
        skippedSummaryJson: input.skippedSummaryJson,
        complianceStatus: input.complianceStatus,
        status: input.status,
        totalGroupCount: input.totalGroupCount,
        totalOwnerCount: input.totalOwnerCount,
        createdByUserId: input.createdByUserId ?? null,
        idempotencyKey: input.idempotencyKey,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async updateBroadcastDraft(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
    patch: {
      readonly title?: string;
      readonly contentText?: string;
      readonly assetIdsJson?: AssetId[];
      readonly complianceStatus?: 'PASS' | 'WARN' | 'BLOCK';
      readonly approvalId?: HitlApprovalId | null;
    },
  ): Promise<WecomGroupBroadcastRow | null> {
    const [row] = await tx
      .update(wecomGroupBroadcasts)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.id, broadcastId)))
      .returning();
    return row ?? null;
  },

  async attachBroadcastApprovalIdInTx(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
    approvalId: HitlApprovalId,
  ): Promise<void> {
    await tx
      .update(wecomGroupBroadcasts)
      .set({ approvalId, updatedAt: new Date() })
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.id, broadcastId)));
  },

  async cancelPendingBroadcastsByApprovalIdsInTx(
    tx: TenantTx,
    tenantId: TenantId,
    approvalIds: readonly HitlApprovalId[],
    now: Date = new Date(),
  ): Promise<number> {
    if (approvalIds.length === 0) return 0;
    const rows = await tx
      .update(wecomGroupBroadcasts)
      .set({ status: 'CANCELLED', updatedAt: now })
      .where(
        tenantWhere(
          wecomGroupBroadcasts,
          tenantId,
          inArray(wecomGroupBroadcasts.approvalId, [...approvalIds]),
          inArray(wecomGroupBroadcasts.status, ['DRAFT', 'PENDING_APPROVAL']),
        ),
      )
      .returning({ id: wecomGroupBroadcasts.id });
    return rows.length;
  },

  async updateBroadcastRollup(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
    patch: {
      readonly status: WecomGroupBroadcastStatus;
      readonly quotaConsumed?: boolean;
      readonly quotaMonthKey?: string | null;
      readonly approvedByUserId?: UserId | null;
      readonly totalGroupCount?: number;
      readonly totalOwnerCount?: number;
      readonly deliveredGroupCount?: number;
      readonly failedGroupCount?: number;
      readonly confirmedOwnerCount?: number;
      readonly dispatchedAt?: Date | null;
      readonly lastReceiptSyncedAt?: Date | null;
    },
  ): Promise<WecomGroupBroadcastRow | null> {
    const [row] = await tx
      .update(wecomGroupBroadcasts)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(wecomGroupBroadcasts, tenantId, eq(wecomGroupBroadcasts.id, broadcastId)))
      .returning();
    return row ?? null;
  },

  async createDispatchesAndTargetsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    dispatches: readonly {
      readonly id: WecomGroupBroadcastDispatchId;
      readonly broadcastId: WecomGroupBroadcastId;
      readonly connectionId: WecomConnectionId;
      readonly ownerWecomUserId: string;
      readonly ownerName: string;
      readonly batchIndex: number;
      readonly chatIdsJson: string[];
      readonly claimId: string;
    }[],
    targets: readonly {
      readonly broadcastId: WecomGroupBroadcastId;
      readonly dispatchId: WecomGroupBroadcastDispatchId;
      readonly chatId: string;
      readonly groupName: string;
      readonly ownerWecomUserId: string;
      readonly sentDateKey: string;
    }[],
  ): Promise<void> {
    const now = new Date();
    if (dispatches.length > 0) {
      await tx.insert(wecomGroupBroadcastDispatches).values(
        dispatches.map((d) => ({
          ...d,
          tenantId,
          dispatchStatus: 'PENDING' as const,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
    if (targets.length > 0) {
      await tx.insert(wecomGroupBroadcastTargets).values(
        targets.map((t) => ({
          id: IdFactory.wecomGroupBroadcastTarget(),
          tenantId,
          broadcastId: t.broadcastId,
          dispatchId: t.dispatchId,
          chatId: t.chatId,
          groupName: t.groupName,
          ownerWecomUserId: t.ownerWecomUserId,
          sentDateKey: t.sentDateKey,
          receiptStatus: 'QUEUED' as const,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
  },

  async listDispatchesByBroadcast(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
  ): Promise<WecomGroupBroadcastDispatchRow[]> {
    return tx
      .select()
      .from(wecomGroupBroadcastDispatches)
      .where(
        tenantWhere(
          wecomGroupBroadcastDispatches,
          tenantId,
          eq(wecomGroupBroadcastDispatches.broadcastId, broadcastId),
        ),
      )
      .orderBy(asc(wecomGroupBroadcastDispatches.ownerWecomUserId), asc(wecomGroupBroadcastDispatches.batchIndex));
  },

  async lockDispatchById(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomGroupBroadcastDispatchId,
  ): Promise<WecomGroupBroadcastDispatchRow | null> {
    const [row] = await tx
      .select()
      .from(wecomGroupBroadcastDispatches)
      .where(tenantWhere(wecomGroupBroadcastDispatches, tenantId, eq(wecomGroupBroadcastDispatches.id, dispatchId)))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  /**
   * 更新派发单状态（R4-P1-2：进入 DISPATCHED 强制回填非空 dispatchedAt = COALESCE(dispatched_at, now)）
   */
  async updateDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomGroupBroadcastDispatchId,
    patch: {
      readonly dispatchStatus?: WecomGroupBroadcastDispatchStatus;
      readonly wecomMsgId?: string | null;
      readonly sentGroupCount?: number;
      readonly failedGroupCount?: number;
      readonly lastNudgedAt?: Date | null;
      readonly bumpNudgeCount?: boolean;
      readonly dispatchedAt?: Date | null;
      readonly confirmedAt?: Date | null;
      readonly lastSyncedAt?: Date | null;
      readonly resolutionNote?: string | null;
    },
  ): Promise<WecomGroupBroadcastDispatchRow | null> {
    const now = new Date();
    const { bumpNudgeCount, dispatchedAt, ...rest } = patch;
    const [row] = await tx
      .update(wecomGroupBroadcastDispatches)
      .set({
        ...rest,
        ...(patch.dispatchStatus === 'DISPATCHED'
          ? { dispatchedAt: sql`COALESCE(${wecomGroupBroadcastDispatches.dispatchedAt}, ${dispatchedAt ?? now})` }
          : dispatchedAt !== undefined
            ? { dispatchedAt }
            : {}),
        ...(bumpNudgeCount ? { nudgeCount: sql`${wecomGroupBroadcastDispatches.nudgeCount} + 1` } : {}),
        updatedAt: now,
      })
      .where(tenantWhere(wecomGroupBroadcastDispatches, tenantId, eq(wecomGroupBroadcastDispatches.id, dispatchId)))
      .returning();
    return row ?? null;
  },

  async listTargetsByBroadcast(
    tx: TenantTx,
    tenantId: TenantId,
    broadcastId: WecomGroupBroadcastId,
  ): Promise<WecomGroupBroadcastTargetRow[]> {
    return tx
      .select()
      .from(wecomGroupBroadcastTargets)
      .where(
        tenantWhere(
          wecomGroupBroadcastTargets,
          tenantId,
          eq(wecomGroupBroadcastTargets.broadcastId, broadcastId),
        ),
      );
  },

  async updateTargetsStatusByDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomGroupBroadcastDispatchId,
    fromStatuses: readonly WecomGroupBroadcastTargetStatus[],
    nextStatus: WecomGroupBroadcastTargetStatus,
    extra?: { readonly rejectReasonText?: string | null; readonly sentAt?: Date | null },
  ): Promise<void> {
    await tx
      .update(wecomGroupBroadcastTargets)
      .set({
        receiptStatus: nextStatus,
        ...(extra?.rejectReasonText !== undefined ? { rejectReasonText: extra.rejectReasonText } : {}),
        ...(extra?.sentAt !== undefined ? { sentAt: extra.sentAt } : {}),
        updatedAt: new Date(),
      })
      .where(
        tenantWhere(
          wecomGroupBroadcastTargets,
          tenantId,
          eq(wecomGroupBroadcastTargets.dispatchId, dispatchId),
          inArray(wecomGroupBroadcastTargets.receiptStatus, [...fromStatuses]),
        ),
      );
  },

  async updateTargetByChatId(
    tx: TenantTx,
    tenantId: TenantId,
    dispatchId: WecomGroupBroadcastDispatchId,
    chatId: string,
    patch: {
      readonly receiptStatus: WecomGroupBroadcastTargetStatus;
      readonly rejectReasonText?: string | null;
      readonly sentAt?: Date | null;
    },
  ): Promise<void> {
    await tx
      .update(wecomGroupBroadcastTargets)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        tenantWhere(
          wecomGroupBroadcastTargets,
          tenantId,
          eq(wecomGroupBroadcastTargets.dispatchId, dispatchId),
          eq(wecomGroupBroadcastTargets.chatId, chatId),
        ),
      );
  },

  /** 路 1（R3-P1-7）：平台只读扫描 PENDING 滞留派发单（不截断，命中 idx_wecom_gb_dispatches_pending） */
  async listPendingDispatchesCursorPlatform(
    tx: PlatformTx,
    afterId: string | null,
    limit = 50,
  ): Promise<WecomGroupBroadcastDispatchRow[]> {
    const conds = [eq(wecomGroupBroadcastDispatches.dispatchStatus, 'PENDING')];
    if (afterId) conds.push(sql`${wecomGroupBroadcastDispatches.id} > ${afterId}`);
    return tx
      .select()
      .from(wecomGroupBroadcastDispatches)
      .where(and(...conds))
      .orderBy(asc(wecomGroupBroadcastDispatches.id))
      .limit(limit);
  },

  /** 路 2（R3-P1-7 / R4-P1-2）：平台只读扫描 72h 内 DISPATCHED 派发单（首轮不拼复合比较） */
  async listDispatchedForPollCursorPlatform(
    tx: PlatformTx,
    since72h: Date,
    cursor: { readonly dispatchedAt: Date; readonly id: string } | null,
    limit = 50,
  ): Promise<WecomGroupBroadcastDispatchRow[]> {
    const conds = [
      eq(wecomGroupBroadcastDispatches.dispatchStatus, 'DISPATCHED'),
      gte(wecomGroupBroadcastDispatches.dispatchedAt, since72h),
    ];
    if (cursor) {
      conds.push(
        sql`(${wecomGroupBroadcastDispatches.dispatchedAt}, ${wecomGroupBroadcastDispatches.id}) > (${cursor.dispatchedAt}, ${cursor.id})`,
      );
    }
    return tx
      .select()
      .from(wecomGroupBroadcastDispatches)
      .where(and(...conds))
      .orderBy(asc(wecomGroupBroadcastDispatches.dispatchedAt), asc(wecomGroupBroadcastDispatches.id))
      .limit(limit);
  },

  // --- 企微官方 groupchat/statistic 群主级自然日统计 ---

  async upsertOwnerDailyStatsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly connectionId: WecomConnectionId;
      readonly ownerWecomUserId: string;
      readonly statDateKey: string;
      readonly chatTotal: number;
      readonly chatHasMsg: number;
      readonly newChatCnt: number;
      readonly newMemberCnt: number;
      readonly memberTotal: number;
      readonly memberHasMsg: number;
      readonly msgTotal: number;
    }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const now = new Date();
    await tx
      .insert(wecomGroupOwnerDailyStats)
      .values(
        items.map((item) => ({
          id: IdFactory.wecomGroupOwnerDailyStat(),
          tenantId,
          connectionId: item.connectionId,
          ownerWecomUserId: item.ownerWecomUserId,
          statDateKey: item.statDateKey,
          chatTotal: item.chatTotal,
          chatHasMsg: item.chatHasMsg,
          newChatCnt: item.newChatCnt,
          newMemberCnt: item.newMemberCnt,
          memberTotal: item.memberTotal,
          memberHasMsg: item.memberHasMsg,
          msgTotal: item.msgTotal,
          syncedAt: now,
          createdAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [
          wecomGroupOwnerDailyStats.tenantId,
          wecomGroupOwnerDailyStats.connectionId,
          wecomGroupOwnerDailyStats.ownerWecomUserId,
          wecomGroupOwnerDailyStats.statDateKey,
        ],
        set: {
          chatTotal: sql`EXCLUDED.chat_total`,
          chatHasMsg: sql`EXCLUDED.chat_has_msg`,
          newChatCnt: sql`EXCLUDED.new_chat_cnt`,
          newMemberCnt: sql`EXCLUDED.new_member_cnt`,
          memberTotal: sql`EXCLUDED.member_total`,
          memberHasMsg: sql`EXCLUDED.member_has_msg`,
          msgTotal: sql`EXCLUDED.msg_total`,
          syncedAt: now,
          updatedAt: now,
        },
      });
  },

  async listOwnerDailyStatsSince(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    sinceDateKey: string,
  ): Promise<WecomGroupOwnerDailyStatRow[]> {
    return tx
      .select()
      .from(wecomGroupOwnerDailyStats)
      .where(
        tenantWhere(
          wecomGroupOwnerDailyStats,
          tenantId,
          eq(wecomGroupOwnerDailyStats.connectionId, connectionId),
          gte(wecomGroupOwnerDailyStats.statDateKey, sinceDateKey),
        ),
      );
  },

  async markGroupBroadcastSentTime(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    chatIds: readonly string[],
    sentAt: Date,
  ): Promise<void> {
    if (chatIds.length === 0) return;
    await tx
      .update(wecomGroups)
      .set({ lastBroadcastAt: sentAt, updatedAt: sentAt })
      .where(
        tenantWhere(
          wecomGroups,
          tenantId,
          eq(wecomGroups.connectionId, connectionId),
          inArray(wecomGroups.chatId, [...chatIds]),
        ),
      );
  },
};
