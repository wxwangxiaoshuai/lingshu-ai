import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  AutoTierRulesSchema,
  CanaryConfigSchema,
  CapabilitySourceSchema,
  GUARDRAIL_IMAGE_MAX_BYTES,
  MODALITY_KEYS,
  MODEL_ASYNC_CAPABILITY_FAMILY_LABELS,
  MODEL_ASYNC_JOB_STATUS_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_SEGMENT_PATTERN,
  MODEL_TYPE_MANIFEST,
  ModalityPolicyJsonSchema,
  ModelAssetIdSchema,
  ModelAsyncCapabilityFamilySchema,
  ModelAsyncJobIdSchema,
  ModelAsyncJobStatusSchema,
  ModelBillingModeSchema,
  ModelCapabilitySchema,
  ModelEntityStatusSchema,
  ModelInvocationLogIdSchema,
  ModelInvocationStatusSchema,
  ModelLockedFieldSchema,
  ModelProviderIdSchema,
  ModelProviderPresetSchema,
  ModelResourcePoolSchema,
  ModelTargetSchema,
  ModelTypeSchema,
  ModelWireProtocolSchema,
  PLATFORM_TENANT_ID,
  ResolveUnknownDispatchCommandSchema,
  PagedResult,
  PlanConcurrencyMapSchema,
  RoutingModeSchema,
  StickyTtlSecondsSchema,
  ThinkingModeSchema,
  ThinkingPolicySchema,
  TierDecisionSourceSchema,
  type ModelType,
  type TenantContext,
} from '@lingshu/shared';
import {
  MODEL_PRESET_SPECS,
  PROBE_MAX_MODELS_PER_REQUEST,
  UNIFIED_VENDOR_CATALOG,
  cosineSimilarity,
  type ChatContentPart,
  type ChatMessage,
  type ModelRuntimeClient,
  type ModerationItem,
} from '@lingshu/model-runtime';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { ModelGatewayService, ProviderDomainOverrideInput } from './model-gateway.service.js';

const DomainOverrideEntrySchema = z.object({
  protocol: ModelWireProtocolSchema.optional(),
  baseUrl: z.string().trim().url('请输入合法的 HTTP/HTTPS 地址').optional(),
  apiKey: z.string().trim().optional(),
  clearCredential: z.boolean().optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
});

const CapabilityOverridesBodySchema = z
  .record(ModelTypeSchema, DomainOverrideEntrySchema)
  .optional()
  .transform((v) => v as Partial<Record<ModelType, ProviderDomainOverrideInput>> | undefined);

const CreateProviderBodySchema = z
  .object({
    providerCode: z.string().trim().regex(MODEL_SEGMENT_PATTERN, '渠道编码仅限小写字母、数字、下划线或连字符'),
    displayName: z.string().trim().min(1).max(64),
    preset: ModelProviderPresetSchema.default('custom'),
    customProtocol: ModelWireProtocolSchema.optional(),
    customBaseUrl: z.string().trim().url('请输入合法的 HTTP/HTTPS 地址').optional(),
    apiKey: z.string().trim().optional(),
    capabilityOverrides: CapabilityOverridesBodySchema,
    verifiedProbeLatencyMs: z.coerce.number().int().min(0).max(120_000).optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    defaultTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.preset === 'custom') {
      if (!val.customProtocol) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customProtocol'], message: '自定义渠道必须选择通信协议' });
      }
      if (!val.customBaseUrl) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customBaseUrl'], message: '自定义渠道必须填写基础接口地址' });
      }
      if (val.customProtocol && !MODEL_PROTOCOL_MANIFEST[val.customProtocol].allowEmptyApiKey && (val.apiKey ?? '').length < 4) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiKey'], message: 'API Key 不能为空且不少于 4 位' });
      }
    } else if ((val.apiKey ?? '').length < 4) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiKey'], message: '厂商主 API Key 不能为空且不少于 4 位' });
    }
  });

const ProbeProviderDraftBodySchema = z
  .object({
    preset: ModelProviderPresetSchema.default('custom'),
    customProtocol: ModelWireProtocolSchema.optional(),
    customBaseUrl: z.string().trim().url('请输入合法的 HTTP/HTTPS 地址').optional(),
    apiKey: z.string().trim().optional(),
    capabilityOverrides: CapabilityOverridesBodySchema,
    probeDomain: ModelTypeSchema.optional(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    defaultTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.preset === 'custom') {
      if (!val.customProtocol || !val.customBaseUrl) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['customBaseUrl'], message: '自定义渠道必须提供协议与接口地址' });
      }
    }
  });

const UpdateProviderBodySchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  customProtocol: ModelWireProtocolSchema.optional(),
  customBaseUrl: z.string().trim().url().optional(),
  apiKey: z.string().trim().optional(),
  capabilityOverrides: CapabilityOverridesBodySchema,
  customHeaders: z.record(z.string(), z.string()).optional(),
  defaultTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  status: ModelEntityStatusSchema.optional(),
  removeFromBackupChains: z.boolean().optional(),
});

const ProbeCapabilitiesBodySchema = z.object({
  targets: z
    .array(
      z.object({
        providerModelId: z.string().trim().min(1).max(128),
        modelAssetId: ModelAssetIdSchema.optional(),
        protocolOverride: ModelWireProtocolSchema.optional(),
        capabilitiesToProbe: z
          .array(z.enum(['tool_use', 'structured', 'vision', 'thinking_toggle', 'audio_in']))
          .min(1)
          .max(5)
          .optional(),
      }),
    )
    .min(1)
    .max(PROBE_MAX_MODELS_PER_REQUEST),
});

const ImportModelsBodySchema = z.object({
  models: z
    .array(
      z.object({
        providerModelId: z.string().trim().min(1).max(128),
        modelSlug: z.string().trim().max(48).optional(),
        displayName: z.string().trim().max(64).optional(),
        modelType: ModelTypeSchema.default('llm'),
        protocolOverride: ModelWireProtocolSchema.nullable().optional(),
        capabilities: z.array(ModelCapabilitySchema).min(1),
        thinkingMode: ThinkingModeSchema.optional(),
        capabilitySource: CapabilitySourceSchema.optional(),
        configJson: z.record(z.string(), z.unknown()).optional(),
        syncMetadataOnly: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(50),
});

const CreateModelBodySchema = z.object({
  providerId: ModelProviderIdSchema,
  providerModelId: z.string().trim().min(1).max(128),
  modelSlug: z.string().trim().max(48).optional(),
  displayName: z.string().trim().min(1).max(64),
  modelType: ModelTypeSchema.default('llm'),
  protocolOverride: ModelWireProtocolSchema.nullable().optional(),
  capabilities: z.array(ModelCapabilitySchema).min(1),
  thinkingMode: ThinkingModeSchema.optional(),
  configJson: z.record(z.string(), z.unknown()).optional(),
});

const UpdateModelBodySchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  protocolOverride: ModelWireProtocolSchema.nullable().optional(),
  capabilities: z.array(ModelCapabilitySchema).min(1).optional(),
  thinkingMode: ThinkingModeSchema.optional(),
  configJson: z.record(z.string(), z.unknown()).optional(),
  unlockFields: z.array(ModelLockedFieldSchema).max(3).optional(),
  status: ModelEntityStatusSchema.optional(),
  removeFromBackupChains: z.boolean().optional(),
});

const ProfileBodySchema = z.object({
  profileKey: z.string().trim().min(2).max(64).regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  displayName: z.string().trim().min(1).max(64),
  description: z.string().trim().max(256).optional(),
  triggerDescription: z.string().trim().max(256).optional(),
  requiredCapabilities: z.array(ModelCapabilitySchema).min(1),
  proRequiredCapabilities: z.array(ModelCapabilitySchema).max(16).optional(),
  modalityPolicyJson: ModalityPolicyJsonSchema.nullable().optional(),
  thinkingPolicy: ThinkingPolicySchema.optional(),
  routingMode: RoutingModeSchema,
  fixedChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  fastChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  proChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  autoTierRulesJson: AutoTierRulesSchema.nullable().optional(),
  stickyTtlSeconds: StickyTtlSecondsSchema.optional(),
  canaryConfigJson: CanaryConfigSchema.nullable().optional(),
  defaultMaxOutputTokens: z.coerce.number().int().min(0).max(1_000_000).optional(),
  attemptTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  totalTimeoutMs: z.coerce.number().int().min(5_000).max(3_600_000).optional(),
  circuitFailureThreshold: z.coerce.number().int().min(1).max(50).optional(),
  circuitCooldownSeconds: z.coerce.number().int().min(10).max(600).optional(),
  poolOverride: ModelResourcePoolSchema.nullable().optional(),
  tenantMaxConcurrency: z.coerce.number().int().min(1).max(100).optional(),
  tenantRpmLimit: z.coerce.number().int().min(1).max(10_000).optional(),
  tenantTpmLimit: z.coerce.number().int().min(1000).max(50_000_000).optional(),
  embeddingDimensions: z.coerce.number().int().min(64).max(8192).nullable().optional(),
  allowCrossFamilyFallback: z.boolean().optional(),
  enableOutputModeration: z.boolean().optional(),
  allowVoiceFallback: z.boolean().optional(),
  planConcurrencyJson: PlanConcurrencyMapSchema.nullable().optional(),
  status: ModelEntityStatusSchema.optional(),
});

const PLAYGROUND_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const PLAYGROUND_AUDIO_FILE_MAX_BYTES = 10 * 1024 * 1024;
const PLAYGROUND_CHAT_BODY_LIMIT = 18 * 1024 * 1024;

const PlaygroundAttachmentSchema = z.object({
  type: z.enum(['image', 'audio', 'video', 'file']),
  dataUrlOrUrl: z.string().trim().min(1),
  mimeType: z.string().trim().min(3).max(96),
  fileName: z.string().trim().max(128).optional(),
});

const PlaygroundChatBodySchema = z.object({
  target: ModelTargetSchema,
  prompt: z.string().trim().min(1).max(20_000),
  systemPrompt: z.string().trim().max(8_000).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  maxOutputTokens: z.coerce.number().int().min(16).max(1_000_000).optional(),
  enableThinking: z.boolean().optional(),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
  attachments: z.array(PlaygroundAttachmentSchema).max(6).optional(),
});

function parsePlaygroundChatMessages(body: z.infer<typeof PlaygroundChatBodySchema>): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (body.systemPrompt) {
    messages.push({ role: 'system', content: body.systemPrompt });
  }
  if (!body.attachments || body.attachments.length === 0) {
    messages.push({ role: 'user', content: body.prompt });
    return messages;
  }

  const parts: ChatContentPart[] = [{ type: 'text', text: body.prompt }];
  for (const att of body.attachments) {
    const mime = att.mimeType.toLowerCase();
    const raw = att.dataUrlOrUrl;

    if (att.type === 'video') {
      if (raw.startsWith('data:') || !/^https?:\/\//i.test(raw)) {
        throw AppError.validation({
          attachments: ['视频试跑仅支持 HTTPS URL 或对象存储签名地址，禁止直接在 JSON 请求体传入 Base64 视频'],
        });
      }
      parts.push({ type: 'video', videoUrl: raw, mimeType: mime });
      continue;
    }

    if (att.type === 'image') {
      if (!mime.startsWith('image/')) {
        throw AppError.validation({ attachments: [`图片附件 MIME 类型不合法：${mime}`] });
      }
      if (raw.startsWith('data:')) {
        const b64 = raw.replace(/^data:[^;]+;base64,/, '');
        const bytes = Buffer.byteLength(b64, 'base64');
        if (bytes === 0 || bytes > PLAYGROUND_IMAGE_MAX_BYTES) {
          throw AppError.validation({ attachments: ['试跑图片大小须大于 0 且不超过 5MB'] });
        }
      }
      parts.push({ type: 'image', imageUrl: raw, mimeType: mime });
      continue;
    }

    if (att.type === 'audio') {
      const b64 = raw.replace(/^data:[^;]+;base64,/, '');
      const bytes = Buffer.byteLength(b64, 'base64');
      if (bytes === 0 || bytes > PLAYGROUND_AUDIO_FILE_MAX_BYTES) {
        throw AppError.validation({ attachments: ['试跑音频大小须大于 0 且不超过 10MB'] });
      }
      const extMatch = /(wav|mp3|m4a|ogg|flac|webm)/i.exec(mime) ?? /(wav|mp3|m4a|ogg|flac|webm)/i.exec(att.fileName ?? '');
      const format = (extMatch?.[1]?.toLowerCase() ?? 'wav') as 'wav' | 'mp3' | 'm4a' | 'ogg' | 'flac' | 'webm';
      parts.push({ type: 'audio', dataBase64: b64, format });
      continue;
    }

    // file
    if (/^https?:\/\//i.test(raw)) {
      parts.push({
        type: 'file',
        fileUrl: raw,
        fileName: att.fileName || 'document.pdf',
        mimeType: mime,
      });
    } else {
      const b64 = raw.replace(/^data:[^;]+;base64,/, '');
      const bytes = Buffer.byteLength(b64, 'base64');
      if (bytes === 0 || bytes > PLAYGROUND_AUDIO_FILE_MAX_BYTES) {
        throw AppError.validation({ attachments: ['试跑文档大小须大于 0 且不超过 10MB'] });
      }
      parts.push({
        type: 'file',
        fileDataBase64: b64,
        fileName: att.fileName || 'document.pdf',
        mimeType: mime,
      });
    }
  }

  messages.push({ role: 'user', content: parts });
  return messages;
}

const PlaygroundEmbeddingBodySchema = z.object({
  target: ModelTargetSchema,
  textA: z.string().trim().min(1).max(8_000),
  textB: z.string().trim().min(1).max(8_000),
  dimensions: z.coerce.number().int().min(64).max(8192).optional(),
});

const PlaygroundRerankBodySchema = z.object({
  target: ModelTargetSchema,
  query: z.string().trim().min(1).max(4_000),
  documents: z.array(z.string().trim().min(1).max(4_000)).min(1).max(50),
  topN: z.coerce.number().int().min(1).max(50).optional(),
});

const PLAYGROUND_OCR_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function loadOcrSamplePng(sampleId: 'menu_table' | 'invoice_scan' | undefined): {
  readonly buffer: Buffer;
  readonly fileName: string;
} {
  const fileName = sampleId === 'invoice_scan' ? 'sample-invoice.png' : 'sample-menu.png';
  const candidatePaths = [
    fileURLToPath(new URL(`./samples/${fileName}`, import.meta.url)),
    fileURLToPath(new URL(`../../src/modules/model-gateway/samples/${fileName}`, import.meta.url)),
  ];
  for (const p of candidatePaths) {
    if (existsSync(p)) {
      return { buffer: readFileSync(p), fileName };
    }
  }
  return { buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64'), fileName };
}

const PlaygroundOcrBodySchema = z.object({
  target: ModelTargetSchema,
  sampleId: z.enum(['menu_table', 'invoice_scan']).optional(),
  fileBase64: z.string().max(8_000_000).optional(),
  mimeType: z.string().trim().optional(),
  fileName: z.string().trim().max(128).optional(),
  outputFormat: z.enum(['markdown', 'plain_text', 'structured_json']).default('markdown'),
});

const PlaygroundModerationBodySchema = z
  .object({
    target: ModelTargetSchema,
    text: z.string().trim().max(8_000).optional(),
    imageUrl: z.string().max(4_096).url().refine((v) => v.startsWith('https://'), '请输入 HTTPS 图片链接').optional(),
    fileUrl: z.string().max(4_096).url().refine((v) => v.startsWith('https://'), '请输入 HTTPS 文件链接').optional(),
    imageDataUrl: z
      .string()
      .max(Math.ceil(GUARDRAIL_IMAGE_MAX_BYTES / 3) * 4 + 24)
      .regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/)
      .optional(),
    sampleImageId: z.enum(['clean_product', 'promo_poster']).optional(),
  })
  .refine((input) => [input.imageUrl, input.imageDataUrl, input.sampleImageId].filter(Boolean).length <= 1, {
    message: '请选择一种图片来源',
  });

const JevOptionItemSchema = z.object({
  key: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(64),
  description: z.string().trim().max(200).optional(),
});

const PlaygroundJevBodySchema = z.object({
  target: ModelTargetSchema,
  primitive: z.enum(['choice', 'noul', 'score']).default('noul'),
  prompt: z.string().trim().min(1).max(10_000),
  systemPrompt: z.string().trim().max(2_000).optional(),
  options: z.array(JevOptionItemSchema).min(2).max(26).optional(),
  criteria: z.array(JevOptionItemSchema).min(2).max(26).optional(),
});

const RemoveBackupQuerySchema = z.object({
  removeFromBackupChains: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .optional()
    .transform((v) => v === true || v === 'true'),
});

function buildPlatformPlaygroundCtx(reqCtx: TenantContext): TenantContext {
  return {
    traceId: reqCtx.traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: reqCtx.userId,
    role: 'platform_admin',
  };
}

/** 管理端模型网关控制面路由（挂入 prefix: /api/v1/admin） */
export function registerAdminModelGatewayRoutes(
  app: FastifyInstance,
  deps: {
    readonly service: ModelGatewayService;
    readonly runtimeClient: ModelRuntimeClient;
    readonly guards: AuthGuards;
  },
): void {
  const readGuard = deps.guards.requireAdminAuth({ permission: 'admin.model_gateway.read' });
  const manageGuard = deps.guards.requireAdminAuth({ permission: 'admin.model_gateway.manage' });

  // 0. 网关就绪度聚合
  app.get('/model-gateway/readiness', { preHandler: [readGuard] }, async (req) => {
    const data = await deps.service.getReadiness();
    return ApiResult.ok(data, req.traceId);
  });

  // 1. 运行纵览大盘与调用明细
  app.get('/model-gateway/overview/metrics', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        window: z.enum(['24h', '7d', '30d']).default('24h'),
        trafficSource: z.enum(['all', 'merchant', 'platform']).default('all'),
        profileKey: z.string().trim().min(1).optional(),
        modelKey: z.string().trim().min(1).optional(),
      })
      .parse(req.query);
    const data = await deps.service.getOverviewMetrics(q);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/model-gateway/overview/canary-compare', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        profileKey: z.string().trim().min(1),
        tier: z.enum(['fixed', 'fast', 'pro']),
        window: z.enum(['24h', '7d', '30d']).default('24h'),
        trafficSource: z.enum(['all', 'merchant', 'platform']).default('all'),
      })
      .parse(req.query);
    const data = await deps.service.getCanaryCompare(q);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/model-gateway/invocations', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
        window: z.enum(['24h', '7d', '30d']).optional(),
        trafficSource: z.enum(['all', 'merchant', 'platform']).optional(),
        profileKey: z.string().trim().optional(),
        modelKey: z.string().trim().optional(),
        status: ModelInvocationStatusSchema.optional(),
        traceId: z.string().trim().optional(),
        keyword: z.string().trim().optional(),
        trafficLane: z.enum(['all', 'primary', 'canary', 'canary_fallback', 'jev_fallback']).optional(),
        tierDecisionSource: TierDecisionSourceSchema.optional(),
        capabilityFamily: z.string().trim().optional(),
        billingMode: ModelBillingModeSchema.optional(),
        parentBizKey: z.string().trim().optional(),
        parentHoldId: z.string().trim().optional(),
      })
      .parse(req.query);
    const { items, total, sessionSummary } = await deps.service.listInvocations(q);
    return ApiResult.ok(
      { ...PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), sessionSummary },
      req.traceId,
    );
  });

  app.get('/model-gateway/tenants/options', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        q: z.string().trim().max(64).optional(),
        ids: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .transform((v) =>
            typeof v === 'string'
              ? v
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : v,
          ),
      })
      .parse(req.query);
    const data = await deps.service.searchTenantOptions(q);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/model-gateway/invocations/:id', { preHandler: [readGuard] }, async (req) => {
    const { id } = z.object({ id: ModelInvocationLogIdSchema }).parse(req.params);
    const data = await deps.service.getInvocationDetail(id);
    return ApiResult.ok(data, req.traceId);
  });

  // 2. 统一厂商目录、元数据字典与异步作业运维
  app.get('/model-gateway/vendors/catalog', { preHandler: [readGuard] }, async (req) => {
    return ApiResult.ok(UNIFIED_VENDOR_CATALOG, req.traceId);
  });

  app.get('/model-gateway/meta', { preHandler: [readGuard] }, async (req) => {
    return ApiResult.ok(
      {
        vendorCatalog: UNIFIED_VENDOR_CATALOG,
        modalityKeys: MODALITY_KEYS,
        modelPresetSpecs: MODEL_PRESET_SPECS,
        modelTypeManifest: MODEL_TYPE_MANIFEST,
        protocolManifest: MODEL_PROTOCOL_MANIFEST,
        asyncJobStatusLabels: MODEL_ASYNC_JOB_STATUS_LABELS,
        asyncCapabilityFamilyLabels: MODEL_ASYNC_CAPABILITY_FAMILY_LABELS,
      },
      req.traceId,
    );
  });

  app.post('/model-gateway/open-catalog/refresh', { preHandler: [manageGuard] }, async (req) => {
    const data = await deps.service.refreshOpenCatalog(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/model-gateway/async-jobs', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
        status: ModelAsyncJobStatusSchema.optional(),
        activeOnly: z.coerce.boolean().optional(),
        capabilityFamily: ModelAsyncCapabilityFamilySchema.optional(),
        tenantId: z.string().trim().optional(),
        jobId: z.string().trim().optional(),
      })
      .parse(req.query);
    const { items, total } = await deps.service.listAsyncJobs(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.get('/model-gateway/async-jobs/:jobId', { preHandler: [readGuard] }, async (req) => {
    const { jobId } = z.object({ jobId: ModelAsyncJobIdSchema }).parse(req.params);
    const data = await deps.service.getAsyncJobDetail(req.tenantContext!, jobId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/async-jobs/:jobId/retry', { preHandler: [manageGuard] }, async (req) => {
    const { jobId } = z.object({ jobId: ModelAsyncJobIdSchema }).parse(req.params);
    const data = await deps.service.retryAsyncJob(req.tenantContext!, jobId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/async-jobs/:jobId/release-hold', { preHandler: [manageGuard] }, async (req) => {
    const { jobId } = z.object({ jobId: ModelAsyncJobIdSchema }).parse(req.params);
    const body = z.object({ reason: z.string().trim().max(200).optional() }).parse(req.body ?? {});
    const data = await deps.service.releaseAsyncJobHold(req.tenantContext!, jobId, body.reason);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/async-jobs/:jobId/resolve-unknown', { preHandler: [manageGuard] }, async (req) => {
    const { jobId } = z.object({ jobId: ModelAsyncJobIdSchema }).parse(req.params);
    const command = ResolveUnknownDispatchCommandSchema.parse(req.body ?? {});
    const data = await deps.service.resolveUnknownAsyncJob(req.tenantContext!, jobId, command);
    return ApiResult.ok(data, req.traceId);
  });

  // 2.5 统一厂商账号 CRUD、探活、四层发现、L3 能力微探针与批量挂载
  app.get('/model-gateway/providers', { preHandler: [readGuard] }, async (req) => {
    const data = await deps.service.listProviders();
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/probe-draft', { preHandler: [manageGuard] }, async (req) => {
    const body = ProbeProviderDraftBodySchema.parse(req.body);
    const data = await deps.service.probeProviderDraft(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers', { preHandler: [manageGuard] }, async (req, reply) => {
    const body = CreateProviderBodySchema.parse(req.body);
    const data = await deps.service.createProvider(req.tenantContext!, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/model-gateway/providers/:id', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const body = UpdateProviderBodySchema.parse(req.body);
    const data = await deps.service.updateProvider(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/model-gateway/providers/:id', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const { removeFromBackupChains } = RemoveBackupQuerySchema.parse(req.query ?? {});
    const data = await deps.service.deleteProvider(req.tenantContext!, id, removeFromBackupChains);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/probe', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const body = z.object({ probeDomain: ModelTypeSchema.optional() }).parse(req.body ?? {});
    const data = await deps.service.probeProvider(req.tenantContext!, id, body.probeDomain);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/model-gateway/providers/:id/discover', { preHandler: [readGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const q = z
      .object({ domain: z.union([z.literal('all'), ModelTypeSchema]).default('all') })
      .parse(req.query ?? {});
    const data = await deps.service.discoverProviderModels(id, q.domain);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/probe-capabilities', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const body = ProbeCapabilitiesBodySchema.parse(req.body);
    const data = await deps.service.probeProviderModelCapabilities(req.tenantContext!, id, body.targets);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/models/import', { preHandler: [manageGuard] }, async (req, reply) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const body = ImportModelsBodySchema.parse(req.body);
    const data = await deps.service.importDiscoveredModels(req.tenantContext!, id, body.models);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  // 3. 模型资产目录 CRUD
  app.get('/model-gateway/models', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        providerId: ModelProviderIdSchema.optional(),
        status: ModelEntityStatusSchema.optional(),
        modelType: ModelTypeSchema.optional(),
        capability: ModelCapabilitySchema.optional(),
      })
      .parse(req.query);
    const data = await deps.service.listModels(q);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/models', { preHandler: [manageGuard] }, async (req, reply) => {
    const body = CreateModelBodySchema.parse(req.body);
    const data = await deps.service.createModel(req.tenantContext!, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/model-gateway/models/:id', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelAssetIdSchema }).parse(req.params);
    const body = UpdateModelBodySchema.parse(req.body);
    const data = await deps.service.updateModel(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/model-gateway/models/:id', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelAssetIdSchema }).parse(req.params);
    const { removeFromBackupChains } = RemoveBackupQuerySchema.parse(req.query ?? {});
    const data = await deps.service.deleteModel(req.tenantContext!, id, removeFromBackupChains);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/models/:id/ignore-drift', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelAssetIdSchema }).parse(req.params);
    const data = await deps.service.ignoreModelDrift(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/drift/sweep', { preHandler: [manageGuard] }, async (req) => {
    const body = z
      .object({ providerId: ModelProviderIdSchema.optional() })
      .parse(req.body ?? {});
    const data = await deps.service.sweepModelDrifts(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  // 4. 路由策略契约 CRUD 与熔断重置
  app.get('/model-gateway/profiles', { preHandler: [readGuard] }, async (req) => {
    const data = await deps.service.listProfiles();
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/profiles', { preHandler: [manageGuard] }, async (req, reply) => {
    const body = ProfileBodySchema.parse(req.body);
    const data = await deps.service.saveProfile(req.tenantContext!, 'create', body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  const handleUpdateProfile = async (req: import('fastify').FastifyRequest) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const body = ProfileBodySchema.omit({ profileKey: true }).parse(req.body);
    const data = await deps.service.saveProfile(req.tenantContext!, 'update', { ...body, profileKey });
    return ApiResult.ok(data, req.traceId);
  };

  app.put('/model-gateway/profiles/:profileKey', { preHandler: [manageGuard] }, handleUpdateProfile);
  app.patch('/model-gateway/profiles/:profileKey', { preHandler: [manageGuard] }, handleUpdateProfile);

  app.patch('/model-gateway/profiles/:profileKey/status', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const { status } = z.object({ status: ModelEntityStatusSchema }).parse(req.body);
    const data = await deps.service.updateProfileStatus(req.tenantContext!, profileKey, status);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/model-gateway/profiles/:profileKey', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const data = await deps.service.deleteProfile(req.tenantContext!, profileKey);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/profiles/:profileKey/reset-circuit', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const data = await deps.service.resetProfileCircuit(req.tenantContext!, profileKey);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/profiles/:profileKey/canary/promote', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const { tier } = z.object({ tier: z.enum(['fixed', 'fast', 'pro']) }).parse(req.body);
    const data = await deps.service.promoteCanary(req.tenantContext!, { profileKey, tier });
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/profiles/:profileKey/canary/stop', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const { tier } = z
      .object({ tier: z.enum(['fixed', 'fast', 'pro']).optional() })
      .parse(req.body ?? {});
    const data = await deps.service.stopCanary(req.tenantContext!, { profileKey, tier });
    return ApiResult.ok(data, req.traceId);
  });

  // 5. 管理端上下文试跑（强制 PLATFORM_TENANT_ID / COST_ONLY，支持多模态附件与思考开关）
  const handlePlaygroundChatInvoke = async (req: import('fastify').FastifyRequest) => {
    const body = PlaygroundChatBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const messages = parsePlaygroundChatMessages(body);
    const res = await deps.runtimeClient.chat.invoke(ctx, {
      target: body.target,
      idempotencyKey: `pg_invoke:${ctx.traceId}`,
      temperature: body.temperature,
      maxOutputTokens: body.maxOutputTokens,
      enableThinking: body.enableThinking,
      reasoningEffort: body.reasoningEffort,
      messages,
    });
    return ApiResult.ok(res, req.traceId);
  };

  app.post(
    '/model-gateway/playground/chat',
    { preHandler: [manageGuard], bodyLimit: PLAYGROUND_CHAT_BODY_LIMIT },
    handlePlaygroundChatInvoke,
  );
  app.post(
    '/model-gateway/playground/invoke',
    { preHandler: [manageGuard], bodyLimit: PLAYGROUND_CHAT_BODY_LIMIT },
    handlePlaygroundChatInvoke,
  );

  app.post(
    '/model-gateway/playground/stream',
    { preHandler: [manageGuard], bodyLimit: PLAYGROUND_CHAT_BODY_LIMIT },
    async (req, reply) => {
      const body = PlaygroundChatBodySchema.parse(req.body);
      const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
      const messages = parsePlaygroundChatMessages(body);
      const ac = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableEnded) {
          ac.abort();
        }
      });

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });

      try {
        const stream = deps.runtimeClient.chat.stream(ctx, {
          target: body.target,
          idempotencyKey: `pg_stream:${ctx.traceId}`,
          temperature: body.temperature,
          maxOutputTokens: body.maxOutputTokens,
          enableThinking: body.enableThinking,
          reasoningEffort: body.reasoningEffort,
          signal: ac.signal,
          messages,
        });
        for await (const chunk of stream) {
          reply.raw.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        reply.raw.write('data: [DONE]\n\n');
      } catch (err) {
        const message = err instanceof Error ? err.message : '流式试跑异常';
        reply.raw.write(`event: error\ndata: ${JSON.stringify({ message })}\n\n`);
      } finally {
        reply.raw.end();
      }
      return reply;
    },
  );

  app.post('/model-gateway/playground/jev', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundJevBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    if (body.primitive === 'noul') {
      const res = await deps.runtimeClient.jev.noul(ctx, {
        target: body.target,
        idempotencyKey: `pg_jev:${ctx.traceId}`,
        prompt: body.prompt,
        ...(body.systemPrompt ? { systemPrompt: body.systemPrompt } : {}),
      });
      return ApiResult.ok(res, req.traceId);
    }
    if (body.primitive === 'score') {
      const res = await deps.runtimeClient.jev.score(ctx, {
        target: body.target,
        idempotencyKey: `pg_jev:${ctx.traceId}`,
        prompt: body.prompt,
        ...(body.systemPrompt ? { systemPrompt: body.systemPrompt } : {}),
        ...(body.criteria ? { criteria: body.criteria } : {}),
      });
      return ApiResult.ok(res, req.traceId);
    }
    const res = await deps.runtimeClient.jev.choice(ctx, {
      target: body.target,
      idempotencyKey: `pg_jev:${ctx.traceId}`,
      prompt: body.prompt,
      ...(body.systemPrompt ? { systemPrompt: body.systemPrompt } : {}),
      options: body.options ?? [
        { key: 'A', label: '选项 A' },
        { key: 'B', label: '选项 B' },
      ],
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/embedding', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundEmbeddingBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const res = await deps.runtimeClient.embedding.embedBatch(ctx, {
      target: body.target,
      idempotencyKey: `pg_emb:${ctx.traceId}`,
      texts: [body.textA, body.textB],
      dimensions: body.dimensions,
      normalizeL2: true,
    });
    const sim = cosineSimilarity(res.vectors[0] ?? [], res.vectors[1] ?? []);
    const vectorAPreview = (res.vectors[0] ?? []).slice(0, 8).map((n) => Number(n.toFixed(4)));
    return ApiResult.ok(
      {
        dimensions: res.dimensions,
        vectorAPreview,
        cosineSimilarity: Number(sim.toFixed(6)),
        similarityPercent: Math.round(Math.max(0, Math.min(1, sim)) * 1000) / 10,
        meta: res.meta,
        billingSummary: res.billingSummary,
      },
      req.traceId,
    );
  });

  app.post('/model-gateway/playground/rerank', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundRerankBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const res = await deps.runtimeClient.rerank.rerank(ctx, {
      target: body.target,
      idempotencyKey: `pg_rerank:${ctx.traceId}`,
      query: body.query,
      documents: body.documents,
      topN: body.topN,
      returnDocuments: true,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/ocr', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundOcrBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);

    let buffer: Uint8Array;
    let mimeType: string;
    let fileName: string;

    if (body.fileBase64) {
      mimeType = (body.mimeType ?? 'image/png').trim().toLowerCase();
      if (!PLAYGROUND_OCR_ALLOWED_MIMES.has(mimeType)) {
        throw AppError.of({
          code: 'MODEL_UNSUPPORTED_MEDIA_TYPE',
          httpStatus: 422,
          message: `试跑仅支持 JPG、PNG、WebP 或单页 PDF（当前类型：${mimeType}）`,
        });
      }
      const cleanBase64 = body.fileBase64.replace(/^data:[^;]+;base64,/, '');
      buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > PLAYGROUND_IMAGE_MAX_BYTES) {
        throw AppError.validation({ fileBase64: ['试跑文件大小须大于 0 且不超过 5MB'] });
      }
      fileName = body.fileName ?? 'playground-upload';
    } else {
      const sample = loadOcrSamplePng(body.sampleId);
      buffer = sample.buffer;
      mimeType = 'image/png';
      fileName = sample.fileName;
    }

    const res = await deps.runtimeClient.ocr.parse(ctx, {
      target: body.target,
      idempotencyKey: `pg_ocr:${ctx.traceId}`,
      source: { buffer, mimeType, fileName },
      outputFormat: body.outputFormat,
      estimatedPages: 1,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/moderation', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundModerationBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const items: ModerationItem[] = [];
    if (body.text !== undefined) {
      const trimmedText = body.text.trim();
      if ([...trimmedText].length > 2000) {
        throw AppError.validation({ text: ['单次审核文本不能超过 2000 字，请精简或分段后重试'] });
      }
      if (trimmedText) items.push({ type: 'text', text: trimmedText });
    }
    if (body.fileUrl) items.push({ type: 'file', fileUrl: body.fileUrl });
    const image = body.imageDataUrl ?? body.imageUrl;
    if (image) {
      items.push({ type: 'image', imageUrl: image });
    } else if (body.sampleImageId) {
      items.push({
        type: 'image',
        imageUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        mimeType: 'image/png',
      });
    }
    if (items.length === 0) {
      throw AppError.validation({ text: ['请输入待审核文本、图片或文件链接'] });
    }
    const res = await deps.runtimeClient.moderation.check(ctx, {
      target: body.target,
      idempotencyKey: `pg_mod:${ctx.traceId}`,
      items,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/media-image', { preHandler: [manageGuard] }, async (req) => {
    const body = z
      .object({
        target: ModelTargetSchema,
        prompt: z.string().trim().min(1).max(4_000),
        negativePrompt: z.string().trim().max(2_000).optional(),
        size: z.string().trim().max(24).optional(),
        aspectRatio: z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']).optional(),
        quality: z.enum(['standard', 'hd', 'ultra']).default('standard'),
        n: z.coerce.number().int().min(1).max(4).default(1),
      })
      .parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const handle = await deps.runtimeClient.media.submitImageJob(ctx, {
      target: body.target,
      idempotencyKey: `pg_img:${ctx.traceId}`,
      prompt: body.prompt,
      negativePrompt: body.negativePrompt,
      size: body.size,
      aspectRatio: body.aspectRatio,
      quality: body.quality,
      n: body.n,
    });
    return ApiResult.ok(handle, req.traceId);
  });

  app.post('/model-gateway/playground/media-video', { preHandler: [manageGuard] }, async (req) => {
    const body = z
      .object({
        target: ModelTargetSchema,
        prompt: z.string().trim().min(1).max(4_000),
        resolution: z.enum(['480p', '720p', '1080p']).default('720p'),
        durationSeconds: z.coerce.number().int().min(1).max(30).default(5),
        aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4']).optional(),
        generateAudio: z.boolean().default(false),
        firstFrameUrl: z.string().trim().optional(),
        lastFrameUrl: z.string().trim().optional(),
      })
      .parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const handle = await deps.runtimeClient.media.submitVideoJob(ctx, {
      target: body.target,
      idempotencyKey: `pg_vid:${ctx.traceId}`,
      prompt: body.prompt,
      resolution: body.resolution,
      durationSeconds: body.durationSeconds,
      aspectRatio: body.aspectRatio,
      generateAudio: body.generateAudio,
      firstFrame: body.firstFrameUrl ? { imageUrl: body.firstFrameUrl } : undefined,
      lastFrame: body.lastFrameUrl ? { imageUrl: body.lastFrameUrl } : undefined,
    });
    return ApiResult.ok(handle, req.traceId);
  });

  app.post('/model-gateway/playground/speech-asr', { preHandler: [manageGuard] }, async (req) => {
    const body = z
      .object({
        target: ModelTargetSchema,
        audioBase64: z.string().max(15_000_000).optional(),
        mimeType: z.string().trim().default('audio/wav'),
        fileName: z.string().trim().max(128).default('sample.wav'),
        enableDiarization: z.boolean().default(false),
        hotwords: z.array(z.string().trim().min(1)).max(32).optional(),
      })
      .parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const cleanBase64 = body.audioBase64?.replace(/^data:[^;]+;base64,/, '');
    const buffer = cleanBase64
      ? Buffer.from(cleanBase64, 'base64')
      : Buffer.from('UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=', 'base64');
    if (buffer.byteLength > PLAYGROUND_AUDIO_FILE_MAX_BYTES) {
      throw AppError.validation({ audioBase64: ['试跑音频大小不能超过 10MB'] });
    }
    const res = await deps.runtimeClient.speech.transcribe(ctx, {
      target: body.target,
      idempotencyKey: `pg_asr:${ctx.traceId}`,
      source: { buffer, mimeType: body.mimeType, fileName: body.fileName },
      enableDiarization: body.enableDiarization,
      hotwords: body.hotwords,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/speech-tts', { preHandler: [manageGuard] }, async (req) => {
    const body = z
      .object({
        target: ModelTargetSchema,
        text: z.string().trim().min(1).max(2_000),
        voiceId: z.string().trim().max(96).optional(),
        speed: z.coerce.number().min(0.5).max(2.0).default(1.0),
        format: z.enum(['mp3', 'wav', 'pcm', 'opus', 'aac', 'flac']).default('mp3'),
      })
      .parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const res = await deps.runtimeClient.speech.synthesize(ctx, {
      target: body.target,
      idempotencyKey: `pg_tts:${ctx.traceId}`,
      text: body.text,
      voiceId: body.voiceId || undefined,
      speed: body.speed,
      format: body.format,
      saveToCos: false,
    });
    const audioDataUrl = res.audioBuffer
      ? `data:${res.mimeType};base64,${res.audioBuffer.toString('base64')}`
      : null;
    return ApiResult.ok(
      {
        audioDataUrl,
        mimeType: res.mimeType,
        billedChars: res.billedChars,
        charCountMode: res.charCountMode,
        voiceId: res.voiceId,
        voiceFallbackApplied: res.voiceFallbackApplied,
        meta: res.meta,
        billingSummary: res.billingSummary,
      },
      req.traceId,
    );
  });
}
