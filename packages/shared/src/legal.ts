import { z } from 'zod';
import {
  FileIdSchema,
  LegalCompanyCheckIdSchema,
  LegalContractDiffIdSchema,
  LegalContractReviewIdSchema,
  LegalDisputeCaseIdSchema,
  LegalMarketingAuditIdSchema,
  StoreIdSchema,
} from './ids.js';

/**
 * Feature 905：AI 法务官深度重构与中小企业法务合规工作台 SSOT 契约
 */

/** 合同类型枚举 */
export const LEGAL_CONTRACT_TYPES = [
  'LEASE',
  'SUPPLY',
  'FRANCHISE',
  'BRAND_LICENSE',
  'LABOR',
  'SERVICE',
  'PARTNERSHIP',
  'OTHER',
] as const;
export const LegalContractTypeSchema = z.enum(LEGAL_CONTRACT_TYPES);
export type LegalContractType = z.infer<typeof LegalContractTypeSchema>;

export const LEGAL_CONTRACT_TYPE_LABELS: Readonly<Record<LegalContractType, string>> = {
  LEASE: '门店租赁合同',
  SUPPLY: '采购与供货合同',
  FRANCHISE: '加盟代理合同',
  BRAND_LICENSE: '品牌授权合同',
  LABOR: '劳动与用工合同',
  SERVICE: '服务与外包合同',
  PARTNERSHIP: '合伙与股权协议',
  OTHER: '通用商业合同',
};

/** 合同审查严格度 */
export const LEGAL_STRICTNESS_LEVELS = ['BALANCED', 'STRICT'] as const;
export const LegalStrictnessSchema = z.enum(LEGAL_STRICTNESS_LEVELS);
export type LegalStrictness = z.infer<typeof LegalStrictnessSchema>;

/** 合同文件格式 */
export const LEGAL_FILE_FORMATS = ['DOCX', 'PDF', 'IMAGE_SET'] as const;
export const LegalFileFormatSchema = z.enum(LEGAL_FILE_FORMATS);
export type LegalFileFormat = z.infer<typeof LegalFileFormatSchema>;

/** 合同审查异步状态机 */
export const LEGAL_CONTRACT_REVIEW_STATUSES = [
  'QUICK_SCANNED',
  'QUEUED',
  'RUNNING',
  'AWAITING_COUNTERPARTY_CONFIRM',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export const LegalContractReviewStatusSchema = z.enum(LEGAL_CONTRACT_REVIEW_STATUSES);
export type LegalContractReviewStatus = z.infer<typeof LegalContractReviewStatusSchema>;

/** 合同跟进状态 */
export const LEGAL_DEAL_STATUSES = ['REVIEWED', 'NEGOTIATING', 'FINALIZED'] as const;
export const LegalDealStatusSchema = z.enum(LEGAL_DEAL_STATUSES);
export type LegalDealStatus = z.infer<typeof LegalDealStatusSchema>;

export const LEGAL_DEAL_STATUS_LABELS: Readonly<Record<LegalDealStatus, string>> = {
  REVIEWED: '已初审',
  NEGOTIATING: '拉锯沟通中',
  FINALIZED: '已定稿签约',
};

/** 审查计费阶段（单调递增，供中途取消按折后实耗结算） */
export const LEGAL_BILLING_STAGES = ['NONE', 'QCC_DONE', 'REVIEW_STARTED'] as const;
export const LegalBillingStageSchema = z.enum(LEGAL_BILLING_STAGES);
export type LegalBillingStage = z.infer<typeof LegalBillingStageSchema>;

/** 风险严重度 */
export const LEGAL_FINDING_SEVERITIES = ['REDLINE', 'NEGOTIABLE', 'MISSING'] as const;
export const LegalFindingSeveritySchema = z.enum(LEGAL_FINDING_SEVERITIES);
export type LegalFindingSeverity = z.infer<typeof LegalFindingSeveritySchema>;

/** 单条风险批注采纳决策状态 */
export const LEGAL_FINDING_DECISIONS = ['PENDING', 'ACCEPTED', 'EDITED', 'IGNORED'] as const;
export const LegalFindingDecisionSchema = z.enum(LEGAL_FINDING_DECISIONS);
export type LegalFindingDecision = z.infer<typeof LegalFindingDecisionSchema>;

/** 证据等级（无有效强制法条时自动降级为实务谈判建议） */
export const LEGAL_EVIDENCE_LEVELS = ['STATUTORY_VERIFIED', 'PRACTICE_SUGGESTION'] as const;
export const LegalEvidenceLevelSchema = z.enum(LEGAL_EVIDENCE_LEVELS);
export type LegalEvidenceLevel = z.infer<typeof LegalEvidenceLevelSchema>;

/** 企业风控红绿灯评级 */
export const LEGAL_COMPANY_RISK_LEVELS = ['RED', 'YELLOW', 'GREEN', 'UNVERIFIED'] as const;
export const LegalCompanyRiskLevelSchema = z.enum(LEGAL_COMPANY_RISK_LEVELS);
export type LegalCompanyRiskLevel = z.infer<typeof LegalCompanyRiskLevelSchema>;

/** 营销深审结论 */
export const LEGAL_MARKETING_VERDICTS = ['PASS', 'WARN', 'BLOCK'] as const;
export const LegalMarketingVerdictSchema = z.enum(LEGAL_MARKETING_VERDICTS);
export type LegalMarketingVerdict = z.infer<typeof LegalMarketingVerdictSchema>;

/** 营销深审来源渠道 */
export const LEGAL_MARKETING_CHANNELS = ['LEGAL_PAGE', 'VIRAL', 'GEO', 'WORKBENCH'] as const;
export const LegalMarketingChannelSchema = z.enum(LEGAL_MARKETING_CHANNELS);
export type LegalMarketingChannel = z.infer<typeof LegalMarketingChannelSchema>;

/** 营销发布平台 */
export const LEGAL_MARKETING_PLATFORMS = ['DOUYIN', 'XHS', 'MEITUAN', 'WECHAT', 'OFFLINE'] as const;
export const LegalMarketingPlatformSchema = z.enum(LEGAL_MARKETING_PLATFORMS);
export type LegalMarketingPlatform = z.infer<typeof LegalMarketingPlatformSchema>;

/** 纠纷与用工研判类型 */
export const LEGAL_DISPUTE_CASE_TYPES = [
  'LABOR_DISMISS',
  'LABOR_DAILY',
  'COMPLAINT_12315',
  'DEBT',
  'IPR_LETTER',
] as const;
export const LegalDisputeCaseTypeSchema = z.enum(LEGAL_DISPUTE_CASE_TYPES);
export type LegalDisputeCaseType = z.infer<typeof LegalDisputeCaseTypeSchema>;

/** 4 类法务句内溯源类型 */
export const LEGAL_CITATION_KINDS = ['law', 'case', 'penalty', 'company'] as const;
export const LegalCitationKindSchema = z.enum(LEGAL_CITATION_KINDS);
export type LegalCitationKind = z.infer<typeof LegalCitationKindSchema>;

/** 经白名单核验的法源引用项 */
export const VerifiedLegalCitationSchema = z.object({
  key: z.string().min(1).max(64),
  kind: LegalCitationKindSchema,
  badgeLabel: z.string().min(1).max(24),
  title: z.string().min(1).max(240),
  authority: z.string().max(160).optional(),
  effectiveDate: z.string().max(40).optional(),
  effectiveStatus: z.enum(['EFFECTIVE', 'REPEALED']).optional(),
  excerpt: z.string().max(2000),
  sourceUrl: z.string().max(500).optional(),
});
export type VerifiedLegalCitation = z.infer<typeof VerifiedLegalCitationSchema>;

/** 可修正的 6 项核心交易要素（平滑衔接二期 903 台账） */
export const LegalCoreElementsSchema = z.object({
  amount: z.string().max(120).nullable().optional(),
  term: z.string().max(120).nullable().optional(),
  paymentMethod: z.string().max(200).nullable().optional(),
  penaltyClause: z.string().max(240).nullable().optional(),
  jurisdiction: z.string().max(160).nullable().optional(),
  expiryDate: z.string().max(40).nullable().optional(),
});
export type LegalCoreElements = z.infer<typeof LegalCoreElementsSchema>;

/** 纸面外三大防坑检出项 */
export const LegalOffPaperPitfallSchema = z.object({
  id: z.string().min(1).max(64),
  category: z.enum(['BLANK_FIELD', 'MISSING_ATTACHMENT', 'PRIVATE_ACCOUNT']),
  severity: z.enum(['HIGH', 'MEDIUM']),
  title: z.string().min(1).max(120),
  detail: z.string().min(1).max(500),
  clauseRef: z.string().max(80).optional(),
});
export type LegalOffPaperPitfall = z.infer<typeof LegalOffPaperPitfallSchema>;

/** 合同结构化条款 */
export const LegalContractClauseSchema = z.object({
  clauseId: z.string().min(1).max(64),
  paragraphIndex: z.number().int().nonnegative(),
  heading: z.string().max(160).optional(),
  text: z.string(),
});
export type LegalContractClause = z.infer<typeof LegalContractClauseSchema>;

/** 单条风险批注与协同改稿记录 */
export const LegalContractFindingSchema = z.object({
  findingId: z.string().min(1).max(64),
  clauseId: z.string().min(1).max(64),
  severity: LegalFindingSeveritySchema,
  title: z.string().min(1).max(160),
  explanation: z.string().min(1).max(1500),
  evidenceLevel: LegalEvidenceLevelSchema,
  citationKeys: z.array(z.string().min(1).max(64)).max(12),
  originalText: z.string().max(2000),
  suggestedText: z.string().max(2000),
  negotiationScript: z.string().max(600),
  decision: LegalFindingDecisionSchema.default('PENDING'),
  editedText: z.string().max(2000).optional(),
  followups: z
    .array(
      z.object({
        question: z.string().max(400),
        candidateText: z.string().max(2000),
        diffSummary: z.string().max(400),
        createdAt: z.string(),
      }),
    )
    .max(5)
    .optional(),
});
export type LegalContractFinding = z.infer<typeof LegalContractFindingSchema>;

/** 985 计量计价键（SSOT） */
export const LEGAL_METER_KEYS = {
  CONTRACT_REVIEW: 'legal.contract_review',
  CONTRACT_DIFF: 'legal.contract_diff',
  COMPANY_RISK_CHECK: 'legal.company_risk_check',
  MARKETING_AUDIT: 'legal.marketing_audit',
} as const;
export type LegalMeterKey = (typeof LEGAL_METER_KEYS)[keyof typeof LEGAL_METER_KEYS];

/** TRIAL 套餐生命周期一次性免费体验配额（PRD BR-05） */
export const LEGAL_TRIAL_FREE_QUOTAS: Readonly<Record<LegalMeterKey, number>> = {
  'legal.contract_review': 1,
  'legal.contract_diff': 1,
  'legal.company_risk_check': 2,
  'legal.marketing_audit': 3,
};

/** 3 秒快扫（0 积分）单租户每日防刷上限 */
export const LEGAL_QUICK_SCAN_DAILY_LIMIT = {
  TRIAL: 5,
  PAID: 30,
} as const;

/** 单份合同免费追问上限与简称重试上限 */
export const LEGAL_REVIEW_LIMITS = {
  MAX_FOLLOWUPS_PER_REVIEW: 5,
  MAX_COUNTERPARTY_RETRIES: 1,
  MAX_MCP_CALLS_PER_AGENT_TURN: 6,
  AWAITING_CONFIRM_TIMEOUT_MS: 30 * 60 * 1000,
} as const;

/** PRD 关键统一文案常量（SSOT，禁止前端散落硬编码） */
export const LEGAL_COPY = {
  DISCLAIMER_INLINE:
    '以上审查意见基于公开法规与商业实务由 AI 辅助生成，不构成执业律师正式法律意见；涉及大额交易、诉讼仲裁或复杂股权架构请咨询执业律师。',
  PRIVACY_ASSURANCE:
    '合同原件采用租户物理隔离加密存储，仅用于本次审查；您可随时在档案列表中一键删除并彻底销毁原件。',
  AUTHORITY_DEGRADED:
    '权威法规检索服务暂时繁忙，本次已自动切换至畅营家官方合规知识库完成审查。',
  COMPANY_DEGRADED:
    '企业工商风控服务暂时繁忙，未能自动核验对方主体风险；合同条款审查已完整生成，您可稍后点击重试核验。',
  INSUFFICIENT_CREDITS:
    '当前可用积分不足以发起本次深度审查，请先补充积分加油包或升级套餐后再试（本次操作未扣除任何积分）。',
  ROLE_DENIED:
    '当前账号角色无权使用该法务能力，请联系门店店长或老板处理。',
  RED_COMPANY_WARNING:
    '高危主体预警：对方企业存在重大工商或司法失信风险，强烈建议暂缓预付款或追加实控人连带担保。',
} as const;

/** A2UI 业务卡 1：合同审查结果卡（lingshu.business） */
export const LegalContractReviewCardPropsSchema = z
  .object({
    reviewId: LegalContractReviewIdSchema,
    title: z.string().min(1).max(160),
    contractType: LegalContractTypeSchema,
    myPartyRole: z.string().max(120).optional(),
    counterpartyName: z.string().max(160).optional(),
    companyRiskLevel: LegalCompanyRiskLevelSchema.optional(),
    status: LegalContractReviewStatusSchema,
    redlineCount: z.number().int().nonnegative(),
    negotiableCount: z.number().int().nonnegative(),
    missingCount: z.number().int().nonnegative(),
    pitfallCount: z.number().int().nonnegative().default(0),
    summary: z.string().max(600),
    authorityDegraded: z.boolean().optional(),
    chargedPoints: z.number().int().nonnegative().optional(),
  })
  .strict();
export type LegalContractReviewCardProps = z.infer<typeof LegalContractReviewCardPropsSchema>;

/** A2UI 业务卡 2：合作方风控体检卡（lingshu.business） */
export const LegalCompanyRiskCardPropsSchema = z
  .object({
    checkId: LegalCompanyCheckIdSchema,
    companyName: z.string().min(1).max(160),
    creditCode: z.string().max(64).nullable().optional(),
    isNaturalPerson: z.boolean().default(false),
    riskLevel: LegalCompanyRiskLevelSchema,
    triggers: z.array(z.string().max(240)).max(10),
    suggestedTerms: z.array(z.string().max(240)).max(6),
    trademarkSummary: z
      .object({
        checked: z.boolean(),
        status: z.string().max(60),
        classMatched: z.boolean(),
        holderMatchesCounterparty: z.boolean(),
      })
      .optional(),
    checkedAt: z.string(),
    degraded: z.boolean().optional(),
  })
  .strict();
export type LegalCompanyRiskCardProps = z.infer<typeof LegalCompanyRiskCardPropsSchema>;

/** A2UI 业务卡 3：纠纷与用工实战研判卡（lingshu.business） */
export const LegalDisputePlaybookCardPropsSchema = z
  .object({
    caseId: LegalDisputeCaseIdSchema,
    caseType: LegalDisputeCaseTypeSchema,
    title: z.string().min(1).max(160),
    city: z.string().max(60).optional(),
    riskAssessment: z.string().min(1).max(800),
    costEstimate: z.string().max(240).optional(),
    safeScripts: z.array(z.string().max(500)).max(8),
    evidenceChecklist: z.array(z.string().max(300)).max(10),
    forbiddenPhrases: z.array(z.string().max(240)).max(8),
    draftTitle: z.string().max(160).optional(),
    citations: z.array(VerifiedLegalCitationSchema).max(12).optional(),
  })
  .strict();
export type LegalDisputePlaybookCardProps = z.infer<typeof LegalDisputePlaybookCardPropsSchema>;

/** 合同快速上传引用结构（含排序与旋转） */
export const LegalSourceFileItemSchema = z.object({
  fileId: FileIdSchema,
  fileName: z.string().max(240).optional(),
  order: z.number().int().nonnegative().default(0),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
});
export type LegalSourceFileItem = z.infer<typeof LegalSourceFileItemSchema>;

/** 商家端列表查询筛选 DTO 辅助 Schema */
export const LegalArchiveFilterSchema = z.object({
  storeId: StoreIdSchema.optional(),
  dealStatus: LegalDealStatusSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

export {
  LegalCompanyCheckIdSchema,
  LegalContractDiffIdSchema,
  LegalContractReviewIdSchema,
  LegalDisputeCaseIdSchema,
  LegalMarketingAuditIdSchema,
};
