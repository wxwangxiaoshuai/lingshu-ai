import { desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  LegalContractLedgerId,
  LegalContractType,
  LegalTemplateDraftId,
  LegalTemplateDraftMode,
  StoreId,
  TemplateClauseBlock,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalTemplateDrafts } from '../schema/legal.js';

export type LegalTemplateDraftRow = typeof legalTemplateDrafts.$inferSelect;

/** 903 高频模板问答起草档案多租户仓储 */
export const legalTemplateDraftRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalTemplateDraftId;
      readonly storeId: StoreId | null;
      readonly createdBy: UserId;
      readonly templateCode: string;
      readonly title: string;
      readonly contractType: LegalContractType;
      readonly mode: LegalTemplateDraftMode;
      readonly variablesJson: Record<string, string | number | boolean | null>;
      readonly specialRequirement: string | null;
      readonly renderedClausesJson: readonly TemplateClauseBlock[];
      readonly appliedPlaybookIds: readonly string[];
      readonly customSummary: string | null;
      readonly chargedPoints: number;
    },
  ): Promise<LegalTemplateDraftRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const [row] = await scope.tx
      .insert(legalTemplateDrafts)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId,
        createdBy: input.createdBy,
        templateCode: input.templateCode,
        title: input.title,
        contractType: input.contractType,
        mode: input.mode,
        variablesJson: input.variablesJson,
        specialRequirement: input.specialRequirement,
        renderedClausesJson: [...input.renderedClausesJson],
        appliedPlaybookIds: [...input.appliedPlaybookIds],
        customSummary: input.customSummary,
        chargedPoints: input.chargedPoints,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    draftId: LegalTemplateDraftId,
  ): Promise<LegalTemplateDraftRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalTemplateDrafts,
        eq(legalTemplateDrafts.id, draftId),
        isNull(legalTemplateDrafts.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    opts: {
      readonly storeIds?: readonly StoreId[];
      readonly includeNullStore?: boolean;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalTemplateDraftRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalTemplateDrafts.deletedAt)];
    if (opts.storeIds !== undefined) {
      const storeCond =
        opts.storeIds.length > 0
          ? opts.includeNullStore
            ? or(isNull(legalTemplateDrafts.storeId), inArray(legalTemplateDrafts.storeId, [...opts.storeIds]))!
            : inArray(legalTemplateDrafts.storeId, [...opts.storeIds])
          : opts.includeNullStore
            ? isNull(legalTemplateDrafts.storeId)
            : sql`FALSE`;
      conds.push(storeCond);
    }

    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalTemplateDrafts, ...conds)
        .orderBy(desc(legalTemplateDrafts.createdAt))
        .limit(opts.pageSize)
        .offset((opts.page - 1) * opts.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalTemplateDrafts)
        .where(scope.where(legalTemplateDrafts, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  async updateClauses(
    tx: AnyDbTx,
    tenantId: TenantId,
    draftId: LegalTemplateDraftId,
    input: {
      readonly title?: string;
      readonly renderedClausesJson: readonly TemplateClauseBlock[];
    },
  ): Promise<LegalTemplateDraftRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const patch: Partial<typeof legalTemplateDrafts.$inferInsert> = {
      renderedClausesJson: [...input.renderedClausesJson],
      updatedAt: new Date(),
    };
    if (input.title !== undefined) patch.title = input.title;
    const rows = await scope
      .update(
        legalTemplateDrafts,
        patch,
        eq(legalTemplateDrafts.id, draftId),
        isNull(legalTemplateDrafts.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async setLinkedLedgerId(
    tx: AnyDbTx,
    tenantId: TenantId,
    draftId: LegalTemplateDraftId,
    ledgerId: LegalContractLedgerId,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      legalTemplateDrafts,
      { linkedLedgerId: ledgerId, updatedAt: new Date() },
      eq(legalTemplateDrafts.id, draftId),
      isNull(legalTemplateDrafts.deletedAt),
    );
  },
};
