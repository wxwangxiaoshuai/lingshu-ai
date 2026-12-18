import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  HandoffBusPort,
  LeadAttributionQueryPort,
  LeadIngestPort,
  LeadManagementService,
} from '@lingshu/core-domains/lead';
import {
  ApiResult,
  AppError,
  CorrectLeadAttributionBodySchema,
  CreateAttributionRuleBodySchema,
  CreateLeadBodySchema,
  DispatchLeadHandoffBodySchema,
  ImportLeadsCsvBodySchema,
  LeadAttributionRuleIdSchema,
  LeadIdSchema,
  LeadSummaryQuerySchema,
  ListLeadsQuerySchema,
  listRegisteredLeadSourceChannels,
  StoreIdSchema,
  UpdateAttributionRuleBodySchema,
  UpdateLeadProgressBodySchema,
  UpsertLeadRoutingConfigBodySchema,
  type StoreId,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';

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

const LeadIdParamSchema = z.object({ leadId: LeadIdSchema });
const RuleIdParamSchema = z.object({ ruleId: LeadAttributionRuleIdSchema });
const RoutingConfigQuerySchema = z.object({ storeId: StoreIdSchema.optional() });

export interface MerchantLeadRoutesDeps {
  readonly guards: AuthGuards;
  readonly leadIngestPort: LeadIngestPort;
  readonly leadHandoffBus: HandoffBusPort;
  readonly leadAttributionQueryPort: LeadAttributionQueryPort;
  readonly leadManagementService: LeadManagementService;
}

/** 商家端统一线索中心 REST 路由（前缀 /api/v1/merchant，挂载 /leads/*） */
export function registerMerchantLeadRoutes(
  app: FastifyInstance,
  deps: MerchantLeadRoutesDeps,
): void {
  const viewAuth = deps.guards.requireMerchantAuth({
    permission: 'lead.view',
    allowFrozenReadonly: true,
  });
  const followAuth = deps.guards.requireMerchantAuth({
    permission: 'lead.follow',
  });
  const handoffAuth = deps.guards.requireMerchantAuth({
    permission: 'lead.handoff',
  });

  /** 1. 线索分页列表（脱敏 + 可读名称 + 单多店收窄） */
  app.get('/leads', { preHandler: viewAuth }, async (req) => {
    const query = parseOrThrow(ListLeadsQuerySchema, req.query ?? {});
    const data = await deps.leadManagementService.listLeads(req.tenantContext!, query);
    return ApiResult.ok({
      ...data,
      sourceChannels: listRegisteredLeadSourceChannels(),
    }, req.traceId);
  });

  /** 2. 顶部漏斗指标胶囊 + 渠道复盘 ROI 聚合（直连 LeadAttributionQueryPort） */
  app.get('/leads/summary', { preHandler: viewAuth }, async (req) => {
    const query = parseOrThrow(LeadSummaryQuerySchema, req.query ?? {});
    const now = Date.now();
    const dateFromIso =
      query.range === '7d'
        ? new Date(now - 7 * 86_400_000).toISOString()
        : query.range === '30d'
          ? new Date(now - 30 * 86_400_000).toISOString()
          : null;
    const data = await deps.leadAttributionQueryPort.queryAttributionSummary(req.tenantContext!, {
      storeId: query.storeId,
      dateFromIso,
      attributionModel: query.attributionModel,
      groupBy: query.groupBy,
    });
    return ApiResult.ok(data, req.traceId);
  });

  /** 3. 归因规则 CRUD（置于 :leadId 之前防路径参数冲突） */
  app.get('/leads/attribution-rules', { preHandler: viewAuth }, async (req) => {
    const items = await deps.leadManagementService.listAttributionRules(req.tenantContext!);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post('/leads/attribution-rules', { preHandler: handoffAuth }, async (req, reply) => {
    const body = parseOrThrow(CreateAttributionRuleBodySchema, req.body ?? {});
    const created = await deps.leadManagementService.createAttributionRule(req.tenantContext!, body);
    return reply.code(201).send(ApiResult.ok(created, req.traceId));
  });

  app.patch('/leads/attribution-rules/:ruleId', { preHandler: handoffAuth }, async (req) => {
    const { ruleId } = parseOrThrow(RuleIdParamSchema, req.params);
    const body = parseOrThrow(UpdateAttributionRuleBodySchema, req.body ?? {});
    const updated = await deps.leadManagementService.updateAttributionRule(req.tenantContext!, ruleId, body);
    return ApiResult.ok(updated, req.traceId);
  });

  app.delete('/leads/attribution-rules/:ruleId', { preHandler: handoffAuth }, async (req) => {
    const { ruleId } = parseOrThrow(RuleIdParamSchema, req.params);
    await deps.leadManagementService.deleteAttributionRule(req.tenantContext!, ruleId);
    return ApiResult.ok({ deleted: true }, req.traceId);
  });

  /** 4. 自动交接路由与防漏单 SLA 配置 */
  app.get('/leads/routing-config', { preHandler: viewAuth }, async (req) => {
    const q = parseOrThrow(RoutingConfigQuerySchema, req.query ?? {});
    const cfg = await deps.leadManagementService.getRoutingConfig(req.tenantContext!, q.storeId as StoreId | undefined);
    return ApiResult.ok(cfg, req.traceId);
  });

  app.put('/leads/routing-config', { preHandler: handoffAuth }, async (req) => {
    const body = parseOrThrow(UpsertLeadRoutingConfigBodySchema, req.body ?? {});
    const saved = await deps.leadManagementService.upsertRoutingConfig(req.tenantContext!, body);
    return ApiResult.ok(saved, req.traceId);
  });

  /** 5. 手动录入单条线索 */
  app.post('/leads', { preHandler: followAuth }, async (req, reply) => {
    const body = parseOrThrow(CreateLeadBodySchema, req.body ?? {});
    const res = await deps.leadIngestPort.ingestLead(req.tenantContext!, {
      ...body,
      idempotencyKey: body.idempotencyKey ?? `manual:${req.traceId}:${Date.now()}`,
      triggerSource: 'MANUAL_UI',
    });
    return reply.code(201).send(ApiResult.ok(res, req.traceId));
  });

  /** 6. 轻量 CSV 批量导入（上限 500 行，固定 autoHandoff=false） */
  app.post('/leads/import-csv', { preHandler: followAuth }, async (req) => {
    const body = parseOrThrow(ImportLeadsCsvBodySchema, req.body ?? {});
    const res = await deps.leadIngestPort.importLeadsCsv(req.tenantContext!, {
      storeId: body.storeId,
      csvContent: body.csvContent,
      idempotencyPrefix: body.idempotencyPrefix ?? `csv:${req.traceId}`,
    });
    return ApiResult.ok(res, req.traceId);
  });

  /** 7. 线索详情 */
  app.get('/leads/:leadId', { preHandler: viewAuth }, async (req) => {
    const { leadId } = parseOrThrow(LeadIdParamSchema, req.params);
    const detail = await deps.leadManagementService.getLeadDetail(req.tenantContext!, leadId);
    return ApiResult.ok(detail, req.traceId);
  });

  /** 8. 按需解密返回完整手机号（强审计，日志严禁打明文） */
  app.post('/leads/:leadId/reveal-phone', { preHandler: viewAuth }, async (req) => {
    const { leadId } = parseOrThrow(LeadIdParamSchema, req.params);
    const res = await deps.leadManagementService.revealLeadPhone(req.tenantContext!, leadId);
    return ApiResult.ok(res, req.traceId);
  });

  /** 9. 推进线索 6 态/意向/跟进备注/预约/成交额追加/流失或无效原因 */
  app.patch('/leads/:leadId/progress', { preHandler: followAuth }, async (req) => {
    const { leadId } = parseOrThrow(LeadIdParamSchema, req.params);
    const body = parseOrThrow(UpdateLeadProgressBodySchema, req.body ?? {});
    const detail = await deps.leadManagementService.updateLeadProgress(req.tenantContext!, leadId, body);
    return ApiResult.ok(detail, req.traceId);
  });

  /** 10. 人工纠偏归因渠道/门店 */
  app.patch('/leads/:leadId/attribution', { preHandler: handoffAuth }, async (req) => {
    const { leadId } = parseOrThrow(LeadIdParamSchema, req.params);
    const body = parseOrThrow(CorrectLeadAttributionBodySchema, req.body ?? {});
    const detail = await deps.leadManagementService.correctAttribution(req.tenantContext!, leadId, body);
    return ApiResult.ok(detail, req.traceId);
  });

  /** 11. 手动发起交接或工作台降级卡片一键重派（承接 DIRECT_API: lead.retry_handoff） */
  app.post('/leads/:leadId/handoff', { preHandler: handoffAuth }, async (req) => {
    const { leadId } = parseOrThrow(LeadIdParamSchema, req.params);
    const body = parseOrThrow(DispatchLeadHandoffBodySchema, req.body ?? {});
    const res = await deps.leadHandoffBus.dispatchLeadHandoff(req.tenantContext!, {
      leadId,
      targetAgentCode: body.targetAgentCode,
      triggerSource: 'MANUAL_UI',
      sourceSessionId: body.sourceSessionId,
      cardRefId: body.cardRefId,
      idempotencyKey: body.idempotencyKey ?? `retry:${req.traceId}:${Date.now()}`,
    });
    return ApiResult.ok(res, req.traceId);
  });
}
