import { monitorTurn } from './turn-heartbeat.js';
import { turnLease, guardDurableStore, commitAfterHeartbeat, requireDurableGuardActive } from '@lingshu/agent-runtime';
import { LeaseError } from '@lingshu/shared';
import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  agentEventRepository,
  agentHandoffRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  storeRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentTurnRow,
  type LingShuDb,
  type TenantTx,
  type WorkerCapabilitySpec,
} from '@lingshu/db';
import {
  deliverChildOutcomeInTx,
  drainAsyncInboxOnParentTurnFinishInTx,
  runDeterministicTurnRecovery,
  type AgentRunExecutor,
  type CapabilityProviderPort,
  type CoreToolPlane,
  type DurableCommitPort,
  type LlmRecoveryPort,
  type RedisAgentCoordinator,
  type TurnRecoveryOutcome,
} from '@lingshu/agent-runtime';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  RedisKeys,
  WebSearchModeSchema,
  createChildSpanContext,
  hasPermission,
  parseOrCreateTraceparent,
  resolveHarnessRunPolicy,
  type A2UIUserAction,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type AgentTurnStatus,
  type FileId,
  type HarnessRunPolicyInput,
  type Logger,
  type OtelGenAiTracer,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantEntitlements,
  type TenantId,
  type TraceId,
  type TurnInputSegment,
  type TurnStateEventPayload,
  type UserId,
  type UserRole,
} from '@lingshu/shared';
import type { ProactiveRoutineExecutor } from '@lingshu/core-domains/agent-ops';
import type { AgentWorkerEnv } from './config/env.js';
import type { InFlightRegistry } from './in-flight-registry.js';
import type { TurnSettlementHook, TurnSettlementNotification } from './settlement-hooks.js';

export interface TurnPollerDeps {
  readonly otelTracer?: OtelGenAiTracer;
  readonly delegation?: import('@lingshu/agent-runtime').DelegationDispatchPort;
  readonly handoff?: import('@lingshu/agent-runtime').HandoffDispatchPort;
  readonly env: AgentWorkerEnv;
  readonly db: LingShuDb;
  readonly pubsub: Redis;
  readonly coordinator: RedisAgentCoordinator;
  readonly durableStore: DurableCommitPort;
  readonly llmRecovery: LlmRecoveryPort;
  readonly toolPlane: CoreToolPlane;
  readonly capabilityProvider?: CapabilityProviderPort;
  readonly resolveSystemPackTool?: (
    ctx: TenantContext,
    packCode: import('@lingshu/shared').SystemCapabilityPackCode,
    toolName: string,
    agentCode?: string,
    presetVersion?: number | null,
  ) => Promise<import('@lingshu/agent-runtime').ToolSpec | null>;
  readonly executor: AgentRunExecutor;
  readonly proactiveRoutineExecutor?: ProactiveRoutineExecutor;
  readonly settlementHooks?: readonly TurnSettlementHook[];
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
  if (turnEndReason === 'TURN_PAUSED') return 'PAUSED';
  if (
    turnEndReason === 'HITL_SUSPENDED' ||
    turnEndReason === 'AUTH_SUSPENDED' ||
    turnEndReason === 'ASYNC_DISPATCHED' ||
    turnEndReason === 'TIMER_SCHEDULED'
  ) {
    return 'WAITING';
  }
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
  async function appendTurnStateInTx(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
    threadId: AgentThreadId,
    turnId: AgentTurnId,
    runId: AgentRunId | null,
    payload: TurnStateEventPayload,
  ): Promise<number | null> {
    const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
      sessionId,
      threadId,
      turnId,
      runId,
      events: [
        {
          eventType: 'turn/state_changed',
          payloadJson: payload as unknown as Record<string, unknown>,
          ignorable: true,
        },
      ],
    });
    return seqs[seqs.length - 1] ?? null;
  }

  async function notifyCommitted(tenantId: TenantId, sessionId: SessionId, lastSeq: number | null): Promise<void> {
    if (lastSeq === null) return;
    await deps.coordinator.publishSessionCommitted(tenantId, sessionId, lastSeq).catch(() => {});
  }

  const onPubSubMessage = (channel: string) => {
    if (channel !== wakeChannel || !running) return;
    if (wakeDebounceTimer) return;
    wakeDebounceTimer = setTimeout(() => {
      wakeDebounceTimer = null;
      void triggerDrain();
    }, 20);
  };

  async function executeClaimedTurn(
    turn: AgentTurnRow,
    isTakeover: boolean,
    abortCtrl: AbortController,
  ): Promise<void> {
    const tenantId = turn.tenantId as TenantId;
    const sessionId = turn.sessionId as SessionId;
    const threadId = turn.threadId as AgentThreadId;
    const turnId = turn.id as AgentTurnId;
    const fencingToken = Number(turn.leaseFencingToken);
    const runId = IdFactory.agentRun();

    const opts = (turn.executionOptionsJson ?? {}) as Record<string, unknown>;
    const policyInput = opts['policy'] as HarnessRunPolicyInput | undefined;
    // 仅保留本轮显式传入的策略覆写，避免把未指定字段用全局默认值提前填满并覆盖 Preset 自身的 harnessPolicy
    const policyOverride: HarnessRunPolicyInput = {
      ...policyInput,
      ...(typeof opts.maxRunCredits === 'number' ? { maxRunCredits: opts.maxRunCredits } : {}),
      ...(typeof opts['thinkingMode'] === 'string'
        ? { thinkingMode: opts['thinkingMode'] as 'AUTO' | 'DEEP' }
        : {}),
    };
    const policy = resolveHarnessRunPolicy(policyOverride);

    const rawTraceparent = typeof opts.traceparent === 'string' ? opts.traceparent : undefined;
    const parentTrace = parseOrCreateTraceparent(rawTraceparent);
    const hasUpstreamTrace = Boolean(rawTraceparent && rawTraceparent.trim().toLowerCase() === parentTrace.traceparent);
    // 派生本 Turn 子 Span：上游为 api 请求或父 Turn，子委派/Handoff 将继续沿 turnSpanCtx.traceparent 下传
    const turnSpanCtx = hasUpstreamTrace ? createChildSpanContext(parentTrace) : parentTrace;
    const turnParentSpanId = hasUpstreamTrace ? parentTrace.spanId : undefined;
    const turnStartedAtMs = Date.now();
    let heartbeat: ReturnType<typeof monitorTurn> | undefined;
    // 事务外先做远程双验；持行锁后只核本地资格，禁止在事务内等待网络恢复。
    const fenced = async <T>(fn: (tx: TenantTx) => Promise<T>) => {
      const slot = slotAcquired;
      const beat = heartbeat;
      if (!slot || !beat) throw new LeaseError('LEASE_LOST');
      return commitAfterHeartbeat(beat.guard, () => withTenantTransaction(deps.db, tenantId, async tx => {
        const ok = await agentTurnRepository.assertFencingToken(tx, tenantId, { turnId, fencingToken, workerId });
        if (!ok) throw new LeaseError('LEASE_LOST');
        requireDurableGuardActive(beat.guard);
        const result = await fn(tx);
        requireDurableGuardActive(beat.guard);
        if (abortCtrl.signal.reason === 'LOCK_LOST') throw new LeaseError('LEASE_LOST');
        return result;
      }));
    };
    let slotAcquired: Awaited<ReturnType<typeof deps.coordinator.acquireConcurrencySlot>> = null;
    const ctrlCh = RedisKeys.agentTurnControlChannel(tenantId, turnId);
    const onControlMsg = (channel: string, msg: string) => {
      if (channel !== ctrlCh) return;
      try {
        const parsed = JSON.parse(msg) as { action?: string };
        if (parsed.action === 'CANCEL') {
          abortCtrl.abort('USER_ABORTED');
        }
      } catch {
        if (msg === 'CANCEL' || msg === 'USER_ABORTED') {
          abortCtrl.abort('USER_ABORTED');
        }
      }
    };

    try {
      // 消费排队 Turn 前先加载实时用户状态与会话记录，再组装 TenantContext（BR-01：绝不回落 users.store_id）
      const [liveUser, preloadedSession] = await withTenantTransaction(deps.db, tenantId, (tx) =>
        Promise.all([
          userRepository.findById(tx, tenantId, turn.triggeredBy as UserId),
          agentSessionRepository.findById(tx, tenantId, sessionId),
        ]),
      );
      const liveRole = (liveUser?.role as UserRole) ?? (turn.actorRole as UserRole);
      const executionStoreId =
        (turn.storeId as StoreId | null) ??
        (preloadedSession?.storeId as StoreId | null) ??
        null;

      // 槽前早退收口辅助：凭 fencingToken 将 Turn 标为 FAILED 并清空 activeTurn，禁止落入通用 catch
      const failTurnBeforeSlot = async (errorCode: string) => {
        const failSeq = await withTenantTransaction(deps.db, tenantId, async (tx) => {
          const ok = await agentTurnRepository.assertFencingToken(tx, tenantId, { turnId, fencingToken, workerId });
          if (!ok) return null;
          await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
            turnId,
            fencingToken,
            targetStatus: 'FAILED',
            errorCode,
          });
          await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
          const proactiveMeta = opts['proactiveRoutineRun'] as
            | {
                readonly routineId: import('@lingshu/shared').ProactiveRoutineId;
                readonly runId: import('@lingshu/shared').ProactiveRoutineRunId;
                readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
                readonly recipientUserIds: readonly UserId[];
              }
            | undefined;
          if (proactiveMeta && deps.proactiveRoutineExecutor) {
            await deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, tenantId, {
              routineId: proactiveMeta.routineId,
              runId: proactiveMeta.runId,
              triggerMode: proactiveMeta.triggerMode,
              recipientUserIds: proactiveMeta.recipientUserIds,
              agentRunId: runId,
              succeeded: false,
              finalText: '',
              consumedCredits: 0,
              errorMessage: errorCode,
            });
          }
          return appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, null, {
            turnId,
            threadId,
            status: 'FAILED',
            errorCode,
          });
        });
        await notifyCommitted(tenantId, sessionId, failSeq);
      };

      if (!liveUser || liveUser.status !== 'ACTIVE' ||
          (liveRole !== 'tenant_owner' && (!liveUser.storeId || liveUser.storeId !== executionStoreId)) || !hasPermission(liveRole, 'workspace.chat')) {
        deps.logger.warn(
          { tenantId, turnId, runId, userId: turn.triggeredBy, liveStatus: liveUser?.status ?? null },
          '发起人账号已停用、不存在或无工作台对话权限，立即终止排队 Turn',
        );
        await failTurnBeforeSlot('AUTH_FORBIDDEN');
        return;
      }

      // 仅当本轮绑定了门店时校验本租户归属与未冻结；允许企业全局/主动托管/无门店历史会话继续执行
      if (executionStoreId) {
        const boundStore = await withTenantTransaction(deps.db, tenantId, (tx) =>
          storeRepository.findById(tx, tenantId, executionStoreId),
        );
        if (!boundStore || boundStore.status !== 'ACTIVE') {
          deps.logger.warn(
            { tenantId, turnId, runId, executionStoreId, storeStatus: boundStore?.status ?? null },
            '本轮绑定门店不存在或已冻结，立即按 fencing 早退收口为 STORE_FROZEN',
          );
          await failTurnBeforeSlot('STORE_FROZEN');
          return;
        }
      }

      const ctx: TenantContext = {
        traceId: turn.traceId as TraceId,
        traceparent: turnSpanCtx.traceparent,
        tenantId,
        ...(executionStoreId ? { storeId: executionStoreId } : {}),
        userId: turn.triggeredBy as UserId,
        role: liveRole,
        ...(opts['entitlements'] ? { entitlements: opts['entitlements'] as TenantEntitlements } : {}),
      };
      // 0. P0-3：获取租户 Redis 并发槽；若暂满则延后重新入队，不标 FAILED、不消耗重试次数
      const concLimit =
        ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      slotAcquired = await deps.coordinator.acquireConcurrencySlot({
        tenantId,
        runId,
        limit: concLimit,
        maxDurationMs: policy.maxRunDurationMs + 30_000,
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

      if (!turn.leaseExpiresAt) throw new LeaseError('LEASE_LOST');
      heartbeat = monitorTurn(slotAcquired, turn.leaseExpiresAt, deps.env.AGENT_WORKER_LEASE_TTL_MS,
        deps.env.AGENT_WORKER_LEASE_RENEW_MS, () => withTenantTransaction(deps.db, tenantId, tx =>
          agentTurnRepository.renewTurnLease(tx, tenantId, {
            turnId, workerId, fencingToken, leaseTtlMs: deps.env.AGENT_WORKER_LEASE_TTL_MS,
          }),
        ), abortCtrl);
      const guard = turnLease(deps.db, tenantId, turnId, fencingToken, workerId, heartbeat.guard, abortCtrl.signal);
      const durableStore = guardDurableStore(deps.durableStore, guard);
      const checkLease = async () => {
        await guard.checkpoint('remote');
        if (abortCtrl.signal.reason === 'LOCK_LOST') throw new LeaseError('LEASE_LOST');
      };
      await checkLease();
      // 1. 租户事务内加载 Session/Thread、登记新 Run（P1-2 唯一键 turnId:fencing:N）
      const meta = await fenced(async (tx) => {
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
        // P1-3：在成功拿到并发槽之后的事务内落盘 RUNNING 状态事实事件，避免槽满退回 QUEUED 引发状态抖动
        const runningSeq = await appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, runId, {
          turnId,
          threadId,
          status: 'RUNNING',
          removedFromQueue: true,
        });
        return { agentCode, presetVersion, runningSeq, thread };
      });
      await notifyCommitted(tenantId, sessionId, meta.runningSeq);

      deps.pubsub.on('message', onControlMsg);
      await deps.pubsub.subscribe(ctrlCh).catch(() => {});

      // 3. 统一确定性恢复：崩溃接管、信号唤醒（已有账本）或带控制标记均走同一路径（D4）
      let recoveredOutcome: TurnRecoveryOutcome | undefined;
      const existingEntries = await deps.durableStore.listTurnLedgerEntries(tenantId, turnId);
      const needsRecovery =
        isTakeover ||
        existingEntries.length > 0 ||
        turn.pausedAt !== null ||
        turn.cancelRequestedAt !== null;

      if (needsRecovery) {
        recoveredOutcome = await runDeterministicTurnRecovery({
          leaseGuard: guard,
          ctx,
          turn,
          runId,
          agentCode: meta.agentCode,
          presetVersion: meta.presetVersion,
          fencingToken,
          durableStore,
          llmRecovery: deps.llmRecovery,
          toolPlane: deps.toolPlane,
          capabilityProvider: deps.capabilityProvider,
          resolveSystemPackTool: deps.resolveSystemPackTool,
          loadLiveUser: (tid, uid) =>
            withTenantTransaction(deps.db, tid, (tx) => userRepository.findById(tx, tid, uid)),
          signal: abortCtrl.signal,
          logger: deps.logger,
        });

        if (recoveredOutcome.action === 'SUSPEND_TURN' || recoveredOutcome.action === 'TERMINATE_TURN') {
          const nextStatus = recoveredOutcome.targetStatus;
          const endReason =
            nextStatus === 'PAUSED'
              ? 'TURN_PAUSED'
              : nextStatus === 'CANCELLED'
                ? 'USER_ABORTED'
                : nextStatus === 'COMPLETED'
                  ? 'COMPLETED'
                  : 'HITL_SUSPENDED';
          await checkLease();
          const recoverSeq = await fenced(async (tx) => {
            await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
              turnId,
              fencingToken,
              targetStatus: nextStatus,
            });
            await agentRunRepository.completeRun(tx, tenantId, runId, {
              status: nextStatus === 'CANCELLED' ? 'ABORTED' : nextStatus === 'FAILED' ? 'FAILED' : 'COMPLETED',
              turnEndReason: endReason,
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
            await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId,
              nextStatus === 'WAITING' || nextStatus === 'PAUSED' ? turnId : null);
            return appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, runId, {
              turnId,
              threadId,
              status: nextStatus,
            });
          });
          await notifyCommitted(tenantId, sessionId, recoverSeq);
          return;
        }
      }

      // 4. 执行 AgentRuntimeEngine（透传 DurableCommitPort、fencingToken 与恢复态）
      const { userText, fileIds } = extractTurnContentAndFiles(turn.inputSegmentsJson ?? []);

      await checkLease();
      const res = await deps.executor.executeRun({
        ...(deps.delegation && deps.handoff && meta.thread ? {
          collaboration: {
            delegation: deps.delegation, handoff: deps.handoff, depth: meta.thread.depth,
            parentThreadId: meta.thread.parentThreadId as AgentThreadId | null,
          },
        } : {}),
        ctx,
        sessionId,
        threadId,
        turnId,
        fencingToken,
        retryCount: Number(turn.retryCount),
        isTakeover,
        durableStore,
        llmRecovery: deps.llmRecovery,
        preRecoveredOutcome: recoveredOutcome,
        runId,
        agentCode: meta.agentCode,
        presetVersion: meta.presetVersion ?? undefined,
        userText,
        fileIds,
        selectedAssetIds: opts['selectedAssetIds'] as readonly import('@lingshu/shared').AssetId[] | undefined,
        selectedConnectorIds: opts['selectedConnectorIds'] as readonly string[] | undefined,
        selectedSkillCodes: opts['selectedSkillCodes'] as readonly string[] | undefined,
        a2uiAction: opts['a2uiAction'] as A2UIUserAction | undefined,
        unattendedReadOnlyMode: opts['unattendedReadOnlyMode'] === true,
        webSearchMode: WebSearchModeSchema.safeParse(opts['webSearchMode']).data,
        policy: policyOverride,
        publishToStream: true,
        skipLockCheck: true,
        leaseGuard: guard,
        externalAbortSignal: abortCtrl.signal,
      });

      const targetTurnStatus = mapRunEndToTurnStatus(res.status, res.turnEndReason);
      await checkLease();
      const finishOutcome = await fenced(async (tx) => {
        await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
          turnId,
          fencingToken,
          targetStatus: targetTurnStatus,
          errorCode: res.errorCode ?? null,
        });
        // 审批挂起期间保留活跃指针，异步回报必须入箱而不能启动新轮。
        await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId,
          targetTurnStatus === 'WAITING' || targetTurnStatus === 'PAUSED' ? turnId : null);

        const wakeTurnIds: AgentTurnId[] = [];
        const extraNotifications: TurnSettlementNotification[] = [];
        const isTerminal =
          targetTurnStatus === 'COMPLETED' || targetTurnStatus === 'FAILED' || targetTurnStatus === 'CANCELLED';
        if (isTerminal) {
          // 1. 父 Turn 终态同事务原子消费 async_inbox（彻底消除 Lost Wakeup，DR-02）
          const drained = await drainAsyncInboxOnParentTurnFinishInTx(tx, ctx, sessionId, threadId, turnId);
          if (drained.wakeTurnId) wakeTurnIds.push(drained.wakeTurnId);

          // 2. 若本 Thread 为子员工 Thread，同事务回报父 Thread
          const threadRow = await agentThreadRepository.findById(tx, tenantId, threadId);
          if (threadRow?.parentThreadId) {
            const childRes = await deliverChildOutcomeInTx(tx, ctx, {
              childThreadId: threadId,
              childTurnId: turnId,
              status: targetTurnStatus,
              summary: res.finalText || (res.errorCode ? `任务异常：${res.errorCode}` : '子任务已结束'),
            });
            if (childRes.wakeTurnId) wakeTurnIds.push(childRes.wakeTurnId);
          }

          // 3. 统一终态钩子（D8：解耦 946 主动托管 + 960/944 跨员工交接回写与 card/state_updated）
          if (deps.settlementHooks && deps.settlementHooks.length > 0) {
            const settlementCtx = {
              tenantId,
              sessionId,
              threadId,
              turnId,
              runId,
              targetTurnStatus,
              finalText: res.finalText,
              consumedCredits: res.consumedCredits,
              errorCode: res.errorCode ?? null,
              executionOptions: opts,
            };
            for (const hook of deps.settlementHooks) {
              const hookNotifs = await hook.onTurnSettledInTx(tx, settlementCtx);
              if (hookNotifs && hookNotifs.length > 0) {
                extraNotifications.push(...hookNotifs);
              }
            }
          } else {
            // 向后兼容未注入 settlementHooks 的单测调用方
            const handoffRow = await agentHandoffRepository.findByTargetSessionId(tx, tenantId, sessionId);
            if (handoffRow && (handoffRow.status === 'DISPATCHED' || handoffRow.status === 'ACCEPTED')) {
              await agentHandoffRepository.transitionStatus(tx, tenantId, {
                handoffId: handoffRow.id as never,
                status: targetTurnStatus === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
                outcomeJson: {
                  summary: (res.finalText || '').slice(0, 800),
                  errorCode: res.errorCode ?? undefined,
                  completedAt: new Date().toISOString(),
                },
                completedAt: new Date(),
              });
            }
            const proactiveMeta = opts['proactiveRoutineRun'] as
              | {
                  readonly routineId: import('@lingshu/shared').ProactiveRoutineId;
                  readonly runId: import('@lingshu/shared').ProactiveRoutineRunId;
                  readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
                  readonly recipientUserIds: readonly UserId[];
                }
              | undefined;
            if (proactiveMeta && deps.proactiveRoutineExecutor) {
              await deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, tenantId, {
                routineId: proactiveMeta.routineId,
                runId: proactiveMeta.runId,
                triggerMode: proactiveMeta.triggerMode,
                recipientUserIds: proactiveMeta.recipientUserIds,
                agentRunId: runId,
                succeeded: targetTurnStatus === 'COMPLETED',
                finalText: res.finalText,
                consumedCredits: res.consumedCredits,
                errorMessage: res.errorCode ?? null,
              });
            }
          }
        }

        const activeMeta =
          targetTurnStatus === 'WAITING'
            ? await agentTurnRepository.findActiveWithWaitMetaBySession(tx, tenantId, sessionId)
            : null;
        const seq = await appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, runId, {
          turnId,
          threadId,
          status: targetTurnStatus,
          ...(activeMeta
            ? {
                waitKind: activeMeta.waitKind,
                deadlineAt: activeMeta.deadlineAt?.toISOString() ?? null,
              }
            : {}),
          ...(res.errorCode ? { errorCode: res.errorCode } : {}),
        });
        return { seq, wakeTurnIds, extraNotifications };
      });
      await notifyCommitted(tenantId, sessionId, finishOutcome.seq);
      for (const notif of finishOutcome.extraNotifications) {
        await notifyCommitted(tenantId, notif.sessionId, notif.seq);
      }
      if (deps.otelTracer?.enabled) {
        deps.otelTracer.emitSpan({
          name: `agent.turn.${meta.agentCode}`,
          traceContext: turnSpanCtx,
          parentSpanId: turnParentSpanId,
          startTimeMs: turnStartedAtMs,
          endTimeMs: Date.now(),
          status: targetTurnStatus === 'FAILED' ? 'ERROR' : 'OK',
          errorMessage: res.errorCode ?? undefined,
          operationName: 'invoke_agent',
          tenantId,
          sessionId,
          threadId,
          turnId,
          runId,
          agentCode: meta.agentCode,
          consumedCredits: res.consumedCredits,
          extraAttributes: {
            'lingshu.turn_status': targetTurnStatus,
            'lingshu.turn_end_reason': res.turnEndReason,
            'lingshu.thread_depth': meta.thread?.depth ?? 0,
          },
        });
        void deps.otelTracer.flush();
      }
      if (finishOutcome.wakeTurnIds.length > 0 && running) {
        void triggerDrain();
      }
    } catch (err) {
      if (!slotAcquired || err instanceof LeaseError || abortCtrl.signal.reason === 'LOCK_LOST') return;
      await slotAcquired.checkpoint('remote');
      deps.logger.error({ err, tenantId, turnId, runId, fencingToken }, 'Turn 执行出现未捕获异常');
      const failSeq = await fenced(async (tx) => {
        await agentTurnRepository.transitionStatusFenced(tx, tenantId, {
          turnId,
          fencingToken,
          targetStatus: 'FAILED',
          errorCode: 'SYS_INTERNAL_ERROR',
        });
        await agentThreadRepository.updateActiveTurn(tx, tenantId, threadId, null);
        // P1-1：CUSTOM_ROUTINE 未捕获异常同样同事务回写 proactive_routine_runs 为 FAILED 并推进连续失败计数，避免永久卡在 RUNNING
        const proactiveMeta = opts['proactiveRoutineRun'] as
          | {
              readonly routineId: import('@lingshu/shared').ProactiveRoutineId;
              readonly runId: import('@lingshu/shared').ProactiveRoutineRunId;
              readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
              readonly recipientUserIds: readonly UserId[];
            }
          | undefined;
        if (proactiveMeta && deps.proactiveRoutineExecutor) {
          await deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx(tx, tenantId, {
            routineId: proactiveMeta.routineId,
            runId: proactiveMeta.runId,
            triggerMode: proactiveMeta.triggerMode,
            recipientUserIds: proactiveMeta.recipientUserIds,
            agentRunId: runId,
            succeeded: false,
            finalText: '',
            consumedCredits: 0,
            errorMessage: 'SYS_INTERNAL_ERROR',
          });
        }
        return appendTurnStateInTx(tx, tenantId, sessionId, threadId, turnId, runId, {
          turnId,
          threadId,
          status: 'FAILED',
          errorCode: 'SYS_INTERNAL_ERROR',
        });
      }).catch(() => null);
      await notifyCommitted(tenantId, sessionId, failSeq);
      if (deps.otelTracer?.enabled) {
        deps.otelTracer.emitSpan({
          name: 'agent.turn.error',
          traceContext: turnSpanCtx,
          parentSpanId: turnParentSpanId,
          startTimeMs: turnStartedAtMs,
          endTimeMs: Date.now(),
          status: 'ERROR',
          errorMessage: err instanceof Error ? err.message : 'SYS_INTERNAL_ERROR',
          operationName: 'invoke_agent',
          tenantId,
          sessionId,
          threadId,
          turnId,
          runId,
        });
        void deps.otelTracer.flush();
      }
    } finally {
      heartbeat?.close();
      deps.pubsub.off('message', onControlMsg);
      await deps.pubsub.unsubscribe(ctrlCh).catch(() => {});
      if (slotAcquired) {
        await slotAcquired.release();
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
          const pTenantId = outcome.turn.tenantId as TenantId;
          const pSessionId = outcome.turn.sessionId as SessionId;
          const pThreadId = outcome.turn.threadId as AgentThreadId;
          const pTurnId = outcome.turn.id as AgentTurnId;
          deps.logger.warn(
            {
              tenantId: pTenantId,
              turnId: pTurnId,
              retryCount: outcome.turn.retryCount,
              maxRetries: outcome.turn.maxRetries,
            },
            'Turn 超过崩溃最大接管次数，已落 FAILED(TURN_MAX_RETRIES_EXCEEDED)',
          );
          const poisonSeq = await withTenantTransaction(deps.db, pTenantId, (tx) =>
            appendTurnStateInTx(tx, pTenantId, pSessionId, pThreadId, pTurnId, null, {
              turnId: pTurnId,
              threadId: pThreadId,
              status: 'FAILED',
              errorCode: 'TURN_MAX_RETRIES_EXCEEDED',
            }),
          ).catch(() => null);
          await notifyCommitted(pTenantId, pSessionId, poisonSeq);
          continue;
        }
        const taskKey = `${outcome.turn.id}:${outcome.turn.leaseFencingToken}`;
        const abortCtrl = new AbortController();
        const p = executeClaimedTurn(outcome.turn, outcome.isTakeover, abortCtrl);
        deps.inFlight.register(taskKey, () => abortCtrl.abort('WORKER_SHUTDOWN'), p);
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
