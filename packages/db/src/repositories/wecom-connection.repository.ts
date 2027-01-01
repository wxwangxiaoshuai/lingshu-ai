import { and, asc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type StoreId,
  type TenantId,
  type UserId,
  type WecomConnectMode,
  type WecomConnectionId,
  type WecomConnectionStatus,
  type WecomKfAccountId,
  type WecomMemberId,
  type WecomTagPolicy,
  type WecomTagTrigger,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope, tenantWhere } from '../tenant-scope.js';
import { escapeLikePattern } from './agent-session-visibility.js';
import {
  wecomConnections,
  wecomCorpTags,
  wecomKfAccounts,
  wecomMembers,
  wecomTagMappings,
  type WecomConnectionRow,
  type WecomCorpTagRow,
  type WecomKfAccountRow,
  type WecomMemberRow,
  type WecomTagMappingRow,
} from '../schema/wecom.js';

export interface ActiveWecomConnectionRoute {
  readonly id: WecomConnectionId;
  readonly tenantId: TenantId;
  readonly corpId: string;
  readonly encryptedCredentials: string;
  readonly keyVersion: string;
}

/** 企微连接、客服账号、成员、标签库与规则映射仓储（严守 T1/T2 多租户隔离） */
export const wecomConnectionRepository = {
  /** 免登录 Webhook 最小列集反查：按唯一激活 corpId 定位租户与密文凭证（强制 PlatformTx） */
  async lookupActiveConnectionRouteByCorpIdPlatform(
    tx: PlatformTx,
    corpId: string,
  ): Promise<ActiveWecomConnectionRoute | null> {
    const [row] = await tx
      .select({
        id: wecomConnections.id,
        tenantId: wecomConnections.tenantId,
        corpId: wecomConnections.corpId,
        encryptedCredentials: wecomConnections.encryptedCredentials,
        keyVersion: wecomConnections.keyVersion,
      })
      .from(wecomConnections)
      .where(
        and(
          eq(wecomConnections.corpId, corpId),
          eq(wecomConnections.status, 'ACTIVE'),
          isNull(wecomConnections.deletedAt),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findActiveByTenant(tx: TenantTx, tenantId: TenantId): Promise<WecomConnectionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        wecomConnections,
        eq(wecomConnections.status, 'ACTIVE'),
        isNull(wecomConnections.deletedAt),
      )
      .limit(1);
    return row ?? null;
  },

  /** 查询租户已绑定的企微连接（含 ACTIVE 与 ERROR 权限异常态），供管理页展示、在线重测与更换配置使用 */
  async findBoundByTenant(tx: TenantTx, tenantId: TenantId): Promise<WecomConnectionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        wecomConnections,
        inArray(wecomConnections.status, ['ACTIVE', 'ERROR']),
        isNull(wecomConnections.deletedAt),
      )
      .limit(1);
    return row ?? null;
  },

  async lockActiveByTenant(tx: TenantTx, tenantId: TenantId): Promise<WecomConnectionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomConnections)
      .where(
        tenantWhere(
          wecomConnections,
          tenantId,
          eq(wecomConnections.status, 'ACTIVE'),
          isNull(wecomConnections.deletedAt),
        ),
      )
      .for('update')
      .limit(1);
    return row ?? null;
  },

  /** 持行锁查询租户已绑定的企微连接（含 ACTIVE 与 ERROR），供保存更新、重测与解绑使用 */
  async lockBoundByTenant(tx: TenantTx, tenantId: TenantId): Promise<WecomConnectionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomConnections)
      .where(
        tenantWhere(
          wecomConnections,
          tenantId,
          inArray(wecomConnections.status, ['ACTIVE', 'ERROR']),
          isNull(wecomConnections.deletedAt),
        ),
      )
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<WecomConnectionRow | null> {
    const [row] = await tx
      .select()
      .from(wecomConnections)
      .where(tenantWhere(wecomConnections, tenantId, eq(wecomConnections.id, connectionId)))
      .limit(1);
    return row ?? null;
  },

  async createConnection(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectMode: WecomConnectMode;
      readonly corpId: string;
      readonly corpName: string;
      readonly agentId: number;
      readonly encryptedCredentials: string;
      readonly keyVersion: string;
      readonly probeResultJson: Record<string, unknown>;
    },
  ): Promise<WecomConnectionRow> {
    const [row] = await tx
      .insert(wecomConnections)
      .values({
        id: IdFactory.wecomConnection(),
        tenantId,
        connectMode: input.connectMode,
        corpId: input.corpId,
        corpName: input.corpName,
        agentId: input.agentId,
        encryptedCredentials: input.encryptedCredentials,
        keyVersion: input.keyVersion,
        status: 'ACTIVE',
        probeResultJson: input.probeResultJson,
      })
      .returning();
    return row!;
  },

  async updateConnectionFields(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    patch: {
      readonly corpName?: string;
      readonly agentId?: number;
      readonly encryptedCredentials?: string;
      readonly keyVersion?: string;
      readonly status?: WecomConnectionStatus;
      readonly probeResultJson?: Record<string, unknown>;
      readonly tagPolicyJson?: WecomTagPolicy;
      readonly welcomeTemplateText?: string;
      readonly customHandoffKeywordsJson?: string[];
      readonly tagSyncWarning?: string | null;
      readonly lastSyncedAt?: Date;
      readonly autoWakeupEnabled?: boolean;
      readonly autoMomentsEnabled?: boolean;
      readonly sidebarDomain?: string | null;
      readonly sidebarDomainVerifiedAt?: Date | null;
      readonly sidebarAllowAllActiveMembers?: boolean;
      readonly autoGroupHealthEnabled?: boolean;
      readonly lastContactSyncAt?: Date | null;
      readonly bumpVersion?: boolean;
      readonly bumpSidebarRevocationEpoch?: boolean;
    },
  ): Promise<WecomConnectionRow | null> {
    const { bumpVersion, bumpSidebarRevocationEpoch, ...fields } = patch;
    const [row] = await tx
      .update(wecomConnections)
      .set({
        ...fields,
        ...(bumpVersion ? { configVersion: sql`${wecomConnections.configVersion} + 1` } : {}),
        ...(bumpSidebarRevocationEpoch
          ? { sidebarRevocationEpoch: sql`${wecomConnections.sidebarRevocationEpoch} + 1` }
          : {}),
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomConnections, tenantId, eq(wecomConnections.id, connectionId)))
      .returning();
    return row ?? null;
  },

  async listKfAccounts(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<WecomKfAccountRow[]> {
    return tx
      .select()
      .from(wecomKfAccounts)
      .where(tenantWhere(wecomKfAccounts, tenantId, eq(wecomKfAccounts.connectionId, connectionId)))
      .orderBy(asc(wecomKfAccounts.createdAt));
  },

  async findKfAccountByOpenKfId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    openKfId: string,
  ): Promise<WecomKfAccountRow | null> {
    const [row] = await tx
      .select()
      .from(wecomKfAccounts)
      .where(
        tenantWhere(
          wecomKfAccounts,
          tenantId,
          eq(wecomKfAccounts.connectionId, connectionId),
          eq(wecomKfAccounts.openKfId, openKfId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findKfAccountById(
    tx: TenantTx,
    tenantId: TenantId,
    kfAccountId: WecomKfAccountId,
  ): Promise<WecomKfAccountRow | null> {
    const [row] = await tx
      .select()
      .from(wecomKfAccounts)
      .where(tenantWhere(wecomKfAccounts, tenantId, eq(wecomKfAccounts.id, kfAccountId)))
      .limit(1);
    return row ?? null;
  },

  async upsertKfAccount(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly openKfId: string;
      readonly name: string;
      readonly avatarUrl?: string | null;
      readonly defaultStoreId?: StoreId | null;
    },
  ): Promise<WecomKfAccountRow> {
    const [row] = await tx
      .insert(wecomKfAccounts)
      .values({
        id: IdFactory.wecomKfAccount(),
        tenantId,
        connectionId: input.connectionId,
        openKfId: input.openKfId,
        name: input.name,
        avatarUrl: input.avatarUrl ?? null,
        defaultStoreId: input.defaultStoreId ?? null,
      })
      .onConflictDoUpdate({
        target: [wecomKfAccounts.tenantId, wecomKfAccounts.connectionId, wecomKfAccounts.openKfId],
        set: { name: input.name, avatarUrl: input.avatarUrl ?? null, updatedAt: new Date() },
      })
      .returning();
    return row!;
  },

  /** 单调 CAS 推进 sync_cursor，防止锁失权并发写回旧游标（P0-5） */
  async advanceSyncCursorCas(
    tx: TenantTx,
    tenantId: TenantId,
    kfAccountId: WecomKfAccountId,
    expectedCursor: string | null,
    nextCursor: string,
  ): Promise<boolean> {
    const cursorCond =
      expectedCursor === null
        ? isNull(wecomKfAccounts.syncCursor)
        : eq(wecomKfAccounts.syncCursor, expectedCursor);
    const rows = await tx
      .update(wecomKfAccounts)
      .set({ syncCursor: nextCursor, updatedAt: new Date() })
      .where(tenantWhere(wecomKfAccounts, tenantId, eq(wecomKfAccounts.id, kfAccountId), cursorCond))
      .returning({ id: wecomKfAccounts.id });
    return rows.length > 0;
  },

  /** 批量 upsert 微信客服账号（规则 11 批量 I/O） */
  async upsertKfAccountsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly connectionId: WecomConnectionId;
      readonly openKfId: string;
      readonly name: string;
      readonly avatarUrl?: string | null;
      readonly defaultStoreId?: StoreId | null;
    }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const now = new Date();
    await tx
      .insert(wecomKfAccounts)
      .values(
        items.map((input) => ({
          id: IdFactory.wecomKfAccount(),
          tenantId,
          connectionId: input.connectionId,
          openKfId: input.openKfId,
          name: input.name,
          avatarUrl: input.avatarUrl ?? null,
          defaultStoreId: input.defaultStoreId ?? null,
        })),
      )
      .onConflictDoUpdate({
        target: [wecomKfAccounts.tenantId, wecomKfAccounts.connectionId, wecomKfAccounts.openKfId],
        set: {
          name: sql`excluded.name`,
          avatarUrl: sql`excluded.avatar_url`,
          updatedAt: now,
        },
      });
  },

  async updateKfAccount(
    tx: TenantTx,
    tenantId: TenantId,
    kfAccountId: WecomKfAccountId,
    patch: {
      readonly defaultStoreId?: StoreId | null;
      readonly defaultServicerWecomUserId?: string | null;
      readonly isEnabled?: boolean;
      readonly syncCursor?: string;
    },
  ): Promise<WecomKfAccountRow | null> {
    const [row] = await tx
      .update(wecomKfAccounts)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(wecomKfAccounts, tenantId, eq(wecomKfAccounts.id, kfAccountId)))
      .returning();
    return row ?? null;
  },

  async listMembers(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
  ): Promise<WecomMemberRow[]> {
    return tx
      .select()
      .from(wecomMembers)
      .where(tenantWhere(wecomMembers, tenantId, eq(wecomMembers.connectionId, connectionId)))
      .orderBy(asc(wecomMembers.name));
  },

  async upsertMember(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly wecomUserId: string;
      readonly name: string;
      readonly departmentIdsJson: number[];
      readonly isActive: boolean;
    },
  ): Promise<WecomMemberRow> {
    const [row] = await tx
      .insert(wecomMembers)
      .values({
        id: IdFactory.wecomMember(),
        tenantId,
        connectionId: input.connectionId,
        wecomUserId: input.wecomUserId,
        name: input.name,
        departmentIdsJson: input.departmentIdsJson,
        isActive: input.isActive,
      })
      .onConflictDoUpdate({
        target: [wecomMembers.tenantId, wecomMembers.connectionId, wecomMembers.wecomUserId],
        set: {
          name: input.name,
          departmentIdsJson: input.departmentIdsJson,
          isActive: input.isActive,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row!;
  },

  /** 批量 upsert 企微成员（规则 11 批量 I/O） */
  async upsertMembersBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly connectionId: WecomConnectionId;
      readonly wecomUserId: string;
      readonly name: string;
      readonly departmentIdsJson: number[];
      readonly isActive: boolean;
    }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const now = new Date();
    const CHUNK = 200;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK);
      await tx
        .insert(wecomMembers)
        .values(
          slice.map((input) => ({
            id: IdFactory.wecomMember(),
            tenantId,
            connectionId: input.connectionId,
            wecomUserId: input.wecomUserId,
            name: input.name,
            departmentIdsJson: input.departmentIdsJson,
            isActive: input.isActive,
          })),
        )
        .onConflictDoUpdate({
          target: [wecomMembers.tenantId, wecomMembers.connectionId, wecomMembers.wecomUserId],
          set: {
            name: sql`excluded.name`,
            departmentIdsJson: sql`excluded.department_ids_json`,
            isActive: sql`excluded.is_active`,
            updatedAt: now,
          },
        });
    }
  },

  async bindMember(
    tx: TenantTx,
    tenantId: TenantId,
    memberId: WecomMemberId,
    patch: { readonly boundUserId?: UserId | null; readonly storeId?: StoreId | null },
  ): Promise<WecomMemberRow | null> {
    const [row] = await tx
      .update(wecomMembers)
      .set({ ...patch, updatedAt: new Date() })
      .where(tenantWhere(wecomMembers, tenantId, eq(wecomMembers.id, memberId)))
      .returning();
    return row ?? null;
  },

  async findMemberById(
    tx: TenantTx,
    tenantId: TenantId,
    memberId: WecomMemberId,
  ): Promise<WecomMemberRow | null> {
    const [row] = await tx
      .select()
      .from(wecomMembers)
      .where(tenantWhere(wecomMembers, tenantId, eq(wecomMembers.id, memberId)))
      .limit(1);
    return row ?? null;
  },

  async findMemberByWecomUserId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    wecomUserId: string,
  ): Promise<WecomMemberRow | null> {
    const [row] = await tx
      .select()
      .from(wecomMembers)
      .where(
        tenantWhere(
          wecomMembers,
          tenantId,
          eq(wecomMembers.connectionId, connectionId),
          eq(wecomMembers.wecomUserId, wecomUserId),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async updateMemberLastPickedStore(
    tx: TenantTx,
    tenantId: TenantId,
    memberId: WecomMemberId,
    storeId: StoreId,
  ): Promise<void> {
    await tx
      .update(wecomMembers)
      .set({ lastPickedStoreId: storeId, updatedAt: new Date() })
      .where(tenantWhere(wecomMembers, tenantId, eq(wecomMembers.id, memberId)));
  },

  async setMemberActiveByWecomUserId(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    wecomUserId: string,
    isActive: boolean,
  ): Promise<WecomMemberRow | null> {
    const [row] = await tx
      .update(wecomMembers)
      .set({ isActive, updatedAt: new Date() })
      .where(
        tenantWhere(
          wecomMembers,
          tenantId,
          eq(wecomMembers.connectionId, connectionId),
          eq(wecomMembers.wecomUserId, wecomUserId),
        ),
      )
      .returning();
    return row ?? null;
  },

  /** 批量将不在远端在职列表中的成员置为非在职，返回受影响成员 ID（供事务外驱逐会话） */
  async deactivateMembersNotInList(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    activeWecomUserIds: readonly string[],
  ): Promise<WecomMemberId[]> {
    if (activeWecomUserIds.length === 0) return [];
    const rows = await tx
      .update(wecomMembers)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        tenantWhere(
          wecomMembers,
          tenantId,
          eq(wecomMembers.connectionId, connectionId),
          eq(wecomMembers.isActive, true),
          sql`${wecomMembers.wecomUserId} NOT IN (${sql.join(
            activeWecomUserIds.map((uid) => sql`${uid}`),
            sql`, `,
          )})`,
        ),
      )
      .returning({ id: wecomMembers.id });
    return rows.map((r) => r.id);
  },

  async batchUpdateMemberStores(
    tx: TenantTx,
    tenantId: TenantId,
    updates: readonly { readonly memberId: WecomMemberId; readonly storeId: StoreId }[],
  ): Promise<WecomMemberId[]> {
    if (updates.length === 0) return [];
    const now = new Date();
    const valuesSql = sql.join(
      updates.map((u) => sql`(${u.memberId}::text, ${u.storeId}::text)`),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE wecom_members AS m
      SET store_id = v.store_id, updated_at = ${now}
      FROM (VALUES ${valuesSql}) AS v(id, store_id)
      WHERE m.tenant_id = ${tenantId} AND m.id = v.id
    `);
    return updates.map((u) => u.memberId);
  },

  async upsertCorpTag(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly wecomTagId: string;
      readonly wecomGroupId: string;
      readonly groupName: string;
      readonly tagName: string;
      readonly isDeleted?: boolean;
    },
  ): Promise<WecomCorpTagRow> {
    const [row] = await tx
      .insert(wecomCorpTags)
      .values({
        id: IdFactory.wecomCorpTag(),
        tenantId,
        connectionId: input.connectionId,
        wecomTagId: input.wecomTagId,
        wecomGroupId: input.wecomGroupId,
        groupName: input.groupName,
        tagName: input.tagName,
        isDeleted: input.isDeleted ?? false,
      })
      .onConflictDoUpdate({
        target: [wecomCorpTags.tenantId, wecomCorpTags.connectionId, wecomCorpTags.wecomTagId],
        set: {
          wecomGroupId: input.wecomGroupId,
          groupName: input.groupName,
          tagName: input.tagName,
          isDeleted: input.isDeleted ?? false,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row!;
  },

  /** 批量 upsert 企业客户标签（规则 11 批量 I/O） */
  async upsertCorpTagsBatch(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly {
      readonly connectionId: WecomConnectionId;
      readonly wecomTagId: string;
      readonly wecomGroupId: string;
      readonly groupName: string;
      readonly tagName: string;
      readonly isDeleted?: boolean;
    }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const now = new Date();
    const CHUNK = 200;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK);
      await tx
        .insert(wecomCorpTags)
        .values(
          slice.map((input) => ({
            id: IdFactory.wecomCorpTag(),
            tenantId,
            connectionId: input.connectionId,
            wecomTagId: input.wecomTagId,
            wecomGroupId: input.wecomGroupId,
            groupName: input.groupName,
            tagName: input.tagName,
            isDeleted: input.isDeleted ?? false,
          })),
        )
        .onConflictDoUpdate({
          target: [wecomCorpTags.tenantId, wecomCorpTags.connectionId, wecomCorpTags.wecomTagId],
          set: {
            wecomGroupId: sql`excluded.wecom_group_id`,
            groupName: sql`excluded.group_name`,
            tagName: sql`excluded.tag_name`,
            isDeleted: sql`excluded.is_deleted`,
            updatedAt: now,
          },
        });
    }
  },

  async listCorpTags(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    filter?: { readonly groupIds?: readonly string[]; readonly q?: string },
  ): Promise<WecomCorpTagRow[]> {
    const conds = [
      eq(wecomCorpTags.connectionId, connectionId),
      eq(wecomCorpTags.isDeleted, false),
    ];
    if (filter?.groupIds && filter.groupIds.length > 0) {
      conds.push(inArray(wecomCorpTags.wecomGroupId, [...filter.groupIds]));
    }
    if (filter?.q?.trim()) {
      const pattern = `%${escapeLikePattern(filter.q.trim())}%`;
      conds.push(or(ilike(wecomCorpTags.tagName, pattern), ilike(wecomCorpTags.groupName, pattern))!);
    }
    return tx
      .select()
      .from(wecomCorpTags)
      .where(tenantWhere(wecomCorpTags, tenantId, ...conds))
      .orderBy(asc(wecomCorpTags.groupName), asc(wecomCorpTags.tagName));
  },

  async listTagMappings(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    scopeKeys?: readonly string[],
  ): Promise<WecomTagMappingRow[]> {
    const conds = [eq(wecomTagMappings.connectionId, connectionId)];
    if (scopeKeys && scopeKeys.length > 0) {
      conds.push(inArray(wecomTagMappings.scopeKey, [...scopeKeys]));
    }
    return tx
      .select()
      .from(wecomTagMappings)
      .where(tenantWhere(wecomTagMappings, tenantId, ...conds));
  },

  async replaceTagMappingsForTrigger(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly scopeKey: string;
      readonly matchKind: 'INTENT' | 'HANDOFF';
      readonly matchValue: WecomTagTrigger;
      readonly tagIds: readonly string[];
    },
  ): Promise<void> {
    await tx
      .delete(wecomTagMappings)
      .where(
        tenantWhere(
          wecomTagMappings,
          tenantId,
          eq(wecomTagMappings.connectionId, input.connectionId),
          eq(wecomTagMappings.scopeKey, input.scopeKey),
          eq(wecomTagMappings.matchKind, input.matchKind),
          eq(wecomTagMappings.matchValue, input.matchValue),
        ),
      );
    if (input.tagIds.length === 0) return;
    await tx.insert(wecomTagMappings).values(
      input.tagIds.map((wecomTagId) => ({
        id: IdFactory.wecomTagMapping(),
        tenantId,
        connectionId: input.connectionId,
        scopeKey: input.scopeKey,
        matchKind: input.matchKind,
        matchValue: input.matchValue,
        wecomTagId,
      })),
    );
  },

  /** 平台只读游标分页列出活跃企微连接（按 id ASC，供每日 04:00 成员状态对账使用） */
  async listActiveConnectionsCursorPlatform(
    tx: PlatformTx,
    afterId: string | null,
    limit = 50,
  ): Promise<readonly Pick<WecomConnectionRow, 'id' | 'tenantId' | 'corpId' | 'encryptedCredentials' | 'keyVersion'>[]> {
    const conds = [eq(wecomConnections.status, 'ACTIVE'), isNull(wecomConnections.deletedAt)];
    if (afterId) {
      conds.push(sql`${wecomConnections.id} > ${afterId}`);
    }
    return tx
      .select({
        id: wecomConnections.id,
        tenantId: wecomConnections.tenantId,
        corpId: wecomConnections.corpId,
        encryptedCredentials: wecomConnections.encryptedCredentials,
        keyVersion: wecomConnections.keyVersion,
      })
      .from(wecomConnections)
      .where(and(...conds))
      .orderBy(asc(wecomConnections.id))
      .limit(limit);
  },

  /** 平台只读列出全部活跃企微连接，供每日错峰存量同步调度使用 */
  async listActiveConnectionsPlatform(
    tx: PlatformTx,
    limit = 500,
    afterId?: WecomConnectionId,
  ): Promise<readonly Pick<WecomConnectionRow, 'id' | 'tenantId' | 'corpId'>[]> {
    const conds = [eq(wecomConnections.status, 'ACTIVE'), isNull(wecomConnections.deletedAt)];
    if (afterId) conds.push(gt(wecomConnections.id, afterId));
    return tx
      .select({
        id: wecomConnections.id,
        tenantId: wecomConnections.tenantId,
        corpId: wecomConnections.corpId,
      })
      .from(wecomConnections)
      .where(and(...conds))
      .orderBy(asc(wecomConnections.id))
      .limit(limit);
  },

  async deleteTagMappingsNotInTagIds(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    allowedTagIds: readonly string[],
  ): Promise<void> {
    if (allowedTagIds.length === 0) {
      await tx
        .delete(wecomTagMappings)
        .where(tenantWhere(wecomTagMappings, tenantId, eq(wecomTagMappings.connectionId, connectionId)));
      return;
    }
    await tx
      .delete(wecomTagMappings)
      .where(
        tenantWhere(
          wecomTagMappings,
          tenantId,
          eq(wecomTagMappings.connectionId, connectionId),
          sql`${wecomTagMappings.wecomTagId} NOT IN (${sql.join(
            allowedTagIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        ),
      );
  },
};
