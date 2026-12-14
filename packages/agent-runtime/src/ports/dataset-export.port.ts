import type {
  AdminTaskGraphNodeDto,
  AgentTurnId,
  EvidenceRefItem,
  SessionId,
  TenantId,
} from '@lingshu/shared';

export type DatasetCandidateLabel =
  | 'FIRST_PASS'
  | 'HUMAN_EDITED'
  | 'TOOL_FAILED'
  | 'HITL_REJECTED'
  | 'HAS_DELEGATION'
  | 'HAS_HANDOFF';

/** 单条 Turn 脱敏 JSONL 样本结构（FR-12 / NFR-03） */
export interface SessionDatasetExportLine {
  readonly schemaVersion: 1;
  readonly exportedAt: string;
  readonly sessionMeta: {
    readonly sessionId: SessionId;
    readonly tenantId: TenantId;
    readonly agentCode: string;
    readonly presetVersion: number | null;
    readonly spawnSource: string;
  };
  readonly turnId: AgentTurnId;
  readonly traceId: string;
  readonly taskGraph: AdminTaskGraphNodeDto | null;
  readonly messages: readonly {
    readonly seq: number;
    readonly type: string;
    readonly data: Record<string, unknown>;
  }[];
  readonly pinnedEvidences: readonly EvidenceRefItem[];
  readonly hitlEditDiffs: readonly {
    readonly approvalId: string;
    readonly actionType: string;
    readonly status: string;
    readonly editDiff: unknown;
    readonly editDistanceBps: number | null;
  }[];
  readonly candidateLabels: readonly DatasetCandidateLabel[];
}

/** 脱敏只读会话样本导出端口（为 DEF-02 后续评测/飞轮底座预留） */
export interface SessionDatasetExportPort {
  exportSessionJsonl(input: {
    readonly tenantId: TenantId;
    readonly sessionId: SessionId;
  }): Promise<{
    readonly fileName: string;
    readonly lineCount: number;
    readonly lines: readonly SessionDatasetExportLine[];
    readonly ndjson: string;
  }>;
}
