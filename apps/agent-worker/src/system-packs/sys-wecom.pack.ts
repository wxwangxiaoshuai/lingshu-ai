import { z } from 'zod';
import type { HitlCustomCardBuilder, SystemCapabilityPack, ToolSpec } from '@lingshu/agent-runtime';
import {
  storeRepository,
  subscriptionRepository,
  wecomConnectionRepository,
  wecomSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  CreateStandardScrmChannelEntryBodySchema,
  hasPermission,
  IdFactory,
  WECOM_STANDARD_COPY,
  WecomSessionIdSchema,
  type PlanCode,
  type StoreId,
  type SystemCapabilityPackCode,
  type TenantContext,
  type WecomSessionId,
} from '@lingshu/shared';
import type {
  createWecomChannelEntryService,
  createWecomHandoffMuteService,
  createWecomRulesService,
} from '@lingshu/core-domains/wecom';

import {
  createSysWecomNurtureTools,
  registerSysWecomNurtureCardBuilders,
  type SysWecomNurtureToolDeps,
} from './sys-wecom-nurture.tools.js';
import {
  createSysWecomGroupTools,
  registerSysWecomGroupCardBuilders,
  type SysWecomGroupToolDeps,
} from './sys-wecom-groups.tools.js';

export interface SysWecomPackDeps extends SysWecomNurtureToolDeps, SysWecomGroupToolDeps {
  readonly db: LingShuDb;
  readonly channelEntryService?: ReturnType<typeof createWecomChannelEntryService>;
  readonly rulesService?: ReturnType<typeof createWecomRulesService>;
  readonly handoffMuteService?: ReturnType<typeof createWecomHandoffMuteService>;
  readonly getTenantPlanCode?: (ctx: TenantContext) => Promise<PlanCode>;
}

/**
 * 总管家 sys_wecom 能力包（FR-09 / P0-4 / P0-8 方案 A）：
 * - sys_wecom_daily_brief（只读战报，TRIAL 返回沙箱演练引导，付费档输出 wecom_daily_brief 卡片）
 * - 3 个 L2 写工具接入 system-pack-governance.ts HITL_DECISION 审批流并真实落库
 */
export function createSysWecomPack(deps: SysWecomPackDeps): SystemCapabilityPack {
  const dailyBriefTool: ToolSpec = {
    name: 'sys_wecom_daily_brief',
    description: '查询今日私域中心企微 AI 接待、待人工接管与线索沉淀战报',
    parameters: z.object({}).strict(),
    requiredPermission: 'lead.view',
    isReadOnly: true,
    async execute(ctx) {
      const planCode = deps.getTenantPlanCode
        ? await deps.getTenantPlanCode(ctx)
        : await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            const sub = await subscriptionRepository.findByTenant(tx, ctx.tenantId);
            return (sub?.planCode ?? 'TRIAL') as PlanCode;
          });

      if (planCode === 'TRIAL') {
        return {
          __a2uiSurfaces: [
            {
              version: '1.0',
              updateComponents: {
                surfaceId: IdFactory.surface(),
                components: [
                  {
                    id: 'wecom_brief_trial',
                    component: 'wecom_daily_brief',
                    props: {
                      dateLabel: '体验演练模式',
                      aiHostedCount: 0,
                      pendingHumanCount: 0,
                      todayLeadsCount: 0,
                      topHandoffReason: '体验版请前往私域中心演练 3 步接待流程',
                      deepLinkPath: '/scrm',
                    },
                  },
                ],
              },
            },
          ],
          data: {
            ok: true,
            output: WECOM_STANDARD_COPY.COPY_01_TRIAL_BANNER,
          },
        } satisfies import('@lingshu/agent-runtime').ToolA2uiResultMarker;
      }

      const storeIds = ctx.role !== 'tenant_owner' && ctx.storeId ? [ctx.storeId] : undefined;
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      const { counts, todayLeadsCount } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const [c, leads] = await Promise.all([
          wecomSessionRepository.countByHostState(tx, ctx.tenantId, storeIds),
          wecomSessionRepository.countTodayLeads(tx, ctx.tenantId, startOfToday, storeIds),
        ]);
        return { counts: c, todayLeadsCount: leads };
      });
      return {
        __a2uiSurfaces: [
          {
            version: '1.0',
            updateComponents: {
              surfaceId: IdFactory.surface(),
              components: [
                {
                  id: 'wecom_brief_root',
                  component: 'wecom_daily_brief',
                  props: {
                    dateLabel: '今日实时',
                    aiHostedCount: counts.aiHosted,
                    pendingHumanCount: counts.pendingHuman,
                    todayLeadsCount,
                    topHandoffReason: counts.pendingHuman > 0 ? '客户咨询待人工跟进' : null,
                    deepLinkPath: '/scrm?tab=hosting',
                  },
                },
              ],
            },
          },
        ],
        data: {
          ok: true,
          output: `当前 AI 接待中 ${counts.aiHosted} 个，待人工接管 ${counts.pendingHuman} 个，人工跟进中 ${counts.humanActive} 个，今日私域新增线索 ${todayLeadsCount} 条。`,
        },
      } satisfies import('@lingshu/agent-runtime').ToolA2uiResultMarker;
    },
  };

  const prepareChannelCodeTool: ToolSpec = {
    name: 'sys_wecom_prepare_channel_code',
    description: '创建企微好友活码或微信客服入口并自动同步归因规则（客户群活码请使用 sys_wecom_create_group_join_way）',
    parameters: CreateStandardScrmChannelEntryBodySchema,
    requiredPermission: 'connector.manage',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    hitlLevel: 'L2_INLINE_CONFIRM',
    async beforeHitlGuard(ctx, rawArgs) {
      const parsed = CreateStandardScrmChannelEntryBodySchema.parse(rawArgs);
      if (ctx.role !== 'tenant_owner' && parsed.storeId && ctx.storeId && parsed.storeId !== ctx.storeId) {
        throw AppError.forbidden('当前角色无权跨门店创建其他门店的企微活码入口。');
      }
      const active = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      );
      if (!active) {
        throw AppError.of({
          code: 'WECOM_CONNECTION_NOT_FOUND',
          httpStatus: 400,
          message: '当前企业尚未绑定企微连接，请先前往私域中心完成接入后再创建活码。',
        });
      }
    },
    async execute(ctx, rawArgs) {
      if (!deps.channelEntryService) {
        return { ok: false, output: '当前环境未挂载企微渠道入口服务，请前往私域中心操作。' };
      }
      const args = CreateStandardScrmChannelEntryBodySchema.parse(rawArgs);
      const created = await deps.channelEntryService.createEntry(ctx, args);
      return {
        ok: true,
        output: `已创建企微入口「${created.name}」。`,
        entryId: created.id,
        qrCodeUrl: created.qrCodeUrl,
        kfUrl: created.kfUrl,
      };
    },
  };

  const prepareAddKeywordTool: ToolSpec = {
    name: 'sys_wecom_prepare_add_keyword',
    description: '为企业新增一条自定义转人工触发关键词',
    parameters: z.object({
      keyword: z.string().trim().min(1).max(32),
      reasonSummary: z.string().trim().max(120).optional(),
    }),
    requiredPermission: 'connector.manage',
    hitlLevel: 'L2_INLINE_CONFIRM',
    async beforeHitlGuard(ctx) {
      const active = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      );
      if (!active) {
        throw AppError.of({
          code: 'WECOM_CONNECTION_NOT_FOUND',
          httpStatus: 400,
          message: '当前企业尚未绑定企微连接，请先前往私域中心完成接入后再配置转人工词。',
        });
      }
    },
    async execute(ctx, rawArgs, _signal, execCtx) {
      if (!deps.rulesService) {
        return { ok: false, output: '当前环境未挂载企微规则服务，请前往私域中心操作。' };
      }
      const args = rawArgs as { keyword: string };
      const active = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId),
      );
      if (!active) {
        return { ok: false, output: '当前企业尚未绑定企微连接，请先在私域中心完成接入。' };
      }
      const nextKeywords = [...active.customHandoffKeywordsJson, args.keyword.trim()];
      await deps.rulesService.updateHandoffKeywords(ctx, {
        idempotencyKey:
          execCtx?.approvedHitlContext?.approvalId ??
          execCtx?.executionId ??
          `wecom_kw:${ctx.tenantId}:${active.configVersion}`,
        expectedVersion: active.configVersion,
        customKeywords: nextKeywords,
      });
      return {
        ok: true,
        output: `已将「${args.keyword.trim()}」纳入企业自定义转人工词库配置。`,
      };
    },
  };

  const prepareHandbackTool: ToolSpec = {
    name: 'sys_wecom_prepare_handback',
    description: '将人工接管中的企微私域会话一键交回 AI 托管',
    parameters: z.object({
      sessionId: WecomSessionIdSchema,
      reasonSummary: z.string().trim().max(120).optional(),
    }),
    requiredPermission: 'lead.follow',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    hitlLevel: 'L2_INLINE_CONFIRM',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = rawArgs as { sessionId: WecomSessionId };
      const sess = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomSessionRepository.findById(tx, ctx.tenantId, args.sessionId),
      );
      if (!sess) {
        throw AppError.of({
          code: 'WECOM_SESSION_NOT_FOUND',
          httpStatus: 404,
          message: '目标企微会话不存在或不属于当前企业，无法发起交回托管审批。',
        });
      }
      if (ctx.role !== 'tenant_owner' && sess.storeId && ctx.storeId && sess.storeId !== ctx.storeId) {
        throw AppError.forbidden('当前角色无权跨门店操作其他门店的企微会话。');
      }
      if (sess.hostState === 'AI_HOSTED') {
        throw AppError.conflict('该企微会话当前已处于 AI 自动托管状态，无需重复交回。');
      }
    },
    async execute(ctx, rawArgs) {
      if (!deps.handoffMuteService) {
        return { ok: false, output: '当前环境未挂载企微托管状态机服务。' };
      }
      const args = rawArgs as { sessionId: WecomSessionId };
      const res = await deps.handoffMuteService.handbackToAi(ctx, args.sessionId);
      return { ok: true, output: `会话已交回 AI 托管（当前状态：${res.hostState}）。` };
    },
  };

  return {
    packCode: 'sys_wecom' satisfies SystemCapabilityPackCode,
    displayName: '私域与企微中心',
    description: '支持企微私域每日战报查询、创建渠道活码/客服入口、新增转人工词与交回 AI 托管。',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['workspace.chat', 'lead.view'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '1. 查询今日私域托管概况调用 sys_wecom_daily_brief；\n' +
      '2. 建活码/客服入口调用 sys_wecom_prepare_channel_code（需 L2 审批）；\n' +
      '3. 加转人工词调用 sys_wecom_prepare_add_keyword（需 L2 审批）；\n' +
      '4. 交回 AI 托管调用 sys_wecom_prepare_handback（需 L2 审批）；\n' +
      '5. 扫描可触达沉默客户调用 sys_wecom_wakeup_radar，查询养熟回执调用 sys_wecom_nurture_receipts，查询私域盲区/流失抗拒点复盘调用 sys_wecom_feedback_summary；\n' +
      '6. 下发沉默唤醒方案调用 sys_wecom_prepare_wakeup，下发合规朋友圈调用 sys_wecom_prepare_moments，触发存量客户同步调用 sys_wecom_trigger_contact_sync，轻催超时未确认员工调用 sys_wecom_nudge_unconfirmed_staff（均需 L2 审批）。',
    tools: [
      dailyBriefTool,
      prepareChannelCodeTool,
      prepareAddKeywordTool,
      prepareHandbackTool,
      ...createSysWecomNurtureTools(deps),
      ...createSysWecomGroupTools(deps),
    ],
  };
}

/** 为 sys_wecom 3 个 L2 写工具构建专用 wecom_code_confirm / wecom_ops_confirm A2UI 确认卡（P0-4） */
export function createSysWecomCardBuilders(deps: {
  readonly db: LingShuDb;
  readonly assetSearchPort?: import('@lingshu/core-domains/wecom').WecomAssetSearchPort;
}): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_wecom_prepare_channel_code', async (ctx, input) => {
    const args = CreateStandardScrmChannelEntryBodySchema.parse(input.args);
    const storeName = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const stores = await storeRepository.listByTenant(tx, ctx.tenantId);
      return stores.find((s) => s.id === args.storeId)?.name ?? '指定门店';
    });
    const targetServicerName =
      args.entryType === 'KF_LINK'
        ? '微信客服账号'
        : args.servicerWecomUserIds.length > 0
          ? `${args.servicerWecomUserIds.length} 名门店顾问`
          : '默认门店顾问';

    return {
      title: `创建私域渠道入口 · ${args.name}`,
      summary: `为门店「${storeName}」创建${args.entryType === 'CONTACT_WAY' ? '企微好友活码' : '微信客服入口'}「${args.name}」`,
      cardKind: 'wecom_code_confirm',
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_code_confirm_root',
              component: 'wecom_code_confirm',
              props: {
                approvalId: input.approvalId,
                canDecide: hasPermission(ctx.role, 'connector.manage'),
                name: args.name,
                entryType: args.entryType,
                storeId: args.storeId,
                storeName,
                sourceChannel: args.sourceChannel,
                kfAccountId: args.kfAccountId ?? null,
                servicerWecomUserIds: args.servicerWecomUserIds,
                targetServicerName,
                promisedOffer: args.promisedOffer ?? null,
              },
            },
          ],
        },
      },
    };
  });

  builders.set('sys_wecom_prepare_add_keyword', async (ctx, input) => {
    const keyword = String(input.args.keyword ?? '').trim();
    const reasonSummary =
      typeof input.args.reasonSummary === 'string' && input.args.reasonSummary.trim()
        ? input.args.reasonSummary.trim()
        : `客户消息包含「${keyword}」时自动转人工接管`;

    return {
      title: `新增转人工关键词 · ${keyword}`,
      summary: `将「${keyword}」加入企业自定义转人工词库`,
      cardKind: 'wecom_ops_confirm',
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_ops_add_kw_root',
              component: 'wecom_ops_confirm',
              props: {
                approvalId: input.approvalId,
                canDecide: hasPermission(ctx.role, 'connector.manage'),
                opKind: 'ADD_HANDOFF_KEYWORD',
                targetLabel: `新增转人工关键词「${keyword}」`,
                keyword,
                reasonSummary,
              },
            },
          ],
        },
      },
    };
  });

  builders.set('sys_wecom_prepare_handback', async (ctx, input) => {
    const sessionId = String(input.args.sessionId ?? '') as WecomSessionId;
    const reasonSummary =
      typeof input.args.reasonSummary === 'string' && input.args.reasonSummary.trim()
        ? input.args.reasonSummary.trim()
        : '解除 2 小时静音并将微信客服会话交回 AI 托管';
    const sess = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomSessionRepository.findById(tx, ctx.tenantId, sessionId),
    ).catch(() => null);

    return {
      title: '交回 AI 自动托管',
      summary: reasonSummary,
      cardKind: 'wecom_ops_confirm',
      checkpointRefExtra: sess?.storeId ? { targetStoreId: sess.storeId } : undefined,
      a2uiCard: {
        version: '1.0',
        updateComponents: {
          surfaceId: IdFactory.surface(),
          components: [
            {
              id: 'wecom_ops_handback_root',
              component: 'wecom_ops_confirm',
              props: {
                approvalId: input.approvalId,
                canDecide: hasPermission(ctx.role, 'lead.follow'),
                opKind: 'HANDBACK_SESSION',
                targetLabel: '解除静音并交回 AI 托管',
                sessionId,
                ...(sess?.storeId ? { storeId: sess.storeId as StoreId } : {}),
                reasonSummary,
              },
            },
          ],
        },
      },
    };
  });

  registerSysWecomNurtureCardBuilders(builders, deps.db, deps.assetSearchPort);
  registerSysWecomGroupCardBuilders(builders, deps.db, deps.assetSearchPort);
  return builders;
}
