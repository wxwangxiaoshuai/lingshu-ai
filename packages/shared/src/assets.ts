import { z } from 'zod';
import { AssetIdSchema, FileIdSchema, StoreIdSchema,TenantIdSchema } from './ids.js';

export const AssetMediaTypeSchema = z.enum(['IMAGE', 'VIDEO', 'AUDIO']);
export const AssetSourceSchema = z.enum([
  'WEB_UPLOAD',
  'CHAT_UPLOAD',
  'OPEN_MEDIA',
  'WORKFLOW_OUTPUT',
  'DESKTOP_SYNC',
]);
export const AssetScopeSchema = z.enum(['BRAND_SHARED', 'STORE_ONLY']);
export const AssetShotRoleSchema = z.enum(['HOOK', 'PAIN_POINT', 'DEMO', 'PROOF', 'CTA', 'GENERAL']);
export const AssetUnderstandStatusSchema = z.enum(['STORED_ONLY', 'QUEUED', 'PROCESSING', 'READY', 'FAILED']);
export const AssetComplianceStatusSchema = z.enum(['UNCHECKED', 'PASS', 'WARNING', 'BLOCKED']);
export const AssetStatusSchema = z.enum(['ACTIVE', 'ARCHIVED_REF', 'TRASHED', 'PURGED']);
export const BrandAnchorSlotSchema = z.enum([
  'BRAND_LOGO', 'STORE_ENV', 'HERO_PRODUCT', 'FOUNDER_IP', 'CUSTOMER_CASE',
  'CREDENTIAL_PROOF', 'VISUAL_STYLE_REF',
]);
export type BrandAnchorSlot = z.infer<typeof BrandAnchorSlotSchema>;
export type AssetMediaType = z.infer<typeof AssetMediaTypeSchema>;
export type AssetSource = z.infer<typeof AssetSourceSchema>;
export type AssetScope = z.infer<typeof AssetScopeSchema>;
export type AssetShotRole = z.infer<typeof AssetShotRoleSchema>;
export type AssetUnderstandStatus = z.infer<typeof AssetUnderstandStatusSchema>;
export type AssetComplianceStatus = z.infer<typeof AssetComplianceStatusSchema>;
export type AssetStatus = z.infer<typeof AssetStatusSchema>;

export const BRAND_ANCHOR_LABELS: Record<BrandAnchorSlot, string> = {
  BRAND_LOGO: '品牌 Logo', STORE_ENV: '门店门头与环境', HERO_PRODUCT: '主推产品与服务',
  FOUNDER_IP: '创始人 IP 形象', CUSTOMER_CASE: '客户案例与效果对比',
  CREDENTIAL_PROOF: '资质与口碑背书', VISUAL_STYLE_REF: '品牌视觉参考',
};

export const AssetTargetSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('BRAND_SHARED'), storeId: z.null() }).strict(),
  z.object({ scope: z.literal('STORE_ONLY'), storeId: StoreIdSchema }).strict(),
]);
const key = z.string().trim().min(1).max(128);
const revision = z.number().int().nonnegative().safe();
const versioned = z.object({ assetId: AssetIdSchema, revision }).strict();
export const AssetBatchSchema = z.object({
  idempotencyKey: key, items: z.array(versioned).min(1).max(20),
}).strict().refine(({ items }) => new Set(items.map(i => i.assetId)).size === items.length);
export type AssetBatch=z.infer<typeof AssetBatchSchema>;
export const AssetBatchEditSchema = z.object({
  idempotencyKey: key,
  items: z.array(versioned).min(1).max(20),
  addTags: z.array(key).max(10).optional(),
  shotRole: AssetShotRoleSchema.optional(),
  target: AssetTargetSchema.optional(),
}).strict()
  .refine(({ items }) => new Set(items.map((i) => i.assetId)).size === items.length)
  .refine((v) => Boolean(v.addTags?.length || v.shotRole || v.target), {
    message: '至少选择一项需要修改的属性',
  });
export type AssetBatchEdit = z.infer<typeof AssetBatchEditSchema>;
export const AssetEmptyTrashSchema = z.object({
  idempotencyKey: key,
  storeId: StoreIdSchema.optional(),
}).strict();
export type AssetEmptyTrash = z.infer<typeof AssetEmptyTrashSchema>;
export const AssetAnchorsSchema = z.object({
  idempotencyKey: key, target: AssetTargetSchema, revision,
  items: z.array(versioned).max(5),
}).strict().refine(({ items }) => new Set(items.map(i => i.assetId)).size === items.length);
export const AssetPresignSchema = z.object({
  idempotencyKey: key, target: AssetTargetSchema.optional(), fileName: z.string().trim().min(1).max(255),
  mimeType: key, sizeBytes: z.number().int().positive().safe(), understand: z.boolean(),
  anchorSlot: BrandAnchorSlotSchema.optional(),
}).strict();
export const AssetConfirmSchema = z.object({ idempotencyKey: key, fileId: FileIdSchema }).strict();
export const AssetPatchSchema = z.object({
  idempotencyKey: key, revision, target: AssetTargetSchema.optional(),
  title: z.string().trim().min(1).max(255).optional(), description: z.string().optional(),
  tags: z.array(key).optional(), shotRole: AssetShotRoleSchema.optional(),
}).strict();
export const AssetListSchema = z.object({
  q: z.string().trim().optional(), mediaType: AssetMediaTypeSchema.optional(),
  shotRole: AssetShotRoleSchema.optional(), aspectRatio: key.optional(),
  compliance: AssetComplianceStatusSchema.optional(), analysis: AssetUnderstandStatusSchema.optional(),
  source: AssetSourceSchema.optional(),
  anchorSlot: BrandAnchorSlotSchema.optional(), storeId: StoreIdSchema.optional(), scope:AssetScopeSchema.optional(),
  status: AssetStatusSchema.exclude(['PURGED']).default('ACTIVE'),
  sort: z.enum(['latest', 'usage', 'leads']).default('latest'),
  cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();
export type AssetListQuery = z.infer<typeof AssetListSchema>;

export const ASSET_MEDIA_FORMATS = {
  'image/jpeg': 'IMAGE', 'image/png': 'IMAGE', 'image/webp': 'IMAGE',
  'image/heic': 'IMAGE', 'image/heif': 'IMAGE', 'video/mp4': 'VIDEO',
  'video/quicktime': 'VIDEO', 'audio/mpeg': 'AUDIO', 'audio/wav': 'AUDIO',
  'audio/x-wav': 'AUDIO', 'audio/mp4': 'AUDIO', 'audio/x-m4a': 'AUDIO',
} as const satisfies Record<string, AssetMediaType>;

export function assetMediaLimits(type: AssetMediaType, trial: boolean) {
  const mib = 1024 ** 2;
  if (type === 'IMAGE') return { bytes: 20 * mib, durationMs: null };
  if (type === 'AUDIO') return { bytes: 50 * mib, durationMs: 900000 };
  return { bytes: (trial ? 100 : 200) * mib, durationMs: trial ? 180000 : 300000 };
}

export const AssetComplianceAnnotationSchema = z.object({
  field: z.string(),
  matchedText: z.string(),
  severity: z.enum(['BLOCK', 'WARN']),
  category: z.string(),
  legalBasis: z.string(),
  suggestedReplacement: z.string().nullable(),
});
export type AssetComplianceAnnotation = z.infer<typeof AssetComplianceAnnotationSchema>;

export const AssetViewSchema = z.object({
  recovering:z.boolean().optional(),isUploader:z.boolean().optional(), id: AssetIdSchema, revision, title: z.string(), description: z.string(),
  tags: z.array(z.string()), semanticTags: z.array(z.string()),
  mediaType: AssetMediaTypeSchema, mimeType: z.string(), source: AssetSourceSchema,
  status: AssetStatusSchema, analysis: AssetUnderstandStatusSchema, light: AssetComplianceStatusSchema,
  complianceHits: z.array(AssetComplianceAnnotationSchema).optional(),
  scope: AssetScopeSchema, storeId: StoreIdSchema.nullable(), shotRole: AssetShotRoleSchema,
  aspectRatio: z.string().nullable(), durationMs: z.number().nullable(), sizeBytes: z.number(),
  aiSummary:z.string().nullable().optional(),ocrText:z.string().nullable().optional(),transcript: z.string().nullable(), usageCount: z.number(), leads: z.number(),
  trashUntil: z.string().nullable(), createdAt: z.string(),
});
export type AssetView = z.infer<typeof AssetViewSchema>;
export const AssetCapacitySchema = z.object({
  usedBytes: z.number().int().safe().nonnegative(), quotaBytes: z.number().int().safe().nonnegative(),
});
export type AssetCapacity = z.infer<typeof AssetCapacitySchema>;
export const AssetQuotaSchema = AssetCapacitySchema.extend({
  counts:z.object({ACTIVE:z.number(),ARCHIVED_REF:z.number(),TRASHED:z.number().optional()}).optional(),
  archivedBytes: z.number().int().safe().nonnegative(), trashedBytes: z.number().int().safe().nonnegative(),
});
export type AssetQuota = z.infer<typeof AssetQuotaSchema>;
export type AssetPresign = z.infer<typeof AssetPresignSchema>;
export type AssetConfirm = z.infer<typeof AssetConfirmSchema>;
export type AssetTarget = z.infer<typeof AssetTargetSchema>;
export interface AssetUploadTicket {
  fileId: z.infer<typeof FileIdSchema>;
  uploadUrl: string;
  headers: Record<string,string>;
  expiresAt: string;
}

export const AssetCommandSchema = z.object({idempotencyKey:key,revision,archiveConfirmed:z.boolean().optional()}).strict();
export type AssetCommand = z.infer<typeof AssetCommandSchema>;
export type AssetPatch = z.infer<typeof AssetPatchSchema>;
export type AssetAnchors = z.infer<typeof AssetAnchorsSchema>;
export const AssetActionSchema = z.enum(['trash','restore','purge']);
export type AssetAction = z.infer<typeof AssetActionSchema>;
export const AssetAnchorViewSchema = z.object({
  fallback:AssetViewSchema.optional(),slot:BrandAnchorSlotSchema, revision, items:z.array(AssetViewSchema).max(5),
});
export type AssetAnchorView = z.infer<typeof AssetAnchorViewSchema>;

export const AssetPickerCardSchema=z.object({
  items:z.array(z.object({assetId:AssetIdSchema,title:z.string().min(1),mediaType:AssetMediaTypeSchema,
    light:z.enum(['PASS','WARNING']).optional(),
    aspectRatio:z.string().nullable().optional(),durationMs:z.number().nonnegative().nullable().optional(),
    leads:z.number().nonnegative().optional()})).min(1).max(4),
}).strict();
export type AssetPickerCardProps=z.infer<typeof AssetPickerCardSchema>;
export const AssetUseSchema=z.object({
  idempotencyKey:key,assetId:AssetIdSchema,platform:key,accountId:key,publishedAt:z.string().datetime(),
  parentIds:z.array(AssetIdSchema).max(20).default([]),
}).strict();
export const AssetReferenceSchema=z.object({
  idempotencyKey:key,assetId:AssetIdSchema,refType:key,refId:key,displayName:key,
  active:z.boolean(),sequence:z.number().int().nonnegative().safe(),
}).strict();
export const AssetMetricsSchema=z.object({
  idempotencyKey:key,assetIds:z.array(AssetIdSchema).min(1).max(20),mode:z.enum(['FULL','EQUAL']),
  leads:z.number().int().nonnegative().safe(),impressions:z.number().int().nonnegative().safe(),
}).strict();
export type AssetUse=z.infer<typeof AssetUseSchema>;
export type AssetReference=z.infer<typeof AssetReferenceSchema>;
export type AssetMetrics=z.infer<typeof AssetMetricsSchema>;

export const AssetImportSchema=z.object({
  fileId:FileIdSchema,idempotencyKey:key,storeId:StoreIdSchema.optional(),
  source:z.enum(['CHAT_UPLOAD','OPEN_MEDIA']),
}).strict();
export type AssetImport=z.infer<typeof AssetImportSchema>;

/** 工作流产物必须由来源域服务在事务内鉴权，禁止商家 HTTP 直接申报。 */
export const WorkflowAssetSchema=AssetImportSchema.extend({
  source:z.literal('WORKFLOW_OUTPUT'),outputId:key,parentIds:z.array(AssetIdSchema).max(20),
}).strict();
export type WorkflowAsset=z.infer<typeof WorkflowAssetSchema>;

export const AssetQuoteRequestSchema=z.union([
  z.object({mediaTypes:z.array(AssetMediaTypeSchema).min(1).max(20)}).strict(),
  z.object({items:z.array(versioned).min(1).max(20)}).strict()
    .refine(({items})=>new Set(items.map(i=>i.assetId)).size===items.length),
]);
export type AssetQuoteRequest=z.infer<typeof AssetQuoteRequestSchema>;
export const AssetQuoteSchema=z.object({
  points:z.number().int().nonnegative().safe(),
  available:z.number().int().safe(),
  affordable:z.boolean(),
}).strict();
export type AssetQuote=z.infer<typeof AssetQuoteSchema>;

export const AssetVisionSchema=z.object({
  description:z.string().trim().min(1).max(800),
  watermark:z.boolean(),
  risky:z.boolean(),
}).strict();
export const AssetSummarySchema=z.object({
  summary:z.string().trim().min(1).max(800),
  tags:z.array(z.string().trim().min(1).max(30)).min(1).max(12),
  shotRole:AssetShotRoleSchema,
}).strict();

export type AssetModelRequest={
  modelKey:string;
  claimId:string;
  holdId:string;
  signal:AbortSignal;
} & (
  | {step:'VISION'|'OCR';jpeg:Uint8Array}
  | {step:'ASR';wav:Uint8Array;seconds:number}
  | {step:'SUMMARY'|'EMBEDDING';text:string}
);
export type AssetModelOutput=
  | {step:'VISION';value:z.infer<typeof AssetVisionSchema>}
  | {step:'SUMMARY';value:z.infer<typeof AssetSummarySchema>}
  | {step:'OCR'|'ASR';value:string}
  | {step:'EMBEDDING';value:number[]};

export const AssetUnderstandRequestSchema=z.object({
  idempotencyKey:key,maxPoints:z.number().int().nonnegative().safe(),items:z.array(versioned).min(1).max(20),
}).strict().refine(({items})=>new Set(items.map(i=>i.assetId)).size===items.length);
export type AssetUnderstandRequest=z.infer<typeof AssetUnderstandRequestSchema>;

export const AssetUnderstandCardSchema=AssetViewSchema.pick({
  id:true,revision:true,title:true,analysis:true,light:true,
}).strict();
export type AssetUnderstandCardProps=z.infer<typeof AssetUnderstandCardSchema>;

const amount=z.number().int().nonnegative().safe();
export const AssetFeeSchema=z.object({invocationId:z.string().min(1),modelKey:z.string(),capabilityFamily:z.string(),points:amount,costCnyMicros:amount});
export const AssetOutputSchema=z.discriminatedUnion('step',[
  z.object({step:z.literal('VISION'),value:AssetVisionSchema}),
  z.object({step:z.literal('SUMMARY'),value:AssetSummarySchema}),
  z.object({step:z.literal('OCR'),value:z.string()}),
  z.object({step:z.literal('ASR'),value:z.string()}),
  z.object({step:z.literal('EMBEDDING'),value:z.array(z.number().finite()).length(1024).refine(v=>v.some(x=>x!==0),'向量不能全为零')}),
]);
export const AssetReceiptSchema=z.object({fee:AssetFeeSchema,output:AssetOutputSchema});

export const AssetRecoverySchema=z.object({
  tenantId:TenantIdSchema,caseId:z.string().uuid(),attemptId:z.string().uuid(),claimId:z.string().uuid(),
  round:z.number().int().positive(),revision:z.number().int().positive(),invocationId:z.string().min(1).max(100),
  output:AssetOutputSchema,
}).strict();
export type AssetRecovery=z.infer<typeof AssetRecoverySchema>;
