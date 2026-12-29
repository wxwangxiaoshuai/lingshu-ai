import { optionalAssetIcon } from '@lingshu/shared';
import { parseCurlCommand, parseOpenApiSpec } from '@lingshu/capability-hub';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  ConnectorAuthScopeSchema,
  ConnectorAuthTypeSchema,
  ConnectorCapabilityCategorySchema,
  ConnectorIdSchema,
  ConnectorSlugSchema,
  ConnectorStatusSchema,
  ConnectorTransportTypeSchema,
  ConnectorVisibilitySchema,
  PLATFORM_TENANT_ID,
  type TenantContext,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { CapabilityModule } from './capability.module.js';

function parseOrThrow<TOut, TDef extends z.ZodTypeDef, TIn>(
  schema: z.ZodType<TOut, TDef, TIn>,
  raw: unknown,
): TOut {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of res.error.issues) {
      const k = issue.path.join('.') || '_root';
      fieldErrors[k] = [...(fieldErrors[k] ?? []), issue.message];
    }
    throw AppError.validation(fieldErrors);
  }
  return res.data;
}

function asPlatformCtx(ctx: TenantContext): TenantContext {
  return { ...ctx, tenantId: PLATFORM_TENANT_ID };
}

const CreatePlatformConnectorSchema = z.object({
  slug: ConnectorSlugSchema,
  visibility: ConnectorVisibilitySchema.default('MARKETPLACE'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  icon: optionalAssetIcon(256),
  category: ConnectorCapabilityCategorySchema.optional(),
  transportType: ConnectorTransportTypeSchema,
  endpointConfig: z.record(z.unknown()).default({}),
  authScope: ConnectorAuthScopeSchema.default('NONE'),
  authType: ConnectorAuthTypeSchema.default('NONE'),
  authConfig: z.record(z.unknown()).default({}),
  httpTools: z.array(z.record(z.unknown())).max(100).optional(),
  skipDiscovery: z.boolean().optional(),
});

const UpdatePlatformConnectorSchema = z.object({
  visibility: ConnectorVisibilitySchema.optional(),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  icon: optionalAssetIcon(256),
  category: ConnectorCapabilityCategorySchema.optional(),
  endpointConfig: z.record(z.unknown()).optional(),
  authScope: ConnectorAuthScopeSchema.optional(),
  authType: ConnectorAuthTypeSchema.optional(),
  authConfig: z.record(z.unknown()).optional(),
  status: ConnectorStatusSchema.optional(),
  toolsSnapshot: z.array(z.record(z.unknown())).max(100).optional(),
});

/** 注册平台管理端官方连接器 Control Plane 路由（支持 meterKey 强校验、紧急下线与同域 OAuth 回调） */
export function registerAdminCapabilityRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly capability: CapabilityModule;
  },
): void {
  const readAuth = deps.guards.requireAdminAuth({ permission: 'admin.agent.read' });
  const writeAuth = deps.guards.requireAdminAuth({ permission: 'admin.agent.manage' });

  app.get('/connectors', { preHandler: [readAuth] }, async (req, reply) => {
    const query = parseOrThrow(
      z.object({
        status: ConnectorStatusSchema.optional(),
        visibility: ConnectorVisibilitySchema.optional(),
        keyword: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.capability.connectorService.listPlatformConnectorsPaged(
      asPlatformCtx(req.tenantContext!),
      query,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors', { preHandler: [writeAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreatePlatformConnectorSchema, req.body ?? {});
    const data = await deps.capability.connectorService.createConnector(
      asPlatformCtx(req.tenantContext!),
      { ...body, ownerScope: 'PLATFORM' } as never,
      { isAdminApi: true },
    );
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  // 管理端 HTTP 接口桥接解析（支持 cURL 与 OpenAPI 3.x JSON，与商家端共享同一解析器）
  app.post('/connectors/parse-http', { preHandler: [writeAuth] }, async (req, reply) => {
    const body = parseOrThrow(
      z
        .object({
          mode: z.enum(['curl', 'openapi']),
          curl: z.string().trim().min(1).optional(),
          openApiSpec: z.unknown().optional(),
        })
        .superRefine((val, ctx) => {
          if (val.mode === 'curl' && !val.curl) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['curl'], message: '请提供 cURL 命令内容' });
          }
          if (val.mode === 'openapi' && val.openApiSpec === undefined) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['openApiSpec'],
              message: '请提供 OpenAPI JSON 文档',
            });
          }
        }),
      req.body ?? {},
    );
    const tools =
      body.mode === 'curl' ? [parseCurlCommand(body.curl!)] : parseOpenApiSpec(body.openApiSpec);
    return reply.code(200).send(ApiResult.ok({ tools }, req.traceId));
  });

  // 管理端同域 OAuth 2.1 回调（强校验管理端 ls_sid 登录态）
  app.get('/connectors/oauth/callback', { preHandler: [writeAuth] }, async (req, reply) => {
    const query = parseOrThrow(
      z.object({ state: z.string().min(1), code: z.string().optional(), error: z.string().optional() }),
      req.query ?? {},
    );
    const data = await deps.capability.oauth21Service.handleOAuthCallback({
      ctx: asPlatformCtx(req.tenantContext!),
      trustDomain: 'admin',
      state: query.state,
      code: query.code,
      error: query.error,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/connectors/:id/references', { preHandler: [readAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const data = await deps.capability.connectorService.getPlatformConnectorReferences(
      asPlatformCtx(req.tenantContext!),
      id,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/connectors/:id', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(UpdatePlatformConnectorSchema, req.body ?? {});
    const data = await deps.capability.connectorService.updateConnector(
      asPlatformCtx(req.tenantContext!),
      id,
      body as never,
      { isAdminApi: true },
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/connectors/:id', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    await deps.capability.connectorService.softDeleteConnector(asPlatformCtx(req.tenantContext!), id, {
      isAdminApi: true,
    });
    return reply.code(200).send(ApiResult.ok({ deleted: true }, req.traceId));
  });

  app.post('/connectors/:id/sync', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const data = await deps.capability.connectorService.syncConnectorTools(asPlatformCtx(req.tenantContext!), id, {
      isAdminApi: true,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/connectors/:id/credentials', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        apiKey: z.string().min(1).optional(),
        bearerToken: z.string().min(1).optional(),
        username: z.string().min(1).optional(),
        password: z.string().min(1).optional(),
      }),
      req.body ?? {},
    );
    const ctx = asPlatformCtx(req.tenantContext!);
    const detail = await deps.capability.connectorService.getConnectorDetail(ctx, id);
    if (detail.authScope !== 'PLATFORM_SHARED' || detail.authType === 'NONE' || detail.authType === 'OAUTH_2_1') {
      throw AppError.validation({ id: ['该官方连接器未配置 PLATFORM_SHARED 静态凭证'] });
    }
    const data = await deps.capability.credentialVault.upsertStaticCredential(ctx, {
      connectorId: id,
      authScope: 'PLATFORM_SHARED',
      authType: detail.authType,
      secret: body,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/connectors/:id/credentials', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const revoked = await deps.capability.credentialVault.revokeCredential(asPlatformCtx(req.tenantContext!), {
      connectorId: id,
      authScope: 'PLATFORM_SHARED',
    });
    return reply.code(200).send(ApiResult.ok({ revoked }, req.traceId));
  });

  app.post('/connectors/:id/oauth/authorize', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({ extraScopes: z.array(z.string().min(1)).max(30).optional() }),
      req.body ?? {},
    );
    const data = await deps.capability.oauth21Service.buildAuthorizeUrl({
      ctx: asPlatformCtx(req.tenantContext!),
      trustDomain: 'admin',
      connectorId: id,
      extraScopes: body.extraScopes,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors/:id/sandbox-run', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(
      z.object({
        rawToolName: z.string().trim().min(1).max(128),
        args: z.record(z.unknown()).default({}),
        dryRun: z.boolean().optional(),
      }),
      req.body ?? {},
    );
    const { output: _output, ...data } = await deps.capability.connectorService.sandboxRunTool(
      asPlatformCtx(req.tenantContext!), id, body,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/connectors/:id/metrics', { preHandler: [readAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const query = parseOrThrow(
      z.object({ days: z.coerce.number().int().min(1).max(90).default(7) }),
      req.query ?? {},
    );
    const data = await deps.capability.connectorService.getPlatformConnectorMetrics(
      asPlatformCtx(req.tenantContext!),
      id,
      query.days,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors/:id/circuit-breaker', { preHandler: [writeAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(z.object({ open: z.boolean() }), req.body ?? {});
    const data = await deps.capability.connectorService.setPlatformConnectorCircuitBreaker(
      asPlatformCtx(req.tenantContext!),
      id,
      body.open,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
