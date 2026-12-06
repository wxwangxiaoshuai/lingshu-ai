import { and, asc, desc, eq, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type {
  CatalogSkuType,
  CatalogStatus,
  PlanCode,
  PricingMeterMode,
  PricingMeterStatus,
} from '@lingshu/shared';
import type { LingShuDb, TenantTx } from '../client.js';
import {
  catalogSkus,
  catalogSkuVersions,
  pricingMeters,
  pricingMeterVersions,
} from '../schema/catalog-pricing.js';

export type DbOrTx = LingShuDb | TenantTx;
export type CatalogSkuRow = typeof catalogSkus.$inferSelect;
export type InsertCatalogSkuRow = typeof catalogSkus.$inferInsert;
export type CatalogSkuVersionRow = typeof catalogSkuVersions.$inferSelect;
export type InsertCatalogSkuVersionRow = typeof catalogSkuVersions.$inferInsert;
export type PricingMeterRow = typeof pricingMeters.$inferSelect;
export type InsertPricingMeterRow = typeof pricingMeters.$inferInsert;
export type PricingMeterVersionRow = typeof pricingMeterVersions.$inferSelect;
export type InsertPricingMeterVersionRow = typeof pricingMeterVersions.$inferInsert;

export interface ListCatalogSkusFilter {
  readonly skuType?: CatalogSkuType;
  readonly status?: CatalogStatus;
  readonly keyword?: string;
  readonly page: number;
  readonly pageSize: number;
}

export interface ListPricingMetersFilter {
  readonly mode?: PricingMeterMode;
  readonly status?: PricingMeterStatus;
  readonly keyword?: string;
  readonly page: number;
  readonly pageSize: number;
}

/** 转义 ILIKE 通配符，防止用户输入 % / _ / \ 触发意外模糊匹配 */
function toContainsPattern(raw: string): string {
  const escaped = raw.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`);
  return `%${escaped}%`;
}

/** 平台级商品目录与双轨计量计价仓储（全局配置表，无 tenant_id） */
export const catalogPricingRepository = {
  async findSkuByCode(db: DbOrTx, skuCode: string): Promise<CatalogSkuRow | null> {
    const rows = await db.select().from(catalogSkus).where(eq(catalogSkus.skuCode, skuCode)).limit(1);
    return rows[0] ?? null;
  },

  async lockSkuByCode(tx: TenantTx, skuCode: string): Promise<CatalogSkuRow | null> {
    const rows = await tx
      .select()
      .from(catalogSkus)
      .where(eq(catalogSkus.skuCode, skuCode))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 查找同一 planCode 下其他处于 ACTIVE 状态的 PLAN / TRIAL_PACK（BR-13 前置校验） */
  async findOtherActiveSkuByPlanCode(
    db: DbOrTx,
    planCode: PlanCode,
    excludeSkuCode?: string,
  ): Promise<CatalogSkuRow | null> {
    const conds: SQL[] = [
      eq(catalogSkus.planCode, planCode),
      eq(catalogSkus.status, 'ACTIVE'),
      inArray(catalogSkus.skuType, ['PLAN', 'TRIAL_PACK']),
    ];
    if (excludeSkuCode) {
      conds.push(ne(catalogSkus.skuCode, excludeSkuCode));
    }
    const rows = await db
      .select()
      .from(catalogSkus)
      .where(and(...conds))
      .limit(1);
    return rows[0] ?? null;
  },

  async listActiveSkus(db: DbOrTx, skuType?: CatalogSkuType): Promise<CatalogSkuRow[]> {
    const conds: SQL[] = [eq(catalogSkus.status, 'ACTIVE')];
    if (skuType) conds.push(eq(catalogSkus.skuType, skuType));
    return db
      .select()
      .from(catalogSkus)
      .where(and(...conds))
      .orderBy(asc(catalogSkus.sortOrder), asc(catalogSkus.skuCode));
  },

  async listSkusPaged(
    db: DbOrTx,
    filter: ListCatalogSkusFilter,
  ): Promise<{ readonly items: CatalogSkuRow[]; readonly total: number }> {
    const conds: SQL[] = [];
    if (filter.skuType) conds.push(eq(catalogSkus.skuType, filter.skuType));
    if (filter.status) conds.push(eq(catalogSkus.status, filter.status));
    if (filter.keyword && filter.keyword.trim().length > 0) {
      const pattern = toContainsPattern(filter.keyword);
      conds.push(or(ilike(catalogSkus.skuCode, pattern), ilike(catalogSkus.displayName, pattern))!);
    }
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, countRows] = await Promise.all([
      db
        .select()
        .from(catalogSkus)
        .where(whereClause)
        .orderBy(asc(catalogSkus.sortOrder), asc(catalogSkus.skuCode))
        .limit(filter.pageSize)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(catalogSkus)
        .where(whereClause),
    ]);
    return { items, total: countRows[0]?.count ?? 0 };
  },

  async insertSku(tx: TenantTx, values: InsertCatalogSkuRow): Promise<CatalogSkuRow> {
    const rows = await tx.insert(catalogSkus).values(values).returning();
    return rows[0]!;
  },

  async updateSku(
    tx: TenantTx,
    skuCode: string,
    patch: Partial<InsertCatalogSkuRow>,
  ): Promise<CatalogSkuRow> {
    const rows = await tx
      .update(catalogSkus)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(catalogSkus.skuCode, skuCode))
      .returning();
    return rows[0]!;
  },

  async insertSkuVersion(tx: TenantTx, values: InsertCatalogSkuVersionRow): Promise<CatalogSkuVersionRow> {
    const rows = await tx.insert(catalogSkuVersions).values(values).returning();
    return rows[0]!;
  },

  async findSkuVersion(db: DbOrTx, skuCode: string, version: number): Promise<CatalogSkuVersionRow | null> {
    const rows = await db
      .select()
      .from(catalogSkuVersions)
      .where(and(eq(catalogSkuVersions.skuCode, skuCode), eq(catalogSkuVersions.version, version)))
      .limit(1);
    return rows[0] ?? null;
  },

  async listSkuVersionsPaged(
    db: DbOrTx,
    skuCode: string,
    page: number,
    pageSize: number,
  ): Promise<{ readonly items: CatalogSkuVersionRow[]; readonly total: number }> {
    const offset = (page - 1) * pageSize;
    const [items, countRows] = await Promise.all([
      db
        .select()
        .from(catalogSkuVersions)
        .where(eq(catalogSkuVersions.skuCode, skuCode))
        .orderBy(desc(catalogSkuVersions.version))
        .limit(pageSize)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(catalogSkuVersions)
        .where(eq(catalogSkuVersions.skuCode, skuCode)),
    ]);
    return { items, total: countRows[0]?.count ?? 0 };
  },

  async findMeterByKey(db: DbOrTx, meterKey: string): Promise<PricingMeterRow | null> {
    const rows = await db
      .select()
      .from(pricingMeters)
      .where(eq(pricingMeters.meterKey, meterKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async lockMeterByKey(tx: TenantTx, meterKey: string): Promise<PricingMeterRow | null> {
    const rows = await tx
      .select()
      .from(pricingMeters)
      .where(eq(pricingMeters.meterKey, meterKey))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async listActiveMeters(db: DbOrTx): Promise<PricingMeterRow[]> {
    return db
      .select()
      .from(pricingMeters)
      .where(eq(pricingMeters.status, 'ACTIVE'))
      .orderBy(asc(pricingMeters.meterKey));
  },

  async listMetersPaged(
    db: DbOrTx,
    filter: ListPricingMetersFilter,
  ): Promise<{ readonly items: PricingMeterRow[]; readonly total: number }> {
    const conds: SQL[] = [];
    if (filter.mode) conds.push(eq(pricingMeters.mode, filter.mode));
    if (filter.status) conds.push(eq(pricingMeters.status, filter.status));
    if (filter.keyword && filter.keyword.trim().length > 0) {
      const pattern = toContainsPattern(filter.keyword);
      conds.push(or(ilike(pricingMeters.meterKey, pattern), ilike(pricingMeters.displayName, pattern))!);
    }
    const whereClause = conds.length > 0 ? and(...conds) : undefined;
    const offset = (filter.page - 1) * filter.pageSize;

    const [items, countRows] = await Promise.all([
      db
        .select()
        .from(pricingMeters)
        .where(whereClause)
        .orderBy(asc(pricingMeters.meterKey))
        .limit(filter.pageSize)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(pricingMeters)
        .where(whereClause),
    ]);
    return { items, total: countRows[0]?.count ?? 0 };
  },

  async insertMeter(tx: TenantTx, values: InsertPricingMeterRow): Promise<PricingMeterRow> {
    const rows = await tx.insert(pricingMeters).values(values).returning();
    return rows[0]!;
  },

  async updateMeter(
    tx: TenantTx,
    meterKey: string,
    patch: Partial<InsertPricingMeterRow>,
  ): Promise<PricingMeterRow> {
    const rows = await tx
      .update(pricingMeters)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(pricingMeters.meterKey, meterKey))
      .returning();
    return rows[0]!;
  },

  async insertMeterVersion(
    tx: TenantTx,
    values: InsertPricingMeterVersionRow,
  ): Promise<PricingMeterVersionRow> {
    const rows = await tx.insert(pricingMeterVersions).values(values).returning();
    return rows[0]!;
  },

  async findMeterVersion(
    db: DbOrTx,
    meterKey: string,
    version: number,
  ): Promise<PricingMeterVersionRow | null> {
    const rows = await db
      .select()
      .from(pricingMeterVersions)
      .where(and(eq(pricingMeterVersions.meterKey, meterKey), eq(pricingMeterVersions.version, version)))
      .limit(1);
    return rows[0] ?? null;
  },

  async listMeterVersionsPaged(
    db: DbOrTx,
    meterKey: string,
    page: number,
    pageSize: number,
  ): Promise<{ readonly items: PricingMeterVersionRow[]; readonly total: number }> {
    const offset = (page - 1) * pageSize;
    const [items, countRows] = await Promise.all([
      db
        .select()
        .from(pricingMeterVersions)
        .where(eq(pricingMeterVersions.meterKey, meterKey))
        .orderBy(desc(pricingMeterVersions.version))
        .limit(pageSize)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(pricingMeterVersions)
        .where(eq(pricingMeterVersions.meterKey, meterKey)),
    ]);
    return { items, total: countRows[0]?.count ?? 0 };
  },
};
