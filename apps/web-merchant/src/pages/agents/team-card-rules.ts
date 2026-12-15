import type { MerchantAgentTeamItemDto } from '@lingshu/shared';

export type TeamCardActionSpec =
  | {
      readonly availability: 'ready' | 'metered';
      readonly actionLabel: string;
      readonly actionAriaLabel: string;
      readonly navigation:
        | { readonly type: 'workbench_prefill'; readonly prompt: string | null }
        | { readonly type: 'route'; readonly path: string };
    }
  | {
      readonly availability: 'unavailable';
      readonly actionLabel?: string;
      readonly actionAriaLabel?: string;
      readonly navigation?: { readonly type: 'route'; readonly path: '/settings/billing' };
      readonly staticHint?: string;
    };

/** 纯函数：完全由后端下发的 MerchantAgentTeamItemDto 与计费权限决定卡片状态与入口（零 agentCode 硬编码） */
export function resolveTeamCardAction(
  agent: MerchantAgentTeamItemDto,
  canViewBilling: boolean,
): TeamCardActionSpec {
  if (agent.accessDecision === 'DENIED') {
    if (canViewBilling) {
      return {
        availability: 'unavailable',
        actionLabel: '了解升级',
        actionAriaLabel: `了解升级${agent.name}`,
        navigation: { type: 'route', path: '/settings/billing' },
      };
    }
    return { availability: 'unavailable', staticHint: '联系管理员升级' };
  }

  const availability = agent.accessDecision === 'TEMP_HIRE_ALLOWED' ? 'metered' : 'ready';
  if (agent.interactionMode === 'dedicated_workspace' && agent.workspaceEntry) {
    return {
      availability,
      actionLabel: agent.workspaceEntry.actionLabel,
      actionAriaLabel: `${agent.workspaceEntry.actionLabel}${agent.name}`,
      navigation: { type: 'route', path: agent.workspaceEntry.routePath },
    };
  }
  return {
    availability,
    actionLabel: '让总管家安排',
    actionAriaLabel: `让总管家安排${agent.name}`,
    navigation: { type: 'workbench_prefill', prompt: agent.delegationPrompt },
  };
}
