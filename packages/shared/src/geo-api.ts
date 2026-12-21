import { z } from 'zod';
import {
  GeoAnchorPageIdSchema,
  GeoKeywordIdSchema,GeoSyndicateContentIdSchema,
  StoreIdSchema,
} from './ids.js';
import {
  GeoKeywordCategorySchema,
  GeoPoiPlatformSchema,
  GeoProbeModeSchema,
  GeoSyndicateChannelSchema,
  GeoSyndicatePublishModeSchema,
  GeoTemplateCodeSchema,
} from './geo.js';

/**
 * GEO 三明治获客系统 API 入参校验 Schema（商家端 / 公开端 / 管理端 SSOT）
 */

export const GeoColdStartDiagnoseBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  storeName: z.string().trim().min(1).max(120).optional(),
  mainBusiness: z.string().trim().min(1).max(240).optional(),
  city: z.string().trim().min(1).max(64).optional(),
  address: z.string().trim().max(240).optional(),
  contactPhone: z.string().trim().max(32).optional(),
  businessHours: z.string().trim().max(120).optional(),
  industryCode: z.string().trim().max(64).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type GeoColdStartDiagnoseBody = z.infer<typeof GeoColdStartDiagnoseBodySchema>;

export const CreateGeoKeywordBodySchema = z.object({
  storeId: StoreIdSchema.nullable().optional(),
  keyword: z.string().trim().min(2, '意图词至少 2 个字').max(120, '意图词最多 120 字'),
  category: GeoKeywordCategorySchema.default('GENERAL'),
  competitorNames: z.array(z.string().trim().min(1).max(60)).max(10).default([]),
  priorityOrder: z.number().int().min(0).max(100_000).optional(),
});
export type CreateGeoKeywordBody = z.infer<typeof CreateGeoKeywordBodySchema>;

export const UpdateGeoKeywordBodySchema = z.object({
  keyword: z.string().trim().min(2).max(120).optional(),
  category: GeoKeywordCategorySchema.optional(),
  competitorNames: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  priorityOrder: z.number().int().min(0).max(100_000).optional(),
});
export type UpdateGeoKeywordBody = z.infer<typeof UpdateGeoKeywordBodySchema>;

export const EliminateGeoKeywordBodySchema = z.object({
  replacementKeyword: z.string().trim().min(2).max(120).optional(),
  replacementCategory: GeoKeywordCategorySchema.optional(),
});
export type EliminateGeoKeywordBody = z.infer<typeof EliminateGeoKeywordBodySchema>;

export const RunGeoProbeBodySchema = z.object({
  probeMode: GeoProbeModeSchema,
  keywordIds: z.array(GeoKeywordIdSchema).min(1).max(300),
  idempotencyKey: z.string().trim().min(4).max(128),
});
export type RunGeoProbeBody = z.infer<typeof RunGeoProbeBodySchema>;

export const UpsertGeoAnchorPageBodySchema = z.object({
  storeId: StoreIdSchema.nullable().optional(),
  tenantSlug: z.string().trim().min(2).max(64),
  storeSlug: z.string().trim().min(1).max(64).nullable().optional(),
  city: z.string().trim().max(64).nullable().optional(),
  industryCode: z.string().trim().max(64).nullable().optional(),
  templateCode: GeoTemplateCodeSchema.default('GENERAL'),
  expectedSnapshotVersion: z.number().int().nonnegative().optional(),
  draftSnapshot: z.record(z.string(), z.unknown()),
  conversionConfig: z.record(z.string(), z.unknown()).optional(),
});
export type UpsertGeoAnchorPageBody = z.infer<typeof UpsertGeoAnchorPageBodySchema>;

export const UpdateGeoAnchorSettingsBodySchema = z.object({
  autoRefreshOnCompliancePass: z.boolean(),
});
export type UpdateGeoAnchorSettingsBody = z.infer<typeof UpdateGeoAnchorSettingsBodySchema>;

export const GenerateGeoSyndicateBodySchema = z.object({
  keywordId: GeoKeywordIdSchema,
  channel: GeoSyndicateChannelSchema,
  publishMode: GeoSyndicatePublishModeSchema.optional(),
  softAttributionCode: z.string().trim().max(120).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type GenerateGeoSyndicateBody = z.infer<typeof GenerateGeoSyndicateBodySchema>;

export const PublishGeoSyndicateBodySchema = z.object({
  publishMode: GeoSyndicatePublishModeSchema.optional(),
  editedTitle: z.string().trim().min(1).max(200).optional(),
  editedBodyMarkdown: z.string().trim().min(1).max(40_000).optional(),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
});
export type PublishGeoSyndicateBody = z.infer<typeof PublishGeoSyndicateBodySchema>;

export const SubmitGeoBacklinkBodySchema = z.object({
  publishedUrl: z.string().trim().url('请输入有效的 http/https 链接').max(500).regex(/^https?:\/\//i),
});
export type SubmitGeoBacklinkBody = z.infer<typeof SubmitGeoBacklinkBodySchema>;

export const RunGeoPoiAuditBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  platforms: z.array(GeoPoiPlatformSchema).min(1).max(4).optional(),
});
export type RunGeoPoiAuditBody = z.infer<typeof RunGeoPoiAuditBodySchema>;

export const RetainGeoDowngradeStoreBodySchema = z.object({
  storeId: StoreIdSchema,
});
export type RetainGeoDowngradeStoreBody = z.infer<typeof RetainGeoDowngradeStoreBodySchema>;

export const PublicGeoLeadSubmitBodySchema = z.object({
  anchorPageId: GeoAnchorPageIdSchema,
  customerName: z.string().trim().min(1, '请填写称呼').max(80),
  phone: z.string().trim().min(6, '请填写有效联系电话').max(32),
  note: z.string().trim().max(400).optional(),
  referrerEngine: z.string().trim().max(64).optional(),
  intentTag: z.string().trim().max(120).optional(),
  deviceFingerprint: z.string().trim().min(4).max(128),
});
export type PublicGeoLeadSubmitBody = z.infer<typeof PublicGeoLeadSubmitBodySchema>;

export const GeoReportQuerySchema = z.object({
  storeId: StoreIdSchema.optional(),
  days: z.enum(['7', '30', '90']).default('30'),
  model: z.enum(['FIRST_TOUCH', 'LAST_TOUCH']).default('FIRST_TOUCH'),
});
export const GeoPublishVersionSchema = z.object({ expectedSnapshotVersion: z.number().int().nonnegative() });
export const GeoAnchorApprovalSchema=GeoPublishVersionSchema.extend({anchorPageId:GeoAnchorPageIdSchema}).strict();
export const GeoContentApprovalSchema=z.object({contentId:GeoSyndicateContentIdSchema,expectedUpdatedAt:z.string().datetime(),publishMode:GeoSyndicatePublishModeSchema.optional(),title:z.string().trim().min(1).max(200).optional(),summary:z.string().trim().min(1).max(40000).optional()}).strict();
export const PublicGeoEventSubmitBodySchema = z.object({
  anchorPageId: GeoAnchorPageIdSchema,
  eventType: z.enum(['WECOM_QR_OPEN', 'PHONE_CALL_CLICK']),
  referrerEngine: z.string().trim().max(64).optional(),
  intentTag: z.string().trim().max(120).optional(),
});
export type PublicGeoEventSubmitBody = z.infer<typeof PublicGeoEventSubmitBodySchema>;

export const AdminForceOfflineAnchorBodySchema = z.object({
  offline: z.boolean().default(true),
  reason: z.string().trim().min(2, '请填写下线或恢复原因').max(300),
});
export type AdminForceOfflineAnchorBody = z.infer<typeof AdminForceOfflineAnchorBodySchema>;

export interface GeoOverviewDto {
  profileReady:boolean;
  keywordRoiRows: {groupKey:string;totalCount:number;qualifiedCount:number;wonCount:number;totalDealAmountCents:number}[];
  recentProbes:{id:string;keywordId:string;engine:string;status:string;brandRank:number|null;brandMentioned:boolean|null;createdAt:string}[];
  readonly planCode: string;
  readonly subscriptionStatus: string;
  readonly mentionRatePct: number;
  readonly activeKeywordCount: number;
  readonly maxIntentKeywords: number;
  readonly monthlyProbeUsed: number;
  readonly monthlyProbeLimit: number;
  readonly indexedAnchorCount: number;
  readonly maxIndexedStores: number;
  readonly crawlerHits30d: number;
  readonly geoLeadsCount: number;
  readonly geoWonDealAmountCents: number | null;
  readonly allowFullRoiFunnel: boolean;
  readonly downgradeGraceDeadlineAt: string | null;
}

export interface GeoKeywordItemDto {
  storeId:string|null; competitorNames:string[];
  readonly id: string;
  readonly keyword: string;
  readonly category: string;
  readonly status: string;
  readonly priorityOrder: number;
}

export interface GeoAnchorPageItemDto {
  adminOfflineReason:string|null;
  pendingDiffJson:{diff?:Record<string,{before:unknown;after:unknown}>;complianceReasons?:string[]}|null;
  publicUrl:string|null; phoneClicks:number|null; qrOpens:number|null;
  conversionConfigJson:Record<string,unknown>; adminForceOffline:boolean;
  readonly id: string;
  readonly storeId: string | null;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly city: string | null;
  readonly templateCode: string;
  readonly indexState: string;
  readonly complianceState: string;
  readonly factsComplete: boolean;
  readonly snapshotVersion: number;
  readonly crawlerHits30d: number;
  readonly autoRefreshOnCompliancePass: boolean;
  readonly draftSnapshotJson?: Record<string, unknown> | null;
  readonly publishedSnapshotJson?: Record<string, unknown> | null;
}

export interface GeoSyndicateItemDto {
  keywordId:string;bodyMarkdown:string;desktopExecutionId:string|null;softAttributionCode:string|null;
  readonly id: string;
  readonly channel: string;
  readonly publishMode: string;
  readonly title: string;
  readonly summary: string;
  readonly complianceState: string;
  readonly publishStatus: string;
  readonly publishedUrl: string | null;
}

export interface GeoProbeEvidenceDto {
  readonly id: string;
  readonly engine: string;
  readonly status: string;
  readonly brandMentioned: boolean | null;
  readonly brandRank: number | null;
  readonly answerSummary: string | null;
  competitorsMentioned:string[];citedUrlsJson:{title?:string;url:string;domain:string}[];
  readonly citedDomains: string[];
  readonly screenshotCosKey: string | null;
  readonly updatedAt: string;
}

export interface GeoPoiAuditItemDto {
  readonly id: string;
  readonly storeId: string;
  readonly platform: string;
  readonly auditStatus: string;
  readonly fixCopyPack: string | null;
  readonly updatedAt: string;
}
