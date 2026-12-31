import { optionalAssetIcon } from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseCurlCommand, parseOpenApiSpec } from '@lingshu/capability-hub';
import {
  capabilityAuthRequestRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AiAgentCodeSchema,
  ApiResult,
  AppError,
  assertPermission,
  AuthSuspendStatusSchema,
  ConnectorAuthRequestIdSchema,
  ConnectorAuthScopeSchema,
  ConnectorAuthTypeSchema,
  ConnectorCapabilityCategorySchema,
  ConnectorIdSchema,
  ConnectorSlugSchema,
  ConnectorStatusSchema,
  ConnectorTemplateCodeSchema,
  ConnectorTransportTypeSchema,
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

const CreateMerchantConnectorSchema = z.object({
  ownerScope: z.enum(['TENANT', 'USER']),
  slug: ConnectorSlugSchema,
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
  initialStatus: z.literal('DISABLED').optional(),
});

const UpdateMerchantConnectorSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).optional(),
  icon: optionalAssetIcon(256),
  category: ConnectorCapabilityCategorySchema.optional(),
  endpointConfig: z.record(z.unknown()).optional(),
  authScope: ConnectorAuthScopeSchema.optional(),
  authType: ConnectorAuthTypeSchema.optional(),
  authConfig: z.record(z.unknown()).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});

const UpdateInstallationSchema = z.object({
  enabled: z.boolean().optional(),
  toolOverrides: z
    .record(
      z.object({
        hitlLevel: z.enum(['L1_AUTO', 'L2_INLINE_CONFIRM']).optional(),
        enabled: z.boolean().optional(),
      }),
    )
    .optional(),
});

const UpsertCredentialSchema = z.object({
  apiKey: z.string().min(1).optional(),
  bearerToken: z.string().min(1).optional(),
  username: z.string().min(1).optional(),
  password: z.string().min(1).optional(),
});

const OAuthAuthorizeSchema = z.object({
  authRequestId: ConnectorAuthRequestIdSchema.optional(),
  extraScopes: z.array(z.string().min(1)).max(30).optional(),
});

const SandboxRunSchema = z.object({
  rawToolName: z.string().trim().min(1).max(128),
  args: z.record(z.unknown()).default({}),
  dryRun: z.boolean().optional(),
});

const TestTemplateBodySchema = z.object({
  fields: z.record(z.string()).default({}),
  secret: z.string().max(1024).optional(),
});

const InstantiateTemplateBodySchema = z.object({
  name: z.string().trim().min(1, '请输入实例名称').max(60, '实例名称不超过 60 字'),
  ownerScope: z.enum(['TENANT', 'USER']),
  fields: z.record(z.string()).default({}),
  secret: z.string().max(1024).optional(),
  bindAgentCode: AiAgentCodeSchema.optional(),
});

/** 注册商家端连接器、凭证保险箱、同域 OAuth 2.1 回调、待授权列表、沙箱试跑与审计路由 */
export function registerMerchantCapabilityRoutes(
  app: FastifyInstance,
  deps: {
    readonly db: LingShuDb;
    readonly guards: AuthGuards;
    readonly capability: CapabilityModule;
  },
): void {
  const chatReadAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', allowFrozenReadonly: true });
  const chatWriteAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', isWriteAction: true });

  app.get('/connectors', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const items = await deps.capability.connectorService.listVisibleConnectors(req.tenantContext!);
    return reply.code(200).send(ApiResult.ok({ items }, req.traceId));
  });

  // 官方轻量连接器模板目录、安全连通测试与多实例创建（必须注册在 /connectors/:id 参数路由之前）
  app.get('/connectors/templates', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const data = await deps.capability.connectorTemplateService.listTemplates(req.tenantContext!);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post(
    '/connectors/templates/:templateCode/test',
    { preHandler: [chatWriteAuth] },
    async (req, reply) => {
      const { templateCode } = parseOrThrow(
        z.object({ templateCode: ConnectorTemplateCodeSchema }),
        req.params,
      );
      const body = parseOrThrow(TestTemplateBodySchema, req.body ?? {});
      const data = await deps.capability.connectorTemplateService.testTemplateConnection(
        req.tenantContext!,
        templateCode,
        body,
      );
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.post(
    '/connectors/templates/:templateCode/instantiate',
    { preHandler: [chatWriteAuth] },
    async (req, reply) => {
      const { templateCode } = parseOrThrow(
        z.object({ templateCode: ConnectorTemplateCodeSchema }),
        req.params,
      );
      const body = parseOrThrow(InstantiateTemplateBodySchema, req.body ?? {});
      const data = await deps.capability.connectorTemplateService.instantiateTemplate(
        req.tenantContext!,
        templateCode,
        body,
      );
      return reply.code(201).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.post('/connectors', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateMerchantConnectorSchema, req.body ?? {});
    const data = await deps.capability.connectorService.createConnector(req.tenantContext!, body as never);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors/parse-http', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const body = parseOrThrow(
      z.object({
        mode: z.enum(['curl', 'openapi']),
        curl: z.string().min(1).optional(),
        openApiSpec: z.unknown().optional(),
      }),
      req.body ?? {},
    );
    const tools =
      body.mode === 'curl' ? [parseCurlCommand(body.curl ?? '')] : parseOpenApiSpec(body.openApiSpec);
    return reply.code(200).send(ApiResult.ok({ tools }, req.traceId));
  });

  // 同域商家端 OAuth 2.1 回调（强校验 ls_sid 登录态防 Login CSRF，注意须注册在 :id 路由之前）
  app.get('/connectors/oauth/callback', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const query = parseOrThrow(
      z.object({
        state: z.string().min(1),
        code: z.string().optional(),
        error: z.string().optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.capability.oauth21Service.handleOAuthCallback({
      ctx: req.tenantContext!,
      trustDomain: 'merchant',
      state: query.state,
      code: query.code,
      error: query.error,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/connectors/auth-requests', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const query = parseOrThrow(
      z.object({
        status: AuthSuspendStatusSchema.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const rows = await withTenantTransaction(deps.db, req.tenantContext!.tenantId, (tx) =>
      capabilityAuthRequestRepository.listByUser(tx, req.tenantContext!.tenantId, req.tenantContext!.userId, query),
    );
    const items = rows.map((r) => ({
      id: r.id,
      connectorId: r.connectorId,
      connectorName: r.connectorName,
      sessionId: r.sessionId,
      runId: r.runId,
      turnId: r.turnId,
      agentCode: r.agentCode,
      toolName: r.toolName,
      rawToolName: r.rawToolName,
      authMode: r.authMode,
      requestedScopes: r.requestedScopes,
      status: r.status,
      isHeadless: r.isHeadless,
      notificationTitle: r.notificationTitle,
      notificationBody: r.notificationBody,
      errorMessage: r.errorMessage,
      expiresAt: r.expiresAt.toISOString(),
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    }));
    return reply.code(200).send(ApiResult.ok({ items }, req.traceId));
  });

  app.get('/connectors/auth-requests/:authRequestId', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const { authRequestId } = parseOrThrow(z.object({ authRequestId: ConnectorAuthRequestIdSchema }), req.params);
    const ctx = req.tenantContext!;
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      capabilityAuthRequestRepository.findById(tx, ctx.tenantId, authRequestId),
    );
    if (!row || row.userId !== ctx.userId) throw AppError.notFound('授权请求不存在');
    const data = { status: row.status, turnId: row.turnId };
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post(
    '/connectors/auth-requests/:authRequestId/complete-key',
    { preHandler: [chatWriteAuth] },
    async (req, reply) => {
      const { authRequestId } = parseOrThrow(z.object({ authRequestId: ConnectorAuthRequestIdSchema }), req.params);
      const data = await deps.capability.oauth21Service.completeApiKeyAuthRequest(req.tenantContext!, authRequestId);
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.post(
    '/connectors/auth-requests/:authRequestId/cancel',
    { preHandler: [chatWriteAuth] },
    async (req, reply) => {
      const { authRequestId } = parseOrThrow(z.object({ authRequestId: ConnectorAuthRequestIdSchema }), req.params);
      const data = await deps.capability.oauth21Service.cancelAuthRequest(req.tenantContext!, authRequestId);
      return reply.code(200).send(ApiResult.ok(data, req.traceId));
    },
  );

  app.get('/connectors/:id', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const data = await deps.capability.connectorService.getConnectorDetail(req.tenantContext!, id);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/connectors/:id', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(UpdateMerchantConnectorSchema, req.body ?? {});
    const data = await deps.capability.connectorService.updateConnector(req.tenantContext!, id, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/connectors/:id', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    await deps.capability.connectorService.softDeleteConnector(req.tenantContext!, id);
    return reply.code(200).send(ApiResult.ok({ deleted: true }, req.traceId));
  });

  app.post('/connectors/:id/sync', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const data = await deps.capability.connectorService.syncConnectorTools(req.tenantContext!, id);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/connectors/:id/installation', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(UpdateInstallationSchema, req.body ?? {});
    await deps.capability.connectorService.updateInstallation(req.tenantContext!, id, body);
    // 安装覆写落库后回读完整 ConnectorDto，避免前端拿到 installation 行导致详情态损坏
    const data = await deps.capability.connectorService.getConnectorDetail(req.tenantContext!, id);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/connectors/:id/credentials', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(UpsertCredentialSchema, req.body ?? {});
    const detail = await deps.capability.connectorService.getConnectorDetail(req.tenantContext!, id);
    if (detail.authScope === 'NONE' || detail.authType === 'NONE' || detail.authType === 'OAUTH_2_1') {
      throw AppError.validation({ id: ['该连接器不支持静态凭证写入'] });
    }
    if (detail.authScope === 'PLATFORM_SHARED') {
      throw AppError.of({
        code: 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN',
        httpStatus: 403,
        message: '平台托管共享凭证仅允许管理端配置',
      });
    }
    if (detail.authScope === 'TENANT_SHARED') {
      assertPermission(req.tenantContext!, 'connector.manage', '仅老板或店长可配置租户共享凭证');
    }
    const data = await deps.capability.credentialVault.upsertStaticCredential(req.tenantContext!, {
      connectorId: id,
      authScope: detail.authScope,
      authType: detail.authType,
      secret: body,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/connectors/:id/credentials', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const detail = await deps.capability.connectorService.getConnectorDetail(req.tenantContext!, id);
    if (detail.authScope === 'NONE') {
      return reply.code(200).send(ApiResult.ok({ revoked: 0 }, req.traceId));
    }
    if (detail.authScope === 'PLATFORM_SHARED') {
      throw AppError.of({
        code: 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN',
        httpStatus: 403,
        message: '平台托管共享凭证仅允许管理端吊销',
      });
    }
    if (detail.authScope === 'TENANT_SHARED') {
      assertPermission(req.tenantContext!, 'connector.manage');
    }
    const revoked = await deps.capability.credentialVault.revokeCredential(req.tenantContext!, {
      connectorId: id,
      authScope: detail.authScope,
    });
    return reply.code(200).send(ApiResult.ok({ revoked }, req.traceId));
  });

  app.post('/connectors/:id/oauth/authorize', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(OAuthAuthorizeSchema, req.body ?? {});
    const detail = await deps.capability.connectorService.getConnectorDetail(req.tenantContext!, id);
    if (detail.authScope === 'PLATFORM_SHARED') {
      throw AppError.of({
        code: 'CONNECTOR_PLATFORM_CREDENTIAL_FORBIDDEN',
        httpStatus: 403,
        message: '平台托管共享凭证仅允许管理端授权',
      });
    }
    if (detail.authScope === 'TENANT_SHARED') {
      assertPermission(req.tenantContext!, 'connector.manage');
    }
    const data = await deps.capability.oauth21Service.buildAuthorizeUrl({
      ctx: req.tenantContext!,
      trustDomain: 'merchant',
      connectorId: id,
      authRequestId: body.authRequestId,
      extraScopes: body.extraScopes,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors/:id/probe', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const data = await deps.capability.connectorService.probeConnector(req.tenantContext!, id);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/connectors/:id/sandbox-run', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const body = parseOrThrow(SandboxRunSchema, req.body ?? {});
    const data = await deps.capability.connectorService.sandboxRunTool(req.tenantContext!, id, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/connectors/:id/audits', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const { id } = parseOrThrow(z.object({ id: ConnectorIdSchema }), req.params);
    const query = parseOrThrow(
      z.object({
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.capability.connectorService.listAudits(req.tenantContext!, id, query);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
