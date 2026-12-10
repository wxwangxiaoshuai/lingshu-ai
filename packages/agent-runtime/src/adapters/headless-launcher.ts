import {
  agentRunRepository,
  agentSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  resolveHarnessRunPolicy,
  type HarnessRunPolicyInput,
} from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-coordinator.js';
import type { ExecuteAgentRunInput, ExecuteAgentRunResult } from '../core/types.js';
import type { AgentSessionLauncherPort } from '../ports/extension-ports.js';
import { buildImmediateSessionTitle } from './async-title.js';

/**
 * H-14 升级版无头后台唤醒适配器（支持自定义 idempotencyKey / seedEvents / publishToStream）
 */
export function createHeadlessLauncher(deps: {
  readonly db: LingShuDb;
  readonly coordinator: RedisAgentCoordinator;
  readonly executeRun: (input: ExecuteAgentRunInput) => Promise<ExecuteAgentRunResult>;
}): AgentSessionLauncherPort {
  return {
    async launchHeadless(input) {
      const effectivePolicyInput: HarnessRunPolicyInput | undefined =
        input.handoffPacket && input.policy?.maxRunCredits === undefined
          ? {
              ...input.policy,
              maxRunCredits: Math.max(1, input.handoffPacket.governance.creditBudgetCap),
            }
          : input.policy;
      const policy = resolveHarnessRunPolicy(effectivePolicyInput);
      const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      const sessionId = input.sessionId ?? IdFactory.session();
      const runId = IdFactory.agentRun();
      const idempotencyKey = input.idempotencyKey ?? `headless:${runId}`;

      const acquireRes = await deps.coordinator.acquireOrEnqueue({
        tenantId: input.ctx.tenantId,
        sessionId,
        candidateRunId: runId,
        policy: 'REJECT',
        payload: {
          idempotencyKey,
          triggeredBy: input.ctx.userId,
          traceId: input.ctx.traceId,
          content: input.userMessage,
          fileIds: input.fileIds ?? [],
          thinkingMode: policy.thinkingMode,
          enqueuedAtIso: new Date().toISOString(),
        },
      });
      if (acquireRes.outcome !== 'DISPATCH') {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '目标会话当前有运行中的任务，无法发起无头唤醒',
        });
      }

      const concLimit =
        input.ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      const slotAcquired = await deps.coordinator.acquireConcurrencySlot({
        tenantId: input.ctx.tenantId,
        runId,
        limit: concLimit,
      });
      if (!slotAcquired) {
        await deps.coordinator
          .finishOrDequeue({
            tenantId: input.ctx.tenantId,
            sessionId,
            currentRunId: runId,
            nextRunId: IdFactory.agentRun(),
            skipDequeue: true,
          })
          .catch(() => {});
        throw AppError.of({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
          retryable: true,
          action: 'UPGRADE_PLAN',
        });
      }

      try {
        if (!input.sessionId) {
          await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
            agentSessionRepository.create(tx, input.ctx.tenantId, {
              id: sessionId,
              storeId: input.ctx.storeId ?? null,
              createdBy: input.ctx.userId,
              agentCode,
              title: buildImmediateSessionTitle(input.userMessage),
              visibilityScope: input.visibilityScope ?? 'STORE_SHARED',
              spawnSource: input.spawnSource,
              parentSessionId: input.lineage?.parentSessionId ?? null,
              rootSessionId: input.lineage?.rootSessionId ?? null,
              rootTraceId: input.lineage?.rootTraceId ?? null,
              handoffId: input.lineage?.handoffId ?? input.handoffPacket?.handoffId ?? null,
              leadId: input.lineage?.leadId ?? input.handoffPacket?.refs.leadIds?.[0] ?? null,
              inheritedEventCount: input.lineage?.inheritedEventCount ?? 0,
            }),
          );
        }

        await withTenantTransaction(deps.db, input.ctx.tenantId, (tx) =>
          agentRunRepository.create(tx, input.ctx.tenantId, {
            id: runId,
            sessionId,
            storeId: input.ctx.storeId ?? null,
            triggeredBy: input.ctx.userId,
            traceId: input.ctx.traceId,
            idempotencyKey,
            agentCode,
            thinkingMode: policy.thinkingMode,
            outputComplianceMode: policy.outputComplianceMode,
            maxSteps: policy.maxSteps,
            maxRunCredits: policy.maxRunCredits,
          }),
        );

        const res = await deps.executeRun({
          ctx: input.ctx,
          sessionId,
          runId,
          agentCode,
          userText: input.userMessage,
          fileIds: input.fileIds,
          policy: effectivePolicyInput,
          publishToStream: input.publishToStream ?? false,
          skipLockCheck: false,
          handoffPacket: input.handoffPacket,
          seedEvents: input.seedEvents,
        });

        return {
          sessionId,
          runId,
          turnEndReason: res.turnEndReason,
          finalText: res.finalText,
          consumedCredits: res.consumedCredits,
        };
      } finally {
        await deps.coordinator.releaseConcurrencySlot(input.ctx.tenantId, runId).catch(() => {});
        await deps.coordinator
          .finishOrDequeue({
            tenantId: input.ctx.tenantId,
            sessionId,
            currentRunId: runId,
            nextRunId: IdFactory.agentRun(),
            skipDequeue: true,
          })
          .catch(() => {});
      }
    },
  };
}
