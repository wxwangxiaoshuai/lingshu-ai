import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  type AgentAbortTiming,
  type AgentOutputComplianceMode,
  type AgentTurnEndReason,
  type HandoffPacket,
  type Logger,
} from '@lingshu/shared';
import type { TenantProfileSnapshot } from '../ports/extension-ports.js';
import type { HarnessGuardTracker } from './guard.js';
import type {
  LingshuSessionEvent,
  OutputPipelineInstance,
  RunCoordinationPort,
  RunScope,
} from './types.js';

export function buildHandoffSeedData(packet: HandoffPacket): Record<string, unknown> {
  return {
    handoffId: packet.handoffId,
    type: packet.type,
    rootTraceId: packet.rootTraceId,
    hopCount: packet.hopCount,
    fromAgentCode: packet.routing.fromAgentCode,
    toAgentCode: packet.routing.toAgentCode,
    priority: packet.routing.priority,
    goal: packet.brief.goal,
    factsSummary: packet.brief.factsSummary,
    constraints: packet.brief.constraints,
    expectedDeliverable: packet.brief.expectedDeliverable,
    ...(packet.refs.leadIds?.length ? { leadIds: packet.refs.leadIds } : {}),
  };
}

export function formatHandoffPrefix(packet: HandoffPacket): string {
  const lines = [
    `[跨员工交接简报 handoffId=${packet.handoffId} from=${packet.routing.fromAgentCode} to=${packet.routing.toAgentCode}]`,
    `目标：${packet.brief.goal}`,
    `事实摘要：${packet.brief.factsSummary}`,
    `期望产出：${packet.brief.expectedDeliverable}`,
  ];
  if (packet.brief.constraints.length > 0) lines.push(`约束条件：${packet.brief.constraints.join('；')}`);
  if (packet.refs.leadIds?.length) lines.push(`关联线索：${packet.refs.leadIds.join(', ')}`);
  return lines.join('\n');
}

export function formatTenantProfileLayer3(profile: TenantProfileSnapshot): string {
  const parts = [`企业ID=${profile.tenantId}`];
  if (profile.tenantName) parts.push(`企业名称=${profile.tenantName}`);
  if (profile.industry) parts.push(`所属行业=${profile.industry}`);
  if (profile.storeId) parts.push(`门店ID=${profile.storeId}`);
  if (profile.storeName) parts.push(`门店名称=${profile.storeName}`);
  return `[企业静态画像] ${parts.join(' | ')}`;
}

/** 将非正常终态映射为标准结构化 AppError（H-07） */
export function resolveRunTerminalAppError(
  turnEndReason: AgentTurnEndReason,
  existing?: AppError,
): AppError | undefined {
  if (
    turnEndReason === 'COMPLETED' ||
    turnEndReason === 'USER_ABORTED' ||
    turnEndReason === 'HITL_SUSPENDED' ||
    turnEndReason === 'AUTH_SUSPENDED' ||
    turnEndReason === 'TURN_PAUSED' ||
    turnEndReason === 'ASYNC_DISPATCHED' ||
    turnEndReason === 'TIMER_SCHEDULED'
  ) {
    return undefined;
  }
  if (existing) return existing;
  switch (turnEndReason) {
    case 'BUDGET_EXCEEDED':
      return AppError.of({
        code: 'AGENT_BUDGET_EXCEEDED',
        httpStatus: 402,
        message: '单轮对话已达算力积分预算上限，已自动停止',
        action: 'TOPUP_CREDITS',
      });
    case 'MAX_STEPS_EXCEEDED':
      return AppError.of({
        code: 'AGENT_MAX_STEPS_EXCEEDED',
        httpStatus: 422,
        message: '单轮对话推理步数已达上限，请拆分问题后继续',
      });
    case 'LOOP_DETECTED':
      return AppError.of({
        code: 'AGENT_LOOP_DETECTED',
        httpStatus: 422,
        message: '检测到重复工具调用循环，已自动中止以保护算力',
      });
    case 'TOOL_FAILURE_CIRCUIT_OPEN':
      return AppError.of({
        code: 'AGENT_TOOL_CIRCUIT_OPEN',
        httpStatus: 503,
        message: '工具连续执行失败触发熔断，请稍后重试',
        retryable: true,
      });
    case 'TIMEOUT':
      return AppError.of({
        code: 'AGENT_RUN_TIMEOUT',
        httpStatus: 504,
        message: '本轮对话执行超时，请稍后重试',
        retryable: true,
      });
    case 'ADMIN_KILLED':
      return AppError.of({
        code: 'AGENT_ADMIN_KILLED',
        httpStatus: 503,
        message: '本次对话已被管理员紧急中止',
      });
    case 'MODEL_ERROR':
      return AppError.of({
        code: 'MODEL_PROVIDER_UNAVAILABLE',
        httpStatus: 503,
        message: '模型服务暂时不可用，请稍后重试',
        retryable: true,
      });
    default:
      return AppError.internal();
  }
}

/** 统一判定中止原因（区分 H-03 失锁、用户中止、整轮超时） */
export function resolveScopeAbortReason(
  scope: RunScope,
  guard: HarnessGuardTracker,
): {
  readonly turnEndReason: AgentTurnEndReason;
  readonly abortTiming: AgentAbortTiming | null;
  readonly errorCode?: string;
  readonly appError?: AppError;
} {
  if (scope.isLockLost()) {
    return {
      turnEndReason: 'INTERNAL_ERROR',
      abortTiming: null,
      errorCode: 'AGENT_LOCK_LOST',
      appError: AppError.of({
        code: 'AGENT_LOCK_LOST',
        httpStatus: 409,
        message: '会话执行权已转移，本次运行已中止',
        retryable: true,
      }),
    };
  }
  if (scope.isAdminKilled()) {
    return { turnEndReason: 'ADMIN_KILLED', abortTiming: guard.currentAbortTiming() };
  }
  if (scope.isUserAborted()) {
    return { turnEndReason: 'USER_ABORTED', abortTiming: guard.currentAbortTiming() };
  }
  return {
    turnEndReason: 'TIMEOUT',
    abortTiming: null,
    errorCode: 'AGENT_RUN_TIMEOUT',
    appError: AppError.of({
      code: 'AGENT_RUN_TIMEOUT',
      httpStatus: 504,
      message: '本轮对话执行超时，请稍后重试',
      retryable: true,
    }),
  };
}

/** 启动整轮超时器与 Watchdog（H-03：锁易主立即 abort('LOCK_LOST')） */
export function startRunTimers(deps: {
  readonly scope: RunScope;
  readonly coordination: RunCoordinationPort;
  readonly skipLockCheck?: boolean;
  readonly publishToStream: boolean;
  readonly streamTtlSeconds: number;
  readonly logger: Logger;
}): () => void {
  const { scope, coordination, logger } = deps;
  const runTimeoutTimer = setTimeout(() => scope.abortWithReason('RUN_TIMEOUT'), scope.policy.maxRunDurationMs);
  const watchdogTimer = setInterval(() => {
    void (async () => {
      try {
        const cancelReason = coordination.getCancelReason
          ? await coordination.getCancelReason(scope.tenantContext.tenantId, scope.runId)
          : (await coordination.isCancelled(scope.tenantContext.tenantId, scope.runId))
            ? 'USER_ABORTED'
            : null;
        if (cancelReason) {
          scope.abortWithReason(cancelReason);
          return;
        }
        if (!deps.skipLockCheck) {
          const renewed = await coordination.renewLockAndSlot({
            tenantId: scope.tenantContext.tenantId,
            sessionId: scope.sessionId,
            runId: scope.runId,
          });
          if (!renewed) {
            logger.warn(
              { traceId: scope.tenantContext.traceId, tenantId: scope.tenantContext.tenantId, sessionId: scope.sessionId, runId: scope.runId },
              'Watchdog 检测到会话写锁已易主，立即触发 LOCK_LOST 止损中止',
            );
            scope.abortWithReason('LOCK_LOST');
            return;
          }
        }
        if (deps.publishToStream) {
          await coordination.refreshStreamTtl(scope.tenantContext.tenantId, scope.runId, deps.streamTtlSeconds);
        }
      } catch (err) {
        logger.warn(
          { err, traceId: scope.tenantContext.traceId, tenantId: scope.tenantContext.tenantId, runId: scope.runId },
          'Agent Run Watchdog 续期/取消检查异常',
        );
      }
    })();
  }, AGENT_KERNEL_INVARIANTS.SESSION_LOCK_RENEW_INTERVAL_MS);

  return () => {
    clearTimeout(runTimeoutTimer);
    clearInterval(watchdogTimer);
  };
}

/** 终态输出管线收尾（H-06：BUFFER_BEFORE_SEND 审改回写或非 COMPLETED 清空未审改文本） */
export async function finalizeTurnOutput(deps: {
  readonly turnEndReason: AgentTurnEndReason;
  readonly mode: AgentOutputComplianceMode;
  readonly outputPipeline: OutputPipelineInstance;
  readonly events: LingshuSessionEvent[];
  readonly turnStartIndex: number;
  readonly guard: HarnessGuardTracker;
  readonly pushEvent: (
    type: LingshuSessionEvent['type'],
    data: Record<string, unknown>,
    extra?: { readonly ignorable?: true },
  ) => void;
}): Promise<string> {
  const { turnEndReason, mode, outputPipeline, events, turnStartIndex, guard } = deps;
  if (turnEndReason === 'COMPLETED') {
    const finalized = await outputPipeline.finalize();
    if (mode === 'BUFFER_BEFORE_SEND') {
      let lastAssistantIdx = -1;
      for (let i = events.length - 1; i >= turnStartIndex; i -= 1) {
        if (events[i]!.type === 'assistant/message') {
          lastAssistantIdx = i;
          break;
        }
      }
      if (lastAssistantIdx >= 0) {
        for (let i = turnStartIndex; i < lastAssistantIdx; i += 1) {
          const evt = events[i]!;
          if (evt.type === 'assistant/message' && evt.data['text']) {
            events[i] = { ...evt, data: { ...evt.data, text: '' } };
          }
        }
        const lastEvt = events[lastAssistantIdx]!;
        events[lastAssistantIdx] = { ...lastEvt, data: { ...lastEvt.data, text: finalized.finalPlainText } };
      }
    }
    if (finalized.annotations.length > 0) {
      deps.pushEvent('plugin:lingshu/compliance-annotate', { annotations: finalized.annotations }, { ignorable: true });
    }
    return finalized.finalPlainText;
  }

  if (mode === 'BUFFER_BEFORE_SEND') {
    for (let i = turnStartIndex; i < events.length; i += 1) {
      const evt = events[i]!;
      if (evt.type === 'assistant/message' && evt.data['text']) {
        events[i] = { ...evt, data: { ...evt.data, text: '' } };
      }
    }
  }
  if (
    turnEndReason === 'USER_ABORTED' ||
    turnEndReason === 'ADMIN_KILLED' ||
    turnEndReason === 'MODEL_ERROR' ||
    turnEndReason === 'INTERNAL_ERROR'
  ) {
    guard.markRemainingAsWasted();
  }
  return mode === 'BUFFER_BEFORE_SEND' ? '' : outputPipeline.getAccumulatedPlainText();
}
