import { asc, eq, inArray, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type LeadId,
  type TenantId,
  type WecomConnectionId,
  type WecomContactIdentityId,
} from '@lingshu/shared';
import { withSavepoint, type TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import {
  wecomActionJobs,
  wecomContactIdentities,
  wecomSessions,
  type WecomContactIdentityRow,
} from '../schema/wecom.js';

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: string; cause?: { code?: string } }).code
    ?? (err as { cause?: { code?: string } }).cause?.code;
  return code === '23505';
}

/** 企微跨通道客户身份收敛仓储（严格按 tenantId + connectionId 隔离） */
export const wecomIdentityRepository = {
  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    identityId: WecomContactIdentityId,
  ): Promise<WecomContactIdentityRow | null> {
    const [row] = await tx
      .select()
      .from(wecomContactIdentities)
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, identityId)))
      .limit(1);
    return row ?? null;
  },

  async findByUnionid(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    unionid: string,
  ): Promise<WecomContactIdentityRow | null> {
    const [row] = await tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          eq(wecomContactIdentities.unionid, unionid),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findByKfExternalUserId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    kfExternalUserId: string,
  ): Promise<WecomContactIdentityRow | null> {
    const [row] = await tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          eq(wecomContactIdentities.kfExternalUserId, kfExternalUserId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findByContactExternalUserId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    contactExternalUserId: string,
  ): Promise<WecomContactIdentityRow | null> {
    const [row] = await tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          eq(wecomContactIdentities.contactExternalUserId, contactExternalUserId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 批量按企微外部联系人 ID 查询身份映射（消除客户群高意向名单 N+1 查询） */
  async findByContactExternalUserIds(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    contactExternalUserIds: readonly string[],
  ): Promise<WecomContactIdentityRow[]> {
    if (contactExternalUserIds.length === 0) return [];
    const unique = [...new Set(contactExternalUserIds.filter(Boolean))];
    if (unique.length === 0) return [];
    return tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          inArray(wecomContactIdentities.contactExternalUserId, unique),
        ),
      );
  },

  async findByIds(
    tx: TenantTx,
    tenantId: TenantId,
    identityIds: readonly WecomContactIdentityId[],
  ): Promise<WecomContactIdentityRow[]> {
    if (identityIds.length === 0) return [];
    return tx
      .select()
      .from(wecomContactIdentities)
      .where(tenantWhere(wecomContactIdentities, tenantId, inArray(wecomContactIdentities.id, [...identityIds])));
  },

  /**
   * 幂等插入或更新身份记录（P0-7 / TECH_DESIGN §2.3.7）：
   * - 同 (tenantId, connectionId) 内按 unionid / kfExternalUserId / contactExternalUserId 查出全部匹配行，按 id ASC 加行锁防死锁；
   * - 若命中多行（先客服无 unionid 建行 A，后加好友建行 B 再补 unionid），合并回主行 A 并迁移 wecom_sessions 与 wecom_action_jobs；
   * - 新建包裹 withSavepoint 捕获并发 23505 后重查合并，杜绝并发死循环。
   */
  async upsertByUnionidOrExternalId(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly unionid?: string | null;
      readonly kfExternalUserId?: string | null;
      readonly contactExternalUserId?: string | null;
      readonly nickname?: string | null;
      readonly avatarUrl?: string | null;
      readonly followWecomUserId?: string | null;
      readonly isFriend?: boolean;
    },
  ): Promise<WecomContactIdentityRow> {
    const queryMatchingLocked = async (): Promise<WecomContactIdentityRow[]> => {
      const orConds = [];
      if (input.unionid) orConds.push(eq(wecomContactIdentities.unionid, input.unionid));
      if (input.kfExternalUserId) {
        orConds.push(eq(wecomContactIdentities.kfExternalUserId, input.kfExternalUserId));
      }
      if (input.contactExternalUserId) {
        orConds.push(eq(wecomContactIdentities.contactExternalUserId, input.contactExternalUserId));
      }
      if (orConds.length === 0) return [];
      return tx
        .select()
        .from(wecomContactIdentities)
        .where(
          tenantWhere(
            wecomContactIdentities,
            tenantId,
            eq(wecomContactIdentities.connectionId, input.connectionId),
            or(...orConds)!,
          ),
        )
        .orderBy(asc(wecomContactIdentities.id))
        .for('update');
    };

    const mergeAndReturn = async (matched: readonly WecomContactIdentityRow[]): Promise<WecomContactIdentityRow> => {
      const primary = matched[0]!;
      let mergedUnionid = input.unionid ?? primary.unionid;
      let mergedKfExt = input.kfExternalUserId ?? primary.kfExternalUserId;
      let mergedContactExt = input.contactExternalUserId ?? primary.contactExternalUserId;
      let mergedNickname = input.nickname?.trim() || primary.nickname;
      let mergedAvatar = input.avatarUrl ?? primary.avatarUrl;
      let mergedFollowUser = input.followWecomUserId ?? primary.followWecomUserId;
      const followSet = new Set<string>(primary.followWecomUserIdsJson ?? []);
      if (primary.followWecomUserId) followSet.add(primary.followWecomUserId);
      if (input.followWecomUserId) followSet.add(input.followWecomUserId);
      let mergedIsFriend = primary.isFriend || input.isFriend === true;
      let mergedLeadId = primary.leadId;
      let mergedPendingTagSync = primary.pendingTagSync;

      if (matched.length > 1) {
        const primaryKfSessions = await tx
          .select({ kfAccountId: wecomSessions.kfAccountId })
          .from(wecomSessions)
          .where(
            tenantWhere(
              wecomSessions,
              tenantId,
              eq(wecomSessions.contactIdentityId, primary.id),
              eq(wecomSessions.sessionKind, 'KF_CHAT'),
            ),
          );
        const primaryKfSet = new Set(primaryKfSessions.map((r) => r.kfAccountId).filter(Boolean));

        for (const dup of matched.slice(1)) {
          mergedUnionid = mergedUnionid ?? dup.unionid;
          mergedKfExt = mergedKfExt ?? dup.kfExternalUserId;
          mergedContactExt = mergedContactExt ?? dup.contactExternalUserId;
          if ((!mergedNickname || mergedNickname === '微信客户') && dup.nickname && dup.nickname !== '微信客户') {
            mergedNickname = dup.nickname;
          }
          mergedAvatar = mergedAvatar ?? dup.avatarUrl;
          mergedFollowUser = mergedFollowUser ?? dup.followWecomUserId;
          for (const f of dup.followWecomUserIdsJson ?? []) followSet.add(f);
          if (dup.followWecomUserId) followSet.add(dup.followWecomUserId);
          mergedIsFriend = mergedIsFriend || dup.isFriend;
          mergedLeadId = mergedLeadId ?? dup.leadId;
          mergedPendingTagSync = mergedPendingTagSync || dup.pendingTagSync;

          // 迁移 wecom_sessions（避开同 kfAccountId 的唯一冲突）
          const dupSessions = await tx
            .select({ id: wecomSessions.id, sessionKind: wecomSessions.sessionKind, kfAccountId: wecomSessions.kfAccountId })
            .from(wecomSessions)
            .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.contactIdentityId, dup.id)));
          for (const s of dupSessions) {
            if (s.sessionKind === 'KF_CHAT' && s.kfAccountId && primaryKfSet.has(s.kfAccountId)) {
              continue;
            }
            await tx
              .update(wecomSessions)
              .set({ contactIdentityId: primary.id, updatedAt: new Date() })
              .where(tenantWhere(wecomSessions, tenantId, eq(wecomSessions.id, s.id)));
            if (s.sessionKind === 'KF_CHAT' && s.kfAccountId) {
              primaryKfSet.add(s.kfAccountId);
            }
          }

          // 迁移 wecom_action_jobs 的 subjectId（保证 WAIT_FRIEND TAG 等任务不丢失）
          await tx
            .update(wecomActionJobs)
            .set({ subjectId: primary.id, updatedAt: new Date() })
            .where(
              tenantWhere(
                wecomActionJobs,
                tenantId,
                eq(wecomActionJobs.connectionId, input.connectionId),
                eq(wecomActionJobs.subjectId, dup.id),
              ),
            );

          // 先删副行释放唯一约束，再更新主行
          await tx
            .delete(wecomContactIdentities)
            .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, dup.id)));
        }
      }

      const [updated] = await tx
        .update(wecomContactIdentities)
        .set({
          unionid: mergedUnionid,
          kfExternalUserId: mergedKfExt,
          contactExternalUserId: mergedContactExt,
          nickname: mergedNickname || '微信客户',
          avatarUrl: mergedAvatar,
          followWecomUserId: mergedFollowUser,
          followWecomUserIdsJson: [...followSet],
          isFriend: mergedIsFriend,
          leadId: mergedLeadId,
          pendingTagSync: mergedPendingTagSync,
          updatedAt: new Date(),
        })
        .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, primary.id)))
        .returning();
      return updated!;
    };

    const matched = await queryMatchingLocked();
    if (matched.length > 0) {
      return mergeAndReturn(matched);
    }

    try {
      return await withSavepoint(tx, 'wecom_identity_upsert', async (sp) => {
        const [created] = await sp
          .insert(wecomContactIdentities)
          .values({
            id: IdFactory.wecomContactIdentity(),
            tenantId,
            connectionId: input.connectionId,
            unionid: input.unionid ?? null,
            kfExternalUserId: input.kfExternalUserId ?? null,
            contactExternalUserId: input.contactExternalUserId ?? null,
            nickname: input.nickname?.trim() || '微信客户',
            avatarUrl: input.avatarUrl ?? null,
            followWecomUserId: input.followWecomUserId ?? null,
            followWecomUserIdsJson: input.followWecomUserId ? [input.followWecomUserId] : [],
            isFriend: input.isFriend === true,
          })
          .returning();
        return created!;
      });
    } catch (err) {
      if (!isPgUniqueViolation(err)) throw err;
      const retryMatched = await queryMatchingLocked();
      if (retryMatched.length === 0) throw err;
      return mergeAndReturn(retryMatched);
    }
  },

  async attachLeadId(
    tx: TenantTx,
    tenantId: TenantId,
    identityId: WecomContactIdentityId,
    leadId: LeadId,
  ): Promise<void> {
    await tx
      .update(wecomContactIdentities)
      .set({ leadId, updatedAt: new Date() })
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, identityId)));
  },

  async setPendingTagSync(
    tx: TenantTx,
    tenantId: TenantId,
    identityId: WecomContactIdentityId,
    pending: boolean,
  ): Promise<void> {
    await tx
      .update(wecomContactIdentities)
      .set({ pendingTagSync: pending, updatedAt: new Date() })
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, identityId)));
  },

  /** 原子抢占待补打标签标记（避免并发重复补打） */
  async claimPendingTagSyncAtomically(
    tx: TenantTx,
    tenantId: TenantId,
    identityId: WecomContactIdentityId,
  ): Promise<boolean> {
    const rows = await tx
      .update(wecomContactIdentities)
      .set({ pendingTagSync: false, updatedAt: new Date() })
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.id, identityId),
          eq(wecomContactIdentities.pendingTagSync, true),
        ),
      )
      .returning({ id: wecomContactIdentities.id });
    return rows.length > 0;
  },

  async countByLeadId(tx: TenantTx, tenantId: TenantId, leadId: LeadId): Promise<number> {
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomContactIdentities)
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.leadId, leadId)));
    return row?.count ?? 0;
  },

  /** 删好友回调：从多跟进人集合移出对应员工；数组清空时置 isFriend=false */
  async removeFollowWecomUserId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    contactExternalUserId: string,
    wecomUserId: string,
    markDeletedByCustomer: boolean,
  ): Promise<void> {
    const [row] = await tx
      .select()
      .from(wecomContactIdentities)
      .where(
        tenantWhere(
          wecomContactIdentities,
          tenantId,
          eq(wecomContactIdentities.connectionId, connectionId),
          eq(wecomContactIdentities.contactExternalUserId, contactExternalUserId),
        ),
      )
      .for('update')
      .limit(1);
    if (!row) return;
    const nextFollows = (row.followWecomUserIdsJson ?? []).filter((id) => id !== wecomUserId);
    const nextPrimary = row.followWecomUserId === wecomUserId ? (nextFollows[0] ?? null) : row.followWecomUserId;
    const nextIsFriend = nextFollows.length > 0;
    await tx
      .update(wecomContactIdentities)
      .set({
        followWecomUserId: nextPrimary,
        followWecomUserIdsJson: nextFollows,
        isFriend: nextIsFriend,
        ...(markDeletedByCustomer && !nextIsFriend ? { isDeletedByCustomer: true } : {}),
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, row.id)));
  },

  async updateCorpTagIds(
    tx: TenantTx,
    tenantId: TenantId,
    identityId: WecomContactIdentityId,
    corpTagIds: readonly string[],
  ): Promise<void> {
    await tx
      .update(wecomContactIdentities)
      .set({ corpTagIdsJson: [...new Set(corpTagIds)], updatedAt: new Date() })
      .where(tenantWhere(wecomContactIdentities, tenantId, eq(wecomContactIdentities.id, identityId)));
  },
};
