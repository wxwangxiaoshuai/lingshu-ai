import {
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_DURABLE_INVARIANTS,
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  resolveHarnessRunPolicy,
  type AgentThreadId,
  type AgentTurnId,
  type HarnessRunPolicyInput,
} from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-coordinator.js';
import type { DurableCommitPort } from '../core/durable-types.js';
import type { ExecuteAgentRunInput, ExecuteAgentRunResult } from '../core/types.js';
import type { AgentSessionLauncherPort } from '../ports/extension-ports.js';
import { turnLease, guardDurableStore, requireLeaseActive } from './turn-lease.js';
import { buildImmediateSessionTitle } from './async-title.js';

/**
 * 无头后台唤醒适配器（P2-1：升级为 PG Thread + Turn 受理 + Wake 信号，零 Redis 会话写锁）
 */
export function createHeadlessLauncher(deps: {
  readonly db: LingShuDb;
  readonly coordinator: RedisAgentCoordinator;
  readonly durableStore?: DurableCommitPort;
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

      const concLimit =
        input.ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      const slotAcquired = await deps.coordinator.acquireConcurrencySlot({
        tenantId: input.ctx.tenantId,
        runId,
        limit: concLimit,
        maxDurationMs: policy.maxRunDurationMs + 30_000,
      });
      if (!slotAcquired) {
        throw AppError.of({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
          retryable: true,
          action: 'UPGRADE_PLAN',
        });
      }

      try {
        await slotAcquired.checkpoint('remote');
        const { threadId, turnId, fencingToken } = await withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
          if (!input.sessionId) {
            await agentSessionRepository.create(tx, input.ctx.tenantId, {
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
            });
          }

          const thread = await agentThreadRepository.lockOrCreatePrimaryForUpdate(tx, input.ctx.tenantId, {
            sessionId,
            agentCode,
          });
          const receipt = await agentTurnRepository.intakeMessage(tx, input.ctx.tenantId, {
            sessionId,
            thread,
            triggeredBy: input.ctx.userId,
            actorRole: input.ctx.role,
            storeId: input.ctx.storeId ?? null,
            traceId: input.ctx.traceId,
            clientRequestId: idempotencyKey,
            content: input.userMessage,
            fileIds: input.fileIds ?? [],
            executionOptions: {
              thinkingMode: policy.thinkingMode,
              isHeadless: true,
            },
          });

          // P0-1：无头同步直跑同事务原子认领 Turn 并推进 fencingToken，严禁再发 Wake 信号避免与 TurnPoller 双执行脑裂
          const claimedFencingToken = await agentTurnRepository.claimForHeadlessExecution(tx, input.ctx.tenantId, {
            turnId: receipt.turnId as AgentTurnId,
            workerId: `headless:${runId}`,
            leaseTtlMs: Math.max(policy.maxRunDurationMs + 30_000, AGENT_DURABLE_INVARIANTS.LEASE_TTL_MS),
          });

          await agentRunRepository.create(tx, input.ctx.tenantId, {
            id: runId,
            sessionId,
            threadId: receipt.threadId,
            turnId: receipt.turnId,
            storeId: input.ctx.storeId ?? null,
            triggeredBy: input.ctx.userId,
            traceId: input.ctx.traceId,
            idempotencyKey: `${receipt.turnId}:fencing:${claimedFencingToken}`,
            agentCode,
            thinkingMode: policy.thinkingMode,
            outputComplianceMode: policy.outputComplianceMode,
            maxSteps: policy.maxSteps,
            maxRunCredits: policy.maxRunCredits,
          });
          requireLeaseActive(slotAcquired);

          return {
            threadId: receipt.threadId as AgentThreadId,
            turnId: receipt.turnId as AgentTurnId,
            fencingToken: claimedFencingToken,
          };
        });

        const guard = turnLease(deps.db, input.ctx.tenantId, turnId, fencingToken,
          `headless:${runId}`, slotAcquired, slotAcquired.signal);
        await guard.checkpoint('remote');
        const res = await deps.executeRun({
          ctx: input.ctx,
          sessionId,
          threadId,
          turnId,
          fencingToken,
          leaseGuard: guard,
          durableStore: deps.durableStore && guardDurableStore(deps.durableStore, guard),
          runId,
          agentCode,
          userText: input.userMessage,
          fileIds: input.fileIds,
          policy: effectivePolicyInput,
          publishToStream: input.publishToStream ?? false,
          skipLockCheck: true,
          externalAbortSignal: slotAcquired.signal,
          handoffPacket: input.handoffPacket,
          seedEvents: input.seedEvents,
        });

        await guard.checkpoint('remote');
        await withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
          if (!await agentTurnRepository.assertFencingToken(tx, input.ctx.tenantId, {
            turnId, fencingToken, workerId: `headless:${runId}`,
          })) throw AppError.conflict('无头任务执行权已结束');
          requireLeaseActive(guard);
          await agentTurnRepository.transitionStatusFenced(tx, input.ctx.tenantId, {
            turnId,
            fencingToken,
            targetStatus: res.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
            errorCode: res.errorCode ?? null,
          });
          requireLeaseActive(guard);
        });

        return {
          sessionId,
          runId,
          turnEndReason: res.turnEndReason,
          finalText: res.finalText,
          consumedCredits: res.consumedCredits,
        };
      } finally {
        await slotAcquired.release();
      }
    },
  };
}
