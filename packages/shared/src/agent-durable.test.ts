import { describe, expect, it } from 'vitest';
import {
  AGENT_DURABLE_INVARIANTS,
  AGENT_LEDGER_ENTRY_KINDS,
  AGENT_LEDGER_ENTRY_STATUSES,
  AGENT_THREAD_STATUSES,
  AGENT_TURN_END_REASONS,
  AGENT_TURN_STATUSES,
  AGENT_WAIT_KINDS,
  AgentEventIdSchema,
  AgentLedgerEntryIdSchema,
  AgentThreadIdSchema,
  AgentThreadStateIdSchema,
  AgentTurnIdSchema,
  IdFactory,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_LABELS,
  MAINTENANCE_JOB_NAMES,
  ManualReconcileCardPropsSchema,
  PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
  RECONCILE_DECISIONS,
  RedisKeys,
  SignalKeys,
  THREAD_IN_FLIGHT_POLICIES,
  TOOL_RECOVERY_POLICIES,
  ThreadIntakePolicySchema,
  WAIT_DEFAULT_DEADLINE_MS,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  validateA2UIMessage,
} from './index.js';

describe('Durable Agent Runtime shared contracts (963)', () => {
  it('generates and validates all 5 L1+L2 branded IDs', () => {
    const threadId = IdFactory.agentThread();
    const turnId = IdFactory.agentTurn();
    const eventId = IdFactory.agentEvent();
    const ledgerId = IdFactory.agentLedgerEntry();
    const stateId = IdFactory.agentThreadState();

    expect(AgentThreadIdSchema.parse(threadId)).toBe(threadId);
    expect(AgentTurnIdSchema.parse(turnId)).toBe(turnId);
    expect(AgentEventIdSchema.parse(eventId)).toBe(eventId);
    expect(AgentLedgerEntryIdSchema.parse(ledgerId)).toBe(ledgerId);
    expect(AgentThreadStateIdSchema.parse(stateId)).toBe(stateId);
  });

  it('exports L1+L2 enums, invariants, and default intake policies', () => {
    expect(AGENT_THREAD_STATUSES).toEqual(['ACTIVE', 'COMPLETED', 'ARCHIVED']);
    expect(AGENT_TURN_STATUSES).toHaveLength(8);
    expect(AGENT_LEDGER_ENTRY_KINDS).toHaveLength(5);
    expect(AGENT_LEDGER_ENTRY_STATUSES).toHaveLength(7);
    expect(TOOL_RECOVERY_POLICIES).toEqual([
      'SAFE_RETRY',
      'IDEMPOTENT_REPLAY',
      'VERIFY_BEFORE_RETRY',
      'MANUAL_RECONCILE',
    ]);
    expect(THREAD_IN_FLIGHT_POLICIES).toEqual(['SEPARATE_QUEUE', 'COALESCE_NEXT']);

    expect(AGENT_DURABLE_INVARIANTS.LEASE_TTL_MS).toBe(30_000);
    expect(AGENT_DURABLE_INVARIANTS.LEASE_RENEW_INTERVAL_MS).toBe(10_000);
    expect(AGENT_DURABLE_INVARIANTS.PAYLOAD_SPILL_THRESHOLD_BYTES).toBe(65_536);

    expect(ThreadIntakePolicySchema.parse(WORKBENCH_DEFAULT_INTAKE_POLICY)).toEqual(
      WORKBENCH_DEFAULT_INTAKE_POLICY,
    );
    expect(ThreadIntakePolicySchema.parse(PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY)).toEqual(
      PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
    );
  });

  it('registers wake channel key and cold archive maintenance job', () => {
    expect(RedisKeys.agentTurnWakeChannel()).toBe('ls:sys:agent:turn_wake');
    expect(MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE).toBe('agent.cold-archive');
    expect(MAINTENANCE_JOB_LABELS['agent.cold-archive']).toBeTruthy();
    expect(
      MAINTENANCE_JOB_DEFINITIONS.some((d) => d.jobName === MAINTENANCE_JOB_NAMES.AGENT_COLD_ARCHIVE),
    ).toBe(true);
    expect(MAINTENANCE_JOB_NAMES.AGENT_WAIT_DEADLINE_SWEEP).toBe('agent.wait-deadline-sweep');
    expect(MAINTENANCE_JOB_LABELS['agent.wait-deadline-sweep']).toBeTruthy();
  });

  it('exports L3 wait kinds, signal keys, control channel, and manual_reconcile A2UI card', () => {
    expect(AGENT_WAIT_KINDS).toHaveLength(6);
    expect(RECONCILE_DECISIONS).toEqual(['CONFIRMED_DONE', 'RETRY', 'ABORT']);
    expect(WAIT_DEFAULT_DEADLINE_MS.CANCEL_VERIFY_TIMEOUT_MS).toBe(30_000);
    expect(AGENT_TURN_END_REASONS).toContain('TURN_PAUSED');
    expect(AGENT_TURN_END_REASONS).toContain('ASYNC_DISPATCHED');
    expect(AGENT_TURN_END_REASONS).toContain('TIMER_SCHEDULED');

    const entryId = IdFactory.agentLedgerEntry();
    const turnId = IdFactory.agentTurn();
    expect(SignalKeys.exec(entryId)).toBe(`exec:${entryId}`);
    expect(SignalKeys.reconcile(entryId)).toBe(`reconcile:${entryId}`);
    expect(RedisKeys.agentTurnControlChannel(IdFactory.tenant(), turnId)).toMatch(
      /^ls:tn_.*:agent:turn:atrn_.*:ctrl$/,
    );

    const card = ManualReconcileCardPropsSchema.parse({
      entryId,
      turnId,
      toolDisplayName: '发布小红书笔记',
      summary: '操作执行中断，请核实外部是否已发布',
      heldCreditPoints: 20,
      deadlineAt: '2026-12-16T12:00:00.000Z',
      personalOnly: false,
    });
    const res = validateA2UIMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'sfc_reconcile_1',
          components: [{ id: 'c1', component: 'manual_reconcile', props: card }],
        },
      },
      { allowServerBusinessCatalog: true },
    );
    expect(res.ok).toBe(true);
  });
});
