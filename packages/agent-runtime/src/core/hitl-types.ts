import type {
  A2UIV1Message,
  AgentRunId,
  ComplianceChannel,
  ConnectorAuthRequestId,
  ConnectorAuthScope,
  ConnectorOwnerScope,
  FileId,
  HitlApprovalId,
  HitlLevel,
  SessionId,
  TenantContext,
  UserRole,
} from '@lingshu/shared';

/** Run 取消原因（用户主动中止 / 管理端紧急强停） */
export type RunCancelReason = 'USER_ABORTED' | 'ADMIN_KILLED';

/** HITL 挂起检查点引用（含动态连接器治理快照，供审批改稿与禁个人态代批校验 P0-1/P1-3） */
export interface HitlCheckpointRef {
  readonly archiveVersion: number;
  readonly selectedConnectorIds?: readonly string[];
  readonly stepIndex: number;
  readonly toolCallId: string;
  readonly complianceChannel?: ComplianceChannel;
  readonly connectorId?: string;
  readonly rawToolName?: string;
  readonly ownerScope?: ConnectorOwnerScope;
  readonly authScope?: ConnectorAuthScope;
  readonly rawJsonSchema?: Record<string, unknown>;
  readonly allowAutoApproveOverride?: boolean;
}

/** 审批裁决后派发给 Worker 的 Resume 上下文（无状态跨实例续跑协议） */
export interface HitlResumeContext {
  readonly approvalId: HitlApprovalId;
  readonly selectedConnectorIds?: readonly string[];
  readonly actionType: string;
  readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
  readonly toolName?: string;
  readonly toolCallId?: string;
  readonly connectorId?: string;
  readonly rawToolName?: string;
  readonly effectiveArgs?: Readonly<Record<string, unknown>>;
  readonly rejectionReason?: string;
  readonly requestedBy: string;
  readonly decidedBy: string;
  readonly decidedByRole: Exclude<UserRole, 'platform_admin'>;
  /** 仅 agent.temp_hire 批准恢复时携带原始提问，触发首轮推理 */
  readonly originalUserText?: string;
  readonly originalFileIds?: readonly FileId[];
}

/** OAuth 2.1 / 缺凭证授权完成后派发给 Worker 的 Auth Resume 上下文（D3 / P0-3） */
export interface AuthResumeContext {
  readonly authRequestId: ConnectorAuthRequestId;
  readonly connectorId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly rawToolName: string;
  readonly toolArgs: Readonly<Record<string, unknown>>;
  readonly checkpointRef?: HitlCheckpointRef | null;
}

/** Fork 沙箱 Dry-Run 拦截记录 */
export interface DryRunInterceptRecord {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly actionType?: string;
  readonly args: unknown;
  readonly message: string;
}

/** LITE 套餐单会话临时雇佣入口门禁端口（零业务耦合，由 adapters/db-hitl-gate.ts 实现） */
export interface TempHireGatePort {
  evaluateBeforeRun(input: {
    readonly ctx: TenantContext;
    readonly sessionId: SessionId;
    readonly runId: AgentRunId;
    readonly agentCode: string;
    readonly userText: string;
    readonly fileIds?: readonly FileId[];
  }): Promise<
    | { readonly decision: 'ALLOW' }
    | {
        readonly decision: 'SUSPEND_HITL';
        readonly approvalId: HitlApprovalId;
        readonly a2uiCard: A2UIV1Message;
        readonly summary: string;
      }
  >;
}

/** 可选挂在 ToolSpec 上的零业务依赖治理元信息 */
export interface ToolGovernanceMetadata {
  readonly hitlLevel?: HitlLevel;
  readonly actionType?: string;
  readonly delegatable?: boolean;
  readonly complianceChannel?: ComplianceChannel;
  readonly isWriteExternal?: boolean;
}
