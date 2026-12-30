import { z } from 'zod';
import {
  StoreIdSchema,
  type LegalContractLedgerId,
  type LegalTemplateDraftId,
  type StoreId,
} from './ids.js';
import type { LegalContractType } from './legal.js';

/**
 * Feature 903：5 大类 × 15 套高频模板静态契约与确定性法定硬红线校验（前后端同源零 I/O）
 */

export const LEGAL_TEMPLATE_CATEGORIES = [
  'EXPANSION',
  'HR',
  'SUPPLY_GROWTH',
  'CONSUMER',
  'FINANCE_EQUITY',
] as const;
export const LegalTemplateCategorySchema = z.enum(LEGAL_TEMPLATE_CATEGORIES);
export type LegalTemplateCategory = z.infer<typeof LegalTemplateCategorySchema>;

export const LEGAL_TEMPLATE_CATEGORY_LABELS: Readonly<Record<LegalTemplateCategory, string>> = {
  EXPANSION: '开店场地与扩张',
  HR: '人员用工与管理',
  SUPPLY_GROWTH: '采购供应与获客',
  CONSUMER: '消保与客诉化解',
  FINANCE_EQUITY: '催收与合伙治理',
};

export const LEGAL_TEMPLATE_DRAFT_MODES = ['STANDARD', 'AI_CUSTOM'] as const;
export const LegalTemplateDraftModeSchema = z.enum(LEGAL_TEMPLATE_DRAFT_MODES);
export type LegalTemplateDraftMode = z.infer<typeof LegalTemplateDraftModeSchema>;

export interface TemplateFieldDef {
  readonly key: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'date' | 'select' | 'textarea';
  readonly required: boolean;
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly unit?: string;
}

export interface TemplateClauseBlock {
  readonly clauseId: string;
  readonly heading: string;
  readonly body: string;
  readonly highlighted?: boolean;
}

export interface LegalTemplateMetaDto {
  readonly code: string;
  readonly category: LegalTemplateCategory;
  readonly categoryLabel: string;
  readonly contractType: LegalContractType;
  readonly name: string;
  readonly pitfallSummary: string;
  readonly estimatedMinutes: number;
  readonly questionCount: number;
  readonly recommended: boolean;
  readonly mandatoryHighlights: readonly string[];
  readonly fields: readonly TemplateFieldDef[];
  readonly baseClauses: readonly TemplateClauseBlock[];
}

export interface TemplateHardRuleIssue {
  readonly field: string;
  readonly severity: 'BLOCK' | 'WARN';
  readonly message: string;
}

/**
 * 确定性法定硬红线校验纯函数（0 积分，前后端同源）
 * 覆盖：日期倒挂阻断、免租期超总租期阻断、《劳动合同法》第 19 条试用期上限阻断、违约金 > 30% 司法酌减预警
 */
export function validateTemplateHardRules(
  templateCode: string,
  vars: Record<string, string | number | boolean | undefined | null>,
): readonly TemplateHardRuleIssue[] {
  const issues: TemplateHardRuleIssue[] = [];

  // 1. 通用日期倒挂阻断
  const start = typeof vars.startDate === 'string' && vars.startDate ? Date.parse(vars.startDate) : NaN;
  const end = typeof vars.endDate === 'string' && vars.endDate ? Date.parse(vars.endDate) : NaN;
  if (!Number.isNaN(start) && !Number.isNaN(end) && end < start) {
    issues.push({
      field: 'endDate',
      severity: 'BLOCK',
      message: '结束日期不能早于开始日期',
    });
  }

  // 2. 商铺租赁免租期不能超过总租期
  if (templateCode === 'tpl_shop_lease' && !Number.isNaN(start) && !Number.isNaN(end) && end >= start) {
    const totalDays = Math.floor((end - start) / 86_400_000) + 1;
    const rentFreeDays = Number(vars.rentFreeDays ?? 0);
    if (!Number.isNaN(rentFreeDays) && rentFreeDays > totalDays) {
      issues.push({
        field: 'rentFreeDays',
        severity: 'BLOCK',
        message: '免租装修期天数不能超过合同总租期',
      });
    }
  }

  // 3. 标准全职劳动合同试用期严格校验《劳动合同法》第 19 条法定上限
  if (templateCode === 'tpl_fulltime_labor') {
    const termMonths = Number(vars.contractTermMonths ?? 0);
    const probationMonths = Number(vars.probationMonths ?? 0);
    if (!Number.isNaN(termMonths) && !Number.isNaN(probationMonths) && probationMonths > 0 && termMonths > 0) {
      const maxProbation = termMonths < 3 ? 0 : termMonths < 12 ? 1 : termMonths < 36 ? 2 : 6;
      if (probationMonths > maxProbation) {
        issues.push({
          field: 'probationMonths',
          severity: 'BLOCK',
          message:
            maxProbation === 0
              ? '依据《劳动合同法》第 19 条，合同期限不满 3 个月不得约定试用期'
              : `依据《劳动合同法》第 19 条，${termMonths} 个月期限合同试用期不得超过 ${maxProbation} 个月`,
        });
      }
    }
  }

  // 4. 违约金比例超过 30% 司法酌减强预警（允许确认，不阻断）
  const penaltyPct = Number(vars.penaltyPercent ?? 0);
  if (!Number.isNaN(penaltyPct) && penaltyPct > 30) {
    issues.push({
      field: 'penaltyPercent',
      severity: 'WARN',
      message: '违约金超过合同总额 30% 易被法院认定过高予以酌减，建议控制在 20%–30% 内',
    });
  }

  return issues;
}

/** 创建模板起草草稿入参 */
export const CreateLegalTemplateDraftBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
  mode: LegalTemplateDraftModeSchema.default('STANDARD'),
  specialRequirement: z.string().trim().max(800).optional(),
  storeId: StoreIdSchema.nullable().optional(),
  idempotencyKey: z.string().trim().min(6).max(128).optional(),
});
export type CreateLegalTemplateDraftBody = z.infer<typeof CreateLegalTemplateDraftBodySchema>;

/** 保存右侧手调条款入参（0 积分，不重跑 LLM） */
export const PatchLegalTemplateDraftBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  clauses: z
    .array(
      z.object({
        clauseId: z.string().min(1).max(64),
        heading: z.string().max(160),
        body: z.string().max(8000),
        highlighted: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(50),
});
export type PatchLegalTemplateDraftBody = z.infer<typeof PatchLegalTemplateDraftBodySchema>;

/** 模板起草档案 DTO */
export interface LegalTemplateDraftDto {
  readonly id: LegalTemplateDraftId;
  readonly storeId: StoreId | null;
  readonly templateCode: string;
  readonly templateName: string;
  readonly title: string;
  readonly contractType: LegalContractType;
  readonly mode: LegalTemplateDraftMode;
  readonly variables: Record<string, string | number | boolean | null>;
  readonly specialRequirement: string | null;
  readonly renderedClauses: readonly TemplateClauseBlock[];
  readonly appliedPlaybookIds: readonly string[];
  readonly appliedPlaybookTitles: readonly string[];
  readonly customSummary: string | null;
  readonly chargedPoints: number;
  readonly linkedLedgerId: LegalContractLedgerId | null;
  readonly warnings: readonly TemplateHardRuleIssue[];
  readonly createdAt: string;
  readonly updatedAt: string;
}
