import type { FastifyInstance } from 'fastify';
import {
  ApiResult,
  AppError,
  assertPermission,
  CommentLeadItemIdSchema,
  IngestCommentItemsBodySchema,
  MergeCommentAttributionBodySchema,
  PrefillCommentReplyBodySchema,
  RecheckCommentReplyBodySchema,
  SoftAttributionQuerySchema,
  UpdateCommentItemStatusBodySchema,
  UpdateCommentPatrolSlotsBodySchema,
  UpdateCommentReplyModeBodySchema,
} from '@lingshu/shared';
import { commentMiningRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { DesktopSlotSelector } from '@lingshu/core-domains/agent-ops';
import {
  resolveSafeCommentTargetUrl,
  verifyAndSanitizePublicReply,
  type CommentMiningCompliancePort,
  type CommentMiningService,
} from '@lingshu/core-domains/comment-mining';
import type { PrefillWaitBroker } from './prefill-wait.js';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface MerchantCommentMiningRoutesDeps {
  readonly guards: AuthGuards;
  readonly db: LingShuDb;
  readonly commentMiningService: CommentMiningService;
  readonly slotSelector: DesktopSlotSelector;
  readonly compliancePort?: CommentMiningCompliancePort;
  readonly prefillWaitBroker?: PrefillWaitBroker;
}

/**
 * 商家端公域评论区高意向线索挖掘路由（物理隔离 /api/v1/merchant/comment-mining/*）
 * 所有权限码严格对齐 packages/shared/src/permissions.ts SSOT
 */
export function registerMerchantCommentMiningRoutes(
  app: FastifyInstance,
  deps: MerchantCommentMiningRoutesDeps,
): void {
  const chatReadAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat' });
  const chatWriteAuth = deps.guards.requireMerchantAuth({ permission: 'workspace.chat', isWriteAction: true });
  const desktopWriteAuth = deps.guards.requireMerchantAuth({ permission: 'desktop.operate', isWriteAction: true });
  const configWriteAuth = deps.guards.requireMerchantAuth({ permission: 'agent.config.manage', isWriteAction: true });
  const leadReadAuth = deps.guards.requireMerchantAuth({ permission: 'lead.view' });
  const leadWriteAuth = deps.guards.requireMerchantAuth({ permission: 'lead.follow', isWriteAction: true });

  // 1. 获取回复模式偏好、实时配额余量与三段式冷启动状态
  app.get('/comment-mining/preferences', { preHandler: [chatReadAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'workspace.chat');
    const data = await deps.commentMiningService.getPreferencesAndQuota(ctx);
    return ApiResult.ok(data, ctx.traceId);
  });

  // 2. 切换回复模式（切 DESKTOP_PREFILL 限老板/店长且必传风险知情确认）
  app.put('/comment-mining/preferences/reply-mode', { preHandler: [desktopWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'desktop.operate');
    const body = UpdateCommentReplyModeBodySchema.parse(req.body ?? {});
    const updated = await deps.commentMiningService.updateReplyMode(ctx, body);
    return ApiResult.ok(
      {
        replyMode: updated.replyMode,
        riskAcknowledged: Boolean(updated.prefillRiskAckedAt),
      },
      ctx.traceId,
    );
  });

  // 3. 更新 946 PUBLIC_COMMENT_PATROL 自动巡检绑定槽位列表
  app.put('/comment-mining/preferences/patrol-slots', { preHandler: [configWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'agent.config.manage');
    const body = UpdateCommentPatrolSlotsBodySchema.parse(req.body ?? {});
    const updated = await deps.commentMiningService.updatePatrolSlots(ctx, body.slotIds);
    return ApiResult.ok({ patrolSlotIds: updated.patrolSlotIdsJson }, ctx.traceId);
  });

  // 4. 单条或整批幂等入 944 线索池（强制 autoHandoff: false，按实时套餐动态解锁）
  app.post('/comment-mining/items/ingest', { preHandler: [leadWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.follow');
    const body = IngestCommentItemsBodySchema.parse(req.body ?? {});
    const data = await deps.commentMiningService.ingestCommentItems(ctx, body);
    return ApiResult.ok(data, ctx.traceId);
  });

  // 5. 更新单条评论状态为 REPLIED 或 IGNORED（同事务推进已入池 NEW 线索至 CONTACTING）
  app.post('/comment-mining/items/:itemId/status', { preHandler: [leadWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.follow');
    const itemId = CommentLeadItemIdSchema.parse((req.params as { itemId?: string }).itemId);
    const body = UpdateCommentItemStatusBodySchema.parse(req.body ?? {});
    const updated = await deps.commentMiningService.updateItemStatus(ctx, itemId, body.actionStatus);
    return ApiResult.ok({ itemId: updated.id, actionStatus: updated.actionStatus }, ctx.traceId);
  });

  // 6. 商家行内微调话术二次防吞评 + 980 合规检查
  app.post('/comment-mining/items/:itemId/recheck-reply', { preHandler: [chatWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'workspace.chat');
    const itemId = CommentLeadItemIdSchema.parse((req.params as { itemId?: string }).itemId);
    const body = RecheckCommentReplyBodySchema.parse(req.body ?? {});
    const res = await deps.commentMiningService.recheckEditedReply(ctx, itemId, body.replyText);
    return ApiResult.ok(res, ctx.traceId);
  });

  // 7. 桌面端辅助定位预填草稿（离线 0ms 回退 LIGHT_COPY；在线 15s pubsub 同步等待）
  app.post('/comment-mining/items/:itemId/prefill-reply', { preHandler: [leadWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'workspace.chat');
    assertPermission(ctx, 'lead.follow');
    const itemId = CommentLeadItemIdSchema.parse((req.params as { itemId?: string }).itemId);
    const body = PrefillCommentReplyBodySchema.parse(req.body ?? {});

    const [prefs, item] = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      Promise.all([
        commentMiningRepository.getPreferences(tx, ctx.tenantId),
        commentMiningRepository.findItemById(tx, ctx.tenantId, itemId),
      ]),
    );
    if (!item) {
      throw AppError.notFound('公域评论线索不存在');
    }

    const replyText =
      body.replyText?.trim() ||
      item.editedReplyText?.trim() ||
      item.publicReplyFriendly?.trim() ||
      item.publicReplyProfessional?.trim() ||
      '';
    const targetUrl = resolveSafeCommentTargetUrl({
      platform: item.platform,
      scanMode: item.scanMode,
      workUrl: item.workUrl,
    });

    if (!replyText) {
      throw AppError.validation({ replyText: ['暂无可用回复话术'] });
    }
    const check = await verifyAndSanitizePublicReply(ctx, replyText, deps.compliancePort);
    if (!check.passed) {
      return ApiResult.ok(
        {
          prefilled: false,
          fallbackToLightCopy: true,
          replyText: check.finalText,
          targetUrl,
          reasonZh: `话术触发防吞评护栏（${check.blockedReasons.join('、')}），已自动替换安全表达供复制`,
        },
        ctx.traceId,
      );
    }

    if (prefs?.replyMode !== 'DESKTOP_PREFILL' || !deps.prefillWaitBroker) {
      return ApiResult.ok(
        {
          prefilled: false,
          fallbackToLightCopy: true,
          replyText: check.finalText,
          targetUrl,
          reasonZh: '当前未开启桌面端辅助定位，已为您准备安全复制话术',
        },
        ctx.traceId,
      );
    }

    // 先探在线槽位：离线时 0ms 直接返回回退轻路径，绝不干等 15s
    const slotRes = await deps.slotSelector.selectSlot(ctx, {
      purpose: 'comment_scan',
      preferredPlatform: item.platform,
      explicitSlotId: body.slotId,
      allowOffline: false,
    });
    if (!slotRes.matched) {
      return ApiResult.ok(
        {
          prefilled: false,
          fallbackToLightCopy: true,
          replyText: check.finalText,
          targetUrl,
          reasonZh: `${slotRes.messageZh}，已自动切换为轻路径复制话术`,
        },
        ctx.traceId,
      );
    }

    const waitRes = await deps.prefillWaitBroker.dispatchAndWait(ctx, {
      slotId: slotRes.slotId,
      args: {
        platform: item.platform,
        targetCommentUrl: targetUrl,
        authorNickname: item.authorNickname,
        commentSnippet: item.commentText.slice(0, 60),
        replyText: check.finalText,
      },
    });

    // 同行爆款预填成功时顺手幂等入 944 线索池为 CONTACTING（FR-04 / AC-03）
    if (waitRes.prefilled && item.scanMode === 'TARGET_WORK' && !item.leadId) {
      await deps.commentMiningService.ingestCommentItems(ctx, {
        itemIds: [item.id],
        initialStatus: 'CONTACTING',
      });
    }

    return ApiResult.ok(
      {
        prefilled: waitRes.prefilled,
        fallbackToLightCopy: !waitRes.prefilled,
        replyText: check.finalText,
        targetUrl,
        reasonZh: waitRes.fallbackReasonZh,
      },
      ctx.traceId,
    );
  });

  // 8. 927/944 7 天昵称软归因候选检索
  app.get('/comment-mining/soft-attribution/candidates', { preHandler: [leadReadAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.view');
    const query = SoftAttributionQuerySchema.parse(req.query ?? {});
    const candidates = await deps.commentMiningService.findSoftAttributionCandidates(
      ctx,
      query.nickname,
      query.days,
    );
    return ApiResult.ok({ items: candidates }, ctx.traceId);
  });

  // 9. 927/944 一键合并软归因
  app.post('/comment-mining/items/:itemId/merge-attribution', { preHandler: [leadWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertPermission(ctx, 'lead.follow');
    const itemId = CommentLeadItemIdSchema.parse((req.params as { itemId?: string }).itemId);
    const body = MergeCommentAttributionBodySchema.parse(req.body ?? {});
    const res = await deps.commentMiningService.mergeSoftAttribution(ctx, {
      itemId,
      targetLeadId: body.targetLeadId,
    });
    return ApiResult.ok(res, ctx.traceId);
  });
}
