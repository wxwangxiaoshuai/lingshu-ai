import type { TenantContext } from '@lingshu/shared';

/**
 * agent-ops 领域窄端口（严禁依赖 @lingshu/agent-runtime 与 @lingshu/capability-hub，杜绝 Monorepo 循环依赖）
 */

export interface AgentOpsGovernancePort {
  /** 判断动作是否为 L3 不可降级硬红线（新推荐接口） */
  readonly isHardRedlineAction?: (actionType: string) => boolean;
  /** 兼容 apps/api 既有 AgentToolGovernanceRegistry 注入 */
  readonly getSpecByActionType?: (actionType: string) => { readonly hitlLevel?: string } | undefined;
}

export interface AgentOpsConnectorSummaryItem {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly category: string;
  readonly authMode: string;
  readonly authScope: string;
  readonly isOfficial: boolean;
  readonly authorized: boolean;
}

export interface AgentOpsConnectorQueryPort {
  listConnectorsSummary(ctx: TenantContext): Promise<readonly AgentOpsConnectorSummaryItem[]>;
}
