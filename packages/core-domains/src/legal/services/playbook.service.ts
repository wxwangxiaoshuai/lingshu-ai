import {
  AppError,
  IdFactory,
  LEGAL_COPY,
  LEGAL_PLAYBOOK_LIMITS,
  LEGAL_PRESET_PLAYBOOKS,
  hasPermission,
  renderPresetPlaybookRuleText,
  type CreateLegalPlaybookBody,
  type LegalContractType,
  type LegalPlaybookListDto,
  type LegalPlaybookRuleDto,
  type LegalPlaybookRuleId,
  type TenantContext,
  type UpdateLegalPlaybookBody,
} from '@lingshu/shared';
import {
  legalPlaybookRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ActivePlaybookRuleItem, LegalPlaybookQueryPort } from './contract-review.service.js';

/**
 * Feature 903：企业法务底线记忆（Playbook）服务
 * - 8 条高频预置底线零迁移开箱即用（可启停与行内改参，不可删除）；
 * - 最多 12 条自定义底线（8 + 12 = 20 条硬上限）；
 * - tenant_owner 可增删改启停，store_manager 只读查看，store_operator 后端显式 403。
 */
export function createLegalPlaybookService(deps: { readonly db: LingShuDb }) {
  function assertReadAllowed(ctx: TenantContext) {
    if (!hasPermission(ctx.role, 'legal.contract.review')) {
      throw AppError.forbidden(LEGAL_COPY.ROLE_DENIED);
    }
  }

  function assertEditAllowed(ctx: TenantContext) {
    if (ctx.role !== 'tenant_owner' && !hasPermission(ctx.role, 'legal.sensitive.manage')) {
      throw AppError.forbidden('仅企业管理员（老板）可维护企业法务底线');
    }
  }

  const service = {
    async listPlaybooks(ctx: TenantContext): Promise<LegalPlaybookListDto> {
      assertReadAllowed(ctx);
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.listAll(tx, ctx.tenantId),
      );

      const presetRowByCode = new Map(
        rows.filter((r) => r.presetCode !== null).map((r) => [r.presetCode!, r]),
      );

      const presets: LegalPlaybookRuleDto[] = LEGAL_PRESET_PLAYBOOKS.map((def) => {
        const hit = presetRowByCode.get(def.presetCode);
        const paramValue = hit ? hit.paramValue : def.defaultParamValue;
        const ruleText = hit?.ruleText || renderPresetPlaybookRuleText(def, paramValue);
        return {
          id: hit?.id ?? `preset:${def.presetCode}`,
          presetCode: def.presetCode,
          isPreset: true,
          title: def.title,
          ruleText,
          paramValue,
          paramLabel: def.paramLabel,
          paramPlaceholder: def.paramPlaceholder,
          contractTypes: hit ? hit.contractTypes : [...def.defaultContractTypes],
          source: 'PRESET',
          sourceReviewId: null,
          enabled: hit ? hit.enabled : def.defaultEnabled,
          updatedAt: hit ? hit.updatedAt.toISOString() : null,
        };
      });

      const customRules: LegalPlaybookRuleDto[] = rows
        .filter((r) => r.presetCode === null)
        .map((r) => ({
          id: r.id as LegalPlaybookRuleId,
          presetCode: null,
          isPreset: false,
          title: r.title,
          ruleText: r.ruleText,
          paramValue: null,
          paramLabel: null,
          paramPlaceholder: null,
          contractTypes: r.contractTypes,
          source: r.source,
          sourceReviewId: (r.sourceReviewId as LegalPlaybookRuleDto['sourceReviewId']) ?? null,
          enabled: r.enabled,
          updatedAt: r.updatedAt.toISOString(),
        }));

      return {
        presets,
        customRules,
        usedCount: presets.length + customRules.length,
        customCount: customRules.length,
        maxCustomCount: LEGAL_PLAYBOOK_LIMITS.MAX_CUSTOM_RULES,
        maxTotalCount: LEGAL_PLAYBOOK_LIMITS.MAX_TOTAL_RULES,
        canEdit: ctx.role === 'tenant_owner',
      };
    },

    /** 供 905 审查与 903 模板 AI 定制同源加载生效底线（不回溯历史快照） */
    async listActiveForContractType(
      ctx: TenantContext,
      contractType: LegalContractType,
    ): Promise<readonly ActivePlaybookRuleItem[]> {
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.listAll(tx, ctx.tenantId),
      );
      const presetRowByCode = new Map(
        rows.filter((r) => r.presetCode !== null).map((r) => [r.presetCode!, r]),
      );

      const active: ActivePlaybookRuleItem[] = [];
      for (const def of LEGAL_PRESET_PLAYBOOKS) {
        const hit = presetRowByCode.get(def.presetCode);
        const enabled = hit ? hit.enabled : def.defaultEnabled;
        if (!enabled) continue;
        const types = hit ? hit.contractTypes : def.defaultContractTypes;
        if (!types.includes('ALL') && !types.includes(contractType)) continue;
        active.push({
          id: hit?.id ?? `preset:${def.presetCode}`,
          title: def.title,
          ruleText: hit?.ruleText || renderPresetPlaybookRuleText(def, hit?.paramValue ?? def.defaultParamValue),
        });
      }

      for (const r of rows) {
        if (r.presetCode !== null || !r.enabled) continue;
        if (!r.contractTypes.includes('ALL') && !r.contractTypes.includes(contractType)) continue;
        active.push({ id: r.id, title: r.title, ruleText: r.ruleText });
      }
      return active.slice(0, LEGAL_PLAYBOOK_LIMITS.MAX_TOTAL_RULES);
    },

    async createCustomRule(ctx: TenantContext, input: CreateLegalPlaybookBody): Promise<LegalPlaybookRuleDto> {
      assertEditAllowed(ctx);
      const created = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const customCount = await legalPlaybookRepository.countCustomRules(tx, ctx.tenantId);
        if (customCount >= LEGAL_PLAYBOOK_LIMITS.MAX_CUSTOM_RULES) {
          throw AppError.validation({ limit: [LEGAL_COPY.PLAYBOOK_LIMIT_REACHED] }, LEGAL_COPY.PLAYBOOK_LIMIT_REACHED);
        }
        return legalPlaybookRepository.create(tx, ctx.tenantId, {
          id: IdFactory.legalPlaybookRule(),
          presetCode: null,
          title: input.title,
          ruleText: input.ruleText,
          paramValue: null,
          contractTypes: input.contractTypes,
          source: input.source,
          sourceReviewId: input.sourceReviewId ?? null,
          enabled: input.enabled,
          createdBy: ctx.userId,
        });
      });

      return {
        id: created.id as LegalPlaybookRuleId,
        presetCode: null,
        isPreset: false,
        title: created.title,
        ruleText: created.ruleText,
        paramValue: null,
        paramLabel: null,
        paramPlaceholder: null,
        contractTypes: created.contractTypes,
        source: created.source,
        sourceReviewId: (created.sourceReviewId as LegalPlaybookRuleDto['sourceReviewId']) ?? null,
        enabled: created.enabled,
        updatedAt: created.updatedAt.toISOString(),
      };
    },

    /** 更新底线（支持按 `preset:<codeId>` 首次落库预置项，或按 `lpb_xxx` 更新已有项） */
    async updateRule(
      ctx: TenantContext,
      idOrPresetRef: string,
      input: UpdateLegalPlaybookBody,
    ): Promise<LegalPlaybookRuleDto> {
      assertEditAllowed(ctx);

      if (idOrPresetRef.startsWith('preset:')) {
        const presetCode = idOrPresetRef.slice('preset:'.length);
        const def = LEGAL_PRESET_PLAYBOOKS.find((p) => p.presetCode === presetCode);
        if (!def) throw AppError.notFound('未找到对应的预置法务底线');

        const saved = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const existing = await legalPlaybookRepository.findByPresetCode(tx, ctx.tenantId, presetCode);
          const nextParam = input.paramValue !== undefined ? input.paramValue : (existing?.paramValue ?? def.defaultParamValue);
          const nextRuleText = renderPresetPlaybookRuleText(def, nextParam);
          const nextTypes = input.contractTypes ?? existing?.contractTypes ?? [...def.defaultContractTypes];
          const nextEnabled = input.enabled ?? existing?.enabled ?? def.defaultEnabled;

          if (existing) {
            return (await legalPlaybookRepository.update(tx, ctx.tenantId, existing.id as LegalPlaybookRuleId, {
              paramValue: nextParam,
              ruleText: nextRuleText,
              contractTypes: [...nextTypes],
              enabled: nextEnabled,
            }))!;
          }
          return legalPlaybookRepository.create(tx, ctx.tenantId, {
            id: IdFactory.legalPlaybookRule(),
            presetCode,
            title: def.title,
            ruleText: nextRuleText,
            paramValue: nextParam,
            contractTypes: nextTypes,
            source: 'PRESET',
            sourceReviewId: null,
            enabled: nextEnabled,
            createdBy: ctx.userId,
          });
        });

        return {
          id: saved.id as LegalPlaybookRuleId,
          presetCode: def.presetCode,
          isPreset: true,
          title: def.title,
          ruleText: saved.ruleText,
          paramValue: saved.paramValue,
          paramLabel: def.paramLabel,
          paramPlaceholder: def.paramPlaceholder,
          contractTypes: saved.contractTypes,
          source: 'PRESET',
          sourceReviewId: null,
          enabled: saved.enabled,
          updatedAt: saved.updatedAt.toISOString(),
        };
      }

      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.findById(tx, ctx.tenantId, idOrPresetRef as LegalPlaybookRuleId),
      );
      if (!existing) throw AppError.notFound('未找到该企业法务底线');

      const presetDef = existing.presetCode
        ? LEGAL_PRESET_PLAYBOOKS.find((p) => p.presetCode === existing.presetCode)
        : undefined;

      const patch: Record<string, unknown> = {};
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.contractTypes !== undefined) patch.contractTypes = [...input.contractTypes];
      if (presetDef) {
        if (input.paramValue !== undefined) {
          patch.paramValue = input.paramValue;
          patch.ruleText = renderPresetPlaybookRuleText(presetDef, input.paramValue);
        }
      } else {
        if (input.title !== undefined) patch.title = input.title;
        if (input.ruleText !== undefined) patch.ruleText = input.ruleText;
      }

      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.update(tx, ctx.tenantId, existing.id as LegalPlaybookRuleId, patch),
      );
      if (!updated) throw AppError.notFound('未找到该企业法务底线');

      return {
        id: updated.id as LegalPlaybookRuleId,
        presetCode: updated.presetCode,
        isPreset: Boolean(updated.presetCode),
        title: updated.title,
        ruleText: updated.ruleText,
        paramValue: updated.paramValue,
        paramLabel: presetDef?.paramLabel ?? null,
        paramPlaceholder: presetDef?.paramPlaceholder ?? null,
        contractTypes: updated.contractTypes,
        source: updated.source,
        sourceReviewId: (updated.sourceReviewId as LegalPlaybookRuleDto['sourceReviewId']) ?? null,
        enabled: updated.enabled,
        updatedAt: updated.updatedAt.toISOString(),
      };
    },

    async deleteCustomRule(ctx: TenantContext, ruleId: LegalPlaybookRuleId): Promise<{ readonly deleted: true }> {
      assertEditAllowed(ctx);
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.findById(tx, ctx.tenantId, ruleId),
      );
      if (!existing) throw AppError.notFound('未找到该企业法务底线');
      if (existing.presetCode) {
        throw AppError.validation({ id: ['系统预置底线不可删除，您可直接关闭开关停用'] });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        legalPlaybookRepository.softDeleteCustom(tx, ctx.tenantId, ruleId),
      );
      return { deleted: true };
    },
  };

  return service satisfies LegalPlaybookQueryPort & Record<string, unknown>;
}

export type LegalPlaybookService = ReturnType<typeof createLegalPlaybookService>;
