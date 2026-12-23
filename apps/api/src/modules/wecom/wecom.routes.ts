import type { FastifyInstance } from 'fastify';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  creditRepository,
  leadRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomIdentityRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ApiResult,
  AppError,
  BindScrmMemberBodySchema,
  CreateScrmChannelEntryBodySchema,
  ListScrmChannelEntriesQuerySchema,
  ListScrmSessionsQuerySchema,
  ListScrmTagsQuerySchema,
  ProbeWecomConnectionBodySchema,
  SaveWecomConnectionBodySchema,
  UpdateScrmChannelEntryBodySchema,
  UpdateScrmHandoffKeywordsBodySchema,
  UpdateScrmKfAccountBodySchema,
  UpdateScrmTagMappingsBodySchema,
  UpdateScrmTagPolicyBodySchema,
  UpdateScrmWelcomeRuleBodySchema,
  WecomChannelEntryIdSchema,
  WecomKfAccountIdSchema,
  WecomMemberIdSchema,
  WecomSessionIdSchema,
  type PlanCode,
  type TenantContext,
} from '@lingshu/shared';
import type {
  createWecomChannelEntryService,
  createWecomConnectionService,
  createWecomHandoffMuteService,
  createWecomRulesService,
} from '@lingshu/core-domains/wecom';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface WecomScrmRoutesDeps {
  readonly db: LingShuDb;
  readonly guards: AuthGuards;
  readonly connectionService: ReturnType<typeof createWecomConnectionService>;
  readonly rulesService: ReturnType<typeof createWecomRulesService>;
  readonly channelEntryService: ReturnType<typeof createWecomChannelEntryService>;
  readonly handoffMuteService: ReturnType<typeof createWecomHandoffMuteService>;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
}

/** 商家端「私域中心」(/scrm) REST API 路由注册（全写路由强制权限与门店归属守卫） */
export function registerWecomScrmRoutes(app: FastifyInstance, deps: WecomScrmRoutesDeps): void {
  const { guards } = deps;

  app.get('/scrm/overview', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const planCode = await deps.getTenantPlanCode(ctx);
    const entitlements = getWecomPlanEntitlements(planCode);
    const storeIds = ctx.role !== 'tenant_owner' && ctx.storeId ? [ctx.storeId] : undefined;

    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
      const counts = await wecomSessionRepository.countByHostState(tx, ctx.tenantId, storeIds);
      const enabledCodes = conn
        ? await wecomChannelEntryRepository.countEnabled(tx, ctx.tenantId, conn.id)
        : 0;
      const creditAcc = await creditRepository.findAccount(tx, ctx.tenantId);
      return {
        planCode,
        isTrialSandbox: !entitlements.allowRealBinding,
        connectionStatus: conn?.status ?? 'DISCONNECTED',
        corpName: conn?.corpName ?? null,
        aiHostedCount: counts.aiHosted,
        pendingHumanCount: counts.pendingHuman,
        humanActiveCount: counts.humanActive,
        enabledChannelCodeCount: enabledCodes,
        maxChannelCodes: entitlements.maxChannelCodes,
        overdraftUsedPoints: creditAcc?.overdraftPoints ?? 0,
        emergencyOverdraftLimitPoints: entitlements.emergencyOverdraftLimitPoints,
      };
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.get('/scrm/sessions', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const query = ListScrmSessionsQuerySchema.parse(req.query);
    const storeIds =
      ctx.role !== 'tenant_owner' && ctx.storeId
        ? [ctx.storeId]
        : query.storeId
          ? [query.storeId]
          : undefined;

    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const list = await wecomSessionRepository.list(tx, ctx.tenantId, {
        filter: query.filter,
        storeIds,
        page: query.page,
        pageSize: query.pageSize,
      });
      const identityIds = [...new Set(list.items.map((s) => s.contactIdentityId))];
      const identities = await wecomIdentityRepository.findByIds(tx, ctx.tenantId, identityIds);
      const identityMap = new Map(identities.map((id) => [id.id, id]));
      const enriched = list.items.map((s) => {
        const identity = identityMap.get(s.contactIdentityId);
        return {
          ...s,
          customerNickname: identity?.nickname ?? '微信客户',
          customerAvatarUrl: identity?.avatarUrl ?? null,
          externalUserDisplayId: identity?.kfExternalUserId ?? identity?.contactExternalUserId ?? null,
        };
      });
      return { items: enriched, total: list.total, page: query.page, pageSize: query.pageSize };
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.get('/scrm/sessions/:sessionId', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { sessionId } = req.params as { sessionId: string };
    const parsedId = WecomSessionIdSchema.parse(sessionId);

    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const session = await wecomSessionRepository.findById(tx, ctx.tenantId, parsedId);
      if (!session) throw AppError.of({ code: 'WECOM_SESSION_NOT_FOUND', httpStatus: 404, message: '未找到会话' });
      if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== session.storeId) {
        throw AppError.forbidden('无权查看其他门店私域会话');
      }
      const [identity, messages, lead] = await Promise.all([
        wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId),
        wecomMessageRepository.listBySession(tx, ctx.tenantId, parsedId, 100),
        session.leadId ? leadRepository.findById(tx, ctx.tenantId, session.leadId) : Promise.resolve(null),
      ]);
      return {
        session,
        identity,
        messages,
        leadSummary: lead
          ? {
              id: lead.id,
              customerName: lead.customerName,
              status: lead.status,
              intentLevel: lead.intentLevel,
              lastTouchIntentTag: lead.lastTouchIntentTag,
              firstTouchChannel: lead.firstTouchChannel,
            }
          : null,
      };
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.post(
    '/scrm/sessions/:sessionId/takeover',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.follow', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const planCode = await deps.getTenantPlanCode(ctx);
      if (!getWecomPlanEntitlements(planCode).allowRealBinding) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持真实接管操作' });
      }
      const { sessionId } = req.params as { sessionId: string };
      const parsedId = WecomSessionIdSchema.parse(sessionId);
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const session = await wecomSessionRepository.findById(tx, ctx.tenantId, parsedId);
        if (!session) throw AppError.of({ code: 'WECOM_SESSION_NOT_FOUND', httpStatus: 404, message: '未找到会话' });
        if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== session.storeId) {
          throw AppError.forbidden('无权接管其他门店会话');
        }
      });
      await deps.handoffMuteService.triggerHandoffToHuman(ctx, {
        sessionId: parsedId,
        reason: '商家在私域中心主动暂停 AI 人工接管',
        triggerSource: 'MANUAL_TAKEOVER',
      });
      return ApiResult.ok({ ok: true }, ctx.traceId);
    },
  );

  app.post(
    '/scrm/sessions/:sessionId/handback',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.follow', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const planCode = await deps.getTenantPlanCode(ctx);
      if (!getWecomPlanEntitlements(planCode).allowRealBinding) {
        throw AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '体验版不支持真实托管操作' });
      }
      const { sessionId } = req.params as { sessionId: string };
      const res = await deps.handoffMuteService.handbackToAi(ctx, WecomSessionIdSchema.parse(sessionId));
      return ApiResult.ok(res, ctx.traceId);
    },
  );

  app.get('/scrm/channel-entries', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const query = ListScrmChannelEntriesQuerySchema.parse(req.query);
    const items = await deps.channelEntryService.listEntries(ctx, query);
    return ApiResult.ok({ items }, ctx.traceId);
  });

  app.post('/scrm/channel-entries', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = CreateScrmChannelEntryBodySchema.parse(req.body);
    const created = await deps.channelEntryService.createEntry(ctx, body);
    return ApiResult.ok(created, ctx.traceId);
  });

  app.patch('/scrm/channel-entries/:id', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { id } = req.params as { id: string };
    const body = UpdateScrmChannelEntryBodySchema.parse(req.body);
    const updated = await deps.channelEntryService.updateEntry(ctx, WecomChannelEntryIdSchema.parse(id), body);
    return ApiResult.ok(updated, ctx.traceId);
  });

  app.post('/scrm/channel-entries/:id/disable', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { id } = req.params as { id: string };
    const disabled = await deps.channelEntryService.disableEntry(ctx, WecomChannelEntryIdSchema.parse(id));
    return ApiResult.ok(disabled, ctx.traceId);
  });

  app.get('/scrm/connection', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const summary = await deps.connectionService.getConnectionSummary(ctx);
    return ApiResult.ok(summary, ctx.traceId);
  });

  app.post('/scrm/connection/probe', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = ProbeWecomConnectionBodySchema.parse(req.body);
    const res = await deps.connectionService.probeConnection(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.put('/scrm/connection', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = SaveWecomConnectionBodySchema.parse(req.body);
    const res = await deps.connectionService.saveConnection(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.delete('/scrm/connection', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    await deps.connectionService.disconnectConnection(ctx);
    return ApiResult.ok({ ok: true }, ctx.traceId);
  });

  app.post('/scrm/connection/sync-resources', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const res = await deps.connectionService.syncResources(ctx);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.patch('/scrm/kf-accounts/:id', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { id } = req.params as { id: string };
    const body = UpdateScrmKfAccountBodySchema.parse(req.body);
    const res = await deps.connectionService.updateKfAccount(ctx, WecomKfAccountIdSchema.parse(id), body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.patch('/scrm/members/:id/bind', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { id } = req.params as { id: string };
    const body = BindScrmMemberBodySchema.parse(req.body);
    const res = await deps.connectionService.bindMember(ctx, WecomMemberIdSchema.parse(id), body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.put('/scrm/rules/welcome', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = UpdateScrmWelcomeRuleBodySchema.parse(req.body);
    const res = await deps.rulesService.updateWelcomeRule(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.put('/scrm/rules/handoff-keywords', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = UpdateScrmHandoffKeywordsBodySchema.parse(req.body);
    const res = await deps.rulesService.updateHandoffKeywords(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.get('/scrm/rules/tags', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const query = ListScrmTagsQuerySchema.parse(req.query);
    const res = await deps.rulesService.listTagsAndRules(ctx, query);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.put('/scrm/rules/tag-policy', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = UpdateScrmTagPolicyBodySchema.parse(req.body);
    const res = await deps.rulesService.updateTagPolicy(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });

  app.put('/scrm/rules/tag-mappings', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const body = UpdateScrmTagMappingsBodySchema.parse(req.body);
    const res = await deps.rulesService.updateTagMappings(ctx, body);
    return ApiResult.ok(res, ctx.traceId);
  });
}
