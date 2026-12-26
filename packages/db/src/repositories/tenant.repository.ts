import { and, count, desc, eq, exists, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { PLATFORM_TENANT_ID, type TenantId, type TenantIndustry, type TenantStatus, type TenantSubIndustry } from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { telecomLedger } from '../schema/billing.js';
import { stores, tenants, users } from '../schema/tenant.js';

export type TenantRow = typeof tenants.$inferSelect;

export interface CreateTenantInput {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: TenantIndustry;
  readonly subIndustry?: TenantSubIndustry | null;
  readonly status?: TenantStatus;
  readonly entitlementsSnapshot?: Record<string, unknown>;
}

export interface ListTenantsFilter {
  readonly page: number;
  readonly pageSize: number;
  readonly keyword?: string;
  /** 仅租户管理允许通过门店及非主理人成员反查。 */
  readonly searchDirectory?: boolean;
  readonly status?: TenantStatus;
  readonly isFrozen?: boolean;
  readonly industry?: TenantIndustry;
}

export const tenantRepository = {
  async findById(tx: AnyDbTx, id: TenantId): Promise<TenantRow | null> {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdate(tx: AnyDbTx, id: TenantId): Promise<TenantRow | null> {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async listPaged(
    tx: PlatformTx,
    page: number,
    pageSize: number,
  ): Promise<{ items: TenantRow[]; total: number }> {
    return tenantRepository.listPagedFiltered(tx, { page, pageSize });
  },

  async listPagedFiltered(
    tx: PlatformTx,
    filter: ListTenantsFilter,
  ): Promise<{ items: TenantRow[]; total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const conditions = [isNull(tenants.deletedAt), ne(tenants.id, PLATFORM_TENANT_ID)];

    if (filter.status) {
      conditions.push(eq(tenants.status, filter.status));
    }
    if (filter.isFrozen !== undefined) {
      conditions.push(eq(tenants.isFrozen, filter.isFrozen));
    }
    if (filter.industry) {
      conditions.push(eq(tenants.industry, filter.industry));
    }
    if (filter.keyword && filter.keyword.trim().length > 0) {
      // 以租户为分页单位，门店和成员只参与匹配，避免同一租户重复计数。
      const pattern = '%' + filter.keyword.trim().replace(/[\\%_]/g, '\\$&') + '%';
      const member = tx.select({ id: users.id }).from(users).where(and(
        eq(users.tenantId, tenants.id),
        filter.searchDirectory ? inArray(users.role, ['tenant_owner', 'store_manager', 'store_operator'])
          : eq(users.role, 'tenant_owner'),
        ilike(users.mobile, pattern),
      ));
      const store = tx.select({ id: stores.id }).from(stores).where(and(
        eq(stores.tenantId, tenants.id), isNull(stores.deletedAt), ilike(stores.name, pattern),
      ));
      const match = or(ilike(tenants.name, pattern), exists(member), filter.searchDirectory ? exists(store) : undefined);
      if (match) conditions.push(match);
    }

    const whereClause = and(...conditions);

    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(tenants)
        .where(whereClause)
        .orderBy(desc(tenants.createdAt), desc(tenants.id))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ value: count() }).from(tenants).where(whereClause),
    ]);

    return {
      items,
      total: Number(totalRows[0]?.value ?? 0),
    };
  },

  async updateFreezeState(
    tx: AnyDbTx,
    id: TenantId,
    input: { isFrozen: boolean; frozenAt: Date | null; frozenReason: string | null },
  ): Promise<TenantRow | null> {
    const rows = await tx
      .update(tenants)
      .set({
        isFrozen: input.isFrozen,
        frozenAt: input.frozenAt,
        frozenReason: input.frozenReason,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async getTelecomBalance(tx: AnyDbTx, tenantId: TenantId): Promise<number> {
    const telecomRows = await tx
      .select({
        balanceAfterMicros: telecomLedger.balanceAfterMicros,
      })
      .from(telecomLedger)
      .where(eq(telecomLedger.tenantId, tenantId))
      .orderBy(desc(telecomLedger.createdAt))
      .limit(1);

    return Number(telecomRows[0]?.balanceAfterMicros ?? 0);
  },

  async listTenantStats(
    tx: PlatformTx,
    tenantIds: readonly TenantId[],
  ): Promise<
    Map<
      string,
      {
        ownerMobile: string | null;
        storeCount: number;
        memberCount: number;
        telecomMicros: number;
      }
    >
  > {
    const result = new Map<
      string,
      {
        ownerMobile: string | null;
        storeCount: number;
        memberCount: number;
        telecomMicros: number;
      }
    >();
    if (tenantIds.length === 0) return result;
    for (const tid of tenantIds) {
      result.set(tid, {
        ownerMobile: null,
        storeCount: 0,
        memberCount: 0,
        telecomMicros: 0,
      });
    }

    const [storeRows, userRows, telecomRows] = await Promise.all([
      tx
        .select({ tenantId: stores.tenantId })
        .from(stores)
        .where(and(inArray(stores.tenantId, [...tenantIds]), isNull(stores.deletedAt))),
      tx
        .select({ tenantId: users.tenantId, role: users.role, mobile: users.mobile })
        .from(users)
        .where(inArray(users.tenantId, [...tenantIds])),
      tx
        .select({
          tenantId: telecomLedger.tenantId,
          balanceAfterMicros: telecomLedger.balanceAfterMicros,
          createdAt: telecomLedger.createdAt,
        })
        .from(telecomLedger)
        .where(inArray(telecomLedger.tenantId, [...tenantIds]))
        .orderBy(desc(telecomLedger.createdAt)),
    ]);

    for (const s of storeRows) {
      const stat = result.get(s.tenantId);
      if (stat) stat.storeCount += 1;
    }
    for (const u of userRows) {
      const stat = result.get(u.tenantId);
      if (!stat) continue;
      stat.memberCount += 1;
      if (u.role === 'tenant_owner' && !stat.ownerMobile) {
        stat.ownerMobile = u.mobile;
      }
    }
    const seenTelecom = new Set<string>();
    for (const t of telecomRows) {
      if (seenTelecom.has(t.tenantId)) continue;
      seenTelecom.add(t.tenantId);
      const stat = result.get(t.tenantId);
      if (stat) stat.telecomMicros = Number(t.balanceAfterMicros ?? 0);
    }

    return result;
  },

  async countActive(tx: PlatformTx): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(tenants)
      .where(and(isNull(tenants.deletedAt), ne(tenants.id, PLATFORM_TENANT_ID), ne(tenants.status, 'ARCHIVED')));
    return Number(rows[0]?.value ?? 0);
  },

  async updateStatusAndEntitlements(
    tx: TenantTx,
    id: TenantId,
    input: { readonly status: TenantStatus; readonly entitlementsSnapshot: Record<string, unknown> },
  ): Promise<TenantRow | null> {
    const rows = await tx
      .update(tenants)
      .set({
        status: input.status,
        entitlementsSnapshot: input.entitlementsSnapshot,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  /** 平台级只读批量查询租户可读名称（不过滤软删，确保历史归档租户仍可展示原名称） */
  async findNamesByIdsPlatform(
    tx: PlatformTx,
    ids: readonly TenantId[],
  ): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uniqueIds = [...new Set(ids)].filter((id) => id && id !== PLATFORM_TENANT_ID);
    if (uniqueIds.length === 0) return result;

    const rows = await tx
      .select({ id: tenants.id, name: tenants.name })
      .from(tenants)
      .where(inArray(tenants.id, uniqueIds));

    for (const row of rows) {
      result.set(row.id, row.name);
    }
    return result;
  },

  /** 平台级按商家名称模糊检索租户 ID，供跨租户运维列表使用 */
  async findIdsByNameLikePlatform(tx: PlatformTx, keyword: string): Promise<TenantId[]> {
    const trimmed = keyword.trim();
    if (!trimmed) return [];
    const rows = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(ilike(tenants.name, `%${trimmed}%`), isNull(tenants.deletedAt)))
      .limit(200);
    return rows.map((row) => row.id as TenantId);
  },

  async create(tx: TenantTx, input: CreateTenantInput): Promise<TenantRow> {
    const rows = await tx
      .insert(tenants)
      .values({
        id: input.id,
        name: input.name,
        industry: input.industry,
        subIndustry: input.subIndustry ?? null,
        status: input.status ?? 'INACTIVE',
        ...(input.entitlementsSnapshot ? { entitlementsSnapshot: input.entitlementsSnapshot } : {}),
      })
      .returning();
    return rows[0]!;
  },

  /** 933：更新租户两级行业元数据（仅限 tenant_owner 路由层鉴权后调用） */
  async updateIndustryProfile(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly industry: TenantIndustry; readonly subIndustry: TenantSubIndustry | null },
  ): Promise<TenantRow | null> {
    const rows = await tx
      .update(tenants)
      .set({
        industry: input.industry,
        subIndustry: input.subIndustry,
        updatedAt: new Date(),
      })
      .where(and(eq(tenants.id, tenantId), isNull(tenants.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },
};
