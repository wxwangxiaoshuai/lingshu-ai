import type { FastifyInstance } from 'fastify';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  creditRepository,
  wecomChannelEntryRepository,
  wecomConnectionRepository,
  wecomSessionRepository,
  wecomSidebarRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ApiResult,
  BindScrmMemberBodySchema,
  CreateScrmChannelEntryBodySchema,
  ListScrmChannelEntriesQuerySchema,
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
import { registerWecomSessionRoutes } from './wecom-session.routes.js';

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
      const conn = await wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId);
      const counts = await wecomSessionRepository.countByHostState(tx, ctx.tenantId, storeIds);
      const enabledCodes = conn
        ? await wecomChannelEntryRepository.countEnabled(tx, ctx.tenantId, conn.id)
        : 0;
      const enabledGroupCodes = conn
        ? await wecomChannelEntryRepository.countEnabled(tx, ctx.tenantId, conn.id, 'GROUP')
        : 0;
      const nowCst = new Date(Date.now() + 8 * 3600_000);
      const monthKey = `${nowCst.getUTCFullYear()}-${String(nowCst.getUTCMonth() + 1).padStart(2, '0')}`;
      const sidebarAiUsed = await wecomSidebarRepository.getMonthlyAiUsedCount(tx, ctx.tenantId, monthKey);
      const sidebarAiLimit = entitlements.monthlySidebarAiAssistLimit;
      const creditAcc = await creditRepository.findAccount(tx, ctx.tenantId);
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const todayLeadsCount = await wecomSessionRepository.countTodayLeads(
        tx,
        ctx.tenantId,
        startOfToday,
        storeIds,
      );
      const kfAccounts = conn
        ? await wecomConnectionRepository.listKfAccounts(tx, ctx.tenantId, conn.id)
        : [];
      return {
        planCode,
        isTrialSandbox: !entitlements.allowRealBinding,
        connectionStatus: conn?.status ?? 'DISCONNECTED',
        corpName: conn?.corpName ?? null,
        aiHostedCount: counts.aiHosted,
        pendingHumanCount: counts.pendingHuman,
        humanActiveCount: counts.humanActive,
        todayLeadsCount,
        enabledChannelCodeCount: enabledCodes,
        maxChannelCodes: entitlements.maxChannelCodes,
        enabledGroupChannelCodeCount: enabledGroupCodes,
        maxGroupChannelCodes: entitlements.maxGroupChannelCodes,
        sidebarAiMonthlyUsage: {
          used: sidebarAiUsed,
          limit: sidebarAiLimit,
          remaining: sidebarAiLimit === null ? null : Math.max(0, sidebarAiLimit - sidebarAiUsed),
          monthKey,
        },
        kfAccountCount: kfAccounts.filter((k) => k.isEnabled).length,
        maxKfAccounts: entitlements.maxKfAccounts,
        maxCustomHandoffKeywords: entitlements.maxCustomHandoffKeywords,
        overdraftUsedPoints: creditAcc?.overdraftPoints ?? 0,
        emergencyOverdraftLimitPoints: entitlements.emergencyOverdraftLimitPoints,
      };
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  registerWecomSessionRoutes(app, deps);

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

  app.post('/scrm/channel-entries/:id/enable', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const { id } = req.params as { id: string };
    const enabled = await deps.channelEntryService.enableEntry(ctx, WecomChannelEntryIdSchema.parse(id));
    return ApiResult.ok(enabled, ctx.traceId);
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

  app.post('/scrm/connection/reprobe', { preHandler: [guards.requireMerchantAuth({ isWriteAction: true })] }, async (req) => {
    const ctx = req.tenantContext!;
    const res = await deps.connectionService.reprobeCurrentConnection(ctx);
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
