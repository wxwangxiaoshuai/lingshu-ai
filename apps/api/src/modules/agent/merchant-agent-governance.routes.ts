import { SkillDeliveryFields } from '@lingshu/shared';
import { optionalAssetIcon } from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AgentLedgerEntryIdSchema,
  AgentSkillIdSchema,
  AiAgentCodeSchema,
  ApiResult,
  AppError,
  BUSINESS_PROFILE_KEYS,
  ConnectorIdSchema,
  HitlApprovalIdSchema,
  HitlApprovalStatusSchema,
  KbIdSchema,
  MerchantSkillCategorySchema,
  SessionIdSchema,
  StoreIdSchema,
  TenantAgentMemoryIdSchema,
  TenantAgentMemoryScopeSchema,
  ViralApprovalIdSchema,
  type HitlApprovalId,
  type ViralApprovalId,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AgentDossierService } from './agent-dossier.service.js';
import type { AgentHitlService } from './agent-hitl.service.js';
import type { AgentMemoryService } from './agent-memory.service.js';
import type { AgentMediaCancelService } from './agent-media-cancel.service.js';
import type { AgentPresetService } from './agent-preset.service.js';
import type { AgentSkillService } from './agent-skill.service.js';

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

const DecideApprovalBodySchema = z.object({
  decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
  editedArgs: z.record(z.unknown()).optional(),
  reason: z.string().trim().max(2000).optional(),
  rememberPreference: z.boolean().optional(),
  autoApproveFuture: z.boolean().optional(),
  preferenceSummary: z.string().trim().max(500).optional(),
  preferenceScope: TenantAgentMemoryScopeSchema.optional(),
  idempotencyKey: z.string().trim().min(4).max(128),
});

const PutProgressiveTrustBodySchema = z.object({
  storeId: StoreIdSchema.optional(),
  agentCode: AiAgentCodeSchema,
  actionType: z.string().trim().min(1).max(100),
  upgradedToAuto: z.boolean(),
});

const CreateTenantSkillBodySchema = z.object({
  skillCode: z.string().trim().regex(/^[a-z][a-z0-9_-]{1,63}$/, 'skillCode 格式无效'),
  category: MerchantSkillCategorySchema.optional(),
  title: z.string().trim().min(1).max(100),
  icon: optionalAssetIcon(),
  summary: z.string().trim().min(1).max(300),
  content: z.string().trim().min(1).max(10_000),
  ...SkillDeliveryFields,
  requiredConnectors: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  requiredTools: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  assignedAgentCodes: z.array(AiAgentCodeSchema).max(50).optional(),
  pinnedAgentCodes: z.array(AiAgentCodeSchema).max(50).optional(),
  enabled: z.boolean().optional(),
});

const UpdateTenantSkillBodySchema = z.object({
  category: MerchantSkillCategorySchema.optional(),
  title: z.string().trim().min(1).max(100).optional(),
  icon: optionalAssetIcon(),
  summary: z.string().trim().min(1).max(300).optional(),
  content: z.string().trim().min(1).max(10_000).optional(),
  expectedUpdatedAt: z.string().datetime().optional(),
  ...SkillDeliveryFields,
  requiredConnectors: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  requiredTools: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
  assignedAgentCodes: z.array(AiAgentCodeSchema).max(50).optional(),
  pinnedAgentCodes: z.array(AiAgentCodeSchema).max(50).optional(),
  enabled: z.boolean().optional(),
});

const UpdateAgentBindingBodySchema = z
  .object({
    boundKbIds: z.array(KbIdSchema).max(100).optional(),
    boundConnectorIds: z.array(ConnectorIdSchema).max(100).nullable().optional(),
  })
  .refine((v) => v.boundKbIds !== undefined || v.boundConnectorIds !== undefined, {
    message: '至少提供 boundKbIds 或 boundConnectorIds 之一',
  });

const CreateMemoryBodySchema = z.object({
  scope: TenantAgentMemoryScopeSchema,
  storeId: StoreIdSchema.optional(),
  category: z.enum(['TONE', 'TABOO', 'HABIT', 'PROFILE']),
  agentCode: AiAgentCodeSchema.nullable().optional(),
  memoryKey: z.string().trim().min(1).max(100),
  content: z.string().trim().min(1).max(2000),
  weight: z.number().int().min(0).max(1000).optional(),
  enabled: z.boolean().optional(),
});

const UpdateMemoryBodySchema = z.object({
  content: z.string().trim().min(1).max(2000).optional(),
  weight: z.number().int().min(0).max(1000).optional(),
  enabled: z.boolean().optional(),
});

const UpsertBusinessProfileBodySchema = z.object({
  scope: z.enum(['TENANT', 'STORE']),
  storeId: StoreIdSchema.nullable().optional(),
  fields: z.record(z.enum(BUSINESS_PROFILE_KEYS), z.string().max(400).nullable()),
});

/** 注册商家端 Agent 治理路由（可用员工、HITL 审批裁决、渐进授权、私有技能、L3 偏好记忆） */
export function registerMerchantAgentGovernanceRoutes(
  app: FastifyInstance,
  deps: {
    readonly guards: AuthGuards;
    readonly presetService: AgentPresetService;
    readonly dossierService?: AgentDossierService;
    readonly hitlService: AgentHitlService;
    readonly skillService: AgentSkillService;
    readonly memoryService: AgentMemoryService;
    readonly mediaCancelService?: AgentMediaCancelService;
  },
): void {
  const chatReadAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', allowFrozenReadonly: true });
  const chatWriteAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', isWriteAction: true });
  const configManageAuth = deps.guards.requireMerchantAuth({ permission: 'agent.config.manage', isWriteAction: true });
  const configReadAuth = deps.guards.requireMerchantAuth({ permission: 'agent.config.manage', allowFrozenReadonly: true });

  app.get('/agent/presets', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const data = deps.dossierService
      ? await deps.dossierService.listTeamDirectoryForMerchant(req.tenantContext!)
      : await deps.presetService.listVisiblePresetsForMerchant(req.tenantContext!);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/presets/:agentCode/dossier', { preHandler: [chatReadAuth] }, async (req, reply) => {
    if (!deps.dossierService) {
      throw AppError.internal('档案服务未就绪');
    }
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const data = await deps.dossierService.getAgentDossierForMerchant(req.tenantContext!, agentCode);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/agent/presets/:agentCode/binding', { preHandler: [configManageAuth] }, async (req, reply) => {
    if (!deps.dossierService) {
      throw AppError.internal('绑定服务未就绪');
    }
    const { agentCode } = parseOrThrow(z.object({ agentCode: AiAgentCodeSchema }), req.params);
    const body = parseOrThrow(UpdateAgentBindingBodySchema, req.body ?? {});
    const data = await deps.dossierService.updateAgentBindingForMerchant(
      req.tenantContext!,
      agentCode,
      body,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/approvals', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({
        status: HitlApprovalStatusSchema.optional(),
        sessionId: SessionIdSchema.optional(),
        storeId: StoreIdSchema.optional(),
        keyword: z.string().trim().min(1).max(100).optional(),
        sort: z.enum(['created_desc', 'expires_asc']).optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.hitlService.listApprovals(req.tenantContext!, q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  // 静态路由置于参数路由之前（F-09），专供 30s 轻量角标轮询与首屏脉搏计数
  app.get('/agent/approvals/pending-count', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const data = await deps.hitlService.getPendingCount(req.tenantContext!);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  const AnyApprovalIdSchema = z.union([HitlApprovalIdSchema, ViralApprovalIdSchema]);

  app.get('/agent/approvals/:approvalId', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const { approvalId } = parseOrThrow(z.object({ approvalId: AnyApprovalIdSchema }), req.params);
    const data = await deps.hitlService.getApproval(req.tenantContext!, approvalId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/approvals/:approvalId/decide', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { approvalId } = parseOrThrow(z.object({ approvalId: AnyApprovalIdSchema }), req.params);
    const body = parseOrThrow(DecideApprovalBodySchema, req.body ?? {});
    const data = String(approvalId).startsWith('vapp_')
      ? await deps.hitlService.decideViralApproval(req.tenantContext!, approvalId as ViralApprovalId, body)
      : await deps.hitlService.decideApproval(req.tenantContext!, approvalId as HitlApprovalId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/progressive-trust', { preHandler: [configReadAuth] }, async (req, reply) => {
    const q = parseOrThrow(z.object({ storeId: StoreIdSchema.optional() }), req.query ?? {});
    const data = await deps.memoryService.listProgressiveTrust(req.tenantContext!, q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/agent/progressive-trust', { preHandler: [configManageAuth] }, async (req, reply) => {
    const body = parseOrThrow(PutProgressiveTrustBodySchema, req.body ?? {});
    const data = await deps.memoryService.setProgressiveTrust(req.tenantContext!, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/skills', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({
        includeOfficial: z
          .enum(['true', 'false'])
          .transform((v) => v === 'true')
          .optional(),
        enabledOnly: z
          .enum(['true', 'false'])
          .transform((v) => v === 'true')
          .optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.skillService.listTenantSkills(req.tenantContext!, q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/skills', { preHandler: [configManageAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateTenantSkillBodySchema, req.body ?? {});
    const data = await deps.skillService.createTenantSkill(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/skills/:skillId/references', { preHandler: [configReadAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const data = await deps.skillService.getTenantSkillReferences(req.tenantContext!, skillId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/skills/:skillId', { preHandler: [configManageAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const body = parseOrThrow(UpdateTenantSkillBodySchema, req.body ?? {});
    const data = await deps.skillService.updateTenantSkill(req.tenantContext!, skillId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/skills/:skillId', { preHandler: [configManageAuth] }, async (req, reply) => {
    const { skillId } = parseOrThrow(z.object({ skillId: AgentSkillIdSchema }), req.params);
    const data = await deps.skillService.deleteTenantSkill(req.tenantContext!, skillId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/business-profile', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const q = parseOrThrow(z.object({ storeId: StoreIdSchema.optional() }), req.query ?? {});
    const data = await deps.memoryService.getBusinessProfile(req.tenantContext!, q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.put('/agent/business-profile', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const body = parseOrThrow(UpsertBusinessProfileBodySchema, req.body ?? {});
    const data = await deps.memoryService.upsertBusinessProfile(req.tenantContext!, {
      scope: body.scope,
      storeId: body.storeId ?? null,
      fields: body.fields,
      sourceType: 'MANUAL',
    });
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/agent/memories', { preHandler: [chatReadAuth] }, async (req, reply) => {
    const q = parseOrThrow(
      z.object({
        scope: TenantAgentMemoryScopeSchema.optional(),
        storeId: StoreIdSchema.optional(),
        category: z.enum(['TONE', 'TABOO', 'HABIT', 'PROFILE']).optional(),
      }),
      req.query ?? {},
    );
    const data = await deps.memoryService.listMemories(req.tenantContext!, q);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/memories/:memoryId/undo-personal', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { memoryId } = parseOrThrow(z.object({ memoryId: TenantAgentMemoryIdSchema }), req.params);
    const data = await deps.memoryService.undoPersonalPreference(req.tenantContext!, memoryId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/memories', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const body = parseOrThrow(CreateMemoryBodySchema, req.body ?? {});
    const data = await deps.memoryService.createMemory(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/agent/memories/:memoryId', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { memoryId } = parseOrThrow(z.object({ memoryId: TenantAgentMemoryIdSchema }), req.params);
    const body = parseOrThrow(UpdateMemoryBodySchema, req.body ?? {});
    const data = await deps.memoryService.updateMemory(req.tenantContext!, memoryId, body);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/agent/memories/:memoryId', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    const { memoryId } = parseOrThrow(z.object({ memoryId: TenantAgentMemoryIdSchema }), req.params);
    const data = await deps.memoryService.deleteMemory(req.tenantContext!, memoryId);
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/agent/media-jobs/:executionId/cancel', { preHandler: [chatWriteAuth] }, async (req, reply) => {
    if (!deps.mediaCancelService) {
      throw AppError.of({
        code: 'AGENT_WORKER_UNAVAILABLE',
        httpStatus: 503,
        message: '媒资任务取消服务暂不可用',
      });
    }
    const { executionId } = parseOrThrow(
      z.object({ executionId: AgentLedgerEntryIdSchema }),
      req.params,
    );
    const body = parseOrThrow(
      z.object({ idempotencyKey: z.string().trim().min(4).max(128).optional() }),
      req.body ?? {},
    );
    const headerIdem = req.headers['idempotency-key'];
    const idempotencyKey =
      body.idempotencyKey ??
      (Array.isArray(headerIdem) ? headerIdem[0] : headerIdem) ??
      `${executionId}:cancel`;
    const data = await deps.mediaCancelService.cancelMediaGenerationJob(
      req.tenantContext!,
      executionId,
      idempotencyKey,
    );
    return reply.code(200).send(ApiResult.ok(data, req.traceId));
  });
}
