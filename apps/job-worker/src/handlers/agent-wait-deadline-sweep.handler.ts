import { buildManualReconcileA2uiCard } from '@lingshu/agent-runtime';
import type { CreditService } from '@lingshu/core-domains/credit';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  agentTurnRepository,
  auditRepository,
  capabilityAuthRequestRepository,
  hitlApprovalRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentLedgerEntryRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AGENT_DURABLE_INVARIANTS,
  formatAgentToolStepLabel,
  IdFactory,
  RedisKeys,
  SignalKeys,
  SYSTEM_CREDIT_ACTOR_ID,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type ConnectorAuthRequestId,
  type HitlApprovalId,
  type HoldId,
  type Logger,
  type SessionId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';

export interface AgentWaitDeadlineSweepDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
  readonly lock: DistributedLockPort;
  readonly creditService: CreditService;
  readonly logger: Logger;
}

function buildSystemTenantCtx(tenantId: TenantId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: SYSTEM_CREDIT_ACTOR_ID,
    role: 'platform_admin',
  };
}

/** 事务外幂等释放积分预冻结（失败记结构化错误日志，由 985 CREDIT_HOLD_EXPIRY 兜底回收，D6） */
async function releaseHoldWithFallbackLog(
  deps: AgentWaitDeadlineSweepDeps,
  tenantId: TenantId,
  holdId: string,
  reason: string,
): Promise<void> {
  try {
    await deps.creditService.releaseHold(buildSystemTenantCtx(tenantId), {
      holdId: holdId as HoldId,
      reason,
    });
  } catch (err) {
    deps.logger.error(
      { err, tenantId, holdId, reason },
      '等待超时后事务外释放积分预冻结失败，已交由 985 CREDIT_HOLD_EXPIRY 周期任务兜底回收',
    );
  }
}

/** CANCELLING 30s 取消核实超时降级为 NEEDS_RECONCILE（保留 Hold，推 manual_reconcile 核实卡） */
async function downgradeHandsEntryToReconcileInTx(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: AgentTurnId,
  entry: AgentLedgerEntryRow,
  now: Date,
): Promise<void> {
  const turn = await agentTurnRepository.findByIdForUpdate(tx, tenantId, turnId);
  if (!turn || turn.status !== 'CANCELLING') return;

  const lockedEntry = await agentLedgerRepository.findByIdForUpdate(tx, tenantId, entry.id as AgentLedgerEntryId);
  if (!lockedEntry || (lockedEntry.status !== 'WAITING' && lockedEntry.status !== 'DISPATCHED')) return;

  const entryId = lockedEntry.id as AgentLedgerEntryId;
  const deadlineAt = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.MANUAL_RECONCILE);
  const toolDisplayName = formatAgentToolStepLabel(lockedEntry.toolName ?? '');
  const personalOnly = lockedEntry.evidenceRefsJson?.['personalOnly'] === true;

  const card = buildManualReconcileA2uiCard({
    entryId,
    turnId,
    toolDisplayName,
    summary: `取消「${toolDisplayName}」时 30 秒内未收到执行端回执，请核实外部结果后选择处理方式`,
    deadlineAtIso: deadlineAt.toISOString(),
    personalOnly,
  });

  await agentLedgerRepository.applyMutation(tx, tenantId, {
    entryId,
    status: 'NEEDS_RECONCILE',
    waitKind: 'MANUAL_RECONCILE',
    signalKey: SignalKeys.reconcile(entryId),
    deadlineAt,
    resultJson: { reason: 'CANCEL_VERIFY_TIMEOUT_30S', personalOnly },
    now,
  });

  await agentEventRepository.appendEventsAtomic(tx, tenantId, {
    sessionId: lockedEntry.sessionId as SessionId,
    threadId: lockedEntry.threadId as AgentThreadId,
    turnId,
    runId: null,
    events: [
      {
        eventType: 'plugin:lingshu/reconcile-required',
        payloadJson: {
          executionId: entryId,
          toolCallId: lockedEntry.toolCallId,
          toolName: lockedEntry.toolName,
          billingHoldId: lockedEntry.billingHoldId,
          reason: 'CANCEL_VERIFY_TIMEOUT_30S',
          a2uiCard: card,
        },
        ignorable: true,
      },
      {
        eventType: 'a2ui/surface',
        payloadJson: { a2uiMessage: card, entryId, turnId },
        ignorable: false,
      },
    ],
  });
}

/** 等人工类（HITL / OAuth / ManualReconcile）先短事务锁行抢占终态（消除 TOCTOU 误释 Hold，零 LLM 调用） */
async function expireHumanWaitDeterministicallyInTx(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: AgentTurnId,
  entry: AgentLedgerEntryRow,
  now: Date,
): Promise<{ readonly expired: boolean; readonly billingHoldId: string | null }> {
  // D2 固定锁序：先锁 Turn，再锁 Ledger
  const turn = await agentTurnRepository.findByIdForUpdate(tx, tenantId, turnId);
  if (!turn) return { expired: false, billingHoldId: null };

  const lockedEntry = await agentLedgerRepository.findByIdForUpdate(tx, tenantId, entry.id as AgentLedgerEntryId);
  if (
    !lockedEntry ||
    (lockedEntry.status !== 'WAITING' && lockedEntry.status !== 'NEEDS_RECONCILE') ||
    !lockedEntry.deadlineAt ||
    lockedEntry.deadlineAt.getTime() > now.getTime()
  ) {
    return { expired: false, billingHoldId: null };
  }

  const entryId = lockedEntry.id as AgentLedgerEntryId;
  const signalKey = lockedEntry.signalKey ?? '';

  // 幂等置关联业务单据 EXPIRED（容忍查询路径已顺手过期）
  if (lockedEntry.waitKind === 'HITL_APPROVAL' && signalKey.startsWith('hitl:')) {
    const approvalId = signalKey.slice('hitl:'.length) as HitlApprovalId;
    await hitlApprovalRepository.markExpiredByIdIdempotent(tx, tenantId, approvalId, now);
  } else if (lockedEntry.waitKind === 'OAUTH_AUTH' && signalKey.startsWith('auth:')) {
    const authRequestId = signalKey.slice('auth:'.length) as ConnectorAuthRequestId;
    await capabilityAuthRequestRepository.markTerminalIfPending(
      tx,
      tenantId,
      authRequestId,
      'EXPIRED',
      '授权请求已超过 24 小时有效期自动过期',
    );
  }

  await agentLedgerRepository.applyMutation(tx, tenantId, {
    entryId,
    status: 'FAILED',
    deadlineAt: null,
    resultJson: { ok: false, errorCode: 'WAIT_TIMEOUT', expiredAt: now.toISOString() },
    now,
  });

  // COPY-04 / COPY-05：严格对齐 PRD §8 定稿文案（零 LLM 推理）
  const closeText =
    lockedEntry.waitKind === 'HITL_APPROVAL' || lockedEntry.waitKind === 'OAUTH_AUTH'
      ? '等待确认已超过 24 小时，本次任务已自动结束，未产生的积分冻结已退回。'
      : '异常核实已超过 72 小时未处理，系统已自动放弃该操作并退回暂扣积分。';

  const eventsToAppend: Array<{
    readonly eventType: string;
    readonly payloadJson: Record<string, unknown>;
    readonly ignorable?: boolean;
  }> = [
    {
      eventType: 'assistant/message',
      payloadJson: { text: closeText, waitTimeoutClosed: true, waitKind: lockedEntry.waitKind },
      ignorable: false,
    },
  ];

  if (lockedEntry.waitKind === 'MANUAL_RECONCILE') {
    const toolDisplayName = formatAgentToolStepLabel(lockedEntry.toolName ?? '');
    const expiredCard = buildManualReconcileA2uiCard({
      entryId,
      turnId,
      toolDisplayName,
      summary: '核实已超期自动关闭，暂扣积分已退回',
      deadlineAtIso: now.toISOString(),
      personalOnly: lockedEntry.evidenceRefsJson?.['personalOnly'] === true,
      resolvedState: {
        decision: 'EXPIRED',
        decidedAt: now.toISOString(),
      },
    });
    eventsToAppend.push({
      eventType: 'a2ui/surface',
      payloadJson: { a2uiMessage: expiredCard, entryId, turnId },
      ignorable: false,
    });
  }

  await agentEventRepository.appendEventsAtomic(tx, tenantId, {
    sessionId: lockedEntry.sessionId as SessionId,
    threadId: lockedEntry.threadId as AgentThreadId,
    turnId,
    runId: null,
    events: eventsToAppend,
  });

  // Turn 直接确定性收口（不唤醒 LLM）：CANCELLING 态归位 CANCELLED，其余归位 COMPLETED
  if (turn.status === 'CANCELLING') {
    await agentTurnRepository.markCancelled(tx, tenantId, turnId, now);
  } else if (turn.status === 'WAITING' || turn.status === 'PAUSED') {
    await agentTurnRepository.markCompletedDeterministically(tx, tenantId, turnId, now);
  }
  if (turn.status === 'WAITING' || turn.status === 'PAUSED' || turn.status === 'CANCELLING') {
    // 审计留痕
    await auditRepository.append(tx, {
      tenantId,
      actorUserId: SYSTEM_CREDIT_ACTOR_ID,
      action: 'agent.wait_deadline.expired',
      targetType: 'agent_turn',
      targetId: turnId,
      traceId: IdFactory.trace(),
      afterSnapshot: {
        entryId,
        waitKind: lockedEntry.waitKind,
        signalKey,
      },
    });
  }

  return { expired: true, billingHoldId: lockedEntry.billingHoldId };
}

async function handleSingleOverdueEntry(
  deps: AgentWaitDeadlineSweepDeps,
  entry: AgentLedgerEntryRow,
  now: Date,
): Promise<void> {
  const tenantId = entry.tenantId as TenantId;
  const turnId = entry.turnId as AgentTurnId;

  const turnSnapshot = await withTenantTransaction(deps.db, tenantId, (tx) =>
    agentTurnRepository.findById(tx, tenantId, turnId),
  );
  if (!turnSnapshot) return;

  // 分支 1：CANCELLING 在途 Hands 30s 取消核实超时
  if (turnSnapshot.status === 'CANCELLING' && entry.waitKind === 'ASYNC_TOOL_HANDS') {
    const isHighRisk =
      entry.recoveryPolicy === 'VERIFY_BEFORE_RETRY' || entry.recoveryPolicy === 'MANUAL_RECONCILE';
    if (isHighRisk) {
      await withTenantTransaction(deps.db, tenantId, (tx) =>
        downgradeHandsEntryToReconcileInTx(tx, tenantId, turnId, entry, now),
      );
      return;
    }
    if (!entry.signalKey) return;
    const cancelRes = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `cancel_timeout:${entry.id}`,
        targetStatus: 'CANCELLED',
        resultJson: { ok: false, errorCode: 'CANCEL_TIMEOUT_RELEASED' },
        now,
      }),
    );
    if (cancelRes.applied && entry.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, entry.billingHoldId, `cancel_timeout_release:${entry.id}`);
    }
    return;
  }

  // 分支 2：等人工类（HITL_APPROVAL / OAUTH_AUTH / MANUAL_RECONCILE）
  if (
    entry.waitKind === 'HITL_APPROVAL' ||
    entry.waitKind === 'OAUTH_AUTH' ||
    entry.waitKind === 'MANUAL_RECONCILE'
  ) {
    const expiredRes = await withTenantTransaction(deps.db, tenantId, (tx) =>
      expireHumanWaitDeterministicallyInTx(tx, tenantId, turnId, entry, now),
    );
    if (expiredRes.expired && expiredRes.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, expiredRes.billingHoldId, `wait_timeout_release:${entry.id}`);
    }
    return;
  }

  // 分支 3：等系统/异步类（ASYNC_TOOL_HANDS / SUBAGENT）
  if ((entry.waitKind === 'ASYNC_TOOL_HANDS' || entry.waitKind === 'SUBAGENT') && entry.signalKey) {
    const res = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `deadline_timeout:${entry.id}`,
        targetStatus: 'FAILED',
        resultJson: { ok: false, errorCode: 'WAIT_TIMEOUT', message: '异步任务等待超时' },
        now,
      }),
    );
    if (res.applied && entry.billingHoldId) {
      await releaseHoldWithFallbackLog(deps, tenantId, entry.billingHoldId, `async_timeout_release:${entry.id}`);
    }
    if (res.shouldPublishWake && res.turnId) {
      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.turnId).catch(() => {});
    }
    return;
  }

  // 分支 4：TIMER
  if (entry.waitKind === 'TIMER' && entry.signalKey) {
    const res = await withTenantTransaction(deps.db, tenantId, (tx) =>
      agentSignalRepository.signalTurn(tx, tenantId, {
        signalKey: entry.signalKey!,
        idempotencyKey: `timer_fired:${entry.id}`,
        targetStatus: 'COMPLETED',
        resultJson: { firedAt: now.toISOString() },
        now,
      }),
    );
    if (res.shouldPublishWake && res.turnId) {
      await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), res.turnId).catch(() => {});
    }
  }
}

/**
 * 统一 Wait Deadline 守护任务（FR-03 / CHG-02 / D6）：
 * 取代旧 hitl-approval-expiry 与 capability-auth-expire，每 1 分钟扫描 idx_agent_ledger_deadline。
 */
export function createAgentWaitDeadlineSweepJob(deps: AgentWaitDeadlineSweepDeps) {
  return {
    async runOnce(opts?: {
      readonly batchSize?: number;
      readonly now?: Date;
    }): Promise<{ readonly skipped: boolean; readonly processed: number; readonly failed: number }> {
      const lockHandle = await deps.lock.acquire({
        target: { scope: 'system', resource: 'agent_wait_deadline_sweep' },
        ttlMs: 55_000,
        waitTimeoutMs: 0,
      });
      if (!lockHandle) {
        return { skipped: true, processed: 0, failed: 0 };
      }

      try {
        const now = opts?.now ?? new Date();
        const limit = opts?.batchSize ?? AGENT_DURABLE_INVARIANTS.WAIT_DEADLINE_SWEEP_BATCH_SIZE;
        const overdue = await withPlatformAdminTransaction(deps.db, (tx) =>
          agentLedgerRepository.listOverdueWaitEntriesPlatform(tx, now, limit),
        );

        let processed = 0;
        let failed = 0;
        for (const entry of overdue) {
          try {
            await handleSingleOverdueEntry(deps, entry, now);
            processed += 1;
          } catch (err) {
            failed += 1;
            deps.logger.error(
              { err, tenantId: entry.tenantId, entryId: entry.id, waitKind: entry.waitKind },
              '到期等待账本收口失败',
            );
          }
        }
        return { skipped: false, processed, failed };
      } finally {
        await lockHandle.release().catch(() => {});
      }
    },
  };
}
