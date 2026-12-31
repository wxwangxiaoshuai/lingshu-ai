import type { PlanCode, TenantContext } from '@lingshu/shared';
import type { AgentHarnessPlugin, RunPluginContext } from '../core/plugin.js';
import {
  SYSTEM_PACK_PRUNED_VIEW_STATE_KEY,
  type PrunedPackView,
} from '../core/system-capability-pack.js';

/** 静态自省总预算上限（扩容至 3200 字符，确保全部 17 个能力包完整注入不被尾部截断） */
export const MAX_STATIC_INTROSPECTION_CHARS = 3200;

export interface OrchestratorIntrospectionSnapshot {
  readonly staticContext: {
    readonly roleLabel: string;
    readonly permissionSummary: string;
    readonly storeTopology: 'SINGLE_STORE' | 'MULTI_STORE';
    readonly currentStoreName?: string;
    readonly planCode: PlanCode;
    readonly teamRosterLines: readonly string[];
  };
  readonly dynamicPulse: {
    /** 仅具备审批查看权限时返回 */
    readonly pendingApprovalCount?: number;
    /** 仅具备 kb.manage 时返回 */
    readonly failedKbDocCount?: number;
    /** 仅具备 billing.view 时返回，绝不向无权角色暴露积分信息 */
    readonly creditHealthLabel?: '充足' | '偏低' | '已耗尽';
  };
}

export interface OrchestratorIntrospectionPort {
  collect(ctx: TenantContext): Promise<OrchestratorIntrospectionSnapshot>;
}

const PLAN_DISPLAY_LABELS: Readonly<Record<PlanCode, string>> = {
  TRIAL: '面试体验版（TRIAL）',
  LITE: '轻量获客组（LITE）',
  PRO: '全能增长小队（PRO）',
  ENTERPRISE: '企业定制版（ENTERPRISE）',
};

/** 构造静态自省文本块（Layer 3，字节稳定，严格受 MAX_STATIC_INTROSPECTION_CHARS 预算约束） */
export function formatStaticIntrospectionSection(
  staticCtx: OrchestratorIntrospectionSnapshot['staticContext'],
  packCatalogLines: readonly string[],
): string {
  const planLabel = PLAN_DISPLAY_LABELS[staticCtx.planCode] ?? staticCtx.planCode;
  const storeLine =
    staticCtx.storeTopology === 'SINGLE_STORE'
      ? '门店形态：单店企业（默认无需反复询问门店归属）'
      : `门店形态：多店企业${staticCtx.currentStoreName ? `（当前门店：${staticCtx.currentStoreName}）` : ''}`;

  const lines: string[] = [
    '[AI 总管家静态全局自省]',
    `操作人角色：${staticCtx.roleLabel}（${staticCtx.permissionSummary}）`,
    storeLine,
    `当前订阅套餐：${planLabel}`,
  ];

  if (staticCtx.teamRosterLines.length > 0) {
    lines.push(`数字员工团队：${staticCtx.teamRosterLines.join('；')}`);
  }
  lines.push(
    '[总管家交互准则] 1) L2/L3 需确认工具参数齐全直接调用弹审批卡，勿先文字追问确认，缺项仅简短补问；2) 查团队加入申请走 sys_store_team(sys_team_list_join_requests)，勿用 sys_approval_list；3) 无邀请权限直接回复「当前角色不能生成邀请链接，请联系老板处理」，勿反复试探；4) 邀请链接回执已展示门店、角色、有效期与复制操作，成功后只简短说明同事打开链接申请、负责人审核的下一步，不重复卡片、不再说等待确认；未成功时不得声称已生成。5) 最终回复严禁输出内部 ID、工具标识或协议错误原文。',
  );
  if (packCatalogLines.length > 0) {
    lines.push('可用系统能力包（已按当前账号权限与套餐剪枝）：');
    lines.push(...packCatalogLines);
  }

  const raw = lines.join('\n');
  if (raw.length <= MAX_STATIC_INTROSPECTION_CHARS) return raw;
  return `${raw.slice(0, MAX_STATIC_INTROSPECTION_CHARS - 12)}\n（上下文已按预算截断）`;
}

/** 构造动态经营脉搏尾注（Layer 5，绝不混入 Layer 1-3，保护 Prompt Cache） */
export function formatDynamicPulseTailHint(
  pulse: OrchestratorIntrospectionSnapshot['dynamicPulse'],
): string | null {
  const parts: string[] = [];
  if (typeof pulse.pendingApprovalCount === 'number') {
    parts.push(`待审批 ${pulse.pendingApprovalCount} 条`);
  }
  if (typeof pulse.failedKbDocCount === 'number' && pulse.failedKbDocCount > 0) {
    parts.push(`解析失败文档 ${pulse.failedKbDocCount} 篇`);
  }
  if (pulse.creditHealthLabel) {
    parts.push(`积分状态：${pulse.creditHealthLabel}`);
  }
  if (parts.length === 0) return null;
  return `[实时经营脉搏] ${parts.join('｜')}`;
}

/**
 * 动静分离全局自省插件（FR-02 / D2）：
 * - 仅对 AI 总管家（orchestrator）生效，专项员工零注入；
 * - 静态层写入 pluginCtx.systemPromptExtras（Layer 3，稳定前缀可命中隐式缓存）；
 * - 动态脉搏写入 pluginCtx.dynamicTailHints（Layer 5，零破坏 stablePrefixHash）。
 */
export function createOrchestratorIntrospectionPlugin(deps: {
  readonly introspectionPort: OrchestratorIntrospectionPort;
}): AgentHarnessPlugin {
  return {
    name: 'orchestrator-introspection',
    async assembleContext(pluginCtx: RunPluginContext) {
      const isOrchestrator = pluginCtx.state.get('isOrchestrator') === true;
      if (!isOrchestrator) return;

      const snapshot = await deps.introspectionPort
        .collect(pluginCtx.scope.tenantContext)
        .catch(() => null);
      if (!snapshot) return;

      const prunedView = pluginCtx.state.get(SYSTEM_PACK_PRUNED_VIEW_STATE_KEY) as
        | PrunedPackView
        | undefined;
      const staticSection = formatStaticIntrospectionSection(
        snapshot.staticContext,
        prunedView?.catalogSummaryLines ?? [],
      );
      pluginCtx.systemPromptExtras.push(staticSection);

      const pulseHint = formatDynamicPulseTailHint(snapshot.dynamicPulse);
      if (pulseHint) {
        pluginCtx.dynamicTailHints.push(pulseHint);
      }
    },
  };
}
