import { and, desc, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type {
  LegalDisputeCaseId,
  LegalDisputeCaseType,
  LegalDisputeSourceChannel,
  LegalDisputeStatus,
  StoreId,
  TenantId,
  UserId,
  VerifiedLegalCitation,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalDisputeCases } from '../schema/legal.js';

export type LegalDisputeCaseRow = typeof legalDisputeCases.$inferSelect;

/** 纠纷与用工研判档案多租户仓储 */
export const legalDisputeCaseRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalDisputeCaseId;
      readonly storeId?: StoreId | null;
      readonly createdBy: UserId;
      readonly caseType: LegalDisputeCaseType;
      readonly status?: LegalDisputeStatus;
      readonly sourceChannel?: LegalDisputeSourceChannel;
      readonly customerName?: string | null;
      readonly externalUserId?: string | null;
      readonly title: string;
      readonly city?: string | null;
      readonly facts: Record<string, unknown>;
      readonly playbookPayload: LegalDisputeCaseRow['playbookPayload'];
      readonly citations: VerifiedLegalCitation[];
    },
  ): Promise<LegalDisputeCaseRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(legalDisputeCases)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        createdBy: input.createdBy,
        caseType: input.caseType,
        status: input.status ?? 'OPEN',
        sourceChannel: input.sourceChannel ?? 'WORKBENCH',
        customerName: input.customerName ?? null,
        externalUserId: input.externalUserId ?? null,
        title: input.title,
        city: input.city ?? null,
        facts: input.facts,
        playbookPayload: input.playbookPayload,
        citations: input.citations,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  /** 标记客诉/纠纷研判为已妥善处理（903 PC 端弹窗闭环） */
  async markResolved(
    tx: AnyDbTx,
    tenantId: TenantId,
    caseId: LegalDisputeCaseId,
    resolvedBy: UserId,
    resolutionNote?: string,
  ): Promise<LegalDisputeCaseRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const existing = await this.findById(tx, tenantId, caseId);
    if (!existing) return null;
    const now = new Date();
    const nextFacts = resolutionNote
      ? { ...existing.facts, resolutionNote }
      : existing.facts;
    const rows = await scope
      .update(
        legalDisputeCases,
        {
          status: 'RESOLVED',
          facts: nextFacts,
          resolvedAt: now,
          resolvedBy,
          updatedAt: now,
        },
        eq(legalDisputeCases.id, caseId),
        isNull(legalDisputeCases.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    caseId: LegalDisputeCaseId,
  ): Promise<LegalDisputeCaseRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalDisputeCases, eq(legalDisputeCases.id, caseId), isNull(legalDisputeCases.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    opts: {
      readonly excludeCaseTypes?: readonly LegalDisputeCaseType[];
      readonly storeIds?: readonly StoreId[];
      readonly createdByFallback?: UserId;
      readonly createdByOnly?: UserId;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalDisputeCaseRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalDisputeCases.deletedAt)];
    if (opts.excludeCaseTypes && opts.excludeCaseTypes.length > 0) {
      conds.push(notInArray(legalDisputeCases.caseType, [...opts.excludeCaseTypes]));
    }
    if (opts.createdByOnly) {
      conds.push(eq(legalDisputeCases.createdBy, opts.createdByOnly));
    } else if (opts.storeIds !== undefined) {
      const storeScopeCond =
        opts.storeIds.length > 0 && opts.createdByFallback
          ? or(
              inArray(legalDisputeCases.storeId, [...opts.storeIds]),
              and(isNull(legalDisputeCases.storeId), eq(legalDisputeCases.createdBy, opts.createdByFallback)),
            )!
          : opts.createdByFallback
            ? eq(legalDisputeCases.createdBy, opts.createdByFallback)
            : sql`FALSE`;
      conds.push(storeScopeCond);
    }
    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalDisputeCases, ...conds)
        .orderBy(desc(legalDisputeCases.createdAt))
        .limit(opts.pageSize)
        .offset((opts.page - 1) * opts.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalDisputeCases)
        .where(scope.where(legalDisputeCases, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },
};
