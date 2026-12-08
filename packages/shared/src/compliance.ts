import { z } from 'zod';
import { TenantIndustrySchema } from './enums.js';
import {
  ComplianceDictIdSchema,
  ComplianceWordIdSchema,
  FileIdSchema,
  RewriteCandidateIdSchema,
  type ComplianceWordId,
  type FileId,
} from './ids.js';

/**
 * 全域合规闸门与可进化静态改写库跨端契约（SSOT）
 */

export const COMPLIANCE_OWNER_SCOPES = ['PLATFORM', 'TENANT'] as const;
export const ComplianceOwnerScopeSchema = z.enum(COMPLIANCE_OWNER_SCOPES);
export type ComplianceOwnerScope = z.infer<typeof ComplianceOwnerScopeSchema>;

export const PLATFORM_COMPLIANCE_DICT_LAYERS = [
  'PLATFORM_BASE',
  'PLATFORM_INDUSTRY',
  'PLATFORM_CHANNEL',
] as const;
export const PlatformComplianceDictLayerSchema = z.enum(PLATFORM_COMPLIANCE_DICT_LAYERS);
export type PlatformComplianceDictLayer = z.infer<typeof PlatformComplianceDictLayerSchema>;

export const TENANT_COMPLIANCE_DICT_LAYERS = [
  'TENANT_BLACKLIST',
  'TENANT_WHITELIST',
] as const;
export const TenantComplianceDictLayerSchema = z.enum(TENANT_COMPLIANCE_DICT_LAYERS);
export type TenantComplianceDictLayer = z.infer<typeof TenantComplianceDictLayerSchema>;

export const COMPLIANCE_DICT_LAYERS = [
  ...PLATFORM_COMPLIANCE_DICT_LAYERS,
  ...TENANT_COMPLIANCE_DICT_LAYERS,
] as const;
export const ComplianceDictLayerSchema = z.enum(COMPLIANCE_DICT_LAYERS);
export type ComplianceDictLayer = z.infer<typeof ComplianceDictLayerSchema>;

export const COMPLIANCE_MATCH_MODES = ['CONTAINS', 'WORD_BOUNDARY'] as const;
export const ComplianceMatchModeSchema = z.enum(COMPLIANCE_MATCH_MODES);
export type ComplianceMatchMode = z.infer<typeof ComplianceMatchModeSchema>;

export const COMPLIANCE_SEVERITIES = ['BLOCK', 'WARN'] as const;
export const ComplianceSeveritySchema = z.enum(COMPLIANCE_SEVERITIES);
export type ComplianceSeverity = z.infer<typeof ComplianceSeveritySchema>;

export const COMPLIANCE_DECISIONS = ['PASS', 'WARN', 'BLOCK'] as const;
export const ComplianceDecisionSchema = z.enum(COMPLIANCE_DECISIONS);
export type ComplianceDecision = z.infer<typeof ComplianceDecisionSchema>;

export const COMPLIANCE_CHANNELS = [
  'GENERAL',
  'XIAOHONGSHU',
  'DOUYIN',
  'WECHAT_MOMENTS',
  'WECHAT_PRIVATE',
  'OUTBOUND_CALL',
] as const;
export const ComplianceChannelSchema = z.enum(COMPLIANCE_CHANNELS);
export type ComplianceChannel = z.infer<typeof ComplianceChannelSchema>;

export const COMPLIANCE_AI_SCENES = [
  'outbound_call',
  'public_publish',
  'private_assist',
  'internal_draft',
] as const;
export const ComplianceAiSceneSchema = z.enum(COMPLIANCE_AI_SCENES);
export type ComplianceAiScene = z.infer<typeof ComplianceAiSceneSchema>;

export const REWRITE_CANDIDATE_STATUSES = ['CANDIDATE', 'ACTIVE', 'ARCHIVED', 'REJECTED'] as const;
export const RewriteCandidateStatusSchema = z.enum(REWRITE_CANDIDATE_STATUSES);
export type RewriteCandidateStatus = z.infer<typeof RewriteCandidateStatusSchema>;

export const REWRITE_CANDIDATE_SOURCES = [
  'LLM_EVOLVED',
  'ADMIN_CURATED',
  'MERCHANT_EDITED',
] as const;
export const RewriteCandidateSourceSchema = z.enum(REWRITE_CANDIDATE_SOURCES);
export type RewriteCandidateSource = z.infer<typeof RewriteCandidateSourceSchema>;

export const COMPLIANCE_REWRITE_MODES = ['auto', 'full_polish'] as const;
export const ComplianceRewriteModeSchema = z.enum(COMPLIANCE_REWRITE_MODES);
export type ComplianceRewriteMode = z.infer<typeof ComplianceRewriteModeSchema>;

export const COMPLIANCE_REWRITE_PROVIDERS = ['none', 'rule_static', 'llm', 'hybrid'] as const;
export const ComplianceRewriteProviderSchema = z.enum(COMPLIANCE_REWRITE_PROVIDERS);
export type ComplianceRewriteProvider = z.infer<typeof ComplianceRewriteProviderSchema>;

export const REWRITE_FEEDBACK_ACTIONS = ['ACCEPTED', 'REJECTED', 'MANUAL_EDITED'] as const;
export const RewriteFeedbackActionSchema = z.enum(REWRITE_FEEDBACK_ACTIONS);
export type RewriteFeedbackAction = z.infer<typeof RewriteFeedbackActionSchema>;

/** 合规容量与法定触达时段常量（东八区自 00:00 起的分钟数） */
export const COMPLIANCE_LIMITS = {
  BATCH_IMPORT_MAX: 1000,
  TENANT_BLACKLIST_MAX: 500,
  TENANT_WHITELIST_MAX: 200,
  DEFAULT_REACH_START_MINUTE: 510, // 08:30
  DEFAULT_REACH_END_MINUTE: 1200, // 20:00
  LEGAL_REACH_START_MINUTE: 480, // 08:00
  LEGAL_REACH_END_MINUTE: 1260, // 21:00
} as const;

/** 单条合规命中高亮详情 */
export const ComplianceHitSchema = z.object({
  wordId: ComplianceWordIdSchema,
  word: z.string(),
  normalizedWord: z.string(),
  matchedText: z.string(),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
  severity: ComplianceSeveritySchema,
  layer: ComplianceDictLayerSchema,
  category: z.string(),
  legalBasis: z.string(),
  suggestedReplacement: z.string().nullable(),
});
export type ComplianceHit = z.infer<typeof ComplianceHitSchema>;

/** 单字段合规检查结果 */
export const ComplianceFieldCheckResultSchema = z.object({
  fieldPath: z.string(),
  decision: ComplianceDecisionSchema,
  blockCount: z.number().int().min(0),
  warnCount: z.number().int().min(0),
  hits: z.array(ComplianceHitSchema),
});
export type ComplianceFieldCheckResult = z.infer<typeof ComplianceFieldCheckResultSchema>;

/** 东八区触达时段校验结果 */
export const ScheduleCheckResultSchema = z.object({
  allowed: z.boolean(),
  decision: ComplianceDecisionSchema,
  checkedAtIso: z.string(),
  windowStartMinute: z.number().int(),
  windowEndMinute: z.number().int(),
  nextAllowedAtIso: z.string().nullable(),
  reason: z.string().nullable(),
});
export type ScheduleCheckResult = z.infer<typeof ScheduleCheckResultSchema>;

/** AI 标识分级校验结果 */
export const AiDisclosureCheckResultSchema = z.object({
  scene: ComplianceAiSceneSchema,
  decision: ComplianceDecisionSchema,
  required: z.boolean(),
  included: z.boolean(),
  standardDisclosureText: z.string().nullable(),
  reason: z.string().nullable(),
});
export type AiDisclosureCheckResult = z.infer<typeof AiDisclosureCheckResultSchema>;

/** 结构化多字段值（支持单字符串或字符串数组，如小红书 tags） */
export const ComplianceFieldValueSchema = z.union([z.string(), z.array(z.string())]);
export type ComplianceFieldValue = z.infer<typeof ComplianceFieldValueSchema>;

/** 合规检查请求 */
export const ComplianceCheckRequestSchema = z
  .object({
    text: z.string().optional(),
    fields: z.record(z.string().min(1).max(64), ComplianceFieldValueSchema).optional(),
    industry: TenantIndustrySchema.optional(),
    channel: ComplianceChannelSchema.default('GENERAL'),
    scene: ComplianceAiSceneSchema.optional(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    aiDisclosureIncluded: z.boolean().optional(),
  })
  .refine((v) => v.text !== undefined || (v.fields !== undefined && Object.keys(v.fields).length > 0), {
    message: 'text 与 fields 至少需提供一项',
  });
export type ComplianceCheckRequest = z.infer<typeof ComplianceCheckRequestSchema>;

/** 合规检查响应 */
export const ComplianceCheckResultSchema = z.object({
  decision: ComplianceDecisionSchema,
  blockCount: z.number().int().min(0),
  warnCount: z.number().int().min(0),
  affectedFields: z.array(z.string()),
  fields: z.array(ComplianceFieldCheckResultSchema),
  scheduleCheck: ScheduleCheckResultSchema.nullable(),
  aiDisclosureCheck: AiDisclosureCheckResultSchema.nullable(),
  snapshotVersion: z.string(),
});
export type ComplianceCheckResult = z.infer<typeof ComplianceCheckResultSchema>;

/** 合规分层改写请求 */
export const ComplianceRewriteRequestSchema = z
  .object({
    text: z.string().optional(),
    fields: z.record(z.string().min(1).max(64), ComplianceFieldValueSchema).optional(),
    targetFields: z.array(z.string().min(1)).optional(),
    mode: ComplianceRewriteModeSchema.default('auto'),
    industry: TenantIndustrySchema.optional(),
    channel: ComplianceChannelSchema.default('GENERAL'),
  })
  .refine((v) => v.text !== undefined || (v.fields !== undefined && Object.keys(v.fields).length > 0), {
    message: 'text 与 fields 至少需提供一项',
  });
export type ComplianceRewriteRequest = z.infer<typeof ComplianceRewriteRequestSchema>;

/** 改写变更摘要项 */
export const RewriteChangeSummarySchema = z.object({
  fieldPath: z.string(),
  originalWord: z.string(),
  normalizedWord: z.string(),
  replacement: z.string(),
  provider: ComplianceRewriteProviderSchema,
});
export type RewriteChangeSummary = z.infer<typeof RewriteChangeSummarySchema>;

/** 合规分层改写响应 */
export const ComplianceRewriteResultSchema = z.object({
  passed: z.boolean(),
  decision: ComplianceDecisionSchema,
  providerMode: ComplianceRewriteProviderSchema,
  rewrittenText: z.string().optional(),
  rewrittenFields: z.record(z.string(), ComplianceFieldValueSchema).optional(),
  changes: z.array(RewriteChangeSummarySchema),
  remainingFields: z.array(ComplianceFieldCheckResultSchema),
});
export type ComplianceRewriteResult = z.infer<typeof ComplianceRewriteResultSchema>;

/** 商家改写反馈请求 */
export const ComplianceRewriteFeedbackRequestSchema = z.object({
  normalizedWord: z.string().trim().min(1).max(64),
  candidateReplacement: z.string().trim().min(1).max(64),
  action: RewriteFeedbackActionSchema,
  manualReplacement: z.string().trim().min(1).max(64).optional(),
});
export type ComplianceRewriteFeedbackRequest = z.infer<typeof ComplianceRewriteFeedbackRequestSchema>;

/** 管理端创建平台词库请求 */
export const CreatePlatformDictRequestSchema = z.object({
  layer: PlatformComplianceDictLayerSchema,
  code: z.string().trim().min(2).max(64).regex(/^[a-z0-9_:-]+$/i, '词库编码仅允许字母、数字、下划线、连字符和冒号'),
  name: z.string().trim().min(1).max(100),
  industry: TenantIndustrySchema.nullable().optional(),
  channel: ComplianceChannelSchema.default('GENERAL'),
  description: z.string().trim().max(500).optional(),
  isActive: z.boolean().default(true),
});

/** 管理端更新平台词库请求 */
export const UpdatePlatformDictRequestSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  industry: TenantIndustrySchema.nullable().optional(),
  channel: ComplianceChannelSchema.optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

/** 平台词条创建/导入项 */
export const PlatformWordEntryInputSchema = z.object({
  word: z.string().trim().min(1).max(100),
  matchMode: ComplianceMatchModeSchema.default('CONTAINS'),
  safePhrases: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  severity: ComplianceSeveritySchema.default('BLOCK'),
  allowTenantWhitelist: z.boolean().default(false),
  category: z.string().trim().min(1).max(64).default('广告法通用'),
  legalBasis: z.string().trim().min(1).max(200).default('中华人民共和国广告法相关规定'),
  suggestedReplacement: z.string().trim().min(1).max(64).nullable().optional(),
  isActive: z.boolean().default(true),
});

/** 管理端批量导入平台词条请求（1..1000 条） */
export const BatchImportPlatformWordsRequestSchema = z.object({
  entries: z.array(PlatformWordEntryInputSchema).min(1).max(COMPLIANCE_LIMITS.BATCH_IMPORT_MAX),
});

/** 管理端更新平台词条请求 */
export const UpdatePlatformWordEntryRequestSchema = z.object({
  word: z.string().trim().min(1).max(100).optional(),
  matchMode: ComplianceMatchModeSchema.optional(),
  safePhrases: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
  severity: ComplianceSeveritySchema.optional(),
  allowTenantWhitelist: z.boolean().optional(),
  category: z.string().trim().min(1).max(64).optional(),
  legalBasis: z.string().trim().min(1).max(200).optional(),
  suggestedReplacement: z.string().trim().min(1).max(64).nullable().optional(),
  isActive: z.boolean().optional(),
});

/** 商家端新增黑名单/持证白名单词条请求 */
export const CreateTenantWordEntryRequestSchema = z.object({
  layer: TenantComplianceDictLayerSchema,
  word: z.string().trim().min(1).max(100),
  matchMode: ComplianceMatchModeSchema.default('CONTAINS'),
  safePhrases: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  severity: ComplianceSeveritySchema.default('BLOCK'),
  category: z.string().trim().min(1).max(64).optional(),
  legalBasis: z.string().trim().max(200).optional(),
  suggestedReplacement: z.string().trim().min(1).max(64).nullable().optional(),
  qualificationNote: z.string().trim().min(1).max(500).optional(),
  qualificationFileId: FileIdSchema.nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});

/** 商家端更新租户词条请求 */
export const UpdateTenantWordEntryRequestSchema = z.object({
  matchMode: ComplianceMatchModeSchema.optional(),
  safePhrases: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
  severity: ComplianceSeveritySchema.optional(),
  suggestedReplacement: z.string().trim().min(1).max(64).nullable().optional(),
  qualificationNote: z.string().trim().min(1).max(500).optional(),
  qualificationFileId: FileIdSchema.nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  isActive: z.boolean().optional(),
});

/** 商家端更新触达时段策略请求（强制钳制在 08:00–21:00 且 start < end） */
export const UpdateTenantCompliancePolicyRequestSchema = z
  .object({
    reachStartMinute: z.number().int(),
    reachEndMinute: z.number().int(),
  });

/** 管理端撤回租户白名单请求 */
export const RevokeTenantWhitelistRequestSchema = z.object({
  reason: z.string().trim().min(2).max(300),
});

/** 管理端平台级进化候选裁决请求 */
export const DecideEvolutionCandidateRequestSchema = z.object({
  action: z.enum(['PROMOTE', 'REJECT']),
  reason: z.string().trim().max(300).optional(),
});

/** 管理端受控白名单资质文件只读下载链接响应（CHG-03） */
export interface WhitelistQualificationDownloadUrlDto {
  readonly entryId: ComplianceWordId;
  readonly fileId: FileId;
  readonly downloadUrl: string;
  readonly expiresAt: string;
  readonly mimeType: string;
  readonly originalFileName: string;
}

/** 常用参数 ID Schema 导出方便路由复用 */
export { ComplianceDictIdSchema, ComplianceWordIdSchema, RewriteCandidateIdSchema };
