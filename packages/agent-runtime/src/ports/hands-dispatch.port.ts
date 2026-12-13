import type {
  AgentLedgerEntryId,
  AgentTurnId,
  HandsExecutionStatus,
  HandsWsAckPayload,
  HandsWsCancelPayload,
  HandsWsDispatchPayload,
  HandsWsQueryPayload,
  TenantContext,
} from '@lingshu/shared';

/** Brain-Hands 异步执行统一派发/查证/取消端口 */
export interface HandsDispatchPort {
  readonly channel: 'MODEL_ASYNC' | 'DESKTOP_WSS' | 'EXTERNAL_WEBHOOK';

  dispatchExecution(
    ctx: TenantContext,
    req: {
      readonly executionId: AgentLedgerEntryId;
      readonly turnId: AgentTurnId;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly timeoutMs: number;
    },
  ): Promise<{
    readonly status: 'ACCEPTED';
    readonly externalJobId?: string;
    readonly billingHoldId?: string | null;
    readonly timeoutMs?: number;
    readonly evidenceRefs?: Record<string, unknown>;
  }>;

  queryExecution(
    ctx: TenantContext,
    executionId: AgentLedgerEntryId,
  ): Promise<{
    readonly status: HandsExecutionStatus;
    readonly output?: string;
    readonly errorCode?: string;
    readonly evidenceRefs?: Record<string, unknown>;
  }>;

  cancelExecution(
    ctx: TenantContext,
    executionId: AgentLedgerEntryId,
    reason?: string,
  ): Promise<{
    readonly status: 'CANCELLED' | 'ALREADY_COMPLETED' | 'CANCELLING' | 'UNREACHABLE';
    readonly output?: string;
  }>;
}

/** 面向桌面端 WSS 的最薄协议网关接口（962 仅定义契约，不改 apps/desktop-agent） */
export interface DesktopHandsGatewayPort {
  sendDispatch(ctx: TenantContext, payload: HandsWsDispatchPayload): Promise<HandsWsAckPayload>;
  sendQuery(
    ctx: TenantContext,
    payload: HandsWsQueryPayload,
  ): Promise<{
    readonly status: HandsExecutionStatus;
    readonly output?: string;
    readonly errorCode?: string;
    readonly evidenceRefs?: Record<string, unknown>;
  }>;
  sendCancel(
    ctx: TenantContext,
    payload: HandsWsCancelPayload,
  ): Promise<{
    readonly status: 'CANCELLED' | 'ALREADY_COMPLETED' | 'CANCELLING' | 'UNREACHABLE';
    readonly output?: string;
  }>;
}

/** 异步 Hands 工具执行返回的约定向导结构（供 ToolPlane 识别并释放 Worker 并发槽） */
export interface AsyncHandsDispatchMarker {
  readonly __asyncDispatched: true;
  readonly externalJobId?: string;
  /** 若由外部子系统（如 model_async_jobs）自托管计费 Hold，则显式传 null 避免重复释放 */
  readonly billingHoldId?: string | null;
  readonly timeoutMs?: number;
  readonly evidenceRefs?: Record<string, unknown>;
}

export function isAsyncHandsDispatchMarker(value: unknown): value is AsyncHandsDispatchMarker {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as { __asyncDispatched?: unknown }).__asyncDispatched === true,
  );
}

/** 定时器工具执行返回的约定向导结构（供 ToolPlane 识别并落 WAITING(TIMER)） */
export interface TimerScheduledMarker {
  readonly __timerScheduled: true;
  readonly scheduledWakeAtIso: string;
  readonly summary?: string;
}

export function isTimerScheduledMarker(value: unknown): value is TimerScheduledMarker {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as { __timerScheduled?: unknown }).__timerScheduled === true &&
      typeof (value as { scheduledWakeAtIso?: unknown }).scheduledWakeAtIso === 'string',
  );
}
