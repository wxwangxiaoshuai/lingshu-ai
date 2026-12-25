import { desc, eq, inArray, sql } from 'drizzle-orm';
import {
  IdFactory,
  type StoreId,
  type TenantId,
  type WecomChannelEntryId,
  type WecomChannelEntryType,
  type WecomConnectionId,
  type WecomKfAccountId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenantWhere } from '../tenant-scope.js';
import { wecomChannelEntries, type WecomChannelEntryRow } from '../schema/wecom.js';

/** 企微活码与微信客服入口仓储（停用仅置 is_enabled=false 不硬删） */
export const wecomChannelEntryRepository = {
  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .select()
      .from(wecomChannelEntries)
      .where(tenantWhere(wecomChannelEntries, tenantId, eq(wecomChannelEntries.id, entryId)))
      .limit(1);
    return row ?? null;
  },

  async findByStateCode(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    stateCode: string,
    enabledOnly = false,
  ): Promise<WecomChannelEntryRow | null> {
    const conds = [
      eq(wecomChannelEntries.connectionId, connectionId),
      eq(wecomChannelEntries.stateCode, stateCode),
    ];
    if (enabledOnly) conds.push(eq(wecomChannelEntries.isEnabled, true));
    const [row] = await tx
      .select()
      .from(wecomChannelEntries)
      .where(tenantWhere(wecomChannelEntries, tenantId, ...conds))
      .limit(1);
    return row ?? null;
  },

  async findBySceneCode(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    sceneCode: string,
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .select()
      .from(wecomChannelEntries)
      .where(
        tenantWhere(
          wecomChannelEntries,
          tenantId,
          eq(wecomChannelEntries.connectionId, connectionId),
          eq(wecomChannelEntries.sceneCode, sceneCode),
        ),
      )
      .limit(1);
    return row ?? null;
  },

  async findBySceneCodes(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    sceneCodes: readonly string[],
  ): Promise<WecomChannelEntryRow[]> {
    if (sceneCodes.length === 0) return [];
    return tx
      .select()
      .from(wecomChannelEntries)
      .where(
        tenantWhere(
          wecomChannelEntries,
          tenantId,
          eq(wecomChannelEntries.connectionId, connectionId),
          inArray(wecomChannelEntries.sceneCode, [...sceneCodes]),
        ),
      );
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter?: {
      readonly connectionId?: WecomConnectionId;
      readonly entryType?: WecomChannelEntryType;
      readonly storeIds?: readonly StoreId[];
      readonly enabledOnly?: boolean;
    },
  ): Promise<WecomChannelEntryRow[]> {
    const conds = [];
    if (filter?.connectionId) conds.push(eq(wecomChannelEntries.connectionId, filter.connectionId));
    if (filter?.entryType) conds.push(eq(wecomChannelEntries.entryType, filter.entryType));
    if (filter?.storeIds && filter.storeIds.length > 0) {
      conds.push(inArray(wecomChannelEntries.storeId, [...filter.storeIds]));
    }
    if (filter?.enabledOnly) conds.push(eq(wecomChannelEntries.isEnabled, true));
    return tx
      .select()
      .from(wecomChannelEntries)
      .where(tenantWhere(wecomChannelEntries, tenantId, ...conds))
      .orderBy(desc(wecomChannelEntries.createdAt));
  },

  async countEnabled(
    tx: TenantTx,
    tenantId: TenantId,
    connectionId: WecomConnectionId,
    scope: 'STANDARD' | 'GROUP' | 'ALL' = 'STANDARD',
  ): Promise<number> {
    const conds = [
      eq(wecomChannelEntries.connectionId, connectionId),
      eq(wecomChannelEntries.isEnabled, true),
    ];
    if (scope === 'STANDARD') {
      conds.push(inArray(wecomChannelEntries.entryType, ['CONTACT_WAY', 'KF_LINK']));
    } else if (scope === 'GROUP') {
      conds.push(eq(wecomChannelEntries.entryType, 'GROUP_JOIN_WAY'));
    }
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wecomChannelEntries)
      .where(tenantWhere(wecomChannelEntries, tenantId, ...conds));
    return row?.count ?? 0;
  },

  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly connectionId: WecomConnectionId;
      readonly entryType: WecomChannelEntryType;
      readonly name: string;
      readonly storeId: StoreId;
      readonly sourceChannel: string;
      readonly kfAccountId?: WecomKfAccountId | null;
      readonly servicerWecomUserIdsJson: string[];
      readonly groupChatIdsJson?: string[];
      readonly autoCreateRoom?: boolean;
      readonly roomBaseName?: string | null;
      readonly roomBaseId?: number | null;
      readonly wecomConfigId?: string | null;
      readonly stateCode?: string | null;
      readonly sceneCode?: string | null;
      readonly sceneParam?: string | null;
      readonly qrCodeUrl?: string | null;
      readonly kfUrl?: string | null;
      readonly intentTag?: string | null;
      readonly promisedOffer?: string | null;
      readonly secretCode?: string | null;
    },
  ): Promise<WecomChannelEntryRow> {
    const [row] = await tx
      .insert(wecomChannelEntries)
      .values({
        id: IdFactory.wecomChannelEntry(),
        tenantId,
        connectionId: input.connectionId,
        entryType: input.entryType,
        name: input.name,
        storeId: input.storeId,
        sourceChannel: input.sourceChannel,
        kfAccountId: input.kfAccountId ?? null,
        servicerWecomUserIdsJson: input.servicerWecomUserIdsJson,
        groupChatIdsJson: input.groupChatIdsJson ?? [],
        autoCreateRoom: input.autoCreateRoom ?? true,
        roomBaseName: input.roomBaseName ?? null,
        roomBaseId: input.roomBaseId ?? null,
        wecomConfigId: input.wecomConfigId ?? null,
        stateCode: input.stateCode ?? null,
        sceneCode: input.sceneCode ?? null,
        sceneParam: input.sceneParam ?? null,
        qrCodeUrl: input.qrCodeUrl ?? null,
        kfUrl: input.kfUrl ?? null,
        intentTag: input.intentTag ?? null,
        promisedOffer: input.promisedOffer ?? null,
        secretCode: input.secretCode ?? null,
      })
      .returning();
    return row!;
  },

  async updateWithVersionCheck(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
    expectedVersion: number,
    patch: {
      readonly name?: string;
      readonly storeId?: StoreId;
      readonly sourceChannel?: string;
      readonly servicerWecomUserIdsJson?: string[];
      readonly intentTag?: string | null;
      readonly promisedOffer?: string | null;
      readonly secretCode?: string | null;
    },
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .update(wecomChannelEntries)
      .set({
        ...patch,
        entryVersion: sql`${wecomChannelEntries.entryVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(
        tenantWhere(
          wecomChannelEntries,
          tenantId,
          eq(wecomChannelEntries.id, entryId),
          eq(wecomChannelEntries.entryVersion, expectedVersion),
        ),
      )
      .returning();
    return row ?? null;
  },

  async disable(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .update(wecomChannelEntries)
      .set({
        isEnabled: false,
        entryVersion: sql`${wecomChannelEntries.entryVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomChannelEntries, tenantId, eq(wecomChannelEntries.id, entryId)))
      .returning();
    return row ?? null;
  },

  async enable(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .update(wecomChannelEntries)
      .set({
        isEnabled: true,
        entryVersion: sql`${wecomChannelEntries.entryVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomChannelEntries, tenantId, eq(wecomChannelEntries.id, entryId)))
      .returning();
    return row ?? null;
  },

  async incrementLeadCount(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
  ): Promise<void> {
    await tx
      .update(wecomChannelEntries)
      .set({
        leadCount: sql`${wecomChannelEntries.leadCount} + 1`,
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomChannelEntries, tenantId, eq(wecomChannelEntries.id, entryId)));
  },

  async updateGroupChats(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: WecomChannelEntryId,
    patch: {
      readonly groupChatIdsJson: readonly string[];
      readonly roomBaseName?: string | null;
      readonly roomBaseId?: number | null;
    },
  ): Promise<WecomChannelEntryRow | null> {
    const [row] = await tx
      .update(wecomChannelEntries)
      .set({
        groupChatIdsJson: [...patch.groupChatIdsJson],
        ...(patch.roomBaseName !== undefined ? { roomBaseName: patch.roomBaseName } : {}),
        ...(patch.roomBaseId !== undefined ? { roomBaseId: patch.roomBaseId } : {}),
        entryVersion: sql`${wecomChannelEntries.entryVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(tenantWhere(wecomChannelEntries, tenantId, eq(wecomChannelEntries.id, entryId)))
      .returning();
    return row ?? null;
  },
};
