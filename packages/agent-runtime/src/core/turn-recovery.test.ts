import { LeaseError } from '@lingshu/shared';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  IdFactory,
  createLogger,
  type AgentLedgerEntryId,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type HoldId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { AgentLedgerEntryRow, AgentTurnRow } from '@lingshu/db';
import type { DurableCommitPort, LlmRecoveryPort } from './durable-types.js';
import { projectDisplayMessages } from './session-format.js';
import { createCoreToolPlane } from './tool-plane.js';
import { runDeterministicTurnRecovery } from './turn-recovery.js';
import type { LingshuSessionEvent, ToolSpec } from './types.js';

const logger = createLogger('turn-recovery-test');
const tenantId = 'tn_test00001' as TenantId;
const sessionId = 'ses_test00001' as SessionId;
const threadId = 'athr_test0001' as AgentThreadId;
const turnId = 'atrn_test0001' as AgentTurnId;
const runId = 'arun_test0001' as AgentRunId;

const ctx: TenantContext = {
  traceId: 'trc_test00001' as TraceId,
  tenantId,
  userId: 'usr_test00001' as UserId,
  role: 'tenant_owner',
};

function makeTurn(overrides: Partial<AgentTurnRow> = {}): AgentTurnRow {
  const now = new Date();
  return {
    id: turnId,
    tenantId,
    sessionId,
    threadId,
    triggeredBy: ctx.userId,
    actorRole: 'tenant_owner',
    storeId: null,
    traceId: ctx.traceId,
    clientRequestId: 'req_1',
    queueOrder: 1,
    scheduledAt: now,
    inputSegmentsJson: [],
    coalesceSealed: true,
    totalInputChars: 5,
    executionOptionsJson: {},
    status: 'RUNNING',
    leaseOwner: 'worker_b',
    leaseExpiresAt: new Date(Date.now() + 30_000),
    leaseFencingToken: 2,
    retryCount: 1,
    maxRetries: 3,
    errorCode: null,
    pendingSteersJson: [],
    pausedAt: null,
    cancelRequestedAt: null,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeLedgerEntry(overrides: Partial<AgentLedgerEntryRow>): AgentLedgerEntryRow {
  const now = new Date();
  return {
    id: IdFactory.agentLedgerEntry(),
    tenantId,
    sessionId,
    threadId,
    turnId,
    originRunId: runId,
    stepSeq: 1,
    entryKind: 'TOOL_CALL',
    idempotencyKey: `idem_${Math.random()}`,
    status: 'DISPATCHED',
    recoveryPolicy: 'SAFE_RETRY',
    billingHoldId: null,
    toolCallId: 'tc_1',
    toolName: 'read_tool',
    waitKind: null,
    signalKey: null,
    signalIdemKeysJson: [],
    deadlineAt: null,
    inputHash: null,
    inputJson: { q: 'hello' },
    resultJson: null,
    evidenceRefsJson: null,
    appliedAtEventSeq: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createFakeDurableStore(initialEntries: AgentLedgerEntryRow[]): {
  readonly port: DurableCommitPort;
  readonly entries: AgentLedgerEntryRow[];
  readonly committedEvents: Array<{ type: string; payload: Record<string, unknown> }>;
} {
  let seq = 1;
  const entries = [...initialEntries];
  const committedEvents: Array<{ type: string; payload: Record<string, unknown> }> = [];

  const port: DurableCommitPort = {
    async commitMilestone(_ctx, input) {
      const assignedSeqs: number[] = [];
      for (const evt of input.events) {
        seq += 1;
        assignedSeqs.push(seq);
        committedEvents.push({ type: evt.type, payload: evt.payload });
      }
      for (const mut of input.ledgerMutations) {
        const idx = entries.findIndex((e) => e.id === mut.entryId);
        if (idx >= 0) {
          const cur = entries[idx]!;
          entries[idx] = {
            ...cur,
            ...(mut.status !== undefined ? { status: mut.status } : {}),
            ...(mut.resultJson !== undefined ? { resultJson: mut.resultJson } : {}),
            ...(mut.bindAppliedToEventIndex !== undefined
              ? { appliedAtEventSeq: assignedSeqs[mut.bindAppliedToEventIndex] ?? null }
              : {}),
          };
        }
      }
      return { assignedSeqs, updatedRevisions: {} };
    },
    async loadContextFromPg() {
      return { coveredUntilSeq: 0, compactionSummaryText: null, events: [], threadStates: [] };
    },
    async listTurnLedgerEntries() {
      return [...entries];
    },
    async hasTurnEventType() {
      return true;
    },
    async hasChildThreadForDelegation() {
      return false;
    },
    async getThreadState() {
      return null;
    },
    async listThreadStates() {
      return [];
    },
    async resolveSpilledPayload(_t, p) {
      return p;
    },
  };
  return { port, entries, committedEvents };
}

describe('ToolPlane recoveryPolicy & P0-3 onBeforeExecute (T4)', () => {
  it('fails fast at registration when write tool omits recoveryPolicy or declares SAFE_RETRY', () => {
    const badWriteTool: ToolSpec = {
      name: 'bad_write',
      description: 'write without policy',
      parameters: z.object({}),
      isWriteExternal: true,
      async execute() {
        return { ok: true };
      },
    };
    expect(() =>
      createCoreToolPlane({
        tools: [badWriteTool],
        hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
        logger,
      }),
    ).toThrow(/必须显式声明非 SAFE_RETRY/);
  });

  it('invokes onBeforeExecute after holdCredits and releases fresh hold on FencingLostError without calling execute()', async () => {
    const executeSpy = vi.fn(async () => ({ ok: true }));
    const holdSpy = vi.fn(async () => ({ ok: true as const, holdId: 'hld_fresh_1', estimatedPoints: 5 }));
    const releaseSpy = vi.fn(async () => {});
    const commitSpy = vi.fn(async () => ({ chargedPoints: 5 }));

    const tool: ToolSpec = {
      name: 'paid_write',
      description: 'paid write',
      parameters: z.object({ x: z.number() }),
      isWriteExternal: true,
      recoveryPolicy: 'MANUAL_RECONCILE',
      meterKey: 'tool.paid.write',
      execute: executeSpy,
    };

    const plane = createCoreToolPlane({
      tools: [tool],
      hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
      toolBillingGate: {
        preCheckQuota: async () => ({ allowed: true, requiredPoints: 5, availablePoints: 100 }),
        holdCredits: holdSpy,
        commitHold: commitSpy,
        releaseHold: releaseSpy,
      },
      logger,
    });

    const execId = IdFactory.agentLedgerEntry();
    await expect(
      plane.executeTool({
        ctx,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        toolCallId: 'tc_paid_1',
        toolName: 'paid_write',
        rawArgs: { x: 1 },
        runSignal: new AbortController().signal,
        executionId: execId,
        onBeforeExecute: async (meta) => {
          expect(meta.billingHoldId).toBe('hld_fresh_1');
          throw AppError.of({ code: 'AGENT_TURN_FENCING_LOST', httpStatus: 409, message: 'fenced' });
        },
      }),
    ).rejects.toThrow(/fenced/);

    expect(holdSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(executeSpy).not.toHaveBeenCalled();
  });
});

describe('5-step deterministic turn recovery & 4-level side-effect matrix (T4)', () => {
  it('recovers DISPATCHED LLM_STEP from plaintext invocation log with zero repeat LLM call & handles pending toolCalls', async () => {
    const llmEntry = makeLedgerEntry({
      entryKind: 'LLM_STEP',
      stepSeq: 1,
      idempotencyKey: `turn:${turnId}:llm:step:1`,
      status: 'DISPATCHED',
      toolCallId: null,
      toolName: null,
    });
    const fakeStore = createFakeDurableStore([llmEntry]);
    const llmRecovery: LlmRecoveryPort = {
      async lookupByIdempotencyKey() {
        return {
          state: 'SUCCEEDED',
          responsePayload: {
            text: '我将调用两个工具',
            toolCalls: [
              { toolCallId: 'tc_a', toolName: 'read_a', args: {} },
              { toolCallId: 'tc_b', toolName: 'read_b', args: {} },
            ],
          },
        };
      },
    };
    const plane = createCoreToolPlane({
      tools: [],
      hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
      logger,
    });

    const outcome = await runDeterministicTurnRecovery({
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery,
      toolPlane: plane,
      signal: new AbortController().signal,
      logger,
    });

    expect(outcome.action).toBe('RESUME_PENDING_TOOLS');
    if (outcome.action === 'RESUME_PENDING_TOOLS') {
      expect(outcome.stepSeq).toBe(1);
      expect(outcome.pendingToolCalls.map((t) => t.toolCallId)).toEqual(['tc_a', 'tc_b']);
    }
    const assistantEvt = fakeStore.committedEvents.find((e) => e.type === 'assistant/message');
    expect(assistantEvt?.payload['text']).toBe('我将调用两个工具');
    expect(outcome.loopMessages).toHaveLength(1);
    expect(outcome.loopMessages[0]?.role).toBe('assistant');
    expect(outcome.loopMessages[0]?.content).toBe('我将调用两个工具');
    const projectedDisplay = projectDisplayMessages([
      { type: 'assistant/message', seq: 1, time: Date.now(), data: assistantEvt!.payload } as LingshuSessionEvent,
    ]);
    expect(projectedDisplay[0]?.content).toBe('我将调用两个工具');
  });

  it('converges directly with ALREADY_COMPLETED when final LLM_STEP has no toolCalls', async () => {
    const llmEntry = makeLedgerEntry({
      entryKind: 'LLM_STEP',
      stepSeq: 2,
      status: 'COMPLETED',
      resultJson: { text: '最终答复文本' },
      appliedAtEventSeq: 10,
      toolCallId: null,
      toolName: null,
    });
    const fakeStore = createFakeDurableStore([llmEntry]);
    const outcome = await runDeterministicTurnRecovery({
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane: createCoreToolPlane({
        tools: [],
        hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
        logger,
      }),
      signal: new AbortController().signal,
      logger,
    });

    expect(outcome.action).toBe('ALREADY_COMPLETED');
    if (outcome.action === 'ALREADY_COMPLETED') {
      expect(outcome.finalPlainText).toBe('最终答复文本');
    }
  });

  it('enforces L2 zero-double-hold reuse and L4 MANUAL_RECONCILE suspension preserving billingHoldId', async () => {
    const holdSpy = vi.fn(async () => ({ ok: true as const, holdId: 'hld_should_not_be_created', estimatedPoints: 10 }));
    const commitSpy = vi.fn(async () => ({ chargedPoints: 10 }));
    const l2ExecSpy = vi.fn(async () => ({ ok: true, id: 'ext_123' }));
    const l4ExecSpy = vi.fn(async () => ({ ok: true }));

    const l2Tool: ToolSpec = {
      name: 'l2_tool',
      description: 'idempotent write',
      parameters: z.object({}),
      isWriteExternal: true,
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      meterKey: 'tool.l2',
      execute: l2ExecSpy,
    };
    const l4Tool: ToolSpec = {
      name: 'l4_tool',
      description: 'manual reconcile write',
      parameters: z.object({}),
      isWriteExternal: true,
      recoveryPolicy: 'MANUAL_RECONCILE',
      meterKey: 'tool.l4',
      execute: l4ExecSpy,
    };

    const plane = createCoreToolPlane({
      tools: [l2Tool, l4Tool],
      hitlGate: { evaluateBeforeTool: async () => ({ decision: 'ALLOW' }) },
      toolBillingGate: {
        preCheckQuota: async () => ({ allowed: true, requiredPoints: 5, availablePoints: 100 }),
        holdCredits: holdSpy,
        commitHold: commitSpy,
        releaseHold: async () => {},
      },
      logger,
    });

    const l2Entry = makeLedgerEntry({
      entryKind: 'TOOL_CALL',
      stepSeq: 1,
      status: 'DISPATCHED',
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      billingHoldId: 'hld_existing_l2' as HoldId,
      toolCallId: 'tc_l2',
      toolName: 'l2_tool',
      inputJson: {},
    });
    const l4Entry = makeLedgerEntry({
      entryKind: 'TOOL_CALL',
      stepSeq: 1,
      status: 'DISPATCHED',
      recoveryPolicy: 'MANUAL_RECONCILE',
      billingHoldId: 'hld_existing_l4' as HoldId,
      toolCallId: 'tc_l4',
      toolName: 'l4_tool',
      inputJson: {},
    });

    const fakeStore = createFakeDurableStore([l2Entry, l4Entry]);
    await expect(runDeterministicTurnRecovery({
      leaseGuard: { checkpoint: async () => { throw new Error('lost before replay'); } },
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane: plane,
      signal: new AbortController().signal,
      logger,
    })).rejects.toThrow('lost before replay');
    expect(l2ExecSpy).not.toHaveBeenCalled();
    expect(commitSpy).not.toHaveBeenCalled();
    let checkpoints = 0;
    await expect(runDeterministicTurnRecovery({
      leaseGuard: { checkpoint: async () => { if (++checkpoints === 3) throw new LeaseError('LEASE_LOST'); } },
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane: plane,
      signal: new AbortController().signal,
      logger,
    })).rejects.toMatchObject({ code: 'LEASE_LOST' });
    expect(l2ExecSpy).toHaveBeenCalledTimes(1);
    l2ExecSpy.mockClear();
    expect(commitSpy).not.toHaveBeenCalled();
    const outcome = await runDeterministicTurnRecovery({
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane: plane,
      signal: new AbortController().signal,
      logger,
    });

    expect(outcome.action).toBe('SUSPEND_TURN');
    if (outcome.action === 'SUSPEND_TURN') {
      expect(outcome.targetStatus).toBe('WAITING');
    }
    expect(holdSpy).not.toHaveBeenCalled();
    expect(l2ExecSpy).toHaveBeenCalledTimes(1);
    expect(commitSpy).toHaveBeenCalledWith(ctx, {
      holdId: 'hld_existing_l2',
      idempotencyKey: `tool_commit:${l2Entry.id as AgentLedgerEntryId}`,
    });
    expect(l4ExecSpy).not.toHaveBeenCalled();
    const l4Updated = fakeStore.entries.find((e) => e.id === l4Entry.id);
    expect(l4Updated?.status).toBe('NEEDS_RECONCILE');
    expect(l4Updated?.billingHoldId).toBe('hld_existing_l4');
    expect(fakeStore.committedEvents.some((e) => e.type === 'plugin:lingshu/reconcile-required')).toBe(true);

    // P0-2 回归：验证恢复补写的 tool/result 载荷使用 output 键名，投影到 loopMessages 与展示消息均非空
    const toolResultEvt = fakeStore.committedEvents.find((e) => e.type === 'tool/result');
    expect(String(toolResultEvt?.payload['output'] ?? '')).toContain('ext_123');
    const projectedToolMsg = outcome.loopMessages.find((m) => m.role === 'tool');
    expect(projectedToolMsg?.content).toContain('ext_123');
    const projectedDisplay = projectDisplayMessages([
      { type: 'tool/result', seq: 1, time: Date.now(), data: toolResultEvt!.payload } as LingshuSessionEvent,
    ]);
    expect(projectedDisplay[0]?.content).toContain('ext_123');

    // P1-1 回归：验证恢复写入的 a2ui/surface（载荷键 a2uiMessage）经 projectDisplayMessages 可正确回放
    const reconcileSurfaceEvt = fakeStore.committedEvents.find((e) => e.type === 'a2ui/surface');
    expect(reconcileSurfaceEvt?.payload['a2uiMessage']).toBeDefined();
    const projectedReconcile = projectDisplayMessages([
      { type: 'a2ui/surface', seq: 2, time: Date.now(), data: reconcileSurfaceEvt!.payload } as LingshuSessionEvent,
    ]);
    expect(projectedReconcile).toHaveLength(1);
    expect(projectedReconcile[0]?.a2uiSurfaces).toHaveLength(1);
  });

  it('P1-1：projectDisplayMessages 支持 a2ui/surface 的 a2uiMessage 载荷且同 manual_reconcile 组件 ID 覆写去重', () => {
    const surfaceId = IdFactory.surface();
    const cardV1 = {
      version: '1.0' as const,
      updateComponents: {
        surfaceId,
        components: [{ id: 'reconcile_1', component: 'manual_reconcile', props: { status: 'PENDING' } }],
      },
    };
    const cardV2 = {
      version: '1.0' as const,
      updateComponents: {
        surfaceId,
        components: [{ id: 'reconcile_1', component: 'manual_reconcile', props: { status: 'RESOLVED' } }],
      },
    };

    const displayed = projectDisplayMessages([
      { type: 'a2ui/surface', seq: 10, time: Date.now(), data: { a2uiMessage: cardV1 } } as LingshuSessionEvent,
      { type: 'a2ui/surface', seq: 11, time: Date.now(), data: { a2uiMessage: cardV2 } } as LingshuSessionEvent,
    ]);

    expect(displayed).toHaveLength(1);
    expect(displayed[0]?.a2uiSurfaces).toHaveLength(1);
    expect(displayed[0]?.a2uiSurfaces?.[0]).toEqual(cardV2);
  });

  it('P0-2：已派发 LLM_STEP 崩溃后两次重启均保持 NEEDS_RECONCILE/WAITING 且禁止重放，未派发才可标 FAILED', async () => {
    const dispatchedEntry = makeLedgerEntry({
      entryKind: 'LLM_STEP',
      status: 'DISPATCHED',
      billingHoldId: 'hld_llm_crash_1' as HoldId,
      toolCallId: null,
      toolName: null,
    });
    const fakeStore = createFakeDurableStore([dispatchedEntry]);
    const releaseSpy = vi.fn().mockResolvedValue(undefined);
    const llmRecovery: LlmRecoveryPort = {
      async lookupByIdempotencyKey() {
        return { state: 'NOT_COMPLETED', unsettledHoldId: 'hld_llm_crash_1', dispatched: true };
      },
      markStaleHoldUnknown: releaseSpy,
    };

    const runOnce = () =>
      runDeterministicTurnRecovery({
        ctx,
        turn: makeTurn(),
        runId,
        agentCode: 'orchestrator',
        fencingToken: 2,
        durableStore: fakeStore.port,
        llmRecovery,
        toolPlane: createCoreToolPlane({
          tools: [],
          hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
          logger,
        }),
        signal: new AbortController().signal,
        logger,
      });

    // 第一次重启：登记待核，挂起等待，不写成可重试 FAILED
    const first = await runOnce();
    expect(first.action).toBe('SUSPEND_TURN');
    if (first.action === 'SUSPEND_TURN') {
      expect(first.targetStatus).toBe('WAITING');
    }
    expect(fakeStore.entries[0]?.status).toBe('NEEDS_RECONCILE');
    expect(fakeStore.entries[0]?.resultJson).toMatchObject({ feeState: 'PENDING_UNKNOWN', noReplay: true });
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // 第二次重启：条目已处于 NEEDS_RECONCILE，直接挂起，不重复调用恢复释放或重放
    const second = await runOnce();
    expect(second.action).toBe('SUSPEND_TURN');
    expect(fakeStore.entries[0]?.status).toBe('NEEDS_RECONCILE');
    expect(releaseSpy).toHaveBeenCalledTimes(1);

    // 对照：确定未派发的 LLM_STEP（无 holdId 且 dispatched: false）才允许标 FAILED 并继续
    const unDispatchedStore = createFakeDurableStore([
      makeLedgerEntry({
        entryKind: 'LLM_STEP',
        status: 'DISPATCHED',
        billingHoldId: null,
        toolCallId: null,
        toolName: null,
      }),
    ]);
    const third = await runDeterministicTurnRecovery({
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: unDispatchedStore.port,
      llmRecovery: {
        async lookupByIdempotencyKey() {
          return { state: 'NOT_COMPLETED', unsettledHoldId: null, dispatched: false };
        },
      },
      toolPlane: createCoreToolPlane({
        tools: [],
        hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
        logger,
      }),
      signal: new AbortController().signal,
      logger,
    });
    expect(third.action).toBe('RESUME_LOOP');
    expect(unDispatchedStore.entries[0]?.status).toBe('FAILED');
  });

  it('P1-04: 自动放行工具 DISPATCHED 崩溃恢复时补发 emittedA2uiCards 并按 surfaceId 幂等去重', async () => {
    const receiptSurfaceId = 'sfc_inv_recover_001' as import('@lingshu/shared').SurfaceId;
    const inviteTool: ToolSpec = {
      name: 'sys_team_create_invite',
      description: '生成团队邀请链接',
      parameters: z.object({}),
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      async execute() {
        return {
          __a2uiSurfaces: [
            {
              version: '1.0' as const,
              updateComponents: {
                surfaceId: receiptSurfaceId,
                components: [
                  {
                    id: 'rcpt_recover',
                    component: 'system_op_confirm',
                    props: {
                      mode: 'RECEIPT',
                      operationTitle: '已生成邀请链接',
                      inviteId: 'inv_recover_001',
                    },
                  },
                ],
              },
            },
          ],
          data: { ok: true, inviteId: 'inv_recover_001' },
        };
      },
    };
    const plane = createCoreToolPlane({
      tools: [inviteTool],
      hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' }; } },
      logger,
    });
    const entry = makeLedgerEntry({
      entryKind: 'TOOL_CALL',
      stepSeq: 1,
      status: 'DISPATCHED',
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      toolCallId: 'tc_inv_recover',
      toolName: 'sys_team_create_invite',
      inputJson: {},
    });
    const fakeStore = createFakeDurableStore([entry]);
    const outcome = await runDeterministicTurnRecovery({
      ctx,
      turn: makeTurn(),
      runId,
      agentCode: 'orchestrator',
      fencingToken: 2,
      durableStore: fakeStore.port,
      llmRecovery: { async lookupByIdempotencyKey() { return { state: 'NOT_COMPLETED' }; } },
      toolPlane: plane,
      signal: new AbortController().signal,
      logger,
    });
    expect(outcome.action).toBe('RESUME_LOOP');
    const surfaceEvents = fakeStore.committedEvents.filter((e) => e.type === 'a2ui/surface');
    expect(surfaceEvents).toHaveLength(1);
    expect(JSON.stringify(surfaceEvents[0]!.payload)).toContain('sfc_inv_recover_001');
  });
});
