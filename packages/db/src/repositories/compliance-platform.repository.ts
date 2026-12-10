import { and, count, desc, eq, ilike, isNull, lte, or } from 'drizzle-orm';
import {
  IdFactory,
  type ComplianceChannel,
  type ComplianceDictId,
  type ComplianceDictLayer,
  type ComplianceMatchMode,
  type ComplianceSeverity,
  type ComplianceWordId,
  type TenantId,
  type TenantIndustry,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import {
  complianceDictionaries,
  complianceWordEntries,
  type ComplianceDictionaryRow,
  type ComplianceWordEntryRow,
} from '../schema/compliance.js';

function sharedPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

export interface ListPlatformDictionariesQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly layer?: ComplianceDictLayer;
  readonly isActive?: boolean;
}

export interface ListWordEntriesQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly keyword?: string;
  readonly severity?: ComplianceSeverity;
  readonly isActive?: boolean;
}

/** 平台级合规词库、词条与跨租户白名单巡检仓储 */
export const compliancePlatformRepository = {
  async listPlatformDictionaries(
    tx: PlatformTx,
    q: ListPlatformDictionariesQuery,
  ): Promise<{ items: ComplianceDictionaryRow[]; total: number }> {
    const conds = [
      eq(complianceDictionaries.ownerScope, 'PLATFORM'),
      isNull(complianceDictionaries.deletedAt),
    ];
    if (q.layer) conds.push(eq(complianceDictionaries.layer, q.layer));
    if (q.isActive !== undefined) conds.push(eq(complianceDictionaries.isActive, q.isActive));

    const where = and(...conds);
    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(complianceDictionaries)
        .where(where)
        .orderBy(desc(complianceDictionaries.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      tx.select({ total: count() }).from(complianceDictionaries).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },

  async findPlatformDictionaryById(
    tx: PlatformTx,
    dictId: ComplianceDictId,
  ): Promise<ComplianceDictionaryRow | null> {
    const rows = await tx
      .select()
      .from(complianceDictionaries)
      .where(
        and(
          eq(complianceDictionaries.id, dictId),
          eq(complianceDictionaries.ownerScope, 'PLATFORM'),
          isNull(complianceDictionaries.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async createPlatformDictionary(
    tx: PlatformTx,
    input: {
      readonly layer: ComplianceDictLayer;
      readonly code: string;
      readonly name: string;
      readonly industry?: TenantIndustry | null;
      readonly channel: ComplianceChannel;
      readonly description?: string | null;
      readonly isActive: boolean;
    },
  ): Promise<ComplianceDictionaryRow> {
    const rows = await tx
      .insert(complianceDictionaries)
      .values({
        id: IdFactory.complianceDict(),
        ownerScope: 'PLATFORM',
        tenantId: null,
        layer: input.layer,
        code: input.code,
        name: input.name,
        industry: input.industry ?? null,
        channel: input.channel,
        description: input.description ?? null,
        isActive: input.isActive,
      })
      .returning();
    return rows[0]!;
  },

  async updatePlatformDictionary(
    tx: PlatformTx,
    dictId: ComplianceDictId,
    patch: {
      readonly name?: string;
      readonly industry?: TenantIndustry | null;
      readonly channel?: ComplianceChannel;
      readonly description?: string | null;
      readonly isActive?: boolean;
    },
  ): Promise<ComplianceDictionaryRow | null> {
    const rows = await tx
      .update(complianceDictionaries)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(complianceDictionaries.id, dictId),
          eq(complianceDictionaries.ownerScope, 'PLATFORM'),
          isNull(complianceDictionaries.deletedAt),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async listPlatformEntriesByDict(
    tx: PlatformTx,
    dictId: ComplianceDictId,
    q: ListWordEntriesQuery,
  ): Promise<{ items: ComplianceWordEntryRow[]; total: number }> {
    const conds = [
      eq(complianceWordEntries.dictionaryId, dictId),
      eq(complianceWordEntries.ownerScope, 'PLATFORM'),
      isNull(complianceWordEntries.deletedAt),
    ];
    if (q.keyword) conds.push(ilike(complianceWordEntries.word, `%${q.keyword}%`));
    if (q.severity) conds.push(eq(complianceWordEntries.severity, q.severity));
    if (q.isActive !== undefined) conds.push(eq(complianceWordEntries.isActive, q.isActive));

    const where = and(...conds);
    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(complianceWordEntries)
        .where(where)
        .orderBy(desc(complianceWordEntries.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      tx.select({ total: count() }).from(complianceWordEntries).where(where),
    ]);
    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },

  async findPlatformEntryById(
    tx: PlatformTx,
    entryId: ComplianceWordId,
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .select()
      .from(complianceWordEntries)
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async upsertPlatformWordEntry(
    tx: PlatformTx,
    input: {
      readonly dictionaryId: ComplianceDictId;
      readonly word: string;
      readonly normalizedWord: string;
      readonly matchMode: ComplianceMatchMode;
      readonly safePhrases: string[];
      readonly severity: ComplianceSeverity;
      readonly allowTenantWhitelist: boolean;
      readonly category: string;
      readonly legalBasis: string;
      readonly suggestedReplacement: string | null;
      readonly isActive: boolean;
      readonly createdBy: UserId;
    },
  ): Promise<{ row: ComplianceWordEntryRow; action: 'created' | 'updated' }> {
    const existing = await tx
      .select()
      .from(complianceWordEntries)
      .where(
        and(
          eq(complianceWordEntries.dictionaryId, input.dictionaryId),
          eq(complianceWordEntries.normalizedWord, input.normalizedWord),
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .limit(1);

    if (existing[0]) {
      const updated = await tx
        .update(complianceWordEntries)
        .set({
          word: input.word,
          matchMode: input.matchMode,
          safePhrases: input.safePhrases,
          severity: input.severity,
          allowTenantWhitelist: input.allowTenantWhitelist,
          category: input.category,
          legalBasis: input.legalBasis,
          suggestedReplacement: input.suggestedReplacement,
          isActive: input.isActive,
          updatedAt: new Date(),
        })
        .where(eq(complianceWordEntries.id, existing[0].id))
        .returning();
      return { row: updated[0]!, action: 'updated' };
    }

    const inserted = await tx
      .insert(complianceWordEntries)
      .values({
        id: IdFactory.complianceWord(),
        dictionaryId: input.dictionaryId,
        ownerScope: 'PLATFORM',
        tenantId: null,
        word: input.word,
        normalizedWord: input.normalizedWord,
        matchMode: input.matchMode,
        safePhrases: input.safePhrases,
        severity: input.severity,
        allowTenantWhitelist: input.allowTenantWhitelist,
        category: input.category,
        legalBasis: input.legalBasis,
        suggestedReplacement: input.suggestedReplacement,
        isActive: input.isActive,
        createdBy: input.createdBy,
      })
      .returning();
    return { row: inserted[0]!, action: 'created' };
  },

  async updatePlatformWordEntry(
    tx: PlatformTx,
    entryId: ComplianceWordId,
    patch: Partial<{
      word: string;
      normalizedWord: string;
      matchMode: ComplianceMatchMode;
      safePhrases: string[];
      severity: ComplianceSeverity;
      allowTenantWhitelist: boolean;
      category: string;
      legalBasis: string;
      suggestedReplacement: string | null;
      isActive: boolean;
    }>,
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .update(complianceWordEntries)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDeletePlatformWordEntry(tx: PlatformTx, entryId: ComplianceWordId): Promise<boolean> {
    const rows = await tx
      .update(complianceWordEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning({ id: complianceWordEntries.id });
    return rows.length > 0;
  },

  /** 校验平台是否存在允许租户持证加白的有效词条（红线防绕过） */
  async hasWhitelistablePlatformWord(tx: AnyDbTx, normalizedWord: string): Promise<boolean> {
    const rows = await tx
      .select({ id: complianceWordEntries.id })
      .from(complianceWordEntries)
      .where(
        and(
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.tenantId),
          eq(complianceWordEntries.normalizedWord, normalizedWord),
          eq(complianceWordEntries.allowTenantWhitelist, true),
          eq(complianceWordEntries.isActive, true),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /** 商家可选的持证豁免词：只返回平台已开放加白的有效词，并按行业收窄 */
  async listWhitelistablePlatformWords(tx: AnyDbTx, industry?: TenantIndustry) {
    const rows = await tx
      .select({
        word: complianceWordEntries.word,
        normalizedWord: complianceWordEntries.normalizedWord,
        category: complianceWordEntries.category,
        legalBasis: complianceWordEntries.legalBasis,
        suggestedReplacement: complianceWordEntries.suggestedReplacement,
        industry: complianceDictionaries.industry,
      })
      .from(complianceWordEntries)
      .innerJoin(complianceDictionaries, eq(complianceWordEntries.dictionaryId, complianceDictionaries.id))
      .where(
        and(
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.tenantId),
          eq(complianceWordEntries.allowTenantWhitelist, true),
          eq(complianceWordEntries.isActive, true),
          isNull(complianceWordEntries.deletedAt),
          eq(complianceDictionaries.isActive, true),
          isNull(complianceDictionaries.deletedAt),
          industry
            ? or(eq(complianceDictionaries.industry, industry), isNull(complianceDictionaries.industry))
            : undefined,
        ),
      )
      .orderBy(complianceWordEntries.word);
    const seen = new Set<string>();
    return rows.filter((row) => {
      if (seen.has(row.normalizedWord)) return false;
      seen.add(row.normalizedWord);
      return true;
    });
  },

  /**
   * 解释一次加白被拒：红线词、完全不在清单、或和某个可持证词只差几个字。
   * 建议词跨行业查找，避免“美白淡妆”这种近义输入没有任何提示。
   */
  async explainWhitelistRejection(tx: AnyDbTx, normalizedWord: string) {
    const hit = await tx
      .select({ allowTenantWhitelist: complianceWordEntries.allowTenantWhitelist })
      .from(complianceWordEntries)
      .where(
        and(
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.tenantId),
          eq(complianceWordEntries.normalizedWord, normalizedWord),
          eq(complianceWordEntries.isActive, true),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .limit(1);
    if (hit[0] && !hit[0].allowTenantWhitelist) {
      return { kind: 'redline' as const, suggestion: null };
    }
    const candidates = await tx
      .select({ word: complianceWordEntries.word, normalizedWord: complianceWordEntries.normalizedWord })
      .from(complianceWordEntries)
      .where(
        and(
          eq(complianceWordEntries.ownerScope, 'PLATFORM'),
          isNull(complianceWordEntries.tenantId),
          eq(complianceWordEntries.allowTenantWhitelist, true),
          eq(complianceWordEntries.isActive, true),
          isNull(complianceWordEntries.deletedAt),
        ),
      );
    let suggestion: string | null = null;
    let best = 1;
    for (const item of candidates) {
      const score = sharedPrefixLength(item.normalizedWord, normalizedWord);
      if (score > best) {
        best = score;
        suggestion = item.word;
      }
    }
    return { kind: 'absent' as const, suggestion };
  },

  /** 平台管理端跨租户巡检持证白名单（显式 *Platform 命名） */
  async listTenantWhitelistsPlatform(
    tx: PlatformTx,
    q: { page: number; pageSize: number; tenantId?: TenantId; expiredOnly?: boolean },
  ): Promise<{ items: ComplianceWordEntryRow[]; total: number }> {
    const conds = [
      eq(complianceWordEntries.ownerScope, 'TENANT'),
      eq(complianceDictionaries.layer, 'TENANT_WHITELIST'),
      isNull(complianceWordEntries.deletedAt),
    ];
    if (q.tenantId) conds.push(eq(complianceWordEntries.tenantId, q.tenantId));
    if (q.expiredOnly) conds.push(lte(complianceWordEntries.expiresAt, new Date()));

    const where = and(...conds);
    const [rows, totalRows] = await Promise.all([
      tx
        .select({ entry: complianceWordEntries })
        .from(complianceWordEntries)
        .innerJoin(complianceDictionaries, eq(complianceWordEntries.dictionaryId, complianceDictionaries.id))
        .where(where)
        .orderBy(desc(complianceWordEntries.createdAt))
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize),
      tx
        .select({ total: count() })
        .from(complianceWordEntries)
        .innerJoin(complianceDictionaries, eq(complianceWordEntries.dictionaryId, complianceDictionaries.id))
        .where(where),
    ]);
    return { items: rows.map((r) => r.entry), total: Number(totalRows[0]?.total ?? 0) };
  },

  /** 平台管理端按白名单 entryId 精确查询单条租户持证白名单（强过滤 TENANT_WHITELIST，防探针越权） */
  async findTenantWhitelistByIdPlatform(
    tx: PlatformTx,
    entryId: ComplianceWordId,
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .select({ entry: complianceWordEntries })
      .from(complianceWordEntries)
      .innerJoin(
        complianceDictionaries,
        eq(complianceWordEntries.dictionaryId, complianceDictionaries.id),
      )
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'TENANT'),
          eq(complianceDictionaries.layer, 'TENANT_WHITELIST'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .limit(1);
    return rows[0]?.entry ?? null;
  },

  /** 平台管理端强制禁用/撤回租户持证白名单（显式 *Platform 命名） */
  async revokeTenantWhitelistPlatform(
    tx: PlatformTx,
    entryId: ComplianceWordId,
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .update(complianceWordEntries)
      .set({ isActive: false, updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'TENANT'),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },
};
