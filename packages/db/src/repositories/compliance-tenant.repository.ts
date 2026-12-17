import { and, count, desc, eq, ilike, isNull, or } from 'drizzle-orm';
import {
  IdFactory,
  type ComplianceChannel,
  type ComplianceDictId,
  type ComplianceDictLayer,
  type ComplianceMatchMode,
  type ComplianceSeverity,
  type ComplianceWordId,
  type FileId,
  type TenantComplianceDictLayer,
  type TenantId,
  type TenantIndustry,
  type UserId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import {
  complianceDictionaries,
  complianceTenantPolicies,
  complianceWordEntries,
  type ComplianceDictionaryRow,
  type ComplianceTenantPolicyRow,
  type ComplianceWordEntryRow,
} from '../schema/compliance.js';
import type { ListWordEntriesQuery } from './compliance-platform.repository.js';

/** 租户侧合规词库、触达策略与生效快照加载仓储（全部显式必填 tenantId） */
export const complianceTenantRepository = {
  async ensureTenantDictionary(
    tx: TenantTx,
    tenantId: TenantId,
    layer: TenantComplianceDictLayer,
  ): Promise<ComplianceDictionaryRow> {
    const existing = await tx
      .select()
      .from(complianceDictionaries)
      .where(
        and(
          eq(complianceDictionaries.ownerScope, 'TENANT'),
          eq(complianceDictionaries.tenantId, tenantId),
          eq(complianceDictionaries.layer, layer),
          isNull(complianceDictionaries.deletedAt),
        ),
      )
      .limit(1);
    if (existing[0]) return existing[0];

    const name = layer === 'TENANT_BLACKLIST' ? '本店自定义黑名单' : '本店持证白名单';
    const rows = await tx
      .insert(complianceDictionaries)
      .values({
        id: IdFactory.complianceDict(),
        ownerScope: 'TENANT',
        tenantId,
        layer,
        name,
        channel: 'GENERAL',
        isActive: true,
      })
      .returning();
    return rows[0]!;
  },

  async countTenantEntriesByLayer(
    tx: TenantTx,
    tenantId: TenantId,
    layer: TenantComplianceDictLayer,
  ): Promise<number> {
    const rows = await tx
      .select({ total: count() })
      .from(complianceWordEntries)
      .innerJoin(
        complianceDictionaries,
        eq(complianceWordEntries.dictionaryId, complianceDictionaries.id),
      )
      .where(
        and(
          eq(complianceWordEntries.ownerScope, 'TENANT'),
          eq(complianceWordEntries.tenantId, tenantId),
          eq(complianceDictionaries.ownerScope, 'TENANT'),
          eq(complianceDictionaries.tenantId, tenantId),
          eq(complianceDictionaries.layer, layer),
          isNull(complianceWordEntries.deletedAt),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  async listTenantEntries(
    tx: TenantTx,
    tenantId: TenantId,
    q: ListWordEntriesQuery & { readonly layer?: TenantComplianceDictLayer },
  ): Promise<{ items: Array<ComplianceWordEntryRow & { layer: ComplianceDictLayer }>; total: number }> {
    const conds = [
      eq(complianceWordEntries.ownerScope, 'TENANT'),
      eq(complianceWordEntries.tenantId, tenantId),
      eq(complianceDictionaries.ownerScope, 'TENANT'),
      eq(complianceDictionaries.tenantId, tenantId),
      isNull(complianceWordEntries.deletedAt),
    ];
    if (q.layer) conds.push(eq(complianceDictionaries.layer, q.layer));
    if (q.keyword) conds.push(ilike(complianceWordEntries.word, `%${q.keyword}%`));
    if (q.severity) conds.push(eq(complianceWordEntries.severity, q.severity));
    if (q.isActive !== undefined) conds.push(eq(complianceWordEntries.isActive, q.isActive));

    const where = and(...conds);
    const [rows, totalRows] = await Promise.all([
      tx
        .select({ entry: complianceWordEntries, layer: complianceDictionaries.layer })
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
    return {
      items: rows.map((r) => ({ ...r.entry, layer: r.layer })),
      total: Number(totalRows[0]?.total ?? 0),
    };
  },

  async createTenantEntry(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly dictionaryId: ComplianceDictId;
      readonly word: string;
      readonly normalizedWord: string;
      readonly matchMode: ComplianceMatchMode;
      readonly safePhrases: string[];
      readonly severity: ComplianceSeverity;
      readonly category: string;
      readonly legalBasis: string;
      readonly suggestedReplacement: string | null;
      readonly qualificationNote: string | null;
      readonly qualificationFileId: FileId | null;
      readonly expiresAt: Date | null;
      readonly createdBy: UserId;
    },
  ): Promise<ComplianceWordEntryRow> {
    const rows = await tx
      .insert(complianceWordEntries)
      .values({
        id: IdFactory.complianceWord(),
        dictionaryId: input.dictionaryId,
        ownerScope: 'TENANT',
        tenantId,
        word: input.word,
        normalizedWord: input.normalizedWord,
        matchMode: input.matchMode,
        safePhrases: input.safePhrases,
        severity: input.severity,
        allowTenantWhitelist: false,
        category: input.category,
        legalBasis: input.legalBasis,
        suggestedReplacement: input.suggestedReplacement,
        qualificationNote: input.qualificationNote,
        qualificationFileId: input.qualificationFileId,
        expiresAt: input.expiresAt,
        isActive: true,
        createdBy: input.createdBy,
      })
      .returning();
    return rows[0]!;
  },

  /** 批量创建租户词条时使用 ON CONFLICT DO NOTHING 跳过并发重复词，避免事务内抛出 23505 导致 PG 事务中止（25P02） */
  async createTenantEntryIgnoreDuplicate(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly dictionaryId: ComplianceDictId;
      readonly word: string;
      readonly normalizedWord: string;
      readonly matchMode: ComplianceMatchMode;
      readonly safePhrases: string[];
      readonly severity: ComplianceSeverity;
      readonly category: string;
      readonly legalBasis: string;
      readonly suggestedReplacement: string | null;
      readonly qualificationNote: string | null;
      readonly qualificationFileId: FileId | null;
      readonly expiresAt: Date | null;
      readonly createdBy: UserId;
    },
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .insert(complianceWordEntries)
      .values({
        id: IdFactory.complianceWord(),
        dictionaryId: input.dictionaryId,
        ownerScope: 'TENANT',
        tenantId,
        word: input.word,
        normalizedWord: input.normalizedWord,
        matchMode: input.matchMode,
        safePhrases: input.safePhrases,
        severity: input.severity,
        allowTenantWhitelist: false,
        category: input.category,
        legalBasis: input.legalBasis,
        suggestedReplacement: input.suggestedReplacement,
        qualificationNote: input.qualificationNote,
        qualificationFileId: input.qualificationFileId,
        expiresAt: input.expiresAt,
        isActive: true,
        createdBy: input.createdBy,
      })
      .onConflictDoNothing()
      .returning();
    return rows[0] ?? null;
  },

  async updateTenantEntry(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: ComplianceWordId,
    patch: Partial<{
      matchMode: ComplianceMatchMode;
      safePhrases: string[];
      severity: ComplianceSeverity;
      suggestedReplacement: string | null;
      qualificationNote: string | null;
      qualificationFileId: FileId | null;
      expiresAt: Date | null;
      isActive: boolean;
    }>,
  ): Promise<ComplianceWordEntryRow | null> {
    const rows = await tx
      .update(complianceWordEntries)
      .set({ ...patch, updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'TENANT'),
          eq(complianceWordEntries.tenantId, tenantId),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDeleteTenantEntry(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: ComplianceWordId,
  ): Promise<boolean> {
    const rows = await tx
      .update(complianceWordEntries)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(complianceWordEntries.id, entryId),
          eq(complianceWordEntries.ownerScope, 'TENANT'),
          eq(complianceWordEntries.tenantId, tenantId),
          isNull(complianceWordEntries.deletedAt),
        ),
      )
      .returning({ id: complianceWordEntries.id });
    return rows.length > 0;
  },

  async getTenantPolicy(tx: TenantTx, tenantId: TenantId): Promise<ComplianceTenantPolicyRow | null> {
    const rows = await tx
      .select()
      .from(complianceTenantPolicies)
      .where(eq(complianceTenantPolicies.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  },

  async upsertTenantPolicy(
    tx: TenantTx,
    tenantId: TenantId,
    input: { reachStartMinute: number; reachEndMinute: number; updatedBy: UserId },
  ): Promise<ComplianceTenantPolicyRow> {
    const existing = await this.getTenantPolicy(tx, tenantId);
    if (existing) {
      const updated = await tx
        .update(complianceTenantPolicies)
        .set({
          reachStartMinute: input.reachStartMinute,
          reachEndMinute: input.reachEndMinute,
          updatedBy: input.updatedBy,
          updatedAt: new Date(),
        })
        .where(eq(complianceTenantPolicies.tenantId, tenantId))
        .returning();
      return updated[0]!;
    }
    const inserted = await tx
      .insert(complianceTenantPolicies)
      .values({
        id: IdFactory.compliancePolicy(),
        tenantId,
        reachStartMinute: input.reachStartMinute,
        reachEndMinute: input.reachEndMinute,
        updatedBy: input.updatedBy,
      })
      .returning();
    return inserted[0]!;
  },

  /** 加载某租户+行业+渠道生效的全部平台与租户词条，供 DFA 快照编译 */
  async loadEffectiveWordEntries(
    tx: TenantTx,
    tenantId: TenantId,
    industry: TenantIndustry | undefined,
    channel: ComplianceChannel,
  ): Promise<Array<ComplianceWordEntryRow & { layer: ComplianceDictLayer }>> {
    const rows = await tx
      .select({
        entry: complianceWordEntries,
        layer: complianceDictionaries.layer,
        dictIndustry: complianceDictionaries.industry,
        dictChannel: complianceDictionaries.channel,
      })
      .from(complianceWordEntries)
      .innerJoin(complianceDictionaries, eq(complianceWordEntries.dictionaryId, complianceDictionaries.id))
      .where(
        and(
          eq(complianceWordEntries.isActive, true),
          eq(complianceDictionaries.isActive, true),
          isNull(complianceWordEntries.deletedAt),
          isNull(complianceDictionaries.deletedAt),
          or(
            and(
              eq(complianceWordEntries.ownerScope, 'PLATFORM'),
              eq(complianceDictionaries.ownerScope, 'PLATFORM'),
              isNull(complianceDictionaries.tenantId),
            ),
            and(
              eq(complianceWordEntries.ownerScope, 'TENANT'),
              eq(complianceWordEntries.tenantId, tenantId),
              eq(complianceDictionaries.ownerScope, 'TENANT'),
              eq(complianceDictionaries.tenantId, tenantId),
            ),
          ),
        ),
      );

    return rows
      .filter((r) => {
        if (r.layer === 'PLATFORM_INDUSTRY') {
          return !r.dictIndustry || (industry !== undefined && r.dictIndustry === industry);
        }
        if (r.layer === 'PLATFORM_CHANNEL') {
          return r.dictChannel === 'GENERAL' || r.dictChannel === channel;
        }
        return true;
      })
      .map((r) => ({ ...r.entry, layer: r.layer }));
  },
};
