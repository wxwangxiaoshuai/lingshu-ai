import {
  agentEventRepository,
  agentLedgerRepository,
  agentTurnRepository,
  type TenantTx,
} from '@lingshu/db';
import {
  formatAgentToolStepLabel,
  SignalKeys,
  WAIT_DEFAULT_DEADLINE_MS,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';
import { buildManualReconcileA2uiCard } from './turn-recovery-signals.js';

export interface DowngradeHandsToReconcileOptions {
  readonly reason: string;
  readonly summary?: string;
}

/**
 * 将在途高风险异步 Hands 账本降级为 NEEDS_RECONCILE 并推送 manual_reconcile 核实卡。
 *
 * 锁序不变量（防 40P01 死锁）：
 * - 调用方严禁预先对 agent_ledger_entries 加锁；
 * - 本函数内部严格遵守「先 Turn 后 Ledger」固定锁序；
 * - 放行 turn.status ∈ {'WAITING', 'CANCELLING', 'PAUSED'}，并统一置为 WAITING（同时清空 pausedAt）。
 */
export async function downgradeHandsEntryToReconcileInTx(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: AgentTurnId,
  ledgerEntryId: AgentLedgerEntryId,
  now: Date,
  opts: DowngradeHandsToReconcileOptions,
): Promise<{ readonly sessionId: SessionId; readonly lastSeq: number } | null> {
  // 1. 严格先锁 Turn
  const turn = await agentTurnRepository.findByIdForUpdate(tx, tenantId, turnId);
  if (!turn || (turn.status !== 'WAITING' && turn.status !== 'CANCELLING' && turn.status !== 'PAUSED')) {
    return null;
  }

  // 2. 再锁 Ledger
  const lockedEntry = await agentLedgerRepository.findByIdForUpdate(tx, tenantId, ledgerEntryId);
  if (!lockedEntry || (lockedEntry.status !== 'WAITING' && lockedEntry.status !== 'DISPATCHED')) {
    return null;
  }

  const sessionId = lockedEntry.sessionId as SessionId;
  const threadId = lockedEntry.threadId as AgentThreadId;
  const deadlineAt = new Date(now.getTime() + WAIT_DEFAULT_DEADLINE_MS.MANUAL_RECONCILE);
  const toolDisplayName = formatAgentToolStepLabel(lockedEntry.toolName ?? '');
  const personalOnly = lockedEntry.evidenceRefsJson?.['personalOnly'] === true;
  const summary =
    opts.summary ?? `「${toolDisplayName}」未收到明确执行回执，请核实外部结果后选择处理方式`;

  const card = buildManualReconcileA2uiCard({
    entryId: ledgerEntryId,
    turnId,
    toolDisplayName,
    summary,
    deadlineAtIso: deadlineAt.toISOString(),
    personalOnly,
  });

  await agentLedgerRepository.applyMutation(tx, tenantId, {
    entryId: ledgerEntryId,
    status: 'NEEDS_RECONCILE',
    waitKind: 'MANUAL_RECONCILE',
    signalKey: SignalKeys.reconcile(ledgerEntryId),
    deadlineAt,
    resultJson: { reason: opts.reason, personalOnly },
    now,
  });

  await agentTurnRepository.markWaitingForReconcile(tx, tenantId, turnId, now);

  const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
    sessionId,
    threadId,
    turnId,
    runId: null,
    events: [
      {
        eventType: 'plugin:lingshu/reconcile-required',
        payloadJson: {
          executionId: ledgerEntryId,
          toolCallId: lockedEntry.toolCallId,
          toolName: lockedEntry.toolName,
          billingHoldId: lockedEntry.billingHoldId,
          reason: opts.reason,
          a2uiCard: card,
        },
        ignorable: true,
      },
      {
        eventType: 'a2ui/surface',
        payloadJson: { message: card, entryId: ledgerEntryId, turnId },
        ignorable: false,
      },
      {
        eventType: 'turn/state_changed',
        payloadJson: {
          turnId,
          threadId,
          status: 'WAITING',
          waitKind: 'MANUAL_RECONCILE',
          deadlineAt: deadlineAt.toISOString(),
        },
        ignorable: true,
      },
    ],
  });
  const lastSeq = seqs[seqs.length - 1];
  return lastSeq !== undefined ? { sessionId, lastSeq } : null;
}
