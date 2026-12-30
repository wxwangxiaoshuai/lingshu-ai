import type { FastifyInstance } from 'fastify';
import {
  ApiResult,
  LeadIdSchema,
  SidebarAiAdoptBodySchema,
  SidebarAiAssistBodySchema,
  SidebarAiNoteCommitBodySchema,
  SidebarAiNoteExtractBodySchema,
  SidebarArchiveContactBodySchema,
  SidebarAssetsQuerySchema,
  SidebarAuthorizeQuerySchema,
  SidebarComplaintEscalateBodySchema,
  SidebarComplaintFirstAidBodySchema,
  SidebarExchangeBodySchema,
  SidebarGroupAiAssistBodySchema,
  SidebarGroupKbCandidateBodySchema,
  SidebarGroupOverviewQuerySchema,
  SidebarJsSdkSignBodySchema,
  SidebarPrepareMediaBodySchema,
  SidebarProgressBodySchema,
  SidebarProgressUndoBodySchema,
  SidebarSingleBriefQuerySchema,
  SidebarUpdateTagsBodySchema,
} from '@lingshu/shared';
import {
  buildSidebarTenantContext,
  type WecomSidebarAuthService,
  type WecomSidebarCopilotService,
} from '@lingshu/core-domains/wecom';
import {
  createSidebarAuthGuard,
  SIDEBAR_SESSION_COOKIE_NAME,
} from './wecom-sidebar-auth.guard.js';

export interface WecomSidebarRoutesDeps {
  readonly authService: WecomSidebarAuthService;
  readonly copilotService: WecomSidebarCopilotService;
  readonly cookieSecure: boolean;
  readonly staticAllowedOrigins: readonly string[];
}

/**
 * 企微聊天侧边栏独立物理隔离路由插件（/api/v1/wecom-sidebar/*）：
 * - 严禁与商家端 ls_sid 混用，物理隔离仅消费 ls_wcsid / x-wecom-sidebar-token；
 * - POST /js-sdk/sign 显式设 isWriteAction: false（保留 CSRF 且在 FROZEN_READONLY 只读态放行，R3-P2-2）。
 */
export function registerWecomSidebarRoutes(
  app: FastifyInstance,
  deps: WecomSidebarRoutesDeps,
): void {
  const requireSidebarAuth = createSidebarAuthGuard({
    authService: deps.authService,
    staticAllowedOrigins: deps.staticAllowedOrigins,
  });

  app.get('/api/v1/wecom-sidebar/auth/authorize', async (req, reply) => {
    const query = SidebarAuthorizeQuerySchema.parse(req.query);
    const url = await deps.authService.buildAuthorizeRedirectUrl({
      corpId: query.corpId,
      redirectPath: query.redirectPath,
      requestHost: typeof req.headers.host === 'string' ? req.headers.host : undefined,
    });
    return reply.redirect(url, 302);
  });

  app.post('/api/v1/wecom-sidebar/auth/exchange', async (req, reply) => {
    const body = SidebarExchangeBodySchema.parse(req.body);
    const exchanged = await deps.authService.exchangeOAuthCode(body);
    const secureFlag = deps.cookieSecure ? '; Secure' : '';
    reply.header(
      'Set-Cookie',
      `${SIDEBAR_SESSION_COOKIE_NAME}=${encodeURIComponent(exchanged.rawToken)}; HttpOnly; SameSite=Lax; Path=/api/v1/wecom-sidebar; Max-Age=${12 * 3600}${secureFlag}`,
    );
    return ApiResult.ok(
      {
        principal: exchanged.principal,
        storeScope: exchanged.principal.storeScope,
        entitlements: exchanged.entitlements,
        fallbackToken: exchanged.rawToken,
      },
      req.traceId,
    );
  });

  app.get(
    '/api/v1/wecom-sidebar/session/me',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const principal = req.wecomSidebarPrincipal!;
      return ApiResult.ok({ principal, storeScope: principal.storeScope }, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/js-sdk/sign',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const body = SidebarJsSdkSignBodySchema.parse(req.body);
      const res = await deps.authService.signJsSdk(req.wecomSidebarPrincipal!, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/api/v1/wecom-sidebar/single-chat/brief',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const query = SidebarSingleBriefQuerySchema.parse(req.query);
      const data = await deps.copilotService.getSingleChatBrief(
        req.wecomSidebarPrincipal!,
        query.externalUserId,
      );
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/archive',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarArchiveContactBodySchema.parse(req.body);
      const principal = req.wecomSidebarPrincipal!;
      const ctx = buildSidebarTenantContext(principal, req.traceId);
      const res = await deps.copilotService.ensureLeadArchivedForExternalContact(principal, ctx, {
        externalUserId: body.externalUserId,
        pickedStoreId: body.storeId,
      });
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/ai-assist',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarAiAssistBodySchema.parse(req.body);
      const res = await deps.copilotService.runSingleChatAiAssist(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/ai-assist/adopt',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarAiAdoptBodySchema.parse(req.body);
      const res = await deps.copilotService.recordAiAdopt(req.wecomSidebarPrincipal!, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  /** Feature 903：927 企微侧边栏（340px）单聊客诉一键急救 */
  app.post(
    '/api/v1/wecom-sidebar/single-chat/complaint-first-aid',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarComplaintFirstAidBodySchema.parse(req.body);
      const res = await deps.copilotService.runSingleChatComplaintFirstAid(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  /** Feature 903：927 企微侧边栏高危客诉一键上报老板并留档 */
  app.post(
    '/api/v1/wecom-sidebar/single-chat/complaint-escalate',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarComplaintEscalateBodySchema.parse(req.body);
      const res = await deps.copilotService.escalateSingleChatComplaint(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/api/v1/wecom-sidebar/assets',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const query = SidebarAssetsQuerySchema.parse(req.query);
      const res = await deps.copilotService.listSidebarAssets(
        req.wecomSidebarPrincipal!,
        req.traceId,
        query,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/media/prepare',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarPrepareMediaBodySchema.parse(req.body);
      const res = await deps.copilotService.prepareMedia(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/progress',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarProgressBodySchema.parse(req.body);
      const res = await deps.copilotService.recordSingleChatProgress(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/progress/undo',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarProgressUndoBodySchema.parse(req.body);
      const res = await deps.copilotService.undoSingleChatProgress(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/tags',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarUpdateTagsBodySchema.parse(req.body);
      const res = await deps.copilotService.updateSingleChatTags(req.wecomSidebarPrincipal!, body);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/ai-note/extract',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarAiNoteExtractBodySchema.parse(req.body);
      const res = await deps.copilotService.extractSingleChatNote(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/single-chat/ai-note/commit',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarAiNoteCommitBodySchema.parse(req.body);
      const res = await deps.copilotService.commitSingleChatNote(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/api/v1/wecom-sidebar/reminder/:leadId',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const leadId = LeadIdSchema.parse((req.params as { leadId: string }).leadId);
      const res = await deps.copilotService.getReminderDetail(req.wecomSidebarPrincipal!, leadId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/api/v1/wecom-sidebar/group-chat/overview',
    { preHandler: [requireSidebarAuth({ isWriteAction: false })] },
    async (req) => {
      const query = SidebarGroupOverviewQuerySchema.parse(req.query);
      const res = await deps.copilotService.getGroupChatOverview(
        req.wecomSidebarPrincipal!,
        query.chatId,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/group-chat/ai-assist',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarGroupAiAssistBodySchema.parse(req.body);
      const res = await deps.copilotService.runGroupChatAiAssist(
        req.wecomSidebarPrincipal!,
        req.traceId,
        body,
      );
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/api/v1/wecom-sidebar/group-chat/kb-candidate',
    { preHandler: [requireSidebarAuth({ isWriteAction: true })] },
    async (req) => {
      const body = SidebarGroupKbCandidateBodySchema.parse(req.body);
      const res = await deps.copilotService.submitGroupKbCandidate(req.wecomSidebarPrincipal!, body);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
