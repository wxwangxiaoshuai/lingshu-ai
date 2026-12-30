import type { HitlCustomCardBuilder, ToolSpec } from '@lingshu/agent-runtime';
import {
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomGroupRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  CreateGroupJoinWayToolArgsSchema,
  DraftGroupBroadcastToolArgsSchema,
  GenerateGroupBroadcastDraftToolArgsSchema,
  hasPermission,
  IdFactory,
  type AssetId,
  type StoreId,
  type WecomGroupBroadcastId,
} from '@lingshu/shared';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import type {
  createWecomChannelEntryService,
  WecomAssetSearchPort,
  WecomGroupBroadcastService,
} from '@lingshu/core-domains/wecom';

export interface SysWecomGroupToolDeps {
  readonly db: LingShuDb;
  readonly channelEntryService?: ReturnType<typeof createWecomChannelEntryService>;
  readonly groupBroadcastService?: WecomGroupBroadcastService;
  readonly assetSearchPort?: WecomAssetSearchPort;
}

/**
 * 企微客户群活码与精准合规群发工具集（Feature 927）：
 * - sys_wecom_generate_group_broadcast_draft（L1 只读起草，落库 PENDING_APPROVAL）
 * - sys_wecom_create_group_join_way（L2 硬红线审批，创建客户群活码）
 * - sys_wecom_draft_group_broadcast（L2 硬红线审批，支持行内微调 contentText 并下发至群主企微确认）
 */
export function createSysWecomGroupTools(deps: SysWecomGroupToolDeps): readonly ToolSpec[] {
  const generateGroupBroadcastDraftTool: ToolSpec = {
    name: 'sys_wecom_generate_group_broadcast_draft',
    description: '按选定客户群和活动主题生成合规企微客户群群发草稿（仅起草不发送，返回草稿 ID 供后续 L2 确认卡使用）',
    parameters: GenerateGroupBroadcastDraftToolArgsSchema,
    requiredPermission: 'content.generate',
    hitlLevel: 'L1_AUTO',
    actionType: 'sys_wecom.generate_group_broadcast_draft',
    async execute(ctx, rawArgs) {
      if (!deps.groupBroadcastService) {
        return { ok: false, output: '当前环境未挂载客户群群发服务，请前往私域中心操作。' };
      }
      const args = GenerateGroupBroadcastDraftToolArgsSchema.parse(rawArgs);
      const draft = await deps.groupBroadcastService.draftBroadcast(ctx, {
        storeId: args.storeId ?? null,
        title: args.title,
        topicPrompt: args.topicPrompt,
        chatIds: args.targetChatIds,
        assetIds: args.assetIds ?? [],
        useAiDraft: true,
        idempotencyKey: `agent_gb_draft:${ctx.tenantId}:${args.title}:${args.targetChatIds.join(',')}`,
      });
      return {
        ok: true,
        output: `已生成客户群群发草稿「${draft.title}」，拟触达 ${draft.targetChatIdsJson.length} 个群。请调用 sys_wecom_draft_group_broadcast 发起审批确认。`,
        broadcastId: draft.id,
        contentText: draft.contentText,
        targetGroupCount: draft.targetChatIdsJson.length,
      };
    },
  };

  const createGroupJoinWayTool: ToolSpec = {
    name: 'sys_wecom_create_group_join_way',
    description: '创建企微客户群活码（最多挂 5 个群，满员自动切换，自动写入 944 归因规则）',
    parameters: CreateGroupJoinWayToolArgsSchema,
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.create_group_join_way',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = CreateGroupJoinWayToolArgsSchema.parse(rawArgs);
      if (ctx.role !== 'tenant_owner' && args.storeId && ctx.storeId && args.storeId !== ctx.storeId) {
        throw AppError.forbidden('当前角色无权跨门店创建其他门店的客户群活码。');
      }
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [active, sub] = await Promise.all([
          wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ]);
        if (!active) {
          throw AppError.of({
            code: 'WECOM_CONNECTION_NOT_FOUND',
            httpStatus: 400,
            message: '当前企业尚未绑定企微连接，请先前往私域中心完成接入后再创建客户群活码。',
          });
        }
        const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
        if (ent.maxGroupChannelCodes <= 0) {
          throw AppError.of({
            code: 'WECOM_PLAN_REQUIRED',
            httpStatus: 403,
            message: '当前套餐暂不支持创建客户群活码，请升级版本后使用。',
          });
        }
      });
    },
    async execute(ctx, rawArgs, _signal, execCtx) {
      if (!deps.channelEntryService) {
        return { ok: false, output: '当前环境未挂载企微渠道入口服务，请前往私域中心操作。' };
      }
      const args = CreateGroupJoinWayToolArgsSchema.parse(rawArgs);
      const created = await deps.channelEntryService.createEntry(ctx, {
        storeId: args.storeId,
        name: args.name,
        entryType: 'GROUP_JOIN_WAY',
        sourceChannel: args.sourceChannel,
        servicerWecomUserIds: [],
        groupChatIds: args.chatIdList,
        autoCreateRoom: args.autoCreateRoom,
        roomBaseName: args.roomBaseName,
        roomBaseId: args.roomBaseId,
        idempotencyKey:
          execCtx?.approvedHitlContext?.approvalId ??
          execCtx?.executionId ??
          `wecom_group_way:${ctx.tenantId}:${args.name}`,
      });
      return {
        ok: true,
        output: `已创建企微客户群活码「${created.name}」。`,
        entryId: created.id,
        qrCodeUrl: created.qrCodeUrl,
        stateCode: created.stateCode,
      };
    },
  };

  const draftGroupBroadcastTool: ToolSpec = {
    name: 'sys_wecom_draft_group_broadcast',
    description: '批准并下发企微客户群精准合规群发任务至群主企微确认（支持在审批单中微调正文）',
    parameters: DraftGroupBroadcastToolArgsSchema,
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_group_broadcast',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = DraftGroupBroadcastToolArgsSchema.parse(rawArgs);
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [broadcast, conn, sub] = await Promise.all([
          wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, args.broadcastId),
          wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ]);
        if (!broadcast) {
          throw AppError.notFound('未找到指定的客户群群发草稿');
        }
        if (!conn) {
          throw AppError.of({
            code: 'WECOM_CONNECTION_NOT_FOUND',
            httpStatus: 400,
            message: '当前企业尚未绑定企微连接，无法发起客户群群发。',
          });
        }
        if (ctx.role !== 'tenant_owner' && broadcast.storeId && ctx.storeId && broadcast.storeId !== ctx.storeId) {
          throw AppError.forbidden('当前角色无权审批其他门店的客户群群发草稿。');
        }
        const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
        if (ent.monthlyGroupBroadcastLimit <= 0) {
          throw AppError.of({
            code: 'WECOM_PLAN_REQUIRED',
            httpStatus: 403,
            message: '当前套餐暂不支持客户群群发，请升级全能增长小队或企业定制版。',
          });
        }
      });
    },
    async execute(ctx, rawArgs, _signal, execCtx) {
      if (!deps.groupBroadcastService) {
        return { ok: false, output: '当前环境未挂载客户群群发服务，请前往私域中心操作。' };
      }
      const args = DraftGroupBroadcastToolArgsSchema.parse(rawArgs);
      // 幂等重放保护：若草稿已非 PENDING_APPROVAL（已完成下发或已取消），直接短路返回当前状态
      const existing = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, args.broadcastId),
      );
      if (existing && existing.status !== 'PENDING_APPROVAL') {
        return {
          ok: true,
          output: `客户群群发任务「${existing.title}」当前状态为 ${existing.status}，已幂等跳过重复下发。`,
          broadcastId: existing.id,
          status: existing.status,
        };
      }
      if (args.contentText && existing && args.contentText.trim() !== existing.contentText.trim()) {
        await deps.groupBroadcastService.updateBroadcastDraft(ctx, args.broadcastId, {
          contentText: args.contentText.trim(),
        });
      }
      const res = await deps.groupBroadcastService.approveAndDispatch(ctx, args.broadcastId, {
        decision: 'APPROVED',
        fromHitlResume: true,
        idempotencyKey:
          execCtx?.approvedHitlContext?.approvalId ??
          execCtx?.executionId ??
          `gb_approve:${args.broadcastId}`,
      });
      return {
        ok: true,
        output: `已下发客户群群发任务至群主企微，共覆盖 ${res.targetChatIdsJson.length} 个客户群（状态：${res.status}）。`,
        broadcastId: res.id,
        status: res.status,
      };
    },
  };

  return [generateGroupBroadcastDraftTool, createGroupJoinWayTool, draftGroupBroadcastTool];
}

/** 注册 927 客户群活码与客户群精准群发 A2UI 确认卡构建器（R4-P2-4 预注入合法预览图，严禁前端直连 API） */
export function registerSysWecomGroupCardBuilders(
  builders: Map<string, HitlCustomCardBuilder>,
  db: LingShuDb,
  assetSearchPort?: WecomAssetSearchPort,
): void {
  builders.set('sys_wecom_create_group_join_way', async (ctx, input) => {
    const args = CreateGroupJoinWayToolArgsSchema.safeParse(input.args);
    const storeId = args.success ? args.data.storeId : undefined;
    const chatIdList = args.success ? args.data.chatIdList : [];
    const name = args.success ? args.data.name : '新建客户群活码';

    const { storeName, groupNames } = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
      const [store, conn] = await Promise.all([
        storeId ? storeRepository.findById(tx, ctx.tenantId, storeId as StoreId) : Promise.resolve(null),
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      ]);
      const groups =
        conn && chatIdList.length > 0
          ? await wecomGroupRepository.listByChatIds(tx, ctx.tenantId, conn.id, chatIdList)
          : [];
      return {
        storeName: store?.name ?? '未指定门店',
        groupNames: chatIdList.map((cid) => groups.find((g) => g.chatId === cid)?.name ?? cid),
      };
    });

    return {
      title: `创建客户群活码「${name}」`,
      summary: `挂接 ${chatIdList.length} 个客户群，自动满员切换`,
      cardKind: 'wecom_group_code_confirm',
      checkpointRefExtra: storeId ? { targetStoreId: storeId } : undefined,
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_group_code_confirm_root',
              component: 'wecom_group_code_confirm',
              props: {
                approvalId: input.approvalId,
                canDecide: hasPermission(ctx.role, 'connector.manage'),
                name,
                storeId: (storeId ?? ctx.storeId ?? '') as StoreId,
                storeName,
                sourceChannel: args.success ? args.data.sourceChannel : 'DOUYIN',
                groupChatIds: chatIdList,
                groupNames,
                autoCreateRoom: args.success ? args.data.autoCreateRoom : true,
                roomBaseName: args.success ? (args.data.roomBaseName ?? null) : null,
                deepLinkPath: '/scrm?tab=codes',
              },
            },
          ],
        },
      },
    };
  });

  builders.set('sys_wecom_draft_group_broadcast', async (ctx, input) => {
    const args = DraftGroupBroadcastToolArgsSchema.safeParse(input.args);
    const broadcastId = args.success ? (args.data.broadcastId as WecomGroupBroadcastId) : null;

    const detail = broadcastId
      ? await withTenantTransaction(db, ctx.tenantId, async (tx) => {
          const b = await wecomGroupRepository.findBroadcastById(tx, ctx.tenantId, broadcastId);
          if (!b) return null;
          const [targets, sub, store] = await Promise.all([
            wecomGroupRepository.listTargetsByBroadcast(tx, ctx.tenantId, broadcastId),
            subscriptionRepository.findByTenant(tx, ctx.tenantId),
            b.storeId ? storeRepository.findById(tx, ctx.tenantId, b.storeId as StoreId) : Promise.resolve(null),
          ]);
          const chatIds = targets.length > 0 ? targets.map((t) => t.chatId) : b.targetChatIdsJson;
          const groups =
            chatIds.length > 0
              ? await wecomGroupRepository.listByChatIds(tx, ctx.tenantId, b.connectionId, chatIds)
              : [];
          const nowCst = new Date(Date.now() + 8 * 3600_000);
          const monthKey = `${nowCst.getUTCFullYear()}-${String(nowCst.getUTCMonth() + 1).padStart(2, '0')}`;
          const usedMonth = await wecomGroupRepository.countMonthlyConsumedBroadcasts(tx, ctx.tenantId, monthKey);
          const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
          const ownerSet = new Set(groups.map((g) => g.ownerWecomUserId).filter(Boolean));
          const skippedMap = (b.skippedSummaryJson ?? {}) as Record<string, number>;
          const skippedDailyLimitCount =
            Number(skippedMap.DAILY_LIMIT ?? skippedMap.dailyLimit ?? 0) || 0;
          return {
            b,
            chatIds,
            groups,
            storeName: store?.name,
            ownerCount: Math.max(ownerSet.size, 1),
            skippedDailyLimitCount,
            quotaRemainingAfter: Math.max(0, ent.monthlyGroupBroadcastLimit - usedMonth - 1),
          };
        })
      : null;

    const assetIds = (detail?.b.assetIdsJson ?? []) as AssetId[];
    const resolvedAssets =
      assetIds.length > 0 && assetSearchPort?.resolveAssetsForWecomDispatch
        ? await assetSearchPort
            .resolveAssetsForWecomDispatch(ctx, ctx.tenantId, (detail?.b.storeId ?? null) as StoreId | null, assetIds)
            .catch(() => [])
        : [];

    const title = detail?.b.title ?? '客户群精准群发确认';
    const contentText = args.success && args.data.contentText ? args.data.contentText : (detail?.b.contentText ?? '');
    const targetGroupNames = (detail?.chatIds ?? []).map(
      (cid) => detail?.groups.find((g) => g.chatId === cid)?.name ?? cid,
    );

    return {
      title: `客户群精准群发「${title}」`,
      summary: `拟触达 ${targetGroupNames.length} 个客户群，确认后下发至群主企微发送`,
      cardKind: 'wecom_group_broadcast_confirm',
      checkpointRefExtra: detail?.b.storeId ? { targetStoreId: detail.b.storeId } : undefined,
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_group_broadcast_confirm_root',
              component: 'wecom_group_broadcast_confirm',
              props: {
                broadcastId: (broadcastId ?? 'wgb_pending') as WecomGroupBroadcastId,
                approvalId: input.approvalId,
                canDecide: hasPermission(ctx.role, 'content.publish'),
                title,
                storeId: (detail?.b.storeId ?? null) as StoreId | null,
                ...(detail?.storeName ? { storeName: detail.storeName } : {}),
                contentText,
                targetGroupCount: targetGroupNames.length,
                targetGroupNames: targetGroupNames.slice(0, 20),
                ownerCount: detail?.ownerCount ?? 1,
                skippedDailyLimitCount: detail?.skippedDailyLimitCount ?? 0,
                assets: resolvedAssets.map((a) => ({
                  assetId: a.assetId,
                  title: a.storageKey.split('/').pop() ?? a.assetId,
                  thumbUrl: `/api/v1/merchant/assets/${a.assetId}/file`,
                })),
                complianceSummary: '已通过私域合规校验',
                quotaRemainingAfter: detail?.quotaRemainingAfter ?? 0,
                deepLinkPath: '/scrm?tab=groups',
              },
            },
          ],
        },
      },
    };
  });
}
