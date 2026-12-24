import type { FastifyInstance } from 'fastify';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  leadRepository,
  wecomChannelEntryRepository,
  wecomIdentityRepository,
  wecomMessageRepository,
  wecomSessionRepository,
  withTenantTransaction,
} from '@lingshu/db';
import {
  ApiResult,
  AppError,
  ListScrmSessionsQuerySchema,
  WecomSessionIdSchema,
} from '@lingshu/shared';
import type { WecomScrmRoutesDeps } from './wecom.routes.js';

/** 私域会话列表 / 详情 / 接管交回（从主路由拆出以控制单文件体积） */
export function registerWecomSessionRoutes(app: FastifyInstance, deps: WecomScrmRoutesDeps): void {
  const { guards } = deps;

  app.get('/scrm/sessions', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const query = ListScrmSessionsQuerySchema.parse(req.query);
    const storeIds =
      ctx.role !== 'tenant_owner' && ctx.storeId ? [ctx.storeId] : query.storeId ? [query.storeId] : undefined;

    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const list = await wecomSessionRepository.list(tx, ctx.tenantId, {
        filter: query.filter,
        storeIds,
        page: query.page,
        pageSize: query.pageSize,
      });
      const identityIds = [...new Set(list.items.map((s) => s.contactIdentityId))];
      const [identities, entries] = await Promise.all([
        wecomIdentityRepository.findByIds(tx, ctx.tenantId, identityIds),
        wecomChannelEntryRepository.list(tx, ctx.tenantId),
      ]);
      const identityMap = new Map(identities.map((id) => [id.id, id]));
      const entryMap = new Map(entries.map((entry) => [entry.id, entry]));
      const q = query.q?.trim().toLowerCase();
      const enriched = list.items
        .map((s) => {
          const identity = identityMap.get(s.contactIdentityId);
          const entry = s.channelEntryId ? entryMap.get(s.channelEntryId) : undefined;
          return {
            ...s,
            customerNickname: identity?.nickname ?? '微信客户',
            customerAvatarUrl: identity?.avatarUrl ?? null,
            externalUserDisplayId: identity?.kfExternalUserId ?? identity?.contactExternalUserId ?? null,
            channelEntryName: entry?.name ?? null,
            sourceChannel: entry?.sourceChannel ?? null,
          };
        })
        .filter((s) => {
          if (!q) return true;
          return s.customerNickname.toLowerCase().includes(q) || s.lastMessagePreview.toLowerCase().includes(q);
        });
      return { items: enriched, total: q ? enriched.length : list.total, page: query.page, pageSize: query.pageSize };
    });
    return ApiResult.ok(data, ctx.traceId);
  });

  app.get('/scrm/sessions/:sessionId', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const parsedId = WecomSessionIdSchema.parse((req.params as { sessionId: string }).sessionId);
    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const session = await wecomSessionRepository.findById(tx, ctx.tenantId, parsedId);
      if (!session) throw AppError.of({ code: 'WECOM_SESSION_NOT_FOUND', httpStatus: 404, message: '未找到会话' });
      if (ctx.role !== 'tenant_owner' && ctx.storeId && ctx.storeId !== session.storeId) {
        throw AppError.forbidden('无权查看其他门店私域会话');
      }
      const [identity, messages, lead, entry] = await Promise.all([
        wecomIdentityRepository.findById(tx, ctx.tenantId, session.contactIdentityId),
        wecomMessageRepository.listBySession(tx, ctx.tenantId, parsedId, 100),
        session.leadId ? leadRepository.findById(tx, ctx.tenantId, session.leadId) : Promise.resolve(null),
        session.channelEntryId
          ? wecomChannelEntryRepository.findById(tx, ctx.tenantId, session.channelEntryId)
          : Promise.resolve(null),
      ]);
      return {
        session: {
          ...session,
          customerNickname: identity?.nickname ?? '微信客户',
          externalUserDisplayId: identity?.kfExternalUserId ?? identity?.contactExternalUserId ?? null,
          channelEntryName: entry?.name ?? null,
          sourceChannel: entry?.sourceChannel ?? null,
        },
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
              promisedOffer: lead.promisedOffer,
              storeId: lead.storeId,
              sourceObjectName: lead.lastTouchObjectName ?? lead.firstTouchObjectName,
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
      const parsedId = WecomSessionIdSchema.parse((req.params as { sessionId: string }).sessionId);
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
      const res = await deps.handoffMuteService.handbackToAi(
        ctx,
        WecomSessionIdSchema.parse((req.params as { sessionId: string }).sessionId),
      );
      return ApiResult.ok(res, ctx.traceId);
    },
  );
}
