import { optionalAssetIcon } from './asset-icon.js';
import { z } from 'zod';
import {
  KbBizScopeCategorySchema,
  type KbBizScopeCategory,
} from './agent-capability-catalog.js';
import { TenantIndustrySchema, type TenantIndustry } from './enums.js';
import {
  FileIdSchema,
  KbDocumentIdSchema,
  KbIdSchema,
  StoreIdSchema,
  TenantIdSchema,
  type FileId,
  type KbChildChunkId,
  type KbChunkAssetId,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type KbReindexJobId,
  type StoreId,
  type TenantId,
} from './ids.js';

/** 知识库作用域枚举（三层模型：品牌通用 / 门店专属 / 平台官方只读） */
export const KbScopeSchema = z.enum(['TENANT_GLOBAL', 'STORE_SCOPED', 'PLATFORM_SHARED']);
export type KbScope = z.infer<typeof KbScopeSchema>;

/** 知识库状态枚举 */
export const KbStatusSchema = z.enum(['ACTIVE', 'PUBLISHED', 'ARCHIVED']);
export type KbStatus = z.infer<typeof KbStatusSchema>;

/** 知识库入库来源类型（二期预留 AUDIO_VIDEO / WEB_URL） */
export const KbSourceTypeSchema = z.enum(['FILE', 'IMAGE', 'PLAIN_TEXT', 'QA_SET']);
export type KbSourceType = z.infer<typeof KbSourceTypeSchema>;

/** 知识文档处理状态机 */
export const KbDocumentStatusSchema = z.enum([
  'QUEUED',
  'PARSING',
  'MODERATION',
  'EMBEDDING',
  'READY',
  'REJECTED_UNSAFE',
  'FAILED',
]);
export type KbDocumentStatus = z.infer<typeof KbDocumentStatusSchema>;

/** 切片内容类型 */
export const KbChunkTypeSchema = z.enum(['TEXT', 'TABLE', 'IMAGE_DESC', 'QA']);
export type KbChunkType = z.infer<typeof KbChunkTypeSchema>;

/** 切片关联多模态资产类型（二期预留 AUDIO / VIDEO） */
export const KbAssetMediaTypeSchema = z.enum(['IMAGE', 'AUDIO', 'VIDEO']);
export type KbAssetMediaType = z.infer<typeof KbAssetMediaTypeSchema>;

/** Re-index 重建任务状态 */
export const KbReindexStatusSchema = z.enum(['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED']);
export type KbReindexStatus = z.infer<typeof KbReindexStatusSchema>;

/** Re-index 计费归属（平台级模型升级免扣租户积分） */
export const KbReindexBillingOwnerSchema = z.enum(['PLATFORM', 'TENANT']);
export type KbReindexBillingOwner = z.infer<typeof KbReindexBillingOwnerSchema>;

/** 检索调用来源归因 */
export const KbSearchCallerSourceSchema = z.enum([
  'agent_chat',
  'wecom_cs',
  'content_factory',
  'sandbox',
  'api',
]);
export type KbSearchCallerSource = z.infer<typeof KbSearchCallerSourceSchema>;

/** 文档入库渠道归因（衔接 Wave 3 来源统计） */
export const KbSourceChannelSchema = z.enum([
  'manual_upload',
  'a2ui_chat_ingest',
  'hitl_writeback',
  'zero_hit_convert',
  'wecom_feedback',
]);
export type KbSourceChannel = z.infer<typeof KbSourceChannelSchema>;

/** 指纹重复处理策略 */
export const KbDuplicatePolicySchema = z.enum(['REJECT', 'OVERWRITE']);
export type KbDuplicatePolicy = z.infer<typeof KbDuplicatePolicySchema>;

/** 独立图片解析模式（默认单次 VLM，密集票据/扫描合同可升级 HIGH_DENSITY_OCR） */
export const KbImageParseModeSchema = z.enum(['STANDARD_VLM', 'HIGH_DENSITY_OCR']);
export type KbImageParseMode = z.infer<typeof KbImageParseModeSchema>;

/** 租户挂载平台官方库来源（系统自动挂载 vs 企业老板手动挂载） */
export const KbMountSourceSchema = z.enum(['SYSTEM_AUTO', 'USER_MANUAL']);
export type KbMountSource = z.infer<typeof KbMountSourceSchema>;

/** 租户卸载平台官方库原因（用于区分老板手动卸载防回挂与系统切行业可恢复卸载） */
export const KbUnmountReasonSchema = z.enum([
  'USER_MANUAL',
  'SYSTEM_INDUSTRY_SWITCH',
  'PLATFORM_DELETED',
]);
export type KbUnmountReason = z.infer<typeof KbUnmountReasonSchema>;

/** 官方知识库文档受众分级（内部经营参考 vs 对外客户标准问答） */
export const KbAudienceSchema = z.enum(['internal_ops', 'customer_facing']);
export type KbAudience = z.infer<typeof KbAudienceSchema>;

/** 检索命中来源层级中文标签 */
export type KbSourceTierLabel = '门店专属' | '企业自有' | '官方行业参考';

/** 官方知识库系统 Seed 专用操作人 ID（用于 Zero-Overwrite 人工改写识别） */
export const SYSTEM_KB_SEED_ACTOR_ID = 'usr_system_kb_seed' as import('./ids.js').UserId;

/** 11 个平台级官方知识库稳定 ID（SSOT：3 跨行业通用底盘库 + 8 大一级行业官方知识包） */
export const OFFICIAL_KB_IDS = {
  COMPLIANCE_REDLINES: 'kb_official_compliance_redlines' as KbId,
  SCRM_SALES_PLAYBOOK: 'kb_official_scrm_sales_playbook' as KbId,
  VIRAL_GEO_GUIDE: 'kb_official_viral_geo_guide' as KbId,
  IND_LOCAL_FOOD: 'kb_official_ind_local_food' as KbId,
  IND_BEAUTY_HEALTH: 'kb_official_ind_beauty_health' as KbId,
  IND_RETAIL: 'kb_official_ind_retail' as KbId,
  IND_EDUCATION: 'kb_official_ind_education' as KbId,
  IND_HOME_SERVICE: 'kb_official_ind_home_service' as KbId,
  IND_CULTURE_TOURISM: 'kb_official_ind_culture_tourism' as KbId,
  IND_B2B_SERVICE: 'kb_official_ind_b2b_service' as KbId,
  IND_GENERAL: 'kb_official_ind_general' as KbId,
} as const;

/** 3 个跨行业通用官方底盘库 ID 列表 */
export const OFFICIAL_COMMON_KB_IDS: readonly KbId[] = [
  OFFICIAL_KB_IDS.COMPLIANCE_REDLINES,
  OFFICIAL_KB_IDS.SCRM_SALES_PLAYBOOK,
  OFFICIAL_KB_IDS.VIRAL_GEO_GUIDE,
];

/** 八大一级行业到对应官方行业知识包稳定 ID 的 O(1) 映射 */
export const OFFICIAL_INDUSTRY_KB_ID_MAP: Readonly<Record<TenantIndustry, KbId>> = {
  local_food: OFFICIAL_KB_IDS.IND_LOCAL_FOOD,
  beauty_health: OFFICIAL_KB_IDS.IND_BEAUTY_HEALTH,
  retail: OFFICIAL_KB_IDS.IND_RETAIL,
  education: OFFICIAL_KB_IDS.IND_EDUCATION,
  home_service: OFFICIAL_KB_IDS.IND_HOME_SERVICE,
  culture_tourism: OFFICIAL_KB_IDS.IND_CULTURE_TOURISM,
  b2b_service: OFFICIAL_KB_IDS.IND_B2B_SERVICE,
  general: OFFICIAL_KB_IDS.IND_GENERAL,
};

/** 知识库底座工程护栏与检索默认常量（SSOT） */
export const KB_CONSTANTS = {
  DEFAULT_KB_LIMIT_PER_TENANT: 50,
  MAX_DOCUMENT_BYTES: 50 * 1024 * 1024,
  MAX_IMAGE_BYTES: 20 * 1024 * 1024,
  MAX_PDF_PAGES: 200,
  MAX_QA_BATCH_SIZE: 500,
  CHARS_PER_ESTIMATED_PAGE: 2000,
  DEFAULT_STORE_BOOST: 1.15,
  /** RRF + Rerank 双阶段全正向阶梯加权系数（均 >= 1.0，防止冷启动官方库被压破阈值） */
  TIER_BOOST_STORE: 1.3,
  TIER_BOOST_TENANT_GLOBAL: 1.18,
  TIER_BOOST_OFFICIAL_SUB_MATCH: 1.06,
  TIER_BOOST_OFFICIAL_GENERAL: 1.02,
  TIER_BOOST_OFFICIAL_OTHER_SUB: 1.0,
  DEFAULT_RRF_K: 60,
  DEFAULT_TOP_K: 5,
  MAX_TOP_K: 20,
  DEFAULT_SCORE_THRESHOLD: 0.25,
  HIGH_CONFIDENCE_QA_SCORE: 0.85,
  SEARCH_LOG_RETENTION_DAYS: 30,
  DEFAULT_EMBEDDING_DIMENSIONS: 1024,
} as const;

/** 知识库场景标识常量（复用 993 FileService） */
export const KB_FILE_SCENES = {
  DOCUMENT: { bizDomain: 'kb', bizScene: 'document' },
  IMAGE: { bizDomain: 'kb', bizScene: 'image' },
  EXTRACTED_ASSET: { bizDomain: 'kb', bizScene: 'extracted_asset' },
} as const;

export const KbMetadataSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({});
export type KbMetadata = z.infer<typeof KbMetadataSchema>;

/** 商家书架、挂载目录与平台官方库共用的展示字段 */
export interface KnowledgeBaseDto {
  readonly id: KbId;
  readonly tenantId: string;
  readonly name: string;
  readonly description: string | null;
  readonly scope: KbScope;
  readonly storeId: StoreId | null;
  readonly icon?: string | null;
  readonly industry: TenantIndustry | null;
  readonly bizScope: KbBizScopeCategory;
  readonly status: KbStatus;
  readonly docCount: number;
  readonly chunkCount: number;
  readonly storageBytes: number;
  readonly embeddingModelKey: string;
  readonly embeddingDimensions: number;
  readonly boundAgentNames?: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const CreateKbBodySchema = z.object({
  name: z.string().trim().min(1, '知识库名称不能为空').max(100),
  description: z.string().trim().max(500).optional(),
  scope: z.enum(['TENANT_GLOBAL', 'STORE_SCOPED']).default('TENANT_GLOBAL'),
  storeId: StoreIdSchema.optional(),
  icon: optionalAssetIcon(),
  bizScope: KbBizScopeCategorySchema.optional(),
  metadata: KbMetadataSchema.optional(),
  embeddingModelKey: z.string().trim().max(128).optional(),
  embeddingDimensions: z.number().int().min(128).max(4096).optional(),
});
export type CreateKbBody = z.infer<typeof CreateKbBodySchema>;

/** 管理端创建平台官方行业库请求体 */
export const CreatePlatformKbBodySchema = z.object({
  name: z.string().trim().min(1, '知识库名称不能为空').max(100),
  description: z.string().trim().max(500).optional(),
  icon: optionalAssetIcon(),
  industry: TenantIndustrySchema.nullable().optional(),
  bizScope: KbBizScopeCategorySchema.optional(),
  metadata: KbMetadataSchema.optional(),
  embeddingModelKey: z.string().trim().max(128).optional(),
  embeddingDimensions: z.number().int().min(128).max(4096).optional(),
});
export type CreatePlatformKbBody = z.infer<typeof CreatePlatformKbBodySchema>;

/** 更新知识库请求体 */
export const UpdateKbBodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  icon: optionalAssetIcon(),
  industry: TenantIndustrySchema.nullable().optional(),
  bizScope: KbBizScopeCategorySchema.optional(),
  metadata: KbMetadataSchema.optional(),
  status: KbStatusSchema.optional(),
});
export type UpdateKbBody = z.infer<typeof UpdateKbBodySchema>;

/** 提交文档/图片/纯文本入库请求体 */
export const CreateKbDocumentBodySchema = z.object({
  title: z.string().trim().min(1, '文档标题不能为空').max(200),
  sourceType: z.enum(['FILE', 'IMAGE', 'PLAIN_TEXT']),
  sourceChannel: KbSourceChannelSchema.default('manual_upload'),
  storageFileId: FileIdSchema.optional(),
  plainText: z.string().min(1).max(500_000).optional(),
  duplicatePolicy: KbDuplicatePolicySchema.default('REJECT'),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
  forceOcr: z.boolean().optional(),
  imageParseMode: KbImageParseModeSchema.optional(),
  metadata: KbMetadataSchema.optional(),
  effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type CreateKbDocumentBody = z.infer<typeof CreateKbDocumentBodySchema>;

/** 批量提交文档/图片入库请求体（单次上限 10 份，后端收口） */
export const CreateKbDocumentsBatchBodySchema = z.object({
  items: z.array(CreateKbDocumentBodySchema).min(1, '请至少上传 1 份资料').max(10, '单次最多上传 10 份资料'),
});
export type CreateKbDocumentsBatchBody = z.infer<typeof CreateKbDocumentsBatchBodySchema>;

export interface BatchSubmitKbDocumentItemResultDto<TDoc = unknown> {
  readonly index: number;
  readonly title: string;
  readonly status: 'CREATED' | 'DUPLICATE' | 'FAILED';
  readonly document?: TDoc;
  readonly existingDocumentId?: KbDocumentId;
  readonly existingDocumentTitle?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface BatchSubmitKbDocumentsResultDto<TDoc = unknown> {
  readonly results: readonly BatchSubmitKbDocumentItemResultDto<TDoc>[];
  readonly createdCount: number;
  readonly duplicateCount: number;
  readonly failedCount: number;
}

/** 覆盖更新文档版本请求体 */
export const OverrideKbDocumentBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  storageFileId: FileIdSchema.optional(),
  plainText: z.string().min(1).max(500_000).optional(),
  forceOcr: z.boolean().optional(),
  imageParseMode: KbImageParseModeSchema.optional(),
  effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type OverrideKbDocumentBody = z.infer<typeof OverrideKbDocumentBodySchema>;

/** 更新文档元信息/有效期请求体（免重算向量） */
export const UpdateKbDocumentBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  metadata: KbMetadataSchema.optional(),
  effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type UpdateKbDocumentBody = z.infer<typeof UpdateKbDocumentBodySchema>;

/** 单条 Q&A 输入结构 */
export const KbQaItemInputSchema = z.object({
  question: z.string().trim().min(1, '标准问不能为空').max(500),
  similarQuestions: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  answer: z.string().trim().min(1, '标准答不能为空').max(10_000),
  attachmentFileIds: z.array(FileIdSchema).max(10).default([]),
  metadata: KbMetadataSchema.optional(),
  effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type KbQaItemInput = z.infer<typeof KbQaItemInputSchema>;

/** 批量创建 Q&A 请求体（上限 500 条） */
export const CreateKbQaBatchBodySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  sourceChannel: KbSourceChannelSchema.default('manual_upload'),
  items: z.array(KbQaItemInputSchema).min(1).max(KB_CONSTANTS.MAX_QA_BATCH_SIZE),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
export type CreateKbQaBatchBody = z.infer<typeof CreateKbQaBatchBodySchema>;

/** 切片/Q&A 原位微调请求体 */
export const UpdateKbChunkBodySchema = z.object({
  content: z.string().trim().min(1).max(20_000).optional(),
  qaQuestion: z.string().trim().min(1).max(500).optional(),
  qaSimilarQuestions: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
  qaAnswer: z.string().trim().min(1).max(10_000).optional(),
  isEnabled: z.boolean().optional(),
  metadata: KbMetadataSchema.optional(),
  effectiveFrom: z.string().datetime({ offset: true }).nullable().optional(),
  expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type UpdateKbChunkBody = z.infer<typeof UpdateKbChunkBodySchema>;

/** 混合检索与沙箱请求体 */
export const KbSearchBodySchema = z.object({
  query: z.string().trim().min(1, '检索问题不能为空').max(2000),
  storeId: StoreIdSchema.optional(),
  kbIds: z.array(KbIdSchema).max(50).optional(),
  bizScopes: z.array(KbBizScopeCategorySchema).max(20).optional(),
  recommendedPlatformKbIds: z.array(KbIdSchema).max(50).optional(),
  includePlatformShared: z.boolean().default(true),
  metadataFilter: KbMetadataSchema.optional(),
  topK: z.number().int().min(1).max(KB_CONSTANTS.MAX_TOP_K).default(KB_CONSTANTS.DEFAULT_TOP_K),
  maxContextChars: z.number().int().min(200).max(50_000).optional(),
  scoreThreshold: z.number().min(0).max(1).default(KB_CONSTANTS.DEFAULT_SCORE_THRESHOLD),
  enableRerank: z.boolean().default(true),
  callerSource: KbSearchCallerSourceSchema.default('api'),
});
export type KbSearchBody = z.infer<typeof KbSearchBodySchema>;

/** 商家端真实 AI 试问请求体（收敛参数，服务端强制 callerSource='sandbox'） */
export const KbSandboxAskBodySchema = z.object({
  query: z.string().trim().min(1, '请输入要测试的客户提问').max(2000),
  storeId: StoreIdSchema.optional(),
  kbIds: z.array(KbIdSchema).max(20).optional(),
  includePlatformShared: z.boolean().default(true),
  topK: z.number().int().min(1).max(10).default(5),
  scoreThreshold: z.number().min(0).max(1).default(KB_CONSTANTS.DEFAULT_SCORE_THRESHOLD),
  enableRerank: z.boolean().default(true),
});
export type KbSandboxAskBody = z.infer<typeof KbSandboxAskBodySchema>;

/** 触发 Re-index 请求体 */
export const TriggerKbReindexBodySchema = z.object({
  targetModelKey: z.string().trim().min(1).max(128),
  targetDimensions: z.number().int().min(128).max(4096),
  billingOwner: KbReindexBillingOwnerSchema.default('PLATFORM'),
});
export type TriggerKbReindexBody = z.infer<typeof TriggerKbReindexBodySchema>;

/** 管理端跨租户异常文档筛选查询 */
export const AdminListTenantKbDocsQuerySchema = z.object({
  tenantId: TenantIdSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
  status: KbDocumentStatusSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

/** 通用分页查询 */
/** 文档列表的内容归类：资料是文件和长文，问答批次只在标准问答里看 */
export const KbDocumentContentKindSchema = z.enum(['material', 'qa_batch']);
export type KbDocumentContentKind = z.infer<typeof KbDocumentContentKindSchema>;

/** 面向商家的聚合业务状态筛选（学习中 / 已生效 / 需处理） */
export const KbDocumentStatusGroupSchema = z.enum(['PROCESSING', 'READY', 'ATTENTION']);
export type KbDocumentStatusGroup = z.infer<typeof KbDocumentStatusGroupSchema>;

/** 切片启用状态筛选 */
export const KbChunkEnabledFilterSchema = z.enum(['all', 'enabled', 'disabled']);
export type KbChunkEnabledFilter = z.infer<typeof KbChunkEnabledFilterSchema>;

export const KbPaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: KbDocumentStatusSchema.optional(),
  statusGroup: KbDocumentStatusGroupSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
  contentKind: KbDocumentContentKindSchema.optional(),
  enabled: KbChunkEnabledFilterSchema.optional(),
});

/** BullMQ 异步任务载荷：文档入库 */
export interface KbIngestJobPayload {
  readonly tenantId: TenantId;
  readonly kbId: KbId;
  readonly documentId: KbDocumentId;
  readonly targetVersion: number;
  readonly sourceType: KbSourceType;
  readonly storageFileId?: FileId;
  readonly plainText?: string;
  readonly qaItems?: readonly KbQaItemInput[];
  readonly forceOcr?: boolean;
  readonly imageParseMode?: KbImageParseMode;
}

/** BullMQ 异步任务载荷：双版本向量 Re-index */
export interface KbReindexJobPayload {
  readonly tenantId: TenantId;
  readonly kbId: KbId;
  readonly reindexJobId: KbReindexJobId;
}

/** BullMQ 异步任务载荷：软删除异步清理 */
export interface KbCleanupDeletedJobPayload {
  readonly tenantId: TenantId;
  readonly kbId: KbId;
  readonly documentId?: KbDocumentId;
  readonly obsoleteIndexVersionBelow?: number;
}

/** 检索命中结果 DTO */
export interface KbSearchHitAttachmentDto {
  readonly assetId: KbChunkAssetId;
  readonly mediaType: KbAssetMediaType;
  readonly caption?: string;
  readonly pageNo?: number;
}

export interface KbSearchHitDebugDto {
  readonly vectorScore?: number;
  readonly ftsScore?: number;
  readonly rrfScore: number;
  readonly storeBoosted: boolean;
  readonly rerankScore?: number;
  readonly matchedChildSnippet: string;
}

export interface KbSearchHitDto {
  readonly parentChunkId: KbParentChunkId;
  readonly matchedChildChunkId: KbChildChunkId;
  readonly kbId: KbId;
  readonly scope: KbScope;
  readonly sourceTierLabel?: KbSourceTierLabel;
  readonly documentId: KbDocumentId;
  readonly documentTitle: string;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageNo?: number;
  readonly content: string;
  readonly score: number;
  readonly attachments: readonly KbSearchHitAttachmentDto[];
  readonly debug?: KbSearchHitDebugDto;
}

export interface KbSearchOutputDto {
  readonly hits: readonly KbSearchHitDto[];
  readonly highConfidenceQaMatch: boolean;
  readonly latencyMs: number;
}

/** 商家端真实 AI 试问引用条目（严禁暴露原始算法分数与耗时毫秒） */
export interface KbSandboxCitationDto {
  readonly index: number;
  readonly citationKey: string;
  readonly kbId: KbId;
  readonly kbName: string;
  readonly scope: KbScope;
  readonly documentId: KbDocumentId;
  readonly documentTitle: string;
  readonly parentChunkId: KbParentChunkId;
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageNo?: number;
  readonly content: string;
  readonly matchLevel: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly matchReasons: readonly string[];
  readonly attachments: readonly KbSearchHitAttachmentDto[];
}

/** 商家端真实 AI 试问响应 DTO */
export interface KbSandboxAskOutputDto {
  readonly status: 'ANSWERED' | 'ZERO_HIT';
  readonly answer: string | null;
  readonly citations: readonly KbSandboxCitationDto[];
}
