import { and, asc, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import {
  PLATFORM_TENANT_ID,
  type ConnectorAuthScope,
  type ConnectorAuthType,
  type ConnectorCapabilityCategory,
  type ConnectorId,
  type ConnectorInstallId,
  type ConnectorOwnerScope,
  type ConnectorStatus,
  type ConnectorToolOverrideItem,
  type ConnectorToolSnapshot,
  type ConnectorTransportType,
  type ConnectorVisibility,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { connectorInstallations, connectors } from '../schema/capability.js';

export type ConnectorRow = typeof connectors.$inferSelect;
export type ConnectorInstallationRow = typeof connectorInstallations.$inferSelect;

export interface CreateConnectorInput {
  readonly id: ConnectorId;
  readonly ownerScope: ConnectorOwnerScope;
  readonly visibility?: ConnectorVisibility;
  readonly ownerUserId?: UserId | null;
  readonly templateCode?: string | null;
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly icon?: string | null;
  readonly category?: ConnectorCapabilityCategory;
  readonly transportType: ConnectorTransportType;
  readonly endpointConfig: Record<string, unknown>;
  readonly authScope: ConnectorAuthScope;
  readonly authType: ConnectorAuthType;
  readonly authConfig?: Record<string, unknown>;
  readonly status?: ConnectorStatus;
  readonly toolsSnapshot?: readonly ConnectorToolSnapshot[];
  readonly toolsSyncedAt?: Date | null;
  readonly actorUserId: UserId;
}

export interface UpdateConnectorInput {
  readonly visibility?: ConnectorVisibility;
  readonly name?: string;
  readonly description?: string;
  readonly icon?: string | null;
  readonly category?: ConnectorCapabilityCategory;
  readonly endpointConfig?: Record<string, unknown>;
  readonly authScope?: ConnectorAuthScope;
  readonly authType?: ConnectorAuthType;
  readonly authConfig?: Record<string, unknown>;
  readonly status?: ConnectorStatus;
  readonly toolsSnapshot?: readonly ConnectorToolSnapshot[];
  readonly toolsSyncedAt?: Date | null;
  readonly actorUserId: UserId;
}

export interface UpsertConnectorInstallationInput {
  readonly id: ConnectorInstallId;
  readonly connectorId: ConnectorId;
  readonly scopeType: 'TENANT' | 'USER';
  readonly userId?: UserId | null;
  readonly enabled?: boolean;
  readonly toolOverrides?: Record<string, ConnectorToolOverrideItem>;
  readonly actorUserId: UserId;
}

/** 连接器主表与安装覆写仓储（PLATFORM 行归属 PLATFORM_TENANT_ID，遵循双事务合并查询范式） */
export const capabilityConnectorRepository = {
  /** 租户事务内查询本租户可见连接器：TENANT 全部 + USER 仅本人 */
  async listVisibleInTenant(
    tx: AnyDbTx,
    tenantId: TenantId,
    userId: UserId,
    opts?: { readonly includeDisabled?: boolean },
  ): Promise<ConnectorRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const visibilityCond = or(
      eq(connectors.ownerScope, 'TENANT'),
      eq(connectors.ownerScope, 'PLATFORM'),
      and(eq(connectors.ownerScope, 'USER'), eq(connectors.ownerUserId, userId)),
    )!;
    // 905 铁律：商家/租户可见列表严格过滤 SYSTEM_INTERNAL 平台内置付费连接器
    const conds = [
      isNull(connectors.deletedAt),
      eq(connectors.visibility, 'MARKETPLACE'),
      visibilityCond,
    ];
    if (!opts?.includeDisabled) {
      conds.push(eq(connectors.status, 'ACTIVE'));
    }
    return scope
      .selectFrom(connectors, ...conds)
      .orderBy(asc(connectors.id));
  },

  /** 按租户查询全部未删除连接器（用于 PLATFORM_TENANT_ID 查询官方连接器或统计） */
  async listByTenant(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter?: {
      readonly ownerScope?: ConnectorOwnerScope;
      readonly status?: ConnectorStatus;
      readonly visibility?: ConnectorVisibility;
    },
  ): Promise<ConnectorRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(connectors.deletedAt)];
    if (filter?.ownerScope) conds.push(eq(connectors.ownerScope, filter.ownerScope));
    if (filter?.status) conds.push(eq(connectors.status, filter.status));
    if (filter?.visibility) conds.push(eq(connectors.visibility, filter.visibility));
    return scope.selectFrom(connectors, ...conds).orderBy(asc(connectors.id));
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    opts?: { readonly includeSystemInternal?: boolean },
  ): Promise<ConnectorRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [eq(connectors.id, connectorId), isNull(connectors.deletedAt)];
    // 租户侧默认拦截 SYSTEM_INTERNAL，防止通过已知 connectorId 越权探测平台内置底座
    if (!opts?.includeSystemInternal && tenantId !== PLATFORM_TENANT_ID) {
      conds.push(eq(connectors.visibility, 'MARKETPLACE'));
    }
    const rows = await scope.selectFrom(connectors, ...conds).limit(1);
    return rows[0] ?? null;
  },

  async findBySlug(
    tx: AnyDbTx,
    tenantId: TenantId,
    ownerScope: ConnectorOwnerScope,
    slug: string,
    ownerUserId?: UserId | null,
    opts?: { readonly includeSystemInternal?: boolean },
  ): Promise<ConnectorRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const ownerCond = ownerUserId
      ? eq(connectors.ownerUserId, ownerUserId)
      : isNull(connectors.ownerUserId);
    const conds = [
      eq(connectors.ownerScope, ownerScope),
      eq(connectors.slug, slug),
      ownerCond,
      isNull(connectors.deletedAt),
    ];
    if (!opts?.includeSystemInternal && tenantId !== PLATFORM_TENANT_ID) {
      conds.push(eq(connectors.visibility, 'MARKETPLACE'));
    }
    const rows = await scope.selectFrom(connectors, ...conds).limit(1);
    return rows[0] ?? null;
  },

  async countByScope(
    tx: AnyDbTx,
    tenantId: TenantId,
    ownerScope: 'TENANT' | 'USER',
    ownerUserId?: UserId | null,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [
      eq(connectors.tenantId, tenantId),
      eq(connectors.ownerScope, ownerScope),
      isNull(connectors.deletedAt),
    ];
    if (ownerScope === 'USER' && ownerUserId) {
      conds.push(eq(connectors.ownerUserId, ownerUserId));
    }
    const rows = await scope.tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(connectors)
      .where(and(...conds));
    return rows[0]?.cnt ?? 0;
  },

  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: CreateConnectorInput,
  ): Promise<ConnectorRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const snapshot = [...(input.toolsSnapshot ?? [])];
    const rows = await scope.tx
      .insert(connectors)
      .values({
        id: input.id,
        tenantId,
        ownerScope: input.ownerScope,
        visibility: input.visibility ?? 'MARKETPLACE',
        ownerUserId: input.ownerScope === 'USER' ? (input.ownerUserId ?? input.actorUserId) : null,
        templateCode: input.templateCode ?? null,
        slug: input.slug,
        name: input.name,
        description: input.description ?? '',
        icon: input.icon ?? null,
        category: input.category ?? 'office_general',
        transportType: input.transportType,
        endpointConfig: input.endpointConfig,
        authScope: input.authScope,
        authType: input.authType,
        authConfig: input.authConfig ?? {},
        status: input.status ?? 'ACTIVE',
        toolsSnapshot: snapshot,
        toolCount: snapshot.length,
        toolsSyncedAt: input.toolsSyncedAt ?? null,
        createdBy: input.actorUserId,
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async update(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    input: UpdateConnectorInput,
  ): Promise<ConnectorRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const setValues: Partial<typeof connectors.$inferInsert> = {
      updatedBy: input.actorUserId,
      updatedAt: new Date(),
    };
    if (input.visibility !== undefined) setValues.visibility = input.visibility;
    if (input.name !== undefined) setValues.name = input.name;
    if (input.description !== undefined) setValues.description = input.description;
    if (input.icon !== undefined) setValues.icon = input.icon;
    if (input.category !== undefined) setValues.category = input.category;
    if (input.endpointConfig !== undefined) setValues.endpointConfig = input.endpointConfig;
    if (input.authScope !== undefined) setValues.authScope = input.authScope;
    if (input.authType !== undefined) setValues.authType = input.authType;
    if (input.authConfig !== undefined) setValues.authConfig = input.authConfig;
    if (input.status !== undefined) setValues.status = input.status;
    if (input.toolsSnapshot !== undefined) {
      setValues.toolsSnapshot = [...input.toolsSnapshot];
      setValues.toolCount = input.toolsSnapshot.length;
    }
    if (input.toolsSyncedAt !== undefined) setValues.toolsSyncedAt = input.toolsSyncedAt;

    const rows = await scope
      .update(connectors, setValues, eq(connectors.id, connectorId), isNull(connectors.deletedAt))
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    actorUserId: UserId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        connectors,
        { deletedAt: now, status: 'DISABLED', updatedBy: actorUserId, updatedAt: now },
        eq(connectors.id, connectorId),
        isNull(connectors.deletedAt),
      )
      .returning({ id: connectors.id });
    return rows.length > 0;
  },

  /** 列出当前租户与当前用户的安装开关及工具覆写 */
  async listInstallations(
    tx: AnyDbTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<ConnectorInstallationRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        connectorInstallations,
        or(
          eq(connectorInstallations.scopeType, 'TENANT'),
          and(eq(connectorInstallations.scopeType, 'USER'), eq(connectorInstallations.userId, userId)),
        )!,
      )
      .orderBy(desc(connectorInstallations.updatedAt));
  },

  async findInstallation(
    tx: AnyDbTx,
    tenantId: TenantId,
    connectorId: ConnectorId,
    scopeType: 'TENANT' | 'USER',
    userId?: UserId | null,
  ): Promise<ConnectorInstallationRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const userCond =
      scopeType === 'USER' && userId
        ? eq(connectorInstallations.userId, userId)
        : isNull(connectorInstallations.userId);
    const rows = await scope
      .selectFrom(
        connectorInstallations,
        eq(connectorInstallations.connectorId, connectorId),
        eq(connectorInstallations.scopeType, scopeType),
        userCond,
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async upsertInstallation(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertConnectorInstallationInput,
  ): Promise<ConnectorInstallationRow> {
    const existing = await this.findInstallation(
      tx,
      tenantId,
      input.connectorId,
      input.scopeType,
      input.userId,
    );
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    if (existing) {
      const setValues: Partial<typeof connectorInstallations.$inferInsert> = {
        updatedBy: input.actorUserId,
        updatedAt: now,
      };
      if (input.enabled !== undefined) setValues.enabled = input.enabled;
      // 按工具维度增量合并，避免单工具开关/审批修改冲掉同连接器下其他工具的既有覆写
      if (input.toolOverrides !== undefined) {
        setValues.toolOverrides = {
          ...(existing.toolOverrides ?? {}),
          ...input.toolOverrides,
        };
      }
      const rows = await scope
        .update(connectorInstallations, setValues, eq(connectorInstallations.id, existing.id))
        .returning();
      return rows[0]!;
    }
    const rows = await scope.tx
      .insert(connectorInstallations)
      .values({
        id: input.id,
        tenantId,
        connectorId: input.connectorId,
        scopeType: input.scopeType,
        userId: input.scopeType === 'USER' ? (input.userId ?? input.actorUserId) : null,
        enabled: input.enabled ?? true,
        toolOverrides: input.toolOverrides ?? {},
        updatedBy: input.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  /** 平台管理端：列出全部平台官方连接器 */
  async listPlatformConnectorsPlatform(
    tx: PlatformTx,
    filter?: { readonly status?: ConnectorStatus; readonly visibility?: ConnectorVisibility },
  ): Promise<ConnectorRow[]> {
    const conds = [
      eq(connectors.tenantId, PLATFORM_TENANT_ID),
      eq(connectors.ownerScope, 'PLATFORM'),
      isNull(connectors.deletedAt),
    ];
    if (filter?.status) conds.push(eq(connectors.status, filter.status));
    if (filter?.visibility) conds.push(eq(connectors.visibility, filter.visibility));
    return tx
      .select()
      .from(connectors)
      .where(and(...conds))
      .orderBy(asc(connectors.id));
  },

  /** 平台内部服务端通道：按 slug 查询 SYSTEM_INTERNAL 平台连接器 */
  async findSystemInternalBySlugPlatform(
    tx: PlatformTx,
    slug: string,
  ): Promise<ConnectorRow | null> {
    const rows = await tx
      .select()
      .from(connectors)
      .where(
        and(
          eq(connectors.tenantId, PLATFORM_TENANT_ID),
          eq(connectors.ownerScope, 'PLATFORM'),
          eq(connectors.visibility, 'SYSTEM_INTERNAL'),
          eq(connectors.slug, slug),
          isNull(connectors.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 平台管理端：按 ID 查询官方连接器（含 SYSTEM_INTERNAL） */
  async findByIdPlatform(
    tx: PlatformTx,
    connectorId: ConnectorId,
  ): Promise<ConnectorRow | null> {
    const rows = await tx
      .select()
      .from(connectors)
      .where(
        and(
          eq(connectors.tenantId, PLATFORM_TENANT_ID),
          eq(connectors.ownerScope, 'PLATFORM'),
          eq(connectors.id, connectorId),
          isNull(connectors.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 平台管理端分页查询官方连接器（支持状态、可见范围筛选与名称/标识模糊搜索） */
  async listPlatformConnectorsPagedPlatform(
    tx: PlatformTx,
    filter: {
      readonly status?: ConnectorStatus;
      readonly visibility?: ConnectorVisibility;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: ConnectorRow[]; readonly total: number }> {
    const conds = [
      eq(connectors.tenantId, PLATFORM_TENANT_ID),
      eq(connectors.ownerScope, 'PLATFORM'),
      isNull(connectors.deletedAt),
    ];
    if (filter.status) conds.push(eq(connectors.status, filter.status));
    if (filter.visibility) conds.push(eq(connectors.visibility, filter.visibility));
    const kw = filter.keyword?.trim();
    if (kw) {
      const pattern = `%${kw}%`;
      conds.push(
        or(
          ilike(connectors.name, pattern),
          ilike(connectors.slug, pattern),
          ilike(connectors.id, pattern),
        )!,
      );
    }
    const whereClause = and(...conds);
    const [countRows, items] = await Promise.all([
      tx.select({ cnt: sql<number>`COUNT(*)::int` }).from(connectors).where(whereClause),
      tx
        .select()
        .from(connectors)
        .where(whereClause)
        .orderBy(desc(connectors.createdAt), asc(connectors.id))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },
};
