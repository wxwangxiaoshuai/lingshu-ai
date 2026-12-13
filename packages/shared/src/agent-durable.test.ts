import { describe, expect, it } from 'vitest';
import {
  AGENT_DURABLE_INVARIANTS,
  AGENT_LEDGER_ENTRY_KINDS,
  AGENT_LEDGER_ENTRY_STATUSES,
  AGENT_THREAD_STATUSES,
  AGENT_TURN_STATUSES,
  AgentEventIdSchema,
  AgentLedgerEntryIdSchema,
  AgentThreadIdSchema,
  AgentThreadStateIdSchema,
  AgentTurnIdSchema,
  IdFactory,
  MAINTENANCE_JOB_DEFINITIONS,
  MAINTENANCE_JOB_LABELS,
  MAINTENANCE_JOB_NAMES,
  PRIVATE_DOMAIN_DEFAULT_INTAKE_POLICY,
  RedisKeys,
  THREAD_IN_FLIGHT_POLICIES,
  TOOL_RECOVERY_POLICIES,
  ThreadIntakePolicySchema,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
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
  });
});
