import { asc, eq, isNull, sql } from 'drizzle-orm';
import type {
  LegalContractReviewId,
  LegalPlaybookRuleId,
  LegalPlaybookSource,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalPlaybookRules } from '../schema/legal.js';

export type LegalPlaybookRuleRow = typeof legalPlaybookRules.$inferSelect;

/** 903 企业法务底线记忆（Playbook）多租户仓储 */
export const legalPlaybookRepository = {
  async listAll(tx: AnyDbTx, tenantId: TenantId): Promise<LegalPlaybookRuleRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(legalPlaybookRules, isNull(legalPlaybookRules.deletedAt))
      .orderBy(asc(legalPlaybookRules.createdAt));
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    ruleId: LegalPlaybookRuleId,
  ): Promise<LegalPlaybookRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalPlaybookRules,
        eq(legalPlaybookRules.id, ruleId),
        isNull(legalPlaybookRules.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findByPresetCode(
    tx: AnyDbTx,
    tenantId: TenantId,
    presetCode: string,
  ): Promise<LegalPlaybookRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalPlaybookRules,
        eq(legalPlaybookRules.presetCode, presetCode),
        isNull(legalPlaybookRules.deletedAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 统计租户当前有效自定义底线条数（preset_code IS NULL AND deleted_at IS NULL） */
  async countCustomRules(tx: AnyDbTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(legalPlaybookRules)
      .where(
        scope.where(
          legalPlaybookRules,
          isNull(legalPlaybookRules.presetCode),
          isNull(legalPlaybookRules.deletedAt),
        ),
      );
    return Number(row?.cnt ?? 0);
  },

  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalPlaybookRuleId;
      readonly presetCode: string | null;
      readonly title: string;
      readonly ruleText: string;
      readonly paramValue: string | null;
      readonly contractTypes: readonly string[];
      readonly source: LegalPlaybookSource;
      readonly sourceReviewId: LegalContractReviewId | null;
      readonly enabled: boolean;
      readonly createdBy: UserId;
    },
  ): Promise<LegalPlaybookRuleRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const [row] = await scope.tx
      .insert(legalPlaybookRules)
      .values({
        id: input.id,
        tenantId,
        presetCode: input.presetCode,
        title: input.title,
        ruleText: input.ruleText,
        paramValue: input.paramValue,
        contractTypes: [...input.contractTypes],
        source: input.source,
        sourceReviewId: input.sourceReviewId,
        enabled: input.enabled,
        createdBy: input.createdBy,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return row!;
  },

  async update(
    tx: AnyDbTx,
    tenantId: TenantId,
    ruleId: LegalPlaybookRuleId,
    patch: Partial<typeof legalPlaybookRules.$inferInsert>,
  ): Promise<LegalPlaybookRuleRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        legalPlaybookRules,
        { ...patch, updatedAt: new Date() },
        eq(legalPlaybookRules.id, ruleId),
        isNull(legalPlaybookRules.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDeleteCustom(
    tx: AnyDbTx,
    tenantId: TenantId,
    ruleId: LegalPlaybookRuleId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        legalPlaybookRules,
        { deletedAt: now, updatedAt: now },
        eq(legalPlaybookRules.id, ruleId),
        isNull(legalPlaybookRules.presetCode),
        isNull(legalPlaybookRules.deletedAt),
      )
      .returning({ id: legalPlaybookRules.id });
    return rows.length > 0;
  },
};
