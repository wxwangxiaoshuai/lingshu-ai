import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentTurnRow,
  type LingShuDb,
  type WorkerCapabilitySpec,
} from '@lingshu/db';
import {
  runDeterministicTurnRecovery,
  type AgentRunExecutor,
  type CoreToolPlane,
  type DurableCommitPort,
  type LlmRecoveryPort,
  type RedisAgentCoordinator,
  type TurnRecoveryOutcome,
} from '@lingshu/agent-runtime';
import {
  AGENT_KERNEL_INVARIANTS,
  IdFactory,
  RedisKeys,
  resolveHarnessRunPolicy,
  type A2UIUserAction,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type AgentTurnStatus,
  type FileId,
  type HarnessRunPolicyInput,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantEntitlements,
  type TenantId,
  type TraceId,
  type TurnInputSegment,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { AgentWorkerEnv } from './config/env.js';
import type { InFlightRegistry } from './in-flight-registry.js';

export interface TurnPollerDeps {
  readonly env: AgentWorkerEnv;
  readonly db: LingShuDb;
  readonly pubsub: Redis;
  readonly coordinator: RedisAgentCoordinator;
  readonly durableStore: DurableCommitPort;
  readonly llmRecovery: LlmRecoveryPort;
  readonly toolPlane: CoreToolPlane;
  readonly executor: AgentRunExecutor;
  readonly inFlight: InFlightRegistry;
  readonly workerId?: string;
  readonly capabilities?: readonly WorkerCapabilitySpec[];
  readonly logger: Logger;
}

const DEFAULT_CAPABILITIES: readonly WorkerCapabilitySpec[] = [
  { agentCode: '*', minStateSchemaVersion: 1, maxStateSchemaVersion: 1 },
];

function extractTurnContentAndFiles(segments: readonly TurnInputSegment[]): {
  readonly userText: string;
  readonly fileIds: readonly FileId[];
} {
  const texts: string[] = [];
  const fileSet = new Set<FileId>();
  for (const seg of segments) {
    if (seg.content) texts.push(seg.content);
    for (const fid of seg.fileIds ?? []) fileSet.add(fid);
  }
  return { userText: texts.join('\n'), fileIds: [...fileSet] };
}

function mapRunEndToTurnStatus(
  status: 'COMPLETED' | 'ABORTED' | 'FAILED',
  turnEndReason: string,
): Exclude<AgentTurnStatus, 'QUEUED' | 'RUNNING'> {
  if (turnEndReason === 'HITL_SUSPENDED' || turnEndReason === 'AUTH_SUSPENDED') return 'WAITING';
  if (status === 'COMPLETED') return 'COMPLETED';
  if (status === 'ABORTED') return 'CANCELLED';
  return 'FAILED';
}

/**
 * PG 租约拉取调度器（FR-04 / FR-05 / D2）：
 * - Redis Pub/Sub 唤醒（20ms 突发防抖）+ 2.5s PG 兜底轮询；
 * - PlatformTx 跨租户认领 -> TenantTx 执行、10s 心跳续租与 Fencing 防脑裂；
 * - 崩溃接管时自动执行 5 步确定性恢复再无缝续跑。
 */
export function createTurnPoller(deps: TurnPollerDeps) {
  const workerId = deps.workerId ?? `aw_${process.pid}_${randomBytes(4).toString('hex')}`;
  const capabilities = deps.capabilities ?? DEFAULT_CAPABILITIES;
  let running = false;
  let draining = false;
  let pollTimer: NodeJS.Timeout | null = null;
  let wakeDebounceTimer: NodeJS.Timeout | null = null;

  const wakeChannel = RedisKeys.agentTurnWakeChannel();
  const onPubSubMessage = (channel: string) => {
    if (channel !== wakeChannel || !running) return;
    if (wakeDebounceTimer) return;
    wakeDebounceTimer = setTimeout(() => {
      wakeDebounceTimer = null;
      void triggerDrain();
    }, 20);
  };

  async function executeClaimedTurn(turn: AgentTurnRow, isTakeover: boolean): Promise<void> {
    const tenantId = turn.tenantId as TenantId;
    const sessionId = turn.sessionId as SessionId;
    const threadId = turn.threadId as AgentThreadId;
    const turnId = turn.id as AgentTurnId;
    const fencingToken = Number(turn.leaseFencingToken);
    const runId = IdFactory.agentRun();
    const abortCtrl = new AbortController();

    const opts = (turn.executionOptionsJson ?? {}) as Record<string, unknown>;
    const policyInput = opts['policy'] as HarnessRunPolicyInput | undefined;
    const policy = resolveHarnessRunPolicy({
      ...policyInput,
      ...(typeof opts['thinkingMode'] === 'string'
        ? { thinkingMode: opts['thinkingMode'] as 'AUTO' | 'DEEP' }
        : {}),
    });

    const ctx: TenantContext = {
      traceId: turn.traceId as TraceId,
      tenantId,
      ...(turn.storeId ? { storeId: turn.storeId as StoreId } : {}),
      userId: turn.triggeredBy as UserId,
      role: turn.actorRole as UserRole,
      ...(opts['entitlements'] ? { entitlements: opts['entitlements'] as TenantEntitlements } : {}),
    };

    let renewTimer: NodeJS.Timeout | null = null;
    let slotAcquired = false;
    const cancelCh = RedisKeys.agentRunCancelChannel(tenantId, runId);
    const onCancelMsg = (channel: string, msg: string) => {
      if (channel === cancelCh) abortCtrl.abort(msg || 'USER_ABORTED');
    };

    try {
      // 0. P0-3：获取租户 Redis 并发槽；若暂满则延后重新入队，不标 FAILED、不消耗重试次数
      const concLimit =
        ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      slotAcquired = await deps.coordinator.acquireConcurrencySlot({
        tenantId,
        runId,
        limit: concLimit,
        leaseMs: deps.env.AGENT_WORKER_LEASE_TTL_MS,
      });
      if (!slotAcquired) {
        deps.logger.warn(
          { tenantId, turnId, runId, concLimit },
          '租户并发槽已满，将 Turn 退回 QUEUED 延后调度',
        );
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          agentTurnRepository.requeueFenced(tx, tenantId, {
            turnId,
            fencingToken,
            retryAfterMs: 1_000,
          }),
        );
        return;
      }

      // 1. 租户事务内加载 Session/Thread、登记新 Run（P1-2 唯一键 turnId:fencing:N）
      const meta = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const [session, thread] = await Promise.all([
          agentSessionRepository.findById(tx, tenantId, sessionId),
          agentThreadRepository.findById(tx, tenantId, threadId),
        ]);
        const agentCode = thread?.agentCode ?? session?.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
        const presetVersion = thread?.presetVersion ?? session?.presetVersion ?? null;
        await agentRunRepository.create(tx, tenantId, {
          id: runId,
          sessionId,
          threadId,
          turnId,
          storeId: ctx.storeId ?? null,
          triggeredBy: ctx.userId,
          traceId: ctx.traceId,
          idempotencyKey: `${turnId}:fencing:${fencingToken}`,
          agentCode,
          presetVersion,
          thinkingMode: policy.thinkingMode,
          outputComplianceMode: policy.outputComplianceMode,
          coalescedMessageCount: Math.max(1, (turn.inputSegmentsJson ?? []).length),
          maxSteps: policy.maxSteps,
          maxRunCredits: policy.maxRunCredits,
        });
        await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, turnId);
        return { agentCode, presetVersion };
      });

      // 2. 启动 10s 租约心跳续租；任一续租失败立即自杀防脑裂
      renewTimer = setInterval(() => {
        void withTenantTransaction(deps.db, tenantId, (tx) =>
          agentTurnRepository.renewTurnLease(tx, tenantId, {
            turnId,
            workerId,
            fencingToken,
            leaseTtlMs: deps.env.AGENT_WORKER_LEASE_TTL_MS,
          }),
        )
          .then((ok) => {
            if (!ok && !abortCtrl.signal.aborted) {
              deps.logger.warn(
                { tenantId, turnId, runId, fencingToken, workerId },
                'Turn 租约续租失配（已被其他实例接管），立即中止执行',
              );
              abortCtrl.abort('LOCK_LOST');
            } else if (ok) {
              void deps.coordinator
                .renewLockAndSlot({
                  tenantId,
                  sessionId,
                  runId,
                  leaseMs: deps.env.AGENT_WORKER_LEASE_TTL_MS,
                })
                .catch(() => {});
            }
          })
          .catch((err) => {
            deps.logger.warn({ err, tenantId, turnId, runId }, 'Turn 租约心跳续租异常');
          });
      }, deps.env.AGENT_WORKER_LEASE_RENEW_MS);

      deps.pubsub.on('message', onCancelMsg);
      await deps.pubsub.subscribe(cancelCh).catch(() => {});

      // 3. 崩溃接管路径：先执行 5 步确定性恢复
      let recoveredOutcome: TurnRecoveryOutcome | undefined;
      if (isTakeover) {
        recoveredOutcome = await runDeterministicTurnRecovery({
          ctx,
          turn,
          runId,
          agentCode: meta.agentCode,
          fencingToken,
          durableStore: deps.durableStore,
          llmRecovery: deps.llmRecovery,
          toolPlane: deps.toolPlane,
          signal: abortCtrl.signal,
          logger: deps.logger,
        });

        if (recoveredOutcome.action === 'SUSPEND_TURN') {
          const suspendStatus = recoveredOutcome.targetStatus;
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
              turnId,
              fencingToken,
              targetStatus: suspendStatus,
            });
            await agentRunRepository.completeRun(tx, tenantId, runId, {
              status: 'COMPLETED',
              turnEndReason: 'HITL_SUSPENDED',
              stepCount: 0,
              totalDurationMs: 0,
              toolCallCount: 0,
              toolSuccessCount: 0,
              toolErrorCount: 0,
              toolTotalMs: 0,
              inputTokens: 0,
              outputTokens: 0,
              cacheHitTokens: 0,
              cacheHitRateBps: 0,
              consumedCredits: 0,
              wastedCredits: 0,
              wastedCreditRatioBps: 0,
            });
            await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
          });
          return;
        }
      }

      // 4. 执行 AgentRuntimeEngine（透传 DurableCommitPort、fencingToken 与恢复态）
      const { userText, fileIds } = extractTurnContentAndFiles(turn.inputSegmentsJson ?? []);
      const resumePayload = (turn.resumePayloadJson ?? undefined) as
        | { readonly resumeContext?: unknown; readonly authResumeContext?: unknown }
        | undefined;

      const res = await deps.executor.executeRun({
        ctx,
        sessionId,
        threadId,
        turnId,
        fencingToken,
        retryCount: Number(turn.retryCount),
        isTakeover,
        durableStore: deps.durableStore,
        llmRecovery: deps.llmRecovery,
        preRecoveredOutcome: recoveredOutcome,
        runId,
        agentCode: meta.agentCode,
        presetVersion: meta.presetVersion ?? undefined,
        userText,
        fileIds,
        selectedConnectorIds: opts['selectedConnectorIds'] as readonly string[] | undefined,
        selectedSkillCodes: opts['selectedSkillCodes'] as readonly string[] | undefined,
        a2uiAction: opts['a2uiAction'] as A2UIUserAction | undefined,
        resumeContext: resumePayload?.resumeContext as never,
        authResumeContext: resumePayload?.authResumeContext as never,
        policy,
        streamTtlSeconds: deps.env.AGENT_STREAM_TTL_SECONDS,
        streamMaxLen: deps.env.AGENT_STREAM_MAXLEN,
        publishToStream: true,
        skipLockCheck: true,
        externalAbortSignal: abortCtrl.signal,
      });

      const targetTurnStatus = mapRunEndToTurnStatus(res.status, res.turnEndReason);
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
          turnId,
          fencingToken,
          targetStatus: targetTurnStatus,
          errorCode: res.errorCode ?? null,
        });
        await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
      });

      await deps.coordinator
        .appendStreamEvent({
          tenantId,
          runId,
          event: {
            event: 'done',
            data: {
              runId,
              sessionId,
              turnId,
              status: res.status,
              turnEndReason: res.turnEndReason,
              consumedCredits: res.consumedCredits,
              ...(res.errorCode ? { errorCode: res.errorCode } : {}),
            },
          },
          maxLen: deps.env.AGENT_STREAM_MAXLEN,
          ttlSeconds: deps.env.AGENT_STREAM_TTL_SECONDS,
        })
        .catch(() => {});
    } catch (err) {
      deps.logger.error({ err, tenantId, turnId, runId, fencingToken }, 'Turn 执行出现未捕获异常');
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
          turnId,
          fencingToken,
          targetStatus: 'FAILED',
          errorCode: 'SYS_INTERNAL_ERROR',
        });
        await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
      }).catch(() => {});
    } finally {
      if (renewTimer) clearInterval(renewTimer);
      deps.pubsub.off('message', onCancelMsg);
      await deps.pubsub.unsubscribe(cancelCh).catch(() => {});
      if (slotAcquired) {
        await deps.coordinator.releaseConcurrencySlot(tenantId, runId).catch(() => {});
      }
      // 本 Turn 完成后立即尝试拉取同 Thread 下一个排队 Turn
      if (running) void triggerDrain();
    }
  }

  async function triggerDrain(): Promise<void> {
    if (!running || draining) return;
    draining = true;
    try {
      while (running && deps.inFlight.canAccept()) {
        const outcome = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentTurnRepository.claimNextRunnableTurnPlatform(tx, {
            workerId,
            leaseTtlMs: deps.env.AGENT_WORKER_LEASE_TTL_MS,
            capabilities,
          }),
        );
        if (outcome.outcome === 'NONE') break;
        if (outcome.outcome === 'POISON_FAILED') {
          deps.logger.warn(
            {
              tenantId: outcome.turn.tenantId,
              turnId: outcome.turn.id,
              retryCount: outcome.turn.retryCount,
              maxRetries: outcome.turn.maxRetries,
            },
            'Turn 超过崩溃最大接管次数，已落 FAILED(TURN_MAX_RETRIES_EXCEEDED)',
          );
          continue;
        }
        const taskKey = `${outcome.turn.id}:${outcome.turn.leaseFencingToken}`;
        const p = executeClaimedTurn(outcome.turn, outcome.isTakeover);
        deps.inFlight.register(taskKey, () => {}, p);
      }
    } catch (err) {
      deps.logger.error({ err, workerId }, 'TurnPoller 拉取认领循环异常');
    } finally {
      draining = false;
    }
  }

  return {
    workerId,
    triggerDrain,

    async start(): Promise<void> {
      if (running) return;
      running = true;
      deps.pubsub.on('message', onPubSubMessage);
      await deps.pubsub.subscribe(wakeChannel).catch((err) => {
        deps.logger.warn({ err, wakeChannel }, '订阅 Turn Wake 频道失败，将依赖 PG 兜底轮询');
      });
      pollTimer = setInterval(() => {
        void triggerDrain();
      }, deps.env.AGENT_WORKER_POLL_INTERVAL_MS);
      void triggerDrain();
    },

    async stop(): Promise<void> {
      running = false;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (wakeDebounceTimer) {
        clearTimeout(wakeDebounceTimer);
        wakeDebounceTimer = null;
      }
      deps.pubsub.off('message', onPubSubMessage);
      await deps.pubsub.unsubscribe(wakeChannel).catch(() => {});
    },
  };
}

export type TurnPoller = ReturnType<typeof createTurnPoller>;
