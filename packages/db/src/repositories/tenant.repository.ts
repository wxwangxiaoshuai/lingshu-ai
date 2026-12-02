import { and, count, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { TenantId, TenantIndustry, TenantStatus } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { telecomLedger } from '../schema/billing.js';
import { creditBuckets } from '../schema/credit.js';
import { stores, tenants, users } from '../schema/tenant.js';

export type TenantRow = typeof tenants.$inferSelect;

export interface CreateTenantInput {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: TenantIndustry;
  readonly status?: TenantStatus;
  readonly entitlementsSnapshot?: Record<string, unknown>;
}

export interface ListTenantsFilter {
  readonly page: number;
  readonly pageSize: number;
  readonly keyword?: string;
  readonly status?: TenantStatus;
  readonly isFrozen?: boolean;
  readonly industry?: TenantIndustry;
}

export interface TenantLedgerBalances {
  readonly creditPoints: number;
  readonly telecomMicros: number;
}

export const tenantRepository = {
  async findById(tx: TenantTx, id: TenantId): Promise<TenantRow | null> {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdate(tx: TenantTx, id: TenantId): Promise<TenantRow | null> {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async listPaged(
    tx: TenantTx,
    page: number,
    pageSize: number,
  ): Promise<{ items: TenantRow[]; total: number }> {
    return tenantRepository.listPagedFiltered(tx, { page, pageSize });
  },

  async listPagedFiltered(
    tx: TenantTx,
    filter: ListTenantsFilter,
  ): Promise<{ items: TenantRow[]; total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const conditions = [isNull(tenants.deletedAt), ne(tenants.id, 'tn_platform')];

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
      const pattern = `%${filter.keyword.trim()}%`;
      const matchedOwnerTenants = await tx
        .select({ tenantId: users.tenantId })
        .from(users)
        .where(and(eq(users.role, 'tenant_owner'), ilike(users.mobile, pattern)));
      const ownerTenantIds = matchedOwnerTenants.map((r) => r.tenantId);

      if (ownerTenantIds.length > 0) {
        const kwCond = or(ilike(tenants.name, pattern), inArray(tenants.id, ownerTenantIds));
        if (kwCond) conditions.push(kwCond);
      } else {
        conditions.push(ilike(tenants.name, pattern));
      }
    }

    const whereClause = and(...conditions);

    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(tenants)
        .where(whereClause)
        .orderBy(desc(tenants.createdAt))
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
    tx: TenantTx,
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

  async getLedgerBalances(tx: TenantTx, tenantId: TenantId): Promise<TenantLedgerBalances> {
    const [creditRows, telecomRows] = await Promise.all([
      tx
        .select({
          total: sql<number>`COALESCE(SUM(${creditBuckets.remainingPoints}), 0)`,
        })
        .from(creditBuckets)
        .where(
          and(
            eq(creditBuckets.tenantId, tenantId),
            eq(creditBuckets.status, 'ACTIVE'),
            sql`(${creditBuckets.expiresAt} IS NULL OR ${creditBuckets.expiresAt} > NOW())`,
          ),
        ),
      tx
        .select({
          balanceAfterMicros: telecomLedger.balanceAfterMicros,
        })
        .from(telecomLedger)
        .where(eq(telecomLedger.tenantId, tenantId))
        .orderBy(desc(telecomLedger.createdAt))
        .limit(1),
    ]);

    return {
      creditPoints: Number(creditRows[0]?.total ?? 0),
      telecomMicros: Number(telecomRows[0]?.balanceAfterMicros ?? 0),
    };
  },

  async listTenantStats(
    tx: TenantTx,
    tenantIds: readonly TenantId[],
  ): Promise<
    Map<
      string,
      {
        ownerMobile: string | null;
        storeCount: number;
        memberCount: number;
        creditPoints: number;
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
        creditPoints: number;
        telecomMicros: number;
      }
    >();
    if (tenantIds.length === 0) return result;
    for (const tid of tenantIds) {
      result.set(tid, {
        ownerMobile: null,
        storeCount: 0,
        memberCount: 0,
        creditPoints: 0,
        telecomMicros: 0,
      });
    }

    const [storeRows, userRows, creditRows, telecomRows] = await Promise.all([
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
          tenantId: creditBuckets.tenantId,
          total: sql<number>`COALESCE(SUM(${creditBuckets.remainingPoints}), 0)`,
        })
        .from(creditBuckets)
        .where(
          and(
            inArray(creditBuckets.tenantId, [...tenantIds]),
            eq(creditBuckets.status, 'ACTIVE'),
            sql`(${creditBuckets.expiresAt} IS NULL OR ${creditBuckets.expiresAt} > NOW())`,
          ),
        )
        .groupBy(creditBuckets.tenantId),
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
    for (const c of creditRows) {
      const stat = result.get(c.tenantId);
      if (stat) stat.creditPoints = Number(c.total ?? 0);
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

  async countActive(tx: TenantTx): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(tenants)
      .where(and(isNull(tenants.deletedAt), ne(tenants.id, 'tn_platform'), ne(tenants.status, 'ARCHIVED')));
    return Number(rows[0]?.value ?? 0);
  },

  async create(tx: TenantTx, input: CreateTenantInput): Promise<TenantRow> {
    const rows = await tx
      .insert(tenants)
      .values({
        id: input.id,
        name: input.name,
        industry: input.industry,
        status: input.status ?? 'UNVERIFIED',
        ...(input.entitlementsSnapshot ? { entitlementsSnapshot: input.entitlementsSnapshot } : {}),
      })
      .returning();
    return rows[0]!;
  },
};
