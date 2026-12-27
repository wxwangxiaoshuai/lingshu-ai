import type {
  AdminAgentSessionListItemDto,
  AdminHandoffLineageItemDto,
  AdminTaskGraphNodeDto,
  AgentCircuitBreakerTarget,
  AgentThinkingMode,
  ForkEvidenceDiffItem,
  ForkEvidenceMode,
  PinnedEvidenceNotice,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminObservabilityResponse {
  readonly summary: {
    readonly totalRuns: number;
    readonly completedRuns: number;
    readonly userAbortedRuns: number;
    readonly adminKilledRuns: number;
    readonly abortBeforeFirstToken: number;
    readonly abortDuringStreaming: number;
    readonly abortDuringTool: number;
    readonly clientDisconnectedRuns: number;
    readonly ttftP50Ms: number;
    readonly ttftP95Ms: number;
    readonly durationP50Ms: number;
    readonly durationP95Ms: number;
    readonly totalSteps: number;
    readonly avgStepsX100: number;
    readonly totalToolCalls: number;
    readonly totalToolSuccesses: number;
    readonly totalInputTokens: number;
    readonly totalOutputTokens: number;
    readonly totalCacheHitTokens: number;
    readonly totalConsumedCredits: number;
    readonly totalWastedCredits: number;
    readonly totalApprovals: number;
    readonly approvedCount: number;
    readonly approvedWithEditsCount: number;
    readonly rejectedCount: number;
    readonly expiredCount: number;
    readonly avgEditDistanceBps: number;
  };
  readonly series: readonly {
    readonly bucketAt: string;
    readonly totalRuns: number;
    readonly completedRuns: number;
    readonly abortedRuns: number;
    readonly ttftP95Ms: number;
    readonly consumedCredits: number;
    readonly wastedCredits: number;
    readonly totalApprovals: number;
    readonly approvedCount: number;
    readonly approvedWithEditsCount: number;
    readonly rejectedCount: number;
    readonly expiredCount: number;
  }[];
  readonly topAnomalies: {
    readonly agents: readonly {
      readonly agentCode: string;
      readonly agentName: string;
      readonly totalRuns: number;
      readonly failedOrAbortedRuns: number;
      readonly errorRateBps: number;
      readonly wastedCredits: number;
    }[];
    readonly tools: readonly {
      readonly toolName: string;
      readonly totalCalls: number;
      readonly failedCalls: number;
      readonly failureRateBps: number;
    }[];
  };
}

export interface ActiveCircuitBreakerDto {
  readonly targetType: AgentCircuitBreakerTarget;
  readonly targetId: string;
  readonly targetName: string;
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly updatedAt: string | null;
}

export interface AdminReplayEventDto {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly turnId?: string | null;
  readonly data: Record<string, unknown>;
}

export interface AdminReplayApprovalDto {
  readonly id: string;
  readonly runId: string;
  readonly turnId: string | null;
  readonly actionType: string;
  readonly toolName: string;
  readonly level: string;
  readonly status: string;
  readonly requestedBy: string;
  readonly decidedBy: string | null;
  readonly decidedByRole: string | null;
  readonly editDiff: unknown;
  readonly editDistanceBps: number | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

export interface AdminSessionReplayV2Dto {
  readonly session: {
    readonly id: string;
    readonly tenantId: string;
    readonly storeId: string | null;
    readonly agentCode: string;
    readonly presetVersion: number | null;
    readonly title: string;
    readonly status: string;
    readonly lastEventSeq: number;
    readonly eventCount: number;
    readonly coldArchived: boolean;
    readonly createdAt: string;
  };
  readonly sessionMeta: {
    readonly tenantName: string;
    readonly storeName: string | null;
    readonly agentName: string;
  };
  readonly runs: readonly {
    readonly id: string;
    readonly agentCode: string;
    readonly presetVersion: number | null;
    readonly resumedFromApprovalId: string | null;
    readonly status: string;
    readonly turnEndReason: string | null;
    readonly stepCount: number;
    readonly ttftMs: number | null;
    readonly totalDurationMs: number | null;
    readonly consumedCredits: number;
    readonly wastedCredits: number;
    readonly errorCode: string | null;
    readonly traceId: string;
    readonly createdAt: string;
  }[];
  readonly approvals: readonly AdminReplayApprovalDto[];
  readonly events: readonly AdminReplayEventDto[];
  readonly taskGraphsByTurn: readonly AdminTaskGraphNodeDto[];
  readonly handoffs: readonly AdminHandoffLineageItemDto[];
  readonly traceIds: readonly string[];
}

export interface AdminForkSandboxResultDto {
  readonly forkRunId: string;
  readonly evidenceMode: ForkEvidenceMode;
  readonly status: 'COMPLETED' | 'ABORTED' | 'FAILED';
  readonly turnEndReason: string;
  readonly originalSummary: string;
  readonly forkOutput: string;
  readonly dryRunIntercepts: readonly {
    readonly toolCallId: string;
    readonly toolName: string;
    readonly actionType?: string;
    readonly args?: unknown;
    readonly message: string;
  }[];
  readonly evidenceDiffs: readonly ForkEvidenceDiffItem[];
  readonly pinnedEvidenceNotices: readonly PinnedEvidenceNotice[];
  readonly estimatedCredits: number;
  readonly usage: {
    readonly stepCount: number;
    readonly consumedCredits: number;
  };
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') qs.set(k, String(v));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const adminAgentObservabilityApi = {
  getObservability(params: {
    readonly from: string;
    readonly to: string;
    readonly granularity?: 'hour' | 'day';
    readonly agentCode?: string;
  }): Promise<AdminObservabilityResponse> {
    return adminFetch(`/api/v1/admin/agent/observability${buildQuery(params)}`);
  },

  listCircuitBreakers(): Promise<readonly ActiveCircuitBreakerDto[]> {
    return adminFetch('/api/v1/admin/agent/circuit-breakers');
  },

  setCircuitBreaker(body: {
    readonly targetType: AgentCircuitBreakerTarget;
    readonly targetId: string;
    readonly enabled: boolean;
    readonly reason: string;
    readonly ttlSeconds?: number;
  }): Promise<unknown> {
    return adminFetch('/api/v1/admin/agent/circuit-breaker', {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  listSessions(params: {
    readonly tenantKeyword?: string;
    readonly agentCode?: string;
    readonly toolName?: string;
    readonly traceId?: string;
    readonly hasDelegation?: boolean;
    readonly hasHandoff?: boolean;
    readonly hasError?: boolean;
    readonly hasActiveRun?: boolean;
    readonly from: string;
    readonly to: string;
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{
    readonly items: readonly AdminAgentSessionListItemDto[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
  }> {
    return adminFetch(`/api/v1/admin/agent/sessions${buildQuery(params)}`);
  },

  getSessionReplay(sessionId: string, tenantId: string): Promise<AdminSessionReplayV2Dto> {
    return adminFetch(
      `/api/v1/admin/agent/sessions/${encodeURIComponent(sessionId)}/replay${buildQuery({ tenantId })}`,
    );
  },

  forkSession(
    sessionId: string,
    body: {
      readonly tenantId: string;
      readonly turnId?: string;
      readonly threadId?: string;
      readonly fromStepSeq: number;
      readonly evidenceMode: ForkEvidenceMode;
      readonly thinkingMode?: AgentThinkingMode;
      readonly overrideUserText?: string;
    },
  ): Promise<AdminForkSandboxResultDto> {
    return adminFetch(`/api/v1/admin/agent/sessions/${encodeURIComponent(sessionId)}/fork`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  killRun(
    runId: string,
    body: { readonly tenantId: string; readonly reason: string },
  ): Promise<{ readonly runId: string; readonly status: string }> {
    return adminFetch(`/api/v1/admin/agent/runs/${encodeURIComponent(runId)}/kill`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getExportUrl(sessionId: string, tenantId: string): string {
    return `/api/v1/admin/agent/sessions/${encodeURIComponent(sessionId)}/export${buildQuery({ tenantId, format: 'jsonl' })}`;
  },
};
