import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  AutoTierRulesSchema,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_SEGMENT_PATTERN,
  ModelAssetIdSchema,
  ModelBillingModeSchema,
  ModelCapabilitySchema,
  ModelEntityStatusSchema,
  ModelInvocationLogIdSchema,
  ModelInvocationStatusSchema,
  ModelProviderIdSchema,
  ModelProviderPresetSchema,
  ModelResourcePoolSchema,
  ModelTargetSchema,
  ModelTypeSchema,
  ModelWireProtocolSchema,
  PLATFORM_TENANT_ID,
  PagedResult,
  PlanConcurrencyMapSchema,
  RoutingModeSchema,
  type TenantContext,
} from '@lingshu/shared';
import { cosineSimilarity, SERVICE_PROVIDER_PRESETS, type ModelRuntimeClient } from '@lingshu/model-runtime';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { ModelGatewayService } from './model-gateway.service.js';

const CreateProviderBodySchema = z
  .object({
    providerCode: z.string().trim().regex(MODEL_SEGMENT_PATTERN, '渠道编码仅限小写字母、数字、下划线或连字符'),
    displayName: z.string().trim().min(1).max(64),
    preset: ModelProviderPresetSchema.default('custom'),
    protocol: ModelWireProtocolSchema,
    baseUrl: z.string().trim().url('请输入合法的 HTTP/HTTPS 地址'),
    apiKey: z.string().trim(),
    customHeaders: z.record(z.string(), z.string()).optional(),
    defaultTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  })
  .superRefine((val, ctx) => {
    const allowEmptyKey = MODEL_PROTOCOL_MANIFEST[val.protocol].allowEmptyApiKey;
    if (!allowEmptyKey && val.apiKey.length < 4) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apiKey'], message: 'API Key 不能为空且不少于 4 位' });
    }
  });

const UpdateProviderBodySchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  protocol: ModelWireProtocolSchema.optional(),
  baseUrl: z.string().trim().url().optional(),
  apiKey: z.string().trim().optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
  defaultTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  status: ModelEntityStatusSchema.optional(),
});

const ImportModelsBodySchema = z.object({
  models: z
    .array(
      z.object({
        providerModelId: z.string().trim().min(1).max(128),
        modelSlug: z.string().trim().max(48).optional(),
        displayName: z.string().trim().max(64).optional(),
        modelType: ModelTypeSchema.default('llm'),
        capabilities: z.array(ModelCapabilitySchema).min(1),
        configJson: z.record(z.string(), z.unknown()).optional(),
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
  capabilities: z.array(ModelCapabilitySchema).min(1),
  configJson: z.record(z.string(), z.unknown()).optional(),
});

const UpdateModelBodySchema = z.object({
  displayName: z.string().trim().min(1).max(64).optional(),
  capabilities: z.array(ModelCapabilitySchema).min(1).optional(),
  configJson: z.record(z.string(), z.unknown()).optional(),
  status: ModelEntityStatusSchema.optional(),
});

const ProfileBodySchema = z.object({
  profileKey: z.string().trim().min(2).max(64).regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  displayName: z.string().trim().min(1).max(64),
  description: z.string().trim().max(256).optional(),
  triggerDescription: z.string().trim().max(256).optional(),
  requiredCapabilities: z.array(ModelCapabilitySchema).min(1),
  routingMode: RoutingModeSchema,
  fixedChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  fastChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  proChainJson: z.array(z.string().trim().min(1)).max(8).optional(),
  autoTierRulesJson: AutoTierRulesSchema.nullable().optional(),
  defaultMaxOutputTokens: z.coerce.number().int().min(0).max(1_000_000).optional(),
  attemptTimeoutMs: z.coerce.number().int().min(3_000).max(120_000).optional(),
  totalTimeoutMs: z.coerce.number().int().min(5_000).max(180_000).optional(),
  circuitFailureThreshold: z.coerce.number().int().min(1).max(50).optional(),
  circuitCooldownSeconds: z.coerce.number().int().min(10).max(600).optional(),
  poolOverride: ModelResourcePoolSchema.nullable().optional(),
  tenantMaxConcurrency: z.coerce.number().int().min(1).max(100).optional(),
  tenantRpmLimit: z.coerce.number().int().min(1).max(10_000).optional(),
  tenantTpmLimit: z.coerce.number().int().min(1000).max(50_000_000).optional(),
  embeddingDimensions: z.coerce.number().int().min(64).max(8192).nullable().optional(),
  allowCrossFamilyFallback: z.boolean().optional(),
  planConcurrencyJson: PlanConcurrencyMapSchema.nullable().optional(),
  status: ModelEntityStatusSchema.optional(),
});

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
const PLAYGROUND_MAX_FILE_BYTES = 5 * 1024 * 1024;
// 1x1 透明 PNG 受控示例图（避免外部网络依赖与真实客户隐私）
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const PlaygroundOcrBodySchema = z.object({
  target: ModelTargetSchema,
  sampleId: z.enum(['menu_table', 'invoice_scan']).optional(),
  fileBase64: z.string().max(8_000_000).optional(),
  mimeType: z.string().trim().optional(),
  fileName: z.string().trim().max(128).optional(),
  outputFormat: z.enum(['markdown', 'plain_text', 'structured_json']).default('markdown'),
});

const PlaygroundModerationBodySchema = z.object({
  target: ModelTargetSchema,
  text: z.string().trim().max(8_000).optional(),
  sampleImageId: z.enum(['clean_product', 'promo_poster']).optional(),
});

const PlaygroundChatBodySchema = z.object({
  target: ModelTargetSchema,
  prompt: z.string().trim().min(1).max(20_000),
  systemPrompt: z.string().trim().max(8_000).optional(),
  temperature: z.coerce.number().min(0).max(2).optional(),
  maxOutputTokens: z.coerce.number().int().min(16).max(1_000_000).optional(),
});

const PlaygroundJevBodySchema = z.object({
  target: ModelTargetSchema,
  primitive: z.enum(['choice', 'noul', 'score']).default('choice'),
  prompt: z.string().trim().min(1).max(10_000),
  options: z
    .array(z.object({ key: z.string().min(1), label: z.string().min(1) }))
    .min(2)
    .max(10)
    .optional(),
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

  // 1. 运行纵览大盘与调用明细
  app.get('/model-gateway/overview/metrics', { preHandler: [readGuard] }, async (req) => {
    const q = z
      .object({
        window: z.enum(['24h', '7d', '30d']).default('24h'),
        trafficSource: z.enum(['all', 'merchant', 'platform']).default('all'),
      })
      .parse(req.query);
    const data = await deps.service.getOverviewMetrics(q);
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
        capabilityFamily: z.string().trim().optional(),
        billingMode: ModelBillingModeSchema.optional(),
        parentBizKey: z.string().trim().optional(),
        parentHoldId: z.string().trim().optional(),
      })
      .parse(req.query);
    const { items, total } = await deps.service.listInvocations(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.get('/model-gateway/invocations/:id', { preHandler: [readGuard] }, async (req) => {
    const { id } = z.object({ id: ModelInvocationLogIdSchema }).parse(req.params);
    const data = await deps.service.getInvocationDetail(id);
    return ApiResult.ok(data, req.traceId);
  });

  // 2. 供应商预设与渠道管理 + 探活 + 厂商模型同步导入
  app.get('/model-gateway/presets', { preHandler: [readGuard] }, async (req) => {
    return ApiResult.ok(SERVICE_PROVIDER_PRESETS, req.traceId);
  });

  app.get('/model-gateway/providers', { preHandler: [readGuard] }, async (req) => {
    const data = await deps.service.listProviders();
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
    const data = await deps.service.deleteProvider(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/probe', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const data = await deps.service.probeProvider(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/discover-models', { preHandler: [manageGuard] }, async (req) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const data = await deps.service.discoverVendorModels(id);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/providers/:id/import-models', { preHandler: [manageGuard] }, async (req, reply) => {
    const { id } = z.object({ id: ModelProviderIdSchema }).parse(req.params);
    const body = ImportModelsBodySchema.parse(req.body);
    const data = await deps.service.importVendorModels(req.tenantContext!, id, body.models);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  // 3. 模型资产目录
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

  // 4. 路由策略 CRUD 与熔断重置
  app.get('/model-gateway/profiles', { preHandler: [readGuard] }, async (req) => {
    const data = await deps.service.listProfiles();
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/model-gateway/profiles', { preHandler: [manageGuard] }, async (req, reply) => {
    const body = ProfileBodySchema.parse(req.body);
    const data = await deps.service.saveProfile(req.tenantContext!, 'create', body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/model-gateway/profiles/:profileKey', { preHandler: [manageGuard] }, async (req) => {
    const { profileKey } = z.object({ profileKey: z.string().trim().min(1) }).parse(req.params);
    const body = ProfileBodySchema.omit({ profileKey: true }).parse(req.body);
    const data = await deps.service.saveProfile(req.tenantContext!, 'update', { ...body, profileKey });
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

  // 5. 管理端上下文试跑（强制 PLATFORM_TENANT_ID / COST_ONLY）
  app.post('/model-gateway/playground/invoke', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundChatBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const res = await deps.runtimeClient.chat.invoke(ctx, {
      target: body.target,
      idempotencyKey: `pg_invoke:${ctx.traceId}`,
      temperature: body.temperature,
      maxOutputTokens: body.maxOutputTokens,
      messages: [
        ...(body.systemPrompt ? [{ role: 'system' as const, content: body.systemPrompt }] : []),
        { role: 'user' as const, content: body.prompt },
      ],
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/model-gateway/playground/stream', { preHandler: [manageGuard] }, async (req, reply) => {
    const body = PlaygroundChatBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    const ac = new AbortController();
    // 监听响应流关闭而非 req.raw：POST 请求体读完后 req.raw 会立即 close，必须以 reply.raw 判断客户端断连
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
        signal: ac.signal,
        messages: [
          ...(body.systemPrompt ? [{ role: 'system' as const, content: body.systemPrompt }] : []),
          { role: 'user' as const, content: body.prompt },
        ],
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
  });

  app.post('/model-gateway/playground/jev', { preHandler: [manageGuard] }, async (req) => {
    const body = PlaygroundJevBodySchema.parse(req.body);
    const ctx = buildPlatformPlaygroundCtx(req.tenantContext!);
    if (body.primitive === 'noul') {
      const res = await deps.runtimeClient.jev.noul(ctx, {
        target: body.target,
        idempotencyKey: `pg_jev:${ctx.traceId}`,
        prompt: body.prompt,
      });
      return ApiResult.ok(res, req.traceId);
    }
    if (body.primitive === 'score') {
      const res = await deps.runtimeClient.jev.score(ctx, {
        target: body.target,
        idempotencyKey: `pg_jev:${ctx.traceId}`,
        prompt: body.prompt,
      });
      return ApiResult.ok(res, req.traceId);
    }
    const res = await deps.runtimeClient.jev.choice(ctx, {
      target: body.target,
      idempotencyKey: `pg_jev:${ctx.traceId}`,
      prompt: body.prompt,
      options: body.options ?? [
        { key: 'A', label: '选项 A' },
        { key: 'B', label: '选项 B' },
      ],
    });
    return ApiResult.ok(res, req.traceId);
  });

  // 978 新增 4 个多模态试跑端点（强制 PLATFORM_TENANT_ID / COST_ONLY）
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
      if (buffer.byteLength === 0 || buffer.byteLength > PLAYGROUND_MAX_FILE_BYTES) {
        throw AppError.validation({ fileBase64: ['试跑文件大小须大于 0 且不超过 5MB'] });
      }
      fileName = body.fileName ?? 'playground-upload';
    } else {
      buffer = Buffer.from(SAMPLE_PNG_BASE64, 'base64');
      mimeType = 'image/png';
      fileName = body.sampleId === 'invoice_scan' ? 'sample-invoice.png' : 'sample-menu.png';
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
    const items: Array<{ readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly imageUrl: string; readonly mimeType: string }> = [];
    if (body.text) items.push({ type: 'text', text: body.text });
    if (body.sampleImageId) {
      items.push({
        type: 'image',
        imageUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`,
        mimeType: 'image/png',
      });
    }
    if (items.length === 0) {
      throw AppError.validation({ text: ['请输入待审核文本或选择示例图片'] });
    }
    const res = await deps.runtimeClient.moderation.check(ctx, {
      target: body.target,
      idempotencyKey: `pg_mod:${ctx.traceId}`,
      items,
    });
    return ApiResult.ok(res, req.traceId);
  });
}
