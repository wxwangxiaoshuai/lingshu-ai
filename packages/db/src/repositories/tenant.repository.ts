import { and, count, desc, eq, isNull, ne } from 'drizzle-orm';
import type { TenantId, TenantIndustry, TenantStatus } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { tenants } from '../schema/tenant.js';

export type TenantRow = typeof tenants.$inferSelect;

export interface CreateTenantInput {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: TenantIndustry;
  readonly status?: TenantStatus;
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

  async listPaged(
    tx: TenantTx,
    page: number,
    pageSize: number,
  ): Promise<{ items: TenantRow[]; total: number }> {
    const offset = Math.max(0, (page - 1) * pageSize);
    const notDeletedAndNotPlatform = and(isNull(tenants.deletedAt), ne(tenants.id, 'tn_platform'));

    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(tenants)
        .where(notDeletedAndNotPlatform)
        .orderBy(desc(tenants.createdAt))
        .limit(pageSize)
        .offset(offset),
      tx.select({ value: count() }).from(tenants).where(notDeletedAndNotPlatform),
    ]);

    return {
      items,
      total: Number(totalRows[0]?.value ?? 0),
    };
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
      })
      .returning();
    return rows[0]!;
  },
};
