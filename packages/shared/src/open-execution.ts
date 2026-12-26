import { z } from 'zod';
import { FileIdSchema } from './ids.js';
import type { PlanCode } from './enums.js';

/**
 * 945 开放式执行插件生态（Phase 4A：联网搜索与 AIGC 异步媒资）SSOT 共享契约
 * 供 packages/agent-runtime、packages/ui、apps/api、apps/agent-worker、apps/job-worker 与 apps/web-merchant 共用。
 */

/** 开放式执行能力包套餐最低门槛（SSOT，供 apps/api 能力自省与 apps/agent-worker 剪枝共用） */
export const OPEN_WEB_MIN_PLAN: PlanCode = 'TRIAL';
export const OPEN_MEDIA_MIN_PLAN: PlanCode = 'LITE';

/** 商家端工作台联网搜索三态开关 */
export const WEB_SEARCH_MODES = ['AUTO', 'ON', 'OFF'] as const;
export const WebSearchModeSchema = z.enum(WEB_SEARCH_MODES);
export type WebSearchMode = z.infer<typeof WebSearchModeSchema>;

/** 开放式异步媒资生成种类 */
export const OPEN_MEDIA_KINDS = ['image', 'video', 'speech'] as const;
export const OpenMediaKindSchema = z.enum(OPEN_MEDIA_KINDS);
export type OpenMediaKind = z.infer<typeof OpenMediaKindSchema>;

/** 媒资生成单卡五态生命周期 */
export const MEDIA_GENERATION_CARD_STATUSES = [
  'AWAITING_CONFIRM',
  'GENERATING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export const MediaGenerationCardStatusSchema = z.enum(MEDIA_GENERATION_CARD_STATUSES);
export type MediaGenerationCardStatus = z.infer<typeof MediaGenerationCardStatusSchema>;

/** 严格限制外部链接仅允许 http/https，防 javascript:/data: XSS（BR-08） */
export function isSafeExternalHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** 联网搜索单条来源元数据 */
export const WebSourceItemSchema = z
  .object({
    /** FR-20：本轮稳定来源键（如 web_1），与正文 [web:1] 句内引用对齐 */
    sourceKey: z.string().min(1).max(32).optional(),
    title: z.string().min(1).max(200),
    url: z.string().min(1).max(2048).refine(isSafeExternalHttpUrl, '仅允许 http/https 外链'),
    siteName: z.string().min(1).max(80),
    snippet: z.string().max(400),
    publishedAt: z.string().max(32).optional(),
  })
  .strict();
export type WebSourceItem = z.infer<typeof WebSourceItemSchema>;

/** web_sources 业务卡 Props Schema（向后兼容历史快照，支持零命中与故障态） */
export const WebSourcesCardPropsSchema = z
  .object({
    querySummary: z.string().max(120).optional(),
    items: z.array(WebSourceItemSchema).max(20),
    defaultExpanded: z.boolean().default(false),
    status: z.enum(['CITED', 'ZERO_HIT', 'SEARCH_ERROR']).optional(),
    statusMessage: z.string().max(200).optional(),
  })
  .strict();
export type WebSourcesCardProps = z.infer<typeof WebSourcesCardPropsSchema>;

/** 媒资成品输出资产（仅持私有 COS fileId，严禁暴露第三方临时外链） */
export const MediaOutputAssetSchema = z
  .object({
    fileId: FileIdSchema,
    mimeType: z.string().min(1).max(120),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    durationSeconds: z.number().positive().optional(),
  })
  .strict();
export type MediaOutputAsset = z.infer<typeof MediaOutputAssetSchema>;

/** media_generation 单卡全生命周期 Props Schema */
export const MediaGenerationCardPropsSchema = z
  .object({
    mediaKind: OpenMediaKindSchema,
    status: MediaGenerationCardStatusSchema,
    /** L2 确认阶段锚点（视频默认 L2）；L1 生图/语音可省略 */
    approvalId: z.string().min(1).optional(),
    /** 异步执行锚点（L1 派发即有；L2 审批通过派发后经 card/state_updated 回填） */
    executionId: z.string().min(1).optional(),
    promptSummary: z.string().min(1).max(500),
    aspectRatio: z.enum(['1:1', '3:4', '4:3', '9:16', '16:9']).optional(),
    durationSeconds: z.number().int().positive().max(60).optional(),
    resolution: z.enum(['480p', '720p', '1080p']).optional(),
    estimatedPoints: z.number().int().nonnegative().optional(),
    etaText: z.string().max(40).optional(),
    compliancePassed: z.boolean().default(true),
    /** 成品/终态字段 */
    outputAssets: z.array(MediaOutputAssetSchema).max(4).optional(),
    chargedPoints: z.number().int().nonnegative().optional(),
    errorReason: z.string().max(240).optional(),
    resolvedAt: z.string().optional(),
    /** L2 审批权限门禁（由服务端快照水合填充） */
    canDecide: z.boolean().optional(),
    cannotDecideReason: z.string().max(120).optional(),
  })
  .strict();
export type MediaGenerationCardProps = z.infer<typeof MediaGenerationCardPropsSchema>;

/** card/state_updated 事实轨承载的媒资单卡增量补丁 */
export const MediaGenerationCardPatchSchema = z
  .object({
    status: MediaGenerationCardStatusSchema,
    executionId: z.string().min(1).optional(),
    outputAssets: z.array(MediaOutputAssetSchema).max(4).optional(),
    chargedPoints: z.number().int().nonnegative().optional(),
    errorReason: z.string().max(240).optional(),
    resolvedAt: z.string().optional(),
  })
  .strict();
export type MediaGenerationCardPatch = z.infer<typeof MediaGenerationCardPatchSchema>;

/** 商家端能力自省：联网搜索脱敏能力块 */
export interface WebSearchCapabilityDto {
  readonly enabled: boolean;
  readonly defaultMode: WebSearchMode;
  readonly unavailableReason?: string;
}

/** 商家端能力自省：单类媒资生成脱敏能力块 */
export interface MediaGenerationKindCapabilityDto {
  readonly enabled: boolean;
  readonly unavailableReason?: string;
}

/** 商家端能力自省：AIGC 媒资生成脱敏能力块 */
export interface MediaGenerationCapabilitiesDto {
  readonly image: MediaGenerationKindCapabilityDto;
  readonly video: MediaGenerationKindCapabilityDto;
  readonly speech: MediaGenerationKindCapabilityDto;
}
