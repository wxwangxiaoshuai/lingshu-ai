import { desc, eq, isNull, sql } from 'drizzle-orm';
import type {
  LegalMarketingAuditId,
  LegalMarketingChannel,
  LegalMarketingPlatform,
  LegalMarketingVerdict,
  TenantId,
  UserId,
  VerifiedLegalCitation,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalMarketingAudits } from '../schema/legal.js';

export type LegalMarketingAuditRow = typeof legalMarketingAudits.$inferSelect;

/** 营销图文合规深审留痕多租户仓储 */
export const legalMarketingAuditRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalMarketingAuditId;
      readonly createdBy: UserId;
      readonly sourceChannel: LegalMarketingChannel;
      readonly sourceRefId?: string | null;
      readonly platform: LegalMarketingPlatform;
      readonly inputText: string;
      readonly imageFileIds: string[];
      readonly verdict: LegalMarketingVerdict;
      readonly dfaHits: Array<{ word: string; level: string; category?: string }>;
      readonly semanticFindings: Array<{
        findingId: string;
        quote: string;
        reason: string;
        severity: 'BLOCK' | 'WARN';
        citationKeys: string[];
        evidenceLevel: 'STATUTORY_VERIFIED' | 'PRACTICE_SUGGESTION';
      }>;
      readonly rewrites: { safe: string; engaging: string };
      readonly promoRules?: string | null;
      readonly extractedAtomicWords: string[];
      readonly citations: VerifiedLegalCitation[];
      readonly authorityDegraded?: boolean;
      readonly chargedPoints?: number;
    },
  ): Promise<LegalMarketingAuditRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(legalMarketingAudits)
      .values({
        id: input.id,
        tenantId,
        createdBy: input.createdBy,
        sourceChannel: input.sourceChannel,
        sourceRefId: input.sourceRefId ?? null,
        platform: input.platform,
        inputText: input.inputText,
        imageFileIds: input.imageFileIds,
        verdict: input.verdict,
        dfaHits: input.dfaHits,
        semanticFindings: input.semanticFindings,
        rewrites: input.rewrites,
        promoRules: input.promoRules ?? null,
        extractedAtomicWords: input.extractedAtomicWords,
        pushedWords: [],
        citations: input.citations,
        authorityDegraded: input.authorityDegraded ?? false,
        chargedPoints: input.chargedPoints ?? 0,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    auditId: LegalMarketingAuditId,
  ): Promise<LegalMarketingAuditRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalMarketingAudits, eq(legalMarketingAudits.id, auditId), isNull(legalMarketingAudits.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter: {
      readonly sourceChannel?: LegalMarketingChannel;
      readonly platform?: LegalMarketingPlatform;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalMarketingAuditRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalMarketingAudits.deletedAt)];
    if (filter.sourceChannel) conds.push(eq(legalMarketingAudits.sourceChannel, filter.sourceChannel));
    if (filter.platform) conds.push(eq(legalMarketingAudits.platform, filter.platform));
    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalMarketingAudits, ...conds)
        .orderBy(desc(legalMarketingAudits.createdAt))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalMarketingAudits)
        .where(scope.where(legalMarketingAudits, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  async appendPushedWords(
    tx: AnyDbTx,
    tenantId: TenantId,
    auditId: LegalMarketingAuditId,
    newWords: readonly string[],
  ): Promise<LegalMarketingAuditRow | null> {
    const existing = await this.findById(tx, tenantId, auditId);
    if (!existing) return null;
    const merged = Array.from(new Set([...(existing.pushedWords ?? []), ...newWords]));
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        legalMarketingAudits,
        { pushedWords: merged, updatedAt: new Date() },
        eq(legalMarketingAudits.id, auditId),
        isNull(legalMarketingAudits.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },
};
