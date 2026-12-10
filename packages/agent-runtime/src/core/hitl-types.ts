import type {
  A2UIV1Message,
  AgentRunId,
  ComplianceChannel,
  FileId,
  HitlApprovalId,
  HitlLevel,
  SessionId,
  TenantContext,
  UserRole,
} from '@lingshu/shared';

/** Run 取消原因（用户主动中止 / 管理端紧急强停） */
export type RunCancelReason = 'USER_ABORTED' | 'ADMIN_KILLED';

/** HITL 挂起检查点引用 */
export interface HitlCheckpointRef {
  readonly archiveVersion: number;
  readonly stepIndex: number;
  readonly toolCallId: string;
  readonly complianceChannel?: ComplianceChannel;
}

/** 审批裁决后派发给 Worker 的 Resume 上下文（无状态跨实例续跑协议） */
export interface HitlResumeContext {
  readonly approvalId: HitlApprovalId;
  readonly actionType: string;
  readonly decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
  readonly toolName?: string;
  readonly effectiveArgs?: Readonly<Record<string, unknown>>;
  readonly rejectionReason?: string;
  readonly requestedBy: string;
  readonly decidedBy: string;
  readonly decidedByRole: Exclude<UserRole, 'platform_admin'>;
  /** 仅 agent.temp_hire 批准恢复时携带原始提问，触发首轮推理 */
  readonly originalUserText?: string;
  readonly originalFileIds?: readonly FileId[];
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
