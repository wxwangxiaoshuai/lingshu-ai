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
    readonly ttftP50Ms: number;
    readonly ttftP95Ms: number;
    readonly durationP50Ms: number;
    readonly durationP95Ms: number;
    readonly totalToolCalls: number;
    readonly totalToolSuccesses: number;
    readonly totalConsumedCredits: number;
    readonly totalWastedCredits: number;
    readonly totalApprovals: number;
    readonly approvedCount: number;
    readonly approvedWithEditsCount: number;
    readonly rejectedCount: number;
  };
  readonly series: readonly {
    readonly bucketAt: string;
    readonly totalRuns: number;
    readonly completedRuns: number;
    readonly abortedRuns: number;
    readonly ttftP95Ms: number;
    readonly consumedCredits: number;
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
    readonly status: string;
    readonly turnEndReason: string | null;
    readonly stepCount: number;
    readonly consumedCredits: number;
    readonly traceId: string;
    readonly createdAt: string;
  }[];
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
    readonly traceId?: string;
    readonly hasDelegation?: boolean;
    readonly hasHandoff?: boolean;
    readonly hasError?: boolean;
    readonly from: string;
    readonly to: string;
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{ readonly items: readonly AdminAgentSessionListItemDto[]; readonly total: number; readonly page: number; readonly pageSize: number }> {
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

  killRun(runId: string, body: { readonly tenantId: string; readonly reason: string }): Promise<{ readonly runId: string; readonly status: string }> {
    return adminFetch(`/api/v1/admin/agent/runs/${encodeURIComponent(runId)}/kill`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  getExportUrl(sessionId: string, tenantId: string): string {
    return `/api/v1/admin/agent/sessions/${encodeURIComponent(sessionId)}/export${buildQuery({ tenantId, format: 'jsonl' })}`;
  },
};
