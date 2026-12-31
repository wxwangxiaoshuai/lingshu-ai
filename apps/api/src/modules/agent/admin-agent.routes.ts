import { SkillDeliveryFields } from '@lingshu/shared';
import { optionalAssetIcon } from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AgentBuiltinToolCodeSchema,
  AgentCircuitBreakerTargetSchema,
  AgentConnectorPolicySchema,
  AgentInteractionModeSchema,
  AgentKbPolicySchema,
  AgentPresetStatusSchema,
  AgentRoleCategorySchema,
  AgentRunIdSchema,
  AgentSkillIdSchema,
  AgentThinkingModeSchema,
  AgentThreadIdSchema,
  AgentTurnIdSchema,
  AgentWorkspaceEntrySchema,
  AiAgentCodeSchema,
  ApiResult,
  AppError,
  BuiltinChatProfileKeySchema,
  ForkEvidenceModeSchema,
  HarnessRunPolicyInputSchema,
  HitlActionOverrideMapSchema,
  SessionIdSchema,
  SkillCategorySchema,
  StoreIdSchema,
  SystemCapabilityPackCodeSchema,
  TenantIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminAgentTestService } from './admin-agent-test.service.js';
import { registerAdminAgentTestRoutes } from './admin-agent-test.routes.js';
import type { AgentOpsService } from './agent-ops.service.js';
import type { AgentPresetService } from './agent-preset.service.js';
import type { AgentSkillService } from './agent-skill.service.js';
import type { AgentSseStreamHub } from './agent-sse-hub.js';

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

const CreatePresetBodySchema = z.object({
  agentCode: AiAgentCodeSchema,
  name: z.string().trim().min(1).max(64),
  description: z.string().trim().max(500).optional(),
  icon: optionalAssetIcon(64),
  category: AgentRoleCategorySchema.optional(),
  systemPrompt: z.string().trim().min(1).max(20_000),
  modelProfileKey: BuiltinChatProfileKeySchema.optional(),
  allowedTools: z.array(AgentBuiltinToolCodeSchema).max(50).optional(),
  featuredSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).nullable().optional(),
  connectorPolicy: AgentConnectorPolicySchema.optional(),
  kbPolicy: AgentKbPolicySchema.optional(),
  delegateTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  handoffTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  boundSkillCodes: z.array(z.string().trim().min(1).max(64)).max(50).nullable().optional(),
  harnessPolicy: HarnessRunPolicyInputSchema.optional(),
  hitlActionOverrides: HitlActionOverrideMapSchema.optional(),
  interactionMode: AgentInteractionModeSchema.optional(),
  delegationPrompt: z.string().trim().max(500).nullable().optional(),
  workspaceEntry: AgentWorkspaceEntrySchema.nullable().optional(),
});

const UpdatePresetBodySchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  description: z.string().trim().max(500).optional(),
  icon: optionalAssetIcon(64),
  category: AgentRoleCategorySchema.optional(),
  status: AgentPresetStatusSchema.optional(),
  interactionMode: AgentInteractionModeSchema.optional(),
  delegationPrompt: z.string().trim().max(500).nullable().optional(),
  workspaceEntry: AgentWorkspaceEntrySchema.nullable().optional(),
});

const CreatePresetVersionBodySchema = z.object({
  systemPrompt: z.string().trim().min(1).max(20_000),
  modelProfileKey: BuiltinChatProfileKeySchema.optional(),
  allowedTools: z.array(AgentBuiltinToolCodeSchema).max(50),
  featuredSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).nullable().optional(),
  connectorPolicy: AgentConnectorPolicySchema.optional(),
  kbPolicy: AgentKbPolicySchema.optional(),
  delegateTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  handoffTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  boundSkillCodes: z.array(z.string().trim().min(1).max(64)).max(50).nullable().optional(),
  harnessPolicy: HarnessRunPolicyInputSchema.optional(),
  hitlActionOverrides: HitlActionOverrideMapSchema.optional(),
  changeNote: z.string().trim().max(300).optional(),
  createIdempotencyKey: z.string().trim().min(4).max(128).optional(),
  cloneFromVersion: z.number().int().positive().optional(),
});

const UpdateDraftVersionBodySchema = z.object({
  expectedRevision: z.number().int().positive(),
  systemPrompt: z.string().trim().min(1).max(20_000).optional(),
  modelProfileKey: BuiltinChatProfileKeySchema.optional(),
  allowedTools: z.array(AgentBuiltinToolCodeSchema).max(50).optional(),
  featuredSkillCodes: z.array(z.string().trim().min(1).max(64)).max(10).nullable().optional(),
  connectorPolicy: AgentConnectorPolicySchema.optional(),
  kbPolicy: AgentKbPolicySchema.optional(),
  delegateTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  handoffTargetCodes: z.array(AiAgentCodeSchema).max(100).nullable().optional(),
  boundSkillCodes: z.array(z.string().trim().min(1).max(64)).max(50).nullable().optional(),
  harnessPolicy: HarnessRunPolicyInputSchema.optional(),
  hitlActionOverrides: HitlActionOverrideMapSchema.optional(),
  changeNote: z.string().trim().max(300).optional(),
});

const PublishVersionBodySchema = z.object({
  expectedRevision: z.number().int().positive().optional(),
  expectedPublishedVersion: z.number().int().positive().nullable().optional(),
});

const CanaryBodySchema = z.object({
  canaryPercent: z.number().int().min(0).max(100),
  canaryTenantIds: z.array(TenantIdSchema).max(200).optional(),
  disable: z.boolean().optional(),
  cloneToDraft: z.boolean().optional(),
  expectedRevision: z.number().int().positive().optional(),
});

const CreatePlatformSkillBodySchema = z.object({
  skillCode: z.string().trim().regex(/^[a-z][a-z0-9_-]{1,63}$/, 'skillCode 格式无效'),
  scope: z.enum(['PLATFORM', 'INDUSTRY']),
  category: SkillCategorySchema.optional(),
  industryCode: z.string().trim().min(1).max(64).nullable().optional(),
  title: z.string().trim().min(1).max(100),
  icon: optionalAssetIcon(),
  summary: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(20_000),
  starterPrompt: z.string().trim().max(500).nullable().optional(),
  ...SkillDeliveryFields,
  requiredConnectors: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  requiredTools: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  requiredSystemPacks: z.array(SystemCapabilityPackCodeSchema).max(20).optional(),
  targetAgentCodes: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  locked: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const UpdatePlatformSkillBodySchema = z.object({
  category: SkillCategorySchema.optional(),
  title: z.string().trim().min(1).max(100).optional(),
  icon: optionalAssetIcon(),
  summary: z.string().trim().min(1).max(300).optional(),
  content: z.string().trim().min(1).max(20_000).optional(),
  starterPrompt: z.string().trim().max(500).nullable().optional(),
  expectedUpdatedAt: z.string().datetime().optional(),
  ...SkillDeliveryFields,
  requiredConnectors: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  requiredTools: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  requiredSystemPacks: z.array(SystemCapabilityPackCodeSchema).max(20).optional(),
  targetAgentCodes: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
  locked: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

const ForkBodySchema = z
  .object({
    tenantId: TenantIdSchema,
    turnId: AgentTurnIdSchema.optional(),
    threadId: AgentThreadIdSchema.optional(),
    fromStepSeq: z.number().int().min(0).optional(),
    fromStepIndex: z.number().int().min(0).optional(),
    evidenceMode: ForkEvidenceModeSchema.optional().default('PINNED_EVIDENCE'),
    presetVersion: z.number().int().positive().optional(),
    thinkingMode: AgentThinkingModeSchema.optional(),
    overrideUserText: z.string().trim().max(4000).optional(),
  })
  .refine((v) => v.fromStepSeq !== undefined || v.fromStepIndex !== undefined, {
    message: '必须提供 fromStepSeq 或 fromStepIndex',
    path: ['fromStepSeq'],
  });

const AdminSessionsQuerySchema = z.object({
  tenantKeyword: z.string().trim().max(80).optional(),
  tenantId: TenantIdSchema.optional(),
  storeId: StoreIdSchema.optional(),
  agentCode: z.string().trim().min(1).max(64).optional(),
  toolName: z.string().trim().min(1).max(128).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  hasDelegation: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasHandoff: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasError: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  hasActiveRun: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  traceId: z.string().trim().max(128).optional(),
  sessionId: SessionIdSchema.optional(),
  from: z.string().datetime(),
  to: z.string().datetime(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
});

const ObservabilityQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  granularity: z.enum(['hour', 'day']).default('day'),
  tenantId: TenantIdSchema.optional(),
  agentCode: z.string().trim().min(1).max(64).optional(),
  presetVersion: z.coerce.number().int().positive().optional(),
  storeId: StoreIdSchema.optional(),
});

const KillRunBodySchema = z.object({
  tenantId: TenantIdSchema,
  reason: z.string().trim().min(1).max(300),
});

const CircuitBreakerPutBodySchema = z.object({
  targetType: AgentCircuitBreakerTargetSchema,
  targetId: z.string().trim().min(1).max(64),
  enabled: z.boolean(),
  reason: z.string().trim().min(1).max(300),
  ttlSeconds: z.number().int().min(10).max(86_400 * 30).optional(),
});

/** 注册管理端 Agent Control Plane 路由（Preset/版本灰度、平台/行业 Skill、回放/Fork、4 维观测与 Kill Switch） */
export function registerAdminAgentRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly presetService: AgentPresetService;
    readonly skillService: AgentSkillService;
    readonly opsService: AgentOpsService;
    readonly testService?: AdminAgentTestService;
    readonly sseHub?: AgentSseStreamHub;
  },
): void {
  const readAuth = deps.guards.requireAdminAuth({ permission: 'admin.agent.read' });
  const manageAuth = deps.guards.requireAdminAuth({ permission: 'admin.agent.manage' });

  app.get('/agent/chat-routing-profiles', { preHandler: [readAuth] }, async (req, reply) => {
    const data = await deps.presetService.listChatRoutingProfiles();
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/hitl-action-catalog', { preHandler: [readAuth] }, async (req, reply) => {
    const data = await deps.presetService.getHitlActionCatalog();
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/presets', { preHandler: [readAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({
        status: AgentPresetStatusSchema.optional(),
        category: AgentRoleCategorySchema.optional(),
        keyword: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.presetService.listPresetsAdmin(q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/presets/:agentCode', { preHandler: [readAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const data = await deps.presetService.getPresetDetail(agentCode);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/presets', { preHandler: [manageAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreatePresetBodySchema, req.body ?? {});
    const data = await deps.presetService.createPreset(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/presets/:agentCode', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const body = parseOrThrow(UpdatePresetBodySchema, req.body ?? {});
    const data = await deps.presetService.updatePreset(req.tenantContext!, agentCode, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/presets/:agentCode', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const data = await deps.presetService.deletePreset(req.tenantContext!, agentCode);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/presets/:agentCode/versions', { preHandler: [readAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const data = await deps.presetService.listVersions(agentCode);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/presets/:agentCode/versions', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const body = parseOrThrow(CreatePresetVersionBodySchema, req.body ?? {});
    const data = await deps.presetService.createVersion(req.tenantContext!, agentCode, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/presets/:agentCode/versions/:version', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode, version } = parseOrThrow(
      z.object({ agentCode: AiAgentCodeSchema, version: z.coerce.number().int().positive() }),
      req.params,
    );
    const body = parseOrThrow(UpdateDraftVersionBodySchema, req.body ?? {});
    const data = await deps.presetService.updateDraftVersion(req.tenantContext!, agentCode, version, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/presets/:agentCode/versions/:version', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode, version } = parseOrThrow(
      z.object({ agentCode: AiAgentCodeSchema, version: z.coerce.number().int().positive() }),
      req.params,
    );
    const q = parseOrThrow(
      z.object({ expectedRevision: z.coerce.number().int().positive().optional() }),
      req.query ?? {},
    );
    const data = await deps.presetService.deleteDraftVersion(
      req.tenantContext!,
      agentCode,
      version,
      q.expectedRevision,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/presets/:agentCode/versions/:version/publish', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode, version } = parseOrThrow(
      z.object({ agentCode: AiAgentCodeSchema, version: z.coerce.number().int().positive() }),
      req.params,
    );
    const body = parseOrThrow(PublishVersionBodySchema, req.body ?? {});
    const data = await deps.presetService.publishVersion(req.tenantContext!, agentCode, version, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/presets/:agentCode/versions/:version/canary', { preHandler: [manageAuth] }, async (req, reply) => {
    const { agentCode, version } = parseOrThrow(
      z.object({ agentCode: AiAgentCodeSchema, version: z.coerce.number().int().positive() }),
      req.params,
    );
    const body = parseOrThrow(CanaryBodySchema, req.body ?? {});
    const data = await deps.presetService.configureCanary(req.tenantContext!, agentCode, {
      version: body.disable ? null : version,
      canaryPercent: body.canaryPercent,
      canaryTenantIds: body.canaryTenantIds,
      disable: body.disable,
      cloneToDraft: body.cloneToDraft,
      expectedRevision: body.expectedRevision,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  if (deps.testService) {
    registerAdminAgentTestRoutes(app, {
      guards: deps.guards,
      testService: deps.testService,
      sseHub: deps.sseHub,
    });
  }

  app.get('/agent/skills', { preHandler: [readAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({
        scope: z.enum(['PLATFORM', 'INDUSTRY']).optional(),
        industryCode: z.string().trim().min(1).max(64).optional(),
        keyword: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.skillService.listPlatformSkills(q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/skills', { preHandler: [manageAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreatePlatformSkillBodySchema, req.body ?? {});
    const data = await deps.skillService.createPlatformSkill(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/skills/:skillId/references', { preHandler: [readAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const data = await deps.skillService.getPlatformSkillReferences(skillId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/skills/:skillId', { preHandler: [manageAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const body = parseOrThrow(UpdatePlatformSkillBodySchema, req.body ?? {});
    const data = await deps.skillService.updatePlatformSkill(req.tenantContext!, skillId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/skills/:skillId', { preHandler: [manageAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const data = await deps.skillService.deletePlatformSkill(req.tenantContext!, skillId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions', { preHandler: [readAuth] }, async (req, reply) => {
    const q = parseOrThrow(AdminSessionsQuerySchema, req.query ?? {});
    const { items, total } = await deps.opsService.listAdminSessions({
      tenantKeyword: q.tenantKeyword,
      tenantId: q.tenantId,
      storeId: q.storeId,
      agentCode: q.agentCode,
      toolName: q.toolName,
      status: q.status,
      hasDelegation: q.hasDelegation,
      hasHandoff: q.hasHandoff,
      hasError: q.hasError,
      hasActiveRun: q.hasActiveRun,
      traceId: q.traceId,
      sessionId: q.sessionId,
      from: new Date(q.from),
      to: new Date(q.to),
      page: q.page,
      pageSize: q.pageSize,
    });
    return reply.code(200).send(
      ApiResult.ok({ items, total, page: q.page, pageSize: q.pageSize }, req.traceId),
    );
  });

  app.get('/agent/sessions/:sessionId/replay', { preHandler: [readAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const { tenantId, turnId } = parseOrThrow(
      z.object({ tenantId: TenantIdSchema, turnId: AgentTurnIdSchema.optional() }),
      req.query ?? {},
    );
    const data = await deps.opsService.getSessionReplay(req.tenantContext!, tenantId, sessionId, turnId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/sessions/:sessionId/fork', { preHandler: [manageAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const body = parseOrThrow(ForkBodySchema, req.body ?? {});
    const data = await deps.opsService.forkSessionSandbox(req.tenantContext!, { sessionId, ...body });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/sessions/:sessionId/export', { preHandler: [manageAuth] }, async (req, reply) => {
    const { sessionId } = parseOrThrow(z.object({ sessionId: SessionIdSchema }), req.params);
    const { tenantId } = parseOrThrow(
      z.object({ tenantId: TenantIdSchema, format: z.enum(['jsonl']).default('jsonl') }),
      req.query ?? {},
    );
    const exported = await deps.opsService.exportSessionJsonl(req.tenantContext!, tenantId, sessionId);
    return reply
      .code(200)
      .header('content-type', 'application/x-ndjson; charset=utf-8')
      .header('content-disposition', `attachment; filename="${exported.fileName}"`)
      .send(exported.ndjson);
  });

  app.get('/agent/observability', { preHandler: [readAuth] }, async (req, reply) => {
    const q = parseOrThrow(ObservabilityQuerySchema, req.query ?? {});
    const data = await deps.opsService.queryObservability({
      from: new Date(q.from),
      to: new Date(q.to),
      granularity: q.granularity,
      tenantId: q.tenantId,
      agentCode: q.agentCode,
      presetVersion: q.presetVersion,
      storeId: q.storeId,
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/runs/:runId/kill', { preHandler: [manageAuth] }, async (req, reply) => {
    const { runId } = parseOrThrow(z.object({ runId: AgentRunIdSchema }), req.params);
    const body = parseOrThrow(KillRunBodySchema, req.body ?? {});
    const data = await deps.opsService.killRun(req.tenantContext!, { runId, ...body });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/circuit-breakers', { preHandler: [readAuth] }, async (req, reply) => {
    const data = await deps.opsService.listActiveCircuitBreakers();
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/circuit-breaker', { preHandler: [readAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({ targetType: AgentCircuitBreakerTargetSchema, targetId: z.string().trim().min(1).max(64) }),
      req.query ?? {},
    );
    const data = await deps.opsService.getCircuitBreaker(q.targetType, q.targetId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/agent/circuit-breaker', { preHandler: [manageAuth] }, async (req, reply) => {
    const body = parseOrThrow(CircuitBreakerPutBodySchema, req.body ?? {});
    const data = await deps.opsService.setCircuitBreaker(req.tenantContext!, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
