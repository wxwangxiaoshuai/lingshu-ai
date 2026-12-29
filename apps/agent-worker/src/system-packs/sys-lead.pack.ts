import { z } from 'zod';
import {
  getLeadSourceChannelLabel,
  IdFactory,
  LEAD_INVALID_REASON_LABELS,
  LEAD_LOST_REASON_LABELS,
  LEAD_STATUS_LABELS,
  LeadIdSchema,
  LeadIntentLevelSchema,
  LeadSourceChannelCodeSchema,
  LeadStatusSchema,
  type A2UIV1Message,
  type LeadHandoffCardProps,
  type LeadId,
  type SystemCapabilityPackCode,
  type SystemOpConfirmDiffRow,
} from '@lingshu/shared';
import type {
  HandoffBusPort,
  LeadAttributionQueryPort,
  LeadIngestPort,
  LeadManagementService,
} from '@lingshu/core-domains/lead';
import { agentTurnRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import {
  SYS_LEAD_CREATE_ARGS_SCHEMA,
  SYS_LEAD_PROGRESS_ARGS_SCHEMA,
  type HitlCustomCardBuilder,
  type SystemCapabilityPack,
  type ToolA2uiResultMarker,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { buildSystemOpConfirmSurface } from './sys-op-cards.helpers.js';

export interface SysLeadPackDeps {
  readonly db?: LingShuDb;
  readonly leadIngestPort?: LeadIngestPort;
  readonly leadHandoffBus?: HandoffBusPort;
  readonly leadAttributionQueryPort?: LeadAttributionQueryPort;
  readonly leadManagementService?: LeadManagementService;
}

const SYS_LEAD_LIST_PARAMS = z.object({
  status: LeadStatusSchema.optional(),
  intentLevel: LeadIntentLevelSchema.optional(),
  sourceChannel: LeadSourceChannelCodeSchema.optional(),
  keyword: z.string().trim().max(80).optional(),
  pageSize: z.number().int().min(1).max(30).optional().default(10),
});

const SYS_LEAD_ROI_PARAMS = z.object({
  rangeDays: z.number().int().min(1).max(365).optional().default(30),
  attributionModel: z.enum(['FIRST_TOUCH', 'LAST_TOUCH']).optional().default('FIRST_TOUCH'),
  groupBy: z
    .enum(['sourceChannel', 'sourceObject', 'sourceEngine', 'intentTag', 'storeId'])
    .optional()
    .default('sourceChannel'),
});

const SYS_LEAD_HANDOFF_PARAMS = z.object({
  leadId: LeadIdSchema,
  targetAgentCode: z.string().trim().min(1).max(64).optional(),
  note: z.string().trim().max(300).optional(),
});

/** 构造工作台 lead_handoff 业务卡（严格收口 5 类 LiquidActionKind） */
export function buildLeadHandoffSurfaceMessage(props: LeadHandoffCardProps): A2UIV1Message {
  const surfaceId = IdFactory.surface();
  const cardRefId = props.cardRefId ?? `lead_handoff:${props.leadId ?? 'unknown'}:${surfaceId}`;
  return {
    version: '1.0',
    updateComponents: {
      surfaceId,
      components: [
        {
          id: `lead_handoff_${props.leadId ?? surfaceId}`,
          component: 'lead_handoff',
          props: {
            ...props,
            cardRefId,
          },
        },
      ],
    },
  };
}

/** 为 sys_lead 2 个 L2 写工具构造原位确认卡（SystemOpConfirmCard） */
export function createSysLeadCardBuilders(): ReadonlyMap<string, HitlCustomCardBuilder> {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('sys_lead_create', async (_ctx, input) => {
    const args = input.args as Record<string, unknown>;
    const name = typeof args.customerName === 'string' && args.customerName.trim() ? args.customerName.trim() : '未知潜客';
    const channel = typeof args.sourceChannel === 'string' ? getLeadSourceChannelLabel(args.sourceChannel) : '手动录入';
    const diffRows: SystemOpConfirmDiffRow[] = [
      { label: '客户称呼', after: name, highlight: true },
      ...(typeof args.phone === 'string' && args.phone.trim()
        ? [{ label: '手机号', after: args.phone.trim().replace(/^(\d{3})\d+(\d{4})$/, '$1****$2') }]
        : []),
      { label: '来源渠道', after: channel },
      ...(typeof args.intentTag === 'string' && args.intentTag.trim()
        ? [{ label: '核心意图', after: args.intentTag.trim() }]
        : []),
    ];
    return {
      title: `录入新线索 · ${name}`,
      summary: `将客户「${name}」录入线索中心（来源：${channel}）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '录入新线索',
        targetDisplayName: name,
        diffRows,
        confirmLabel: '确认录入线索',
      }),
    };
  });

  builders.set('sys_lead_progress', async (_ctx, input) => {
    const args = input.args as Record<string, unknown>;
    const statusKey = typeof args.targetStatus === 'string' ? (args.targetStatus as keyof typeof LEAD_STATUS_LABELS) : null;
    const statusLabel = statusKey ? (LEAD_STATUS_LABELS[statusKey] ?? statusKey) : '记录跟进';
    const dealCents = typeof args.dealAmountDeltaCents === 'number' ? args.dealAmountDeltaCents : null;
    const lostKey = typeof args.lostReason === 'string' ? (args.lostReason as keyof typeof LEAD_LOST_REASON_LABELS) : null;
    const invalidKey = typeof args.invalidReason === 'string' ? (args.invalidReason as keyof typeof LEAD_INVALID_REASON_LABELS) : null;
    const diffRows: SystemOpConfirmDiffRow[] = [
      ...(statusKey ? [{ label: '目标状态', after: statusLabel, highlight: true }] : []),
      ...(dealCents ? [{ label: '成交金额', after: `¥${(dealCents / 100).toFixed(2)}`, highlight: true }] : []),
      ...(lostKey ? [{ label: '流失原因', after: LEAD_LOST_REASON_LABELS[lostKey] ?? lostKey }] : []),
      ...(invalidKey ? [{ label: '无效原因', after: LEAD_INVALID_REASON_LABELS[invalidKey] ?? invalidKey }] : []),
      ...(typeof args.note === 'string' && args.note.trim() ? [{ label: '跟进备注', after: args.note.trim() }] : []),
    ];
    return {
      title: `推进线索进度 · ${statusLabel}`,
      summary: `更新线索状态或跟进记录（${statusLabel}${dealCents ? ` · ¥${(dealCents / 100).toFixed(2)}` : ''}）`,
      cardKind: 'system_op_confirm',
      a2uiCard: buildSystemOpConfirmSurface({
        approvalId: input.approvalId,
        level: input.level,
        operationTitle: '更新线索进度',
        targetDisplayName: statusLabel,
        diffRows: diffRows.length > 0 ? diffRows : [{ label: '操作', after: '更新线索跟进记录' }],
        confirmLabel: '确认保存进度',
      }),
    };
  });

  return builders;
}

/** AI 总管家 sys_lead 系统能力包（按 lead.view / lead.follow / lead.handoff 角色权限前置剪枝） */
export function createSysLeadPack(deps: SysLeadPackDeps): SystemCapabilityPack {
  const listTool: ToolSpec<typeof SYS_LEAD_LIST_PARAMS> = {
    name: 'sys_lead_list',
    displayName: '查询线索列表',
    description: '按状态、意向等级、来源渠道或关键词查询门店脱敏线索列表，返回可读客户名称与交接状态。',
    parameters: SYS_LEAD_LIST_PARAMS,
    requiredPermission: 'lead.view',
    isReadOnly: true,
    timeoutMs: 10_000,
    retryable: true,
    async execute(ctx, args) {
      if (!deps.leadManagementService) return { ok: false, message: '线索服务暂不可用' };
      const res = await deps.leadManagementService.listLeads(ctx, {
        status: args.status,
        intentLevel: args.intentLevel,
        sourceChannel: args.sourceChannel,
        keyword: args.keyword,
        page: 1,
        pageSize: args.pageSize,
      });
      return {
        ok: true,
        total: res.total,
        items: res.items.map((item) => ({
          leadId: item.id,
          customerName: item.customerName,
          phoneMasked: item.phoneMasked,
          status: item.status,
          statusLabel: item.statusLabel,
          intentLevel: item.intentLevel,
          sourceChannelLabel: item.firstTouchChannelLabel,
          intentTag: item.lastTouchIntentTag ?? item.firstTouchIntentTag,
          handoffStateLabel: item.handoffStateLabel,
          handoffTargetAgentName: item.handoffTargetAgentName,
          dealAmountYuan: item.dealAmountCents != null ? Number((item.dealAmountCents / 100).toFixed(2)) : null,
        })),
      };
    },
  };

  const roiTool: ToolSpec<typeof SYS_LEAD_ROI_PARAMS> = {
    name: 'sys_lead_roi_summary',
    displayName: '查询线索渠道 ROI 复盘',
    description: '调用 LeadAttributionQueryPort 统计各渠道/对象转化漏斗、成交单数与金额，以及真实流失抗拒点和无效流量分布。',
    parameters: SYS_LEAD_ROI_PARAMS,
    requiredPermission: 'lead.view',
    isReadOnly: true,
    timeoutMs: 10_000,
    retryable: true,
    async execute(ctx, args) {
      if (!deps.leadAttributionQueryPort) return { ok: false, message: '归因聚合服务暂不可用' };
      const dateFromIso = new Date(Date.now() - args.rangeDays * 86_400_000).toISOString();
      const summary = await deps.leadAttributionQueryPort.queryAttributionSummary(ctx, {
        dateFromIso,
        attributionModel: args.attributionModel,
        groupBy: args.groupBy,
      });
      return { ok: true, rangeDays: args.rangeDays, attributionModel: args.attributionModel, ...summary };
    },
  };

  const createTool: ToolSpec<typeof SYS_LEAD_CREATE_ARGS_SCHEMA> = {
    name: 'sys_lead_create',
    displayName: '自然语言录入线索',
    description: '将对话中提及的客户称呼、联系方式、来源与意图录入线索中心（需经 L2 原位确认卡确认）。',
    parameters: SYS_LEAD_CREATE_ARGS_SCHEMA,
    requiredPermission: 'lead.follow',
    isReadOnly: false,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_lead.create',
    timeoutMs: 15_000,
    retryable: false,
    async execute(ctx, args) {
      if (!deps.leadIngestPort) return { ok: false, message: '线索入池服务暂不可用' };
      const res = await deps.leadIngestPort.ingestLead(ctx, {
        ...args,
        idempotencyKey: args.idempotencyKey ?? `sys_lead:${ctx.traceId}:${Date.now()}`,
        triggerSource: 'AGENT_TOOL',
      });
      return {
        ok: true,
        leadId: res.leadId,
        isMerged: res.isMerged,
        handoffState: res.handoffState,
        handoffId: res.handoffId,
      };
    },
  };

  const progressTool: ToolSpec<typeof SYS_LEAD_PROGRESS_ARGS_SCHEMA> = {
    name: 'sys_lead_progress',
    displayName: '推进线索状态与成交记录',
    description: '更新指定线索的状态、成交金额（整数分）、流失/无效原因或跟进备注（需经 L2 原位确认卡确认）。',
    parameters: SYS_LEAD_PROGRESS_ARGS_SCHEMA,
    requiredPermission: 'lead.follow',
    isReadOnly: false,
    hitlLevel: 'L2_INLINE_CONFIRM',
    actionType: 'sys_lead.progress',
    timeoutMs: 15_000,
    retryable: false,
    async execute(ctx, args) {
      if (!deps.leadManagementService) return { ok: false, message: '线索管理服务暂不可用' };
      const { leadId, ...patch } = args;
      const detail = await deps.leadManagementService.updateLeadProgress(ctx, leadId as LeadId, patch);
      return {
        ok: true,
        leadId: detail.id,
        customerName: detail.customerName,
        status: detail.status,
        statusLabel: detail.statusLabel,
        dealAmountCents: detail.dealAmountCents,
      };
    },
  };

  const handoffTool: ToolSpec<typeof SYS_LEAD_HANDOFF_PARAMS> = {
    name: 'sys_lead_handoff',
    displayName: '跨数字员工交接线索',
    description: '将指定线索由 AI 总管家交接给目标数字员工承接，并在对话流原位渲染 lead_handoff 业务卡（含正常与降级一键重派）。',
    parameters: SYS_LEAD_HANDOFF_PARAMS,
    requiredPermission: 'lead.handoff',
    isReadOnly: false,
    timeoutMs: 20_000,
    retryable: false,
    async execute(ctx, args, _signal, execCtx): Promise<ToolA2uiResultMarker | Record<string, unknown>> {
      if (!deps.leadHandoffBus || !deps.leadManagementService) {
        return { ok: false, message: '线索交接总线暂不可用' };
      }
      const detail = await deps.leadManagementService.getLeadDetail(ctx, args.leadId as LeadId);
      const turnMeta =
        execCtx?.turnId && deps.db
          ? await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
              agentTurnRepository.findById(tx, ctx.tenantId, execCtx.turnId!),
            )
          : null;
      const surfaceId = IdFactory.surface();
      const cardRefId = `lead_handoff:${detail.id}:${surfaceId}`;
      const dispatchRes = await deps.leadHandoffBus.dispatchLeadHandoff(ctx, {
        leadId: detail.id,
        targetAgentCode: args.targetAgentCode,
        triggerSource: 'AGENT_TOOL',
        sourceSessionId: turnMeta?.sessionId ?? null,
        sourceThreadId: turnMeta?.threadId ?? null,
        sourceTurnId: execCtx?.turnId ?? null,
        cardRefId,
        ...(args.note ? { note: args.note } : {}),
      });

      const isDegraded = dispatchRes.handoffState === 'DEGRADED';
      const card = buildLeadHandoffSurfaceMessage({
        cardRefId,
        handoffId: dispatchRes.handoffId,
        leadId: detail.id,
        customerName: detail.customerName,
        sourceChannelName: detail.firstTouchChannelLabel,
        intentTag: detail.lastTouchIntentTag ?? detail.firstTouchIntentTag ?? undefined,
        fromAgentCode: 'orchestrator',
        fromAgentName: 'AI 总管家',
        toAgentCode: dispatchRes.toAgentCode ?? args.targetAgentCode ?? 'wecom_basic',
        toAgentName: dispatchRes.toAgentName ?? args.targetAgentCode ?? '目标数字员工',
        status: isDegraded ? 'DEGRADED' : 'DISPATCHED',
        summary: isDegraded
          ? (dispatchRes.degradedReasonZh ?? '交接暂未唤醒目标数字员工，可一键重试')
          : `已将「${detail.customerName}」交接给「${dispatchRes.toAgentName ?? dispatchRes.toAgentCode}」承接`,
        degradedCode: dispatchRes.degradedCode,
        degradedReasonZh: dispatchRes.degradedReasonZh,
        canRetry: isDegraded,
      });

      return {
        __a2uiSurfaces: [card],
        data: {
          ok: true,
          leadId: detail.id,
          handoffState: dispatchRes.handoffState,
          handoffId: dispatchRes.handoffId,
          toAgentName: dispatchRes.toAgentName,
          degradedCode: dispatchRes.degradedCode,
          degradedReasonZh: dispatchRes.degradedReasonZh,
        },
      };
    },
  };

  return {
    packCode: 'sys_lead' satisfies SystemCapabilityPackCode,
    displayName: '线索与交接管理',
    description: '查询线索与渠道 ROI 漏斗、自然语言录入/推进线索、以及跨数字员工交接线索',
    executionMode: 'sync',
    preload: false,
    requiredPermissions: ['lead.view'],
    minPlanCode: 'TRIAL',
    usageGuide:
      '1. 查询线索或复盘渠道 ROI/流失原因调用 sys_lead_list / sys_lead_roi_summary（只读自动执行）；\n' +
      '2. 录入线索或推进状态/成交/流失调用 sys_lead_create / sys_lead_progress（走原位确认卡）；\n' +
      '3. 将线索交接给数字员工调用 sys_lead_handoff（在对话流原位输出 lead_handoff 业务卡）。',
    tools: [listTool, roiTool, createTool, progressTool, handoffTool],
  };
}
