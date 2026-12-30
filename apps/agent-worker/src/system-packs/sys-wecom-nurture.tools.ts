import { z } from 'zod';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  subscriptionRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  wecomNurtureSyncRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  hasPermission,
  IdFactory,
  StoreIdSchema,
  WECOM_MOMENTS_RHYTHM_LABELS,
  WecomMomentsTaskIdSchema,
  WecomWakeupCampaignIdSchema,
  type AssetId,
  type StoreId,
  type TenantContext,
  type WecomMomentsTaskId,
  type WecomWakeupCampaignId,
} from '@lingshu/shared';
import type { HitlCustomCardBuilder, ToolA2uiResultMarker, ToolSpec } from '@lingshu/agent-runtime';
import type {
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomMomentsService,
  createWecomWakeupService,
} from '@lingshu/core-domains/wecom';
import { formatDateInShanghai, formatYearMonthInShanghai } from '@lingshu/core-domains/wecom';

export interface SysWecomNurtureToolDeps {
  readonly db: LingShuDb;
  readonly contactSyncService?: ReturnType<typeof createWecomContactSyncService>;
  readonly wakeupService?: ReturnType<typeof createWecomWakeupService>;
  readonly momentsService?: ReturnType<typeof createWecomMomentsService>;
  readonly feedbackService?: ReturnType<typeof createWecomFeedbackService>;
}

/** 928 新增 7 个总管家 sys_wecom 工具（严格满足第 6 轮 P1-6B：recoveryPolicy + 查库草稿态唯一短路条件） */
export function createSysWecomNurtureTools(deps: SysWecomNurtureToolDeps): ToolSpec[] {
  const wakeupRadarTool: ToolSpec = {
    name: 'sys_wecom_wakeup_radar',
    description: '0 积分扫描当前可触达的企微沉默客户人数与跳过统计',
    parameters: z.object({ storeId: StoreIdSchema.optional() }),
    requiredPermission: 'lead.view',
    hitlLevel: 'L1_AUTO',
    isReadOnly: true,
    async execute(ctx, rawArgs) {
      if (!deps.wakeupService) return { ok: false, output: '当前环境未挂载沉默唤醒服务。' };
      const args = rawArgs as { storeId?: import('@lingshu/shared').StoreId };
      const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : args.storeId;
      const scan = await deps.wakeupService.scanSilentOpportunities(ctx, { storeId: effectiveStoreId });
      return {
        ok: true,
        output: `本次可触达 ${scan.eligible.length} 人，已自动跳过 ${scan.totalSkipped} 人（含防骚扰冷却与上限过滤）。`,
      };
    },
  };

  const nurtureReceiptsTool: ToolSpec = {
    name: 'sys_wecom_nurture_receipts',
    description: '查询近期企微沉默唤醒与朋友圈养熟的执行回执汇总',
    parameters: z.object({ storeId: StoreIdSchema.optional() }),
    requiredPermission: 'lead.view',
    hitlLevel: 'L1_AUTO',
    isReadOnly: true,
    async execute(ctx, rawArgs) {
      const args = rawArgs as { storeId?: import('@lingshu/shared').StoreId };
      const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : args.storeId;
      const [campaigns, moments] = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        Promise.all([
          wecomNurtureRepository.listCampaigns(tx, ctx.tenantId, { storeId: effectiveStoreId, limit: 5 }),
          wecomNurtureRepository.listMomentsTasks(tx, ctx.tenantId, { storeId: effectiveStoreId, limit: 5 }),
        ]),
      );
      return {
        ok: true,
        output: `近期共 ${campaigns.length} 场沉默唤醒方案、${moments.length} 条朋友圈排期任务。`,
      };
    },
  };

  const feedbackSummaryTool: ToolSpec = {
    name: 'sys_wecom_feedback_summary',
    description: '查询近 7/30 天企微私域高频未答盲区与流失抗拒点，并输出 wecom_feedback_digest 卡片',
    parameters: z.object({ windowDays: z.union([z.literal(7), z.literal(30)]).default(7) }),
    requiredPermission: 'lead.view',
    hitlLevel: 'L1_AUTO',
    isReadOnly: true,
    async execute(ctx, rawArgs) {
      const args = rawArgs as { windowDays?: 7 | 30 };
      const windowDays = args.windowDays ?? 7;
      const since = new Date(Date.now() - windowDays * 24 * 3600 * 1000);
      const { items, ent } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const storeIds = ctx.role !== 'tenant_owner' && ctx.storeId ? [ctx.storeId] : undefined;
        const [list, sub] = await Promise.all([
          wecomNurtureSyncRepository.listFeedbackInsights(tx, ctx.tenantId, {
            windowSince: since,
            storeIds,
            includePendingSidebarCandidates: true,
            limit: 10,
          }),
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ]);
        return { items: list, ent: getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL') };
      });
      if (ent.feedbackInsightScope === 'SANDBOX') {
        return {
          data: {
            ok: true,
            output: '当前面试体验版暂未开通私域盲区与反哺复盘，升级轻量获客组及以上即可查看近 7/30 天私域盲区与侧边栏推荐好问答。',
          },
        };
      }
      const canApplyFeedback = ent.feedbackInsightScope === 'FULL_WITH_FEEDBACK';
      const visibleItems = ent.feedbackInsightScope === 'TOP3_READONLY' ? items.slice(0, 3) : items.slice(0, 10);
      // P0-02：严格返回 ToolA2uiResultMarker（__a2uiSurfaces + data），避免整段卡片 JSON 泄漏给 LLM
      return {
        __a2uiSurfaces: [
          {
            version: '1.0',
            updateComponents: {
              surfaceId: IdFactory.surface(),
              components: [
                {
                  id: 'wecom_feedback_digest_root',
                  component: 'wecom_feedback_digest',
                  props: {
                    windowDays,
                    canApplyKb: hasPermission(ctx.role, 'kb.manage'),
                    canApplyFeedback,
                    items: visibleItems.map((i) => ({
                      insightId: i.id,
                      kind: i.kind,
                      title: i.title,
                      hitCount: i.hitCount,
                      suggestedTarget: i.suggestedTarget,
                      status: i.status,
                      sampleQuote: i.maskedSampleQuotesJson?.[0] ?? null,
                    })),
                  },
                },
              ],
            },
          },
        ],
        data: {
          ok: true,
          output: `近 ${windowDays} 天共发现 ${visibleItems.length} 条私域盲区与流失抗拒点洞察，已渲染复盘卡片。`,
        },
      } satisfies ToolA2uiResultMarker;
    },
  };

  /** P1-6B：显式 recoveryPolicy: 'IDEMPOTENT_REPLAY'；execute() 以查库草稿态 !== 'PENDING_APPROVAL' 作为唯一短路条件 */
  const prepareWakeupTool: ToolSpec = {
    name: 'sys_wecom_prepare_wakeup',
    description: '批准并下发企微沉默唤醒企业群发方案至员工手机确认',
    parameters: z.object({ campaignId: WecomWakeupCampaignIdSchema, storeId: StoreIdSchema.optional() }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_wakeup',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = rawArgs as { campaignId: WecomWakeupCampaignId };
      const monthKey = formatYearMonthInShanghai(new Date());
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [camp, conn, used, sub] = await Promise.all([
          wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, args.campaignId),
          wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
          wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey),
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ]);
        if (!camp) throw AppError.notFound('未找到指定沉默唤醒方案');
        if (ctx.role !== 'tenant_owner' && ctx.storeId && camp.storeId && camp.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权操作其他门店的沉默唤醒方案');
        }
        if (camp.status !== 'PENDING_APPROVAL') {
          throw AppError.conflict('该沉默唤醒方案已处理或取消，无需重复审批');
        }
        if (!conn || conn.status !== 'ACTIVE') {
          throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，请先检测连接' });
        }
        const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
        if (used >= ent.monthlyWakeupCampaignLimit) {
          throw AppError.of({ code: 'PLAN_QUOTA_EXCEEDED', httpStatus: 403, message: '本月沉默唤醒配额已用完，请升级套餐', action: 'UPGRADE_PLAN' });
        }
      });
    },
    async execute(ctx, rawArgs) {
      if (!deps.wakeupService) return { ok: false, output: '当前环境未挂载沉默唤醒服务。' };
      const args = rawArgs as { campaignId: WecomWakeupCampaignId };
      const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, args.campaignId),
      );
      if (!current) return { ok: false, output: '未找到指定沉默唤醒方案。' };
      // P1-6B：若草稿已由 /scrm 或此前重放处理完成（非 PENDING_APPROVAL），幂等短路返回最新摘要，绝不重复下发
      if (current.status !== 'PENDING_APPROVAL') {
        return {
          ok: true,
          output: `沉默唤醒方案「${current.title}」当前状态为 ${current.status}，已跳过重复下发。`,
        };
      }
      const res = await deps.wakeupService.decideCampaign(
        ctx,
        args.campaignId,
        { decision: 'APPROVED', idempotencyKey: `wb_wakeup:${args.campaignId}` },
        { fromHitlResume: true },
      );
      return {
        ok: true,
        output: `已派发至 ${res.totalStaffCount} 位员工企微，员工手机点「发送」即刻送达客户。`,
      };
    },
  };

  const prepareMomentsTool: ToolSpec = {
    name: 'sys_wecom_prepare_moments',
    description: '批准并下发企微合规朋友圈任务至员工手机确认发表',
    parameters: z.object({ taskId: WecomMomentsTaskIdSchema, storeId: StoreIdSchema.optional() }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.dispatch_moments',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = rawArgs as { taskId: WecomMomentsTaskId };
      const monthKey = formatYearMonthInShanghai(new Date());
      await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [task, conn, used, sub] = await Promise.all([
          wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, args.taskId),
          wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
          wecomNurtureRepository.countMonthlyMomentsQuotaUsed(tx, ctx.tenantId, monthKey),
          subscriptionRepository.findByTenant(tx, ctx.tenantId),
        ]);
        if (!task) throw AppError.notFound('未找到指定朋友圈任务');
        if (ctx.role !== 'tenant_owner' && ctx.storeId && task.storeId && task.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权操作其他门店的朋友圈任务');
        }
        if (task.status !== 'PENDING_APPROVAL') {
          throw AppError.conflict('该朋友圈任务已处理或取消，无需重复审批');
        }
        if (!conn || conn.status !== 'ACTIVE') {
          throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '企业微信连接已失效，请先检测连接' });
        }
        const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
        if (used >= ent.monthlyMomentsTaskLimit) {
          throw AppError.of({ code: 'PLAN_QUOTA_EXCEEDED', httpStatus: 403, message: '本月朋友圈配额已用完，请升级套餐', action: 'UPGRADE_PLAN' });
        }
      });
    },
    async execute(ctx, rawArgs) {
      if (!deps.momentsService) return { ok: false, output: '当前环境未挂载朋友圈养熟服务。' };
      const args = rawArgs as { taskId: WecomMomentsTaskId };
      const current = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, args.taskId),
      );
      if (!current) return { ok: false, output: '未找到指定朋友圈任务。' };
      // P1-6B：唯一幂等短路条件
      if (current.status !== 'PENDING_APPROVAL') {
        return {
          ok: true,
          output: `朋友圈排期（${current.scheduledDate}）当前状态为 ${current.status}，已跳过重复下发。`,
        };
      }
      const res = await deps.momentsService.decideMomentsTask(
        ctx,
        args.taskId,
        { decision: 'APPROVED', idempotencyKey: `wb_moments:${args.taskId}` },
        { fromHitlResume: true },
      );
      return {
        ok: true,
        output: `已派发至 ${res.totalStaffCount} 位员工企微，员工手机点「发表」即刻发布朋友圈。`,
      };
    },
  };

  const triggerContactSyncTool: ToolSpec = {
    name: 'sys_wecom_trigger_contact_sync',
    description: '触发企微存量外部联系人 0 积分合规同步（单次上限 5,000 人）',
    parameters: z.object({ filterTagIds: z.array(z.string().min(1)).max(50).optional() }),
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.trigger_contact_sync',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async execute(ctx, rawArgs) {
      if (!deps.contactSyncService) return { ok: false, output: '当前环境未挂载企微存量同步服务。' };
      const args = rawArgs as { filterTagIds?: string[] };
      const run = await deps.contactSyncService.triggerSync(ctx, {
        triggerSource: 'MANUAL',
        filterTagIds: args.filterTagIds,
      });
      return {
        ok: true,
        output: `已启动企微存量外部联系人同步（当前状态：${run.status}），全程 0 积分，请稍后查看同步结果。`,
      };
    },
  };

  const nudgeUnconfirmedStaffTool: ToolSpec = {
    name: 'sys_wecom_nudge_unconfirmed_staff',
    description: '对超 4 小时未确认群发或朋友圈的员工发送 0 积分企微应用消息轻催',
    parameters: z.object({
      kind: z.enum(['WAKEUP', 'MOMENTS']),
      targetId: z.string().min(1),
    }),
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_wecom.nudge_staff',
    isWriteExternal: true,
    recoveryPolicy: 'IDEMPOTENT_REPLAY',
    async execute(ctx, rawArgs) {
      const args = rawArgs as { kind: 'WAKEUP' | 'MOMENTS'; targetId: string };
      if (args.kind === 'WAKEUP') {
        if (!deps.wakeupService) return { ok: false, output: '未挂载沉默唤醒服务。' };
        const res = await deps.wakeupService.nudgeUnconfirmedStaff(ctx, args.targetId as WecomWakeupCampaignId);
        return {
          ok: true,
          output: `已发送 0 积分轻催给 ${res.nudgedCount} 位未确认员工（${res.skippedCooldownCount} 位处于 12 小时防打扰冷却期）。`,
        };
      }
      if (!deps.momentsService) return { ok: false, output: '未挂载朋友圈服务。' };
      const res = await deps.momentsService.nudgeUnpublishedStaff(ctx, args.targetId as WecomMomentsTaskId);
      return {
        ok: true,
        output: `已发送 0 积分轻催给 ${res.nudgedCount} 位未发表员工（${res.skippedCooldownCount} 位处于 12 小时防打扰冷却期）。`,
      };
    },
  };

  return [
    wakeupRadarTool,
    nurtureReceiptsTool,
    feedbackSummaryTool,
    prepareWakeupTool,
    prepareMomentsTool,
    triggerContactSyncTool,
    nudgeUnconfirmedStaffTool,
  ];
}

/** 为 928 新增的两张外发确认卡注册自定义 HITL 卡构建器 */
export function registerSysWecomNurtureCardBuilders(
  builders: Map<string, HitlCustomCardBuilder>,
  db: LingShuDb,
  assetSearchPort?: import('@lingshu/core-domains/wecom').WecomAssetSearchPort,
): void {
  async function resolveCardAssets(
    ctx: TenantContext,
    storeId: StoreId | null | undefined,
    assetIds: readonly string[],
  ) {
    const unique = [...new Set(assetIds.filter(Boolean))] as AssetId[];
    if (unique.length === 0 || !assetSearchPort?.resolveAssetsForWecomDispatch) {
      return new Map<string, { assetId: string; title: string; thumbUrl: string | null }>();
    }
    const rows = await assetSearchPort
      .resolveAssetsForWecomDispatch(ctx, ctx.tenantId, (storeId ?? null) as StoreId | null, unique)
      .catch(() => []);
    return new Map(
      rows.map((r) => [
        r.assetId,
        {
          assetId: r.assetId,
          title: r.storageKey.split('/').pop() ?? '门店实拍图',
          thumbUrl: `/api/v1/merchant/assets/${r.assetId}/file`,
        },
      ]),
    );
  }
  builders.set('sys_wecom_prepare_wakeup', async (ctx, input) => {
    const campaignId = WecomWakeupCampaignIdSchema.parse(input.args.campaignId);
    const monthKey = formatYearMonthInShanghai(new Date());
    const data = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
      const [camp, used, sub] = await Promise.all([
        wecomNurtureRepository.findCampaignById(tx, ctx.tenantId, campaignId),
        wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey),
        subscriptionRepository.findByTenant(tx, ctx.tenantId),
      ]);
      const ent = getWecomPlanEntitlements(sub?.planCode ?? 'TRIAL');
      return { camp, quotaRemainingAfter: Math.max(0, ent.monthlyWakeupCampaignLimit - used - 1) };
    });
    const camp = data.camp;
    const skippedCount = camp
      ? Object.values(camp.skippedSummaryJson).reduce((acc, n) => acc + n, 0)
      : 0;
    const allWakeupAssetIds = (camp?.groupsJson ?? []).flatMap((g) => g.assetIds ?? []);
    const wakeupAssetMap = await resolveCardAssets(ctx, camp?.storeId as StoreId | null | undefined, allWakeupAssetIds);

    return {
      title: `审批沉默唤醒 · ${camp?.title ?? '企微群发方案'}`,
      summary: `可触达 ${camp?.eligibleCount ?? 0} 人，共 ${camp?.groupsJson.length ?? 0} 个话术分组`,
      cardKind: 'wecom_wakeup_confirm',
      checkpointRefExtra: camp?.storeId ? { targetStoreId: camp.storeId, campaignId } : { campaignId },
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_wakeup_confirm_root',
              component: 'wecom_wakeup_confirm',
              props: {
                campaignId,
                approvalId: input.approvalId,
                campaignTitle: camp?.title ?? '企微沉默唤醒方案',
                eligibleCount: camp?.eligibleCount ?? 0,
                skippedCount,
                groupSummaries: (camp?.groupsJson ?? []).slice(0, 5).map((g) => {
                  const groupAssets = (g.assetIds ?? [])
                    .map((aid) => wakeupAssetMap.get(aid))
                    .filter((a): a is { assetId: string; title: string; thumbUrl: string | null } => Boolean(a));
                  return {
                    label: g.label,
                    customerCount: g.customerCount,
                    previewText: g.text.slice(0, 140),
                    assetCount: g.assetIds.length,
                    ...(groupAssets.length > 0 ? { assets: groupAssets } : {}),
                  };
                }),
                quotaRemainingAfter: data.quotaRemainingAfter,
                canDecide: hasPermission(ctx.role, 'content.publish'),
                complianceSummary: '已通过合规检查',
              },
            },
          ],
        },
      },
    };
  });

  builders.set('sys_wecom_prepare_moments', async (ctx, input) => {
    const taskId = WecomMomentsTaskIdSchema.parse(input.args.taskId);
    const { task, targetStaffNames } = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
      const t = await wecomNurtureRepository.findMomentsTaskById(tx, ctx.tenantId, taskId);
      if (!t) return { task: null, targetStaffNames: ['门店顾问'] };
      const members = await wecomConnectionRepository.listMembers(tx, ctx.tenantId, t.connectionId);
      const nameByUserId = new Map(members.map((m) => [m.wecomUserId, m.name]));
      const names =
        t.targetWecomUserIdsJson.length > 0
          ? t.targetWecomUserIdsJson.map((uid) => nameByUserId.get(uid) ?? '门店顾问')
          : ['门店顾问'];
      return { task: t, targetStaffNames: names };
    });
    const momentsAssetMap = await resolveCardAssets(ctx, task?.storeId as StoreId | null | undefined, task?.assetIdsJson ?? []);
    const momentsAssets = (task?.assetIdsJson ?? [])
      .map((aid) => momentsAssetMap.get(aid))
      .filter((a): a is { assetId: string; title: string; thumbUrl: string | null } => Boolean(a));
    const fallbackDate = formatDateInShanghai(new Date());
    return {
      title: `审批合规朋友圈 · ${task?.scheduledDate ?? fallbackDate}`,
      summary: `排期 ${task?.scheduledDate ?? fallbackDate}，${task?.assetIdsJson.length ?? 0} 张实拍图`,
      cardKind: 'wecom_moments_confirm',
      checkpointRefExtra: task?.storeId ? { targetStoreId: task.storeId, taskId } : { taskId },
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_moments_confirm_root',
              component: 'wecom_moments_confirm',
              props: {
                taskId,
                approvalId: input.approvalId,
                taskTitle: `${task?.scheduledDate ?? '今日'} ${task ? WECOM_MOMENTS_RHYTHM_LABELS[task.rhythm] : '合规朋友圈'}`,
                scheduledDate: task?.scheduledDate ?? fallbackDate,
                rhythmLabel: task ? WECOM_MOMENTS_RHYTHM_LABELS[task.rhythm] : '门店日常',
                contentPreview: (task?.contentText ?? '').slice(0, 200),
                assetCount: task?.assetIdsJson.length ?? 0,
                ...(momentsAssets.length > 0 ? { assets: momentsAssets } : {}),
                targetStaffNames,
                canDecide: hasPermission(ctx.role, 'content.publish'),
                complianceSummary: task?.complianceSummary ?? '已通过合规检查',
              },
            },
          ],
        },
      },
    };
  });
}
