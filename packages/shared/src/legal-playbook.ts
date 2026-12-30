import { z } from 'zod';
import {
  LegalContractReviewIdSchema,
  type LegalContractReviewId,
  type LegalPlaybookRuleId,
} from './ids.js';

/**
 * Feature 903：企业法务底线记忆（Playbook）SSOT 契约与 8 条高频预置模板
 */

/** Playbook 来源 */
export const LEGAL_PLAYBOOK_SOURCES = ['PRESET', 'MANUAL', 'REVIEW_PROMOTED'] as const;
export const LegalPlaybookSourceSchema = z.enum(LEGAL_PLAYBOOK_SOURCES);
export type LegalPlaybookSource = z.infer<typeof LegalPlaybookSourceSchema>;

/** 容量硬上限（8 预置 + 最多 12 自定义 = 20 条） */
export const LEGAL_PLAYBOOK_LIMITS = {
  PRESET_COUNT: 8,
  MAX_CUSTOM_RULES: 12,
  MAX_TOTAL_RULES: 20,
} as const;

export interface LegalPresetPlaybookDef {
  readonly presetCode: string;
  readonly title: string;
  readonly defaultParamValue: string | null;
  readonly paramLabel: string | null;
  readonly paramPlaceholder: string | null;
  readonly ruleTemplate: string;
  readonly defaultContractTypes: readonly string[];
  readonly defaultEnabled: boolean;
}

/** 8 条中小企业最高频预置企业法务底线（PRD §8.3 SSOT） */
export const LEGAL_PRESET_PLAYBOOKS: readonly LegalPresetPlaybookDef[] = [
  {
    presetCode: 'pb_payment_term',
    title: '付款账期上限',
    defaultParamValue: '30天',
    paramLabel: '账期上限',
    paramPlaceholder: '如：30天',
    ruleTemplate: '我方作为收款方时，账期原则上不超过 {{param}}；超期需约定日万分之五违约金',
    defaultContractTypes: ['SUPPLY', 'SERVICE', 'FRANCHISE'],
    defaultEnabled: true,
  },
  {
    presetCode: 'pb_penalty_cap',
    title: '违约金比例上限',
    defaultParamValue: '20%',
    paramLabel: '违约金上限',
    paramPlaceholder: '如：20%',
    ruleTemplate: '我方承担的违约金上限原则上不超过合同总额的 {{param}}，不接受无限连带赔偿',
    defaultContractTypes: ['ALL'],
    defaultEnabled: true,
  },
  {
    presetCode: 'pb_jurisdiction_local',
    title: '争议管辖优先本地',
    defaultParamValue: '我方主要门店/公司所在地',
    paramLabel: '优先管辖地',
    paramPlaceholder: '如：上海市静安区',
    ruleTemplate: '争议解决优先约定由{{param}}人民法院管辖',
    defaultContractTypes: ['ALL'],
    defaultEnabled: true,
  },
  {
    presetCode: 'pb_no_auto_renew',
    title: '拒绝无条件自动续约',
    defaultParamValue: null,
    paramLabel: null,
    paramPlaceholder: null,
    ruleTemplate: '不接受未提前书面确认即自动顺延一年的条款，续约须双方书面确认',
    defaultContractTypes: ['LEASE', 'SERVICE', 'FRANCHISE'],
    defaultEnabled: false,
  },
  {
    presetCode: 'pb_no_private_account',
    title: '禁止公对私收款',
    defaultParamValue: null,
    paramLabel: null,
    paramPlaceholder: null,
    ruleTemplate: '签约相对方为企业法人时，严禁向个人银行卡或第三方异名账户打款',
    defaultContractTypes: ['ALL'],
    defaultEnabled: true,
  },
  {
    presetCode: 'pb_supplier_quality',
    title: '供货质量与食安兜底',
    defaultParamValue: null,
    paramLabel: null,
    paramPlaceholder: null,
    ruleTemplate: '供应商交付假冒伪劣或食安不合格商品导致门店被罚的，须全额承担行政罚款与客诉赔偿',
    defaultContractTypes: ['SUPPLY'],
    defaultEnabled: false,
  },
  {
    presetCode: 'pb_kol_asset_rights',
    title: '达人素材二次投放授权',
    defaultParamValue: '12个月',
    paramLabel: '授权期限',
    paramPlaceholder: '如：12个月',
    ruleTemplate: '达人探店/推广合作须明确授予门店至少 {{param}} 的信息流投放与门店宣传使用权',
    defaultContractTypes: ['SERVICE', 'OTHER'],
    defaultEnabled: false,
  },
  {
    presetCode: 'pb_prepaid_compliant',
    title: '预付卡去霸王条款',
    defaultParamValue: null,
    paramLabel: null,
    paramPlaceholder: null,
    ruleTemplate: '会员储值与活动细则严禁出现“概不退换”“最终解释权归本店所有”等无效表述',
    defaultContractTypes: ['SERVICE', 'OTHER'],
    defaultEnabled: false,
  },
] as const;

export function renderPresetPlaybookRuleText(
  def: LegalPresetPlaybookDef,
  paramValue: string | null | undefined,
): string {
  const effectiveParam = (paramValue?.trim() || def.defaultParamValue || '').trim();
  return def.ruleTemplate.replaceAll('{{param}}', effectiveParam);
}

/** 新增自定义底线入参 */
export const CreateLegalPlaybookBodySchema = z.object({
  title: z.string().trim().min(1, '底线标题不能为空').max(120),
  ruleText: z.string().trim().min(4, '请用至少 4 个字清晰描述底线要求').max(600),
  contractTypes: z.array(z.string().trim().min(1).max(32)).min(1).max(10).default(['ALL']),
  source: z.enum(['MANUAL', 'REVIEW_PROMOTED']).default('MANUAL'),
  sourceReviewId: LegalContractReviewIdSchema.nullable().optional(),
  enabled: z.boolean().default(true),
});
export type CreateLegalPlaybookBody = z.infer<typeof CreateLegalPlaybookBodySchema>;

/** 更新底线入参（预置项仅支持改 enabled / paramValue / contractTypes） */
export const UpdateLegalPlaybookBodySchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  ruleText: z.string().trim().min(4).max(600).optional(),
  paramValue: z.string().trim().max(120).nullable().optional(),
  contractTypes: z.array(z.string().trim().min(1).max(32)).min(1).max(10).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateLegalPlaybookBody = z.infer<typeof UpdateLegalPlaybookBodySchema>;

/** 单条底线 DTO */
export interface LegalPlaybookRuleDto {
  readonly id: LegalPlaybookRuleId | string;
  readonly presetCode: string | null;
  readonly isPreset: boolean;
  readonly title: string;
  readonly ruleText: string;
  readonly paramValue: string | null;
  readonly paramLabel: string | null;
  readonly paramPlaceholder: string | null;
  readonly contractTypes: readonly string[];
  readonly source: LegalPlaybookSource;
  readonly sourceReviewId: LegalContractReviewId | null;
  readonly enabled: boolean;
  readonly updatedAt: string | null;
}

/** 底线列表响应 DTO */
export interface LegalPlaybookListDto {
  readonly presets: readonly LegalPlaybookRuleDto[];
  readonly customRules: readonly LegalPlaybookRuleDto[];
  readonly usedCount: number;
  readonly customCount: number;
  readonly maxCustomCount: number;
  readonly maxTotalCount: number;
  readonly canEdit: boolean;
}
