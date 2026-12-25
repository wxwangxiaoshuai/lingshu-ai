import type { FastifyInstance } from 'fastify';
import {
  AiDraftGroupWelcomeBodySchema,
  ApiResult,
  ApproveScrmGroupBroadcastBodySchema,
  AssignMembersByDepartmentBodySchema,
  DraftScrmGroupBroadcastBodySchema,
  ListScrmGroupsQuerySchema,
  NudgeScrmGroupBroadcastBodySchema,
  ReplaceGroupJoinWayChatsBodySchema,
  UpdateScrmGroupBroadcastBodySchema,
  UpdateScrmGroupHealthPatrolBodySchema,
  UpdateScrmGroupStoreBodySchema,
  UpdateScrmSidebarConfigBodySchema,
  UploadScrmVerifyFileBodySchema,
  UpsertScrmGroupWelcomeTemplateBodySchema,
  WecomChannelEntryIdSchema,
  WecomGroupBroadcastIdSchema,
  WecomGroupWelcomeTemplateIdSchema,
} from '@lingshu/shared';
import type {
  createWecomChannelEntryService,
  WecomGroupBroadcastService,
  WecomGroupHealthService,
  WecomGroupService,
  WecomSidebarAuthService,
  WecomSidebarCopilotService,
} from '@lingshu/core-domains/wecom';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface WecomGroupsRoutesDeps {
  readonly guards: AuthGuards;
  readonly sidebarAuthService: WecomSidebarAuthService;
  readonly sidebarCopilotService: WecomSidebarCopilotService;
  readonly channelEntryService: ReturnType<typeof createWecomChannelEntryService>;
  readonly groupService: WecomGroupService;
  readonly groupBroadcastService: WecomGroupBroadcastService;
  readonly groupHealthService: WecomGroupHealthService;
}

/** 商家端 PC /scrm 侧边栏配置、客户群运营、精准群发与助攻统计增量路由（注册于 /api/v1/merchant 前缀下） */
export function registerWecomGroupsRoutes(app: FastifyInstance, deps: WecomGroupsRoutesDeps): void {
  const requireLeadView = deps.guards.requireMerchantAuth({ permission: 'lead.view' });
  const requireConnector = deps.guards.requireMerchantAuth({ permission: 'connector.manage' });
  const requireContentGen = deps.guards.requireMerchantAuth({ permission: 'content.generate' });
  const requireContentPub = deps.guards.requireMerchantAuth({ permission: 'content.publish' });

  // --- 侧边栏配置（老板独占写操作在 Service 内强校验 ctx.role === 'tenant_owner'） ---

  app.get('/scrm/sidebar-config', { preHandler: [requireLeadView] }, async (req) => {
    const data = await deps.sidebarAuthService.getSidebarConfig(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.put('/scrm/sidebar-config', { preHandler: [requireConnector] }, async (req) => {
    const body = UpdateScrmSidebarConfigBodySchema.parse(req.body);
    const data = await deps.sidebarAuthService.updateSidebarConfig(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/sidebar-config/verify-file', { preHandler: [requireConnector] }, async (req) => {
    const body = UploadScrmVerifyFileBodySchema.parse(req.body);
    const data = await deps.sidebarAuthService.uploadVerifyFile(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/sidebar-config/probe', { preHandler: [requireConnector] }, async (req) => {
    const data = await deps.sidebarAuthService.probeSidebarDomain(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  // --- 部门拉取与两步（dryRun + conflictResolutions）批量分店 ---

  app.get('/scrm/departments', { preHandler: [requireConnector] }, async (req) => {
    const items = await deps.sidebarAuthService.listDepartments(req.tenantContext!);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post('/scrm/members/assign-by-department', { preHandler: [requireConnector] }, async (req) => {
    const body = AssignMembersByDepartmentBodySchema.parse(req.body);
    const conflictResolutions = body.conflictResolutions
      ? (Object.fromEntries(
          Object.entries(body.conflictResolutions).filter(([, v]) => typeof v === 'string'),
        ) as Record<string, import('@lingshu/shared').StoreId>)
      : undefined;
    const data = await deps.sidebarAuthService.assignMembersByDepartments(req.tenantContext!, {
      mappings: body.mappings,
      dryRun: body.dryRun,
      conflictResolutions,
    });
    return ApiResult.ok(data, req.traceId);
  });

  // --- 客户群活码原码续命 ---

  app.post('/scrm/channel-entries/:id/replace-group-chats', { preHandler: [requireConnector] }, async (req) => {
    const id = WecomChannelEntryIdSchema.parse((req.params as { id: string }).id);
    const body = ReplaceGroupJoinWayChatsBodySchema.parse(req.body);
    const data = await deps.channelEntryService.replaceGroupJoinWayChats(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  // --- 客户群概览、分页列表、手动同步、高意向名单与归属门店修正 ---

  app.get('/scrm/groups/overview', { preHandler: [requireLeadView] }, async (req) => {
    const data = await deps.groupService.getGroupsOverview(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/scrm/groups', { preHandler: [requireLeadView] }, async (req) => {
    const query = ListScrmGroupsQuerySchema.parse(req.query);
    const data = await deps.groupService.listGroups(req.tenantContext!, query);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/groups/sync', { preHandler: [requireConnector] }, async (req) => {
    const data = await deps.groupService.triggerManualSyncAllGroups(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/scrm/groups/:chatId/high-intent', { preHandler: [requireLeadView] }, async (req) => {
    const { chatId } = req.params as { chatId: string };
    const items = await deps.groupService.getGroupHighIntent(req.tenantContext!, chatId);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.patch('/scrm/groups/:chatId/store', { preHandler: [requireConnector] }, async (req) => {
    const { chatId } = req.params as { chatId: string };
    const body = UpdateScrmGroupStoreBodySchema.parse(req.body);
    const data = await deps.groupService.updateGroupStore(req.tenantContext!, chatId, body.storeId);
    return ApiResult.ok(data, req.traceId);
  });

  app.put('/scrm/groups/health-patrol', { preHandler: [requireContentPub] }, async (req) => {
    const body = UpdateScrmGroupHealthPatrolBodySchema.parse(req.body);
    const data = await deps.groupHealthService.updateHealthPatrolToggle(req.tenantContext!, body.enabled);
    return ApiResult.ok(data, req.traceId);
  });

  // --- 入群欢迎语素材库 ---

  app.get('/scrm/group-welcome-templates', { preHandler: [requireLeadView] }, async (req) => {
    const items = await deps.groupService.listWelcomeTemplates(req.tenantContext!);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post('/scrm/group-welcome-templates', { preHandler: [requireConnector] }, async (req) => {
    const body = UpsertScrmGroupWelcomeTemplateBodySchema.parse(req.body);
    const data = await deps.groupService.upsertWelcomeTemplate(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.put('/scrm/group-welcome-templates/:id', { preHandler: [requireConnector] }, async (req) => {
    const id = WecomGroupWelcomeTemplateIdSchema.parse((req.params as { id: string }).id);
    const body = UpsertScrmGroupWelcomeTemplateBodySchema.parse(req.body);
    const data = await deps.groupService.upsertWelcomeTemplate(req.tenantContext!, { ...body, id });
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/group-welcome-templates/ai-draft', { preHandler: [requireContentGen] }, async (req) => {
    const body = AiDraftGroupWelcomeBodySchema.parse(req.body);
    const data = await deps.groupService.aiDraftWelcomeTemplate(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/group-welcome-templates/:id/notify', { preHandler: [requireContentPub] }, async (req) => {
    const id = WecomGroupWelcomeTemplateIdSchema.parse((req.params as { id: string }).id);
    const data = await deps.groupService.notifyWelcomeTemplate(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  // --- 客户群精准合规群发 ---

  app.get('/scrm/group-broadcasts', { preHandler: [requireLeadView] }, async (req) => {
    const items = await deps.groupBroadcastService.listBroadcasts(req.tenantContext!);
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post('/scrm/group-broadcasts/draft', { preHandler: [requireContentGen] }, async (req) => {
    const body = DraftScrmGroupBroadcastBodySchema.parse(req.body);
    const data = await deps.groupBroadcastService.draftBroadcast(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/scrm/group-broadcasts/:id', { preHandler: [requireLeadView] }, async (req) => {
    const id = WecomGroupBroadcastIdSchema.parse((req.params as { id: string }).id);
    const data = await deps.groupBroadcastService.getBroadcastDetail(req.tenantContext!, id);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/scrm/group-broadcasts/:id', { preHandler: [requireContentGen] }, async (req) => {
    const id = WecomGroupBroadcastIdSchema.parse((req.params as { id: string }).id);
    const body = UpdateScrmGroupBroadcastBodySchema.parse(req.body);
    const data = await deps.groupBroadcastService.updateBroadcastDraft(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/group-broadcasts/:id/approve', { preHandler: [requireContentPub] }, async (req) => {
    const id = WecomGroupBroadcastIdSchema.parse((req.params as { id: string }).id);
    const body = ApproveScrmGroupBroadcastBodySchema.parse(req.body);
    const data = await deps.groupBroadcastService.approveAndDispatch(req.tenantContext!, id, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/scrm/group-broadcasts/:id/nudge', { preHandler: [requireContentPub] }, async (req) => {
    const id = WecomGroupBroadcastIdSchema.parse((req.params as { id: string }).id);
    const body = NudgeScrmGroupBroadcastBodySchema.parse(req.body ?? {});
    const data = await deps.groupBroadcastService.nudgeUnconfirmedOwners(req.tenantContext!, id, body.dispatchId);
    return ApiResult.ok(data, req.traceId);
  });

  // --- 侧边栏助攻统计与 ENTERPRISE 跨门店排行 ---

  app.get('/scrm/sidebar/analytics', { preHandler: [requireLeadView] }, async (req) => {
    const daysRaw = Number((req.query as { days?: string }).days ?? 30);
    const data = await deps.sidebarCopilotService.getSidebarAnalytics(
      req.tenantContext!,
      daysRaw === 7 ? 7 : 30,
    );
    return ApiResult.ok(data, req.traceId);
  });
}
