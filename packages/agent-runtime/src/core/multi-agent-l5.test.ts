import { describe, expect, it, vi } from 'vitest';
import type { AgentLedgerEntryRow, SessionTaskGraphRawBundle } from '@lingshu/db';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  createLogger,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createForkToolPlaneWrapper,
  executeForkSandboxRun,
  sliceThreadEventsByStepSeq,
} from '../adapters/fork-sandbox.js';
import { isSessionColdArchivedPurged, type RawSessionReplaySnapshot } from '../adapters/session-replay.js';
import { createAgentRuntimeEngine } from './engine.js';
import { diffEvidenceSets, extractPinnedEvidences, normalizeToolArgsForPinning } from './evidence-pinning.js';
import { containsUnredactedSensitivePattern, redactSensitiveData } from './redaction.js';
import { projectAdminTaskGraph, projectMerchantTaskGraph } from './task-graph-projector.js';
import {
  allocateChildBudgets,
  intersectTools,
  type DelegationDispatchPort,
  type HandoffDispatchPort,
} from '../ports/delegation-handoff.port.js';
import { createCoreToolPlane, type CoreToolPlane } from './tool-plane.js';
import type { LlmStreamPort, OutputPipelineFactory, StreamSinkPort } from './types.js';

describe('L5 Multi-Agent core primitives (T3)', () => {
  it('redacts mobile, id card, business license, bank card, secret tokens, and sensitive keys', () => {
    const sample = {
      customerName: '张三',
      text: '联系 13812345678，身份证 11010119900101123X，信用代码 91110000MA0123456X，卡号 6222021234567890123，密钥 sk-abc1234567890',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.abcdefg',
    };
    const redacted = redactSensitiveData(sample) as Record<string, unknown>;
    expect(redacted.customerName).toBe('[REDACTED]');
    expect(redacted.authorization).toBe('[REDACTED]');
    const serialized = JSON.stringify(redacted);
    expect(containsUnredactedSensitivePattern(serialized)).toBe(false);
    expect(serialized).toContain('138****5678');
  });

  it('extracts pinned evidences for kb_search and computes accurate diffs', () => {
    const output = JSON.stringify({
      ok: true,
      hits: [
        { documentId: 'kbd_1', chunkId: 'kbp_1', documentTitle: '门店促销规则', content: '满 200 减 30' },
        { documentId: 'kbd_2', chunkId: 'kbp_2', documentTitle: '售后说明', content: '7 天无理由' },
      ],
    });
    const pinned = extractPinnedEvidences('kb_search', output, '2026-12-14T00:00:00.000Z');
    expect(pinned).toHaveLength(2);
    expect(pinned[0]?.sourceType).toBe('KB_DOCUMENT');
    expect(pinned[0]?.sourceId).toBe('kbd_1');

    const liveOutput = JSON.stringify({
      ok: true,
      hits: [
        { documentId: 'kbd_1', chunkId: 'kbp_1', documentTitle: '门店促销规则', content: '满 300 减 50' },
        { documentId: 'kbd_3', chunkId: 'kbp_3', documentTitle: '新规则', content: '会员双倍积分' },
      ],
    });
    const live = extractPinnedEvidences('kb_search', liveOutput, '2026-12-14T00:01:00.000Z');
    const diff = diffEvidenceSets('kb_search', pinned, live);
    expect(diff.hasChanges).toBe(true);
    expect(diff.changedIds).toEqual(['kbd_1']);
    expect(diff.removedIds).toEqual(['kbd_2']);
    expect(diff.addedIds).toEqual(['kbd_3']);
    expect(normalizeToolArgsForPinning({ b: 2, a: 1 })).toBe('{"a":1,"b":2}');
  });

  it('allocates child budgets without exceeding parent remaining credits and narrows tool permissions', () => {
    const budgets = allocateChildBudgets(100, [
      { requestedMaxCredits: 30 },
      { requestedMaxCredits: 70 },
      { requestedMaxCredits: 50 },
    ]);
    expect(budgets.reduce((a, b) => a + b, 0)).toBe(100);
    expect(budgets.every((b) => b > 0)).toBe(true);

    const narrowed = intersectTools(
      ['kb_search', 'publish_post', 'compliance_check'],
      ['kb_search', 'compliance_check', 'read_attachment'],
      ['kb_search', 'publish_post'],
    );
    expect(narrowed).toEqual(['kb_search']);
  });

  it('detects coldArchivedPurged accurately without false positives when hot events exist', () => {
    expect(isSessionColdArchivedPurged({ eventCount: 10, coldArchiveFileId: 'file_cold_1' }, 10)).toBe(false);
    expect(isSessionColdArchivedPurged({ eventCount: 10, coldArchiveFileId: 'file_cold_1' }, 0)).toBe(true);
    expect(isSessionColdArchivedPurged({ eventCount: 0, coldArchiveFileId: 'file_cold_1' }, 0)).toBe(false);
    expect(isSessionColdArchivedPurged({ eventCount: 10, coldArchiveFileId: null }, 0)).toBe(false);
  });

  it('projects merchant TaskGraph with depth=2 flattened and zero runId leak', () => {
    const now = new Date();
    const bundle: SessionTaskGraphRawBundle = {
      threads: [
        {
          id: 'athr_root',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          parentThreadId: null,
          delegationId: null,
          depth: 0,
          agentCode: 'orchestrator',
          presetVersion: 1,
          stateSchemaVersion: 1,
          intakePolicyJson: { debounceWindowMs: 0, maxDebounceMs: 0, inFlightPolicy: 'SEPARATE_QUEUE', maxCoalesceSegments: 10, maxCoalesceChars: 8000 },
          activeTurnId: null,
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'athr_child',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          parentThreadId: 'athr_root',
          delegationId: 'dlg_1',
          depth: 1,
          agentCode: 'acquisition_specialist',
          presetVersion: 1,
          stateSchemaVersion: 1,
          intakePolicyJson: { debounceWindowMs: 0, maxDebounceMs: 0, inFlightPolicy: 'SEPARATE_QUEUE', maxCoalesceSegments: 10, maxCoalesceChars: 8000 },
          activeTurnId: null,
          status: 'COMPLETED',
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'athr_grand',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          parentThreadId: 'athr_child',
          delegationId: 'dlg_2',
          depth: 2,
          agentCode: 'content_creator',
          presetVersion: 1,
          stateSchemaVersion: 1,
          intakePolicyJson: { debounceWindowMs: 0, maxDebounceMs: 0, inFlightPolicy: 'SEPARATE_QUEUE', maxCoalesceSegments: 10, maxCoalesceChars: 8000 },
          activeTurnId: null,
          status: 'COMPLETED',
          createdAt: now,
          updatedAt: now,
        },
      ],
      turns: [
        {
          id: 'atrn_root',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          threadId: 'athr_root',
          triggeredBy: 'usr_1',
          actorRole: 'tenant_owner',
          storeId: null,
          traceId: 'trc_1',
          clientRequestId: 'req_1',
          queueOrder: 1,
          scheduledAt: now,
          inputSegmentsJson: [],
          coalesceSealed: true,
          totalInputChars: 10,
          executionOptionsJson: {},
          status: 'COMPLETED',
          leaseOwner: null,
          leaseExpiresAt: null,
          leaseFencingToken: 1,
          retryCount: 0,
          maxRetries: 3,
          errorCode: null,
          pendingSteersJson: [],
          pausedAt: null,
          cancelRequestedAt: null,
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'atrn_child',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          threadId: 'athr_child',
          triggeredBy: 'usr_1',
          actorRole: 'tenant_owner',
          storeId: null,
          traceId: 'trc_1',
          clientRequestId: 'dlg:dlg_1',
          queueOrder: 1,
          scheduledAt: now,
          inputSegmentsJson: [],
          coalesceSealed: true,
          totalInputChars: 10,
          executionOptionsJson: {},
          status: 'COMPLETED',
          leaseOwner: null,
          leaseExpiresAt: null,
          leaseFencingToken: 1,
          retryCount: 0,
          maxRetries: 3,
          errorCode: null,
          pendingSteersJson: [],
          pausedAt: null,
          cancelRequestedAt: null,
          finishedAt: now,
          createdAt: now,
          updatedAt: now,
        },
      ],
      runs: [],
      ledgerEntries: [
        {
          id: 'aldg_1',
          tenantId: 'tn_1',
          sessionId: 'ses_1',
          threadId: 'athr_root',
          turnId: 'atrn_root',
          originRunId: 'arun_secret_1',
          stepSeq: 1,
          entryKind: 'DELEGATION',
          idempotencyKey: 'dlg:1',
          status: 'COMPLETED',
          recoveryPolicy: null,
          billingHoldId: null,
          toolCallId: null,
          toolName: 'delegate_to_agent',
          waitKind: 'SUBAGENT',
          signalKey: 'subagent:dlg_1',
          signalIdemKeysJson: [],
          deadlineAt: null,
          inputHash: null,
          inputJson: {
            delegationId: 'dlg_1',
            mode: 'SYNC_WAIT',
            toAgentCode: 'acquisition_specialist',
            goal: '撰写本周活动文案',
            childThreadId: 'athr_child',
            childTurnId: 'atrn_child',
          },
          resultJson: { summary: '已完成 3 篇文案草稿' },
          evidenceRefsJson: null,
          appliedAtEventSeq: 3,
          createdAt: now,
          updatedAt: now,
        },
      ],
      handoffs: [],
      approvals: [],
    };

    const merchantGraph = projectMerchantTaskGraph(bundle, {
      sessionId: 'ses_1' as SessionId,
      turnId: 'atrn_root' as AgentTurnId,
    });
    expect(merchantGraph.totalCount).toBe(1);
    expect(merchantGraph.completedCount).toBe(1);
    expect(merchantGraph.steps[0]?.nestedSummary).toContain('↳ 已协同');
    expect(JSON.stringify(merchantGraph)).not.toContain('arun_secret_1');

    const adminGraph = projectAdminTaskGraph(bundle);
    expect(adminGraph).toHaveLength(1);
    expect(adminGraph[0]?.children).toHaveLength(1);
  });

  it('enforces PINNED_EVIDENCE zero-penetration, blocks write/handoff tools, and slices thread events accurately', async () => {
    const baseExecute = vi.fn().mockResolvedValue({ ok: true, output: '{"live":true}', durationMs: 5, spilled: false });
    const baseToolPlane = { executeTool: baseExecute } as unknown as CoreToolPlane;
    const intercepts: unknown[] = [];
    const notices: unknown[] = [];

    const histEntry = {
      id: 'aldg_kb',
      toolName: 'kb_search',
      entryKind: 'TOOL_CALL',
      stepSeq: 1,
      status: 'COMPLETED',
      inputJson: { query: '会员权益' },
      resultJson: { ok: true },
      evidenceRefsJson: {
        pinnedEvidences: [
          {
            sourceType: 'KB_DOCUMENT',
            sourceId: 'kbd_1',
            sourceTitle: '会员规则',
            versionOrHash: 'abc1234567890000',
            snippetDigest: '金卡 85 折',
            capturedAt: '2026-12-14T00:00:00.000Z',
          },
        ],
      },
      appliedAtEventSeq: 2,
    } as unknown as AgentLedgerEntryRow;

    const wrapped = createForkToolPlaneWrapper({
      base: baseToolPlane,
      evidenceMode: 'PINNED_EVIDENCE',
      historicalEntries: [histEntry],
      onIntercept: (r) => intercepts.push(r),
      onEvidenceDiff: () => {},
      onPinnedNotice: (n) => notices.push(n),
    });

    // 1. 写工具 / handoff 100% 硬拦截，零调用底层 baseExecute
    const hndRes = await wrapped.executeTool({ toolName: 'handoff_to_agent', rawArgs: { toAgentCode: 'sales' } } as never);
    expect(JSON.parse(hndRes.output).dryRunIntercepted).toBe(true);
    expect(intercepts).toHaveLength(1);

    // 2. PINNED_EVIDENCE 改参未精确命中 -> 回退同工具快照，严禁穿透 baseExecute
    const kbFallback = await wrapped.executeTool({ toolName: 'kb_search', rawArgs: { query: '改写后的词' } } as never);
    expect(JSON.parse(kbFallback.output).matchMode).toBe('TOOL_LEVEL_FALLBACK');
    expect(notices).toHaveLength(1);

    // 3. PINNED_EVIDENCE 历史无该工具 -> 显式返回空，严禁穿透 baseExecute
    const emptyMiss = await wrapped.executeTool({ toolName: 'read_attachment', rawArgs: { fileId: 'file_9' } } as never);
    expect(JSON.parse(emptyMiss.output).matchMode).toBe('PINNED_MISS_EMPTY');
    expect(baseExecute).not.toHaveBeenCalled();

    // 4. 多 Thread 切片按 threadId + appliedAtEventSeq 精确过滤
    const sliced = sliceThreadEventsByStepSeq(
      [
        { seq: 1, type: 'message', threadId: 'athr_root' as AgentThreadId, data: {} } as never,
        { seq: 2, type: 'tool/result', threadId: 'athr_root' as AgentThreadId, data: {} } as never,
        { seq: 3, type: 'message', threadId: 'athr_child' as AgentThreadId, data: {} } as never,
        { seq: 4, type: 'message', threadId: 'athr_root' as AgentThreadId, data: {} } as never,
      ],
      'athr_root' as AgentThreadId,
      true,
      [histEntry],
      2,
    );
    expect(sliced.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('AC-01~04: registers delegation/handoff by depth, suspends on SYNC_WAIT, and marks rejected calls ok=false', async () => {
    const logger = createLogger('l5-test');
    const ctx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId: IdFactory.tenant(),
      userId: IdFactory.user(),
      role: 'tenant_owner',
    };
    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const turnId = IdFactory.agentTurn();

    const makeNoopSink = (): StreamSinkPort => ({
      async emitStepUpdate() {},
      async emitThinking() {},
      async emitText() {},
      async emitA2ui() {},
      async emitComplianceAnnotate() {},
    });
    const makePassthroughPipeline: OutputPipelineFactory = () => {
      let buf = '';
      let acc = '';
      return {
        async pushModelText(delta: string) {
          buf += delta;
          acc += delta;
        },
        async drainStepSnapshot() {
          const plainText = buf;
          buf = '';
          return { plainText, a2uiSurfaces: [], annotations: [] };
        },
        async finalize() {
          return { finalPlainText: acc, a2uiSurfaces: [], annotations: [], complianceFallbackApplied: false };
        },
        getAccumulatedPlainText() {
          return acc;
        },
        getCollectedA2uiSurfaces() {
          return [];
        },
      };
    };

    const toolPlane = createCoreToolPlane({
      tools: [],
      hitlGate: { async evaluateBeforeTool() { return { decision: 'ALLOW' as const }; } },
      logger,
    });

    const seenToolNamesByDepth: Record<number, string[]> = {};
    const dispatchBatch = vi.fn().mockResolvedValue({
      ok: true,
      mode: 'SYNC_WAIT',
      spawned: [
        {
          delegationId: 'dlg_sync_1',
          childThreadId: IdFactory.agentThread(),
          childTurnId: IdFactory.agentTurn(),
          toAgentCode: 'acquisition_specialist',
          toAgentName: '获客官',
          goal: '产出线索方案',
          maxRunCredits: 50,
        },
      ],
    });
    const initiateHandoff = vi.fn().mockResolvedValue({
      ok: false,
      status: 'REJECTED',
      degradedToManual: true,
      message: '检测到循环交接，已拦截',
    });

    const delegationPort: DelegationDispatchPort = {
      dispatchBatch,
      extendParentDelegationDeadline: vi.fn().mockResolvedValue(undefined),
      deliverChildOutcome: vi.fn().mockResolvedValue({ bufferedToInbox: false }),
    };
    const handoffPort: HandoffDispatchPort = { initiateHandoff };

    // 1. depth=0：注册 delegate_to_agent + handoff_to_agent，模型发起 SYNC_WAIT 后父 Turn 挂起 ASYNC_DISPATCHED
    const syncLlm: LlmStreamPort = {
      async *stream(_c, req) {
        seenToolNamesByDepth[0] = (req.tools ?? []).map((t) => t.name);
        yield {
          type: 'tool-call',
          toolCall: {
            toolCallId: 'tc_dlg_1',
            toolName: 'delegate_to_agent',
            args: {
              mode: 'SYNC_WAIT',
              tasks: [{ toAgentCode: 'acquisition_specialist', goal: '产出线索方案', contextSummary: '高意向门店活动' }],
            },
          },
        };
        yield {
          type: 'finish',
          finishReason: 'tool-calls',
          usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 },
        };
      },
    };
    const testHeader = {
      version: 4 as const,
      id: sessionId,
      createdAt: Date.now(),
      isSeeded: false,
      agentPreset: 'orchestrator',
    };
    const syncEngine = createAgentRuntimeEngine({
      llmPort: syncLlm,
      archiveStore: {
        async loadSessionArchive() {
          return { header: testHeader, inheritedEventCount: 0, events: [], archiveVersion: 0, archiveFileId: null };
        },
        async saveSessionCheckpoint(_c, inp) {
          return { saved: true, nextVersion: inp.expectedVersion + 1 };
        },
      },
      toolPlane,
      outputPipelineFactory: makePassthroughPipeline,
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      presetResolver: {
        async resolve() {
          return {
            agentCode: 'orchestrator',
            presetVersion: 1,
            displayName: 'AI 经营总管家',
            prompt: '你是总管家',
            allowedTools: ['delegate_to_agent', 'handoff_to_agent'],
          };
        },
      },
      logger,
    });

    const syncRes = await syncEngine.executeRun({
      ctx,
      sessionId,
      threadId,
      turnId,
      fencingToken: 1,
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      userText: '拆解并并行执行',
      collaboration: {
        delegation: delegationPort,
        handoff: handoffPort,
        depth: 0,
        parentThreadId: null,
      },
    });
    expect(seenToolNamesByDepth[0]).toContain('delegate_to_agent');
    expect(seenToolNamesByDepth[0]).toContain('handoff_to_agent');
    expect(dispatchBatch).toHaveBeenCalledTimes(1);
    expect(syncRes.turnEndReason).toBe('ASYNC_DISPATCHED');

    // 2. depth=2：不注册 delegate_to_agent，仅注册 handoff_to_agent；防环拒绝时 tool/result 必须 ok=false 且计入 toolErrorCount
    let step = 0;
    const capturedEvents: Array<{ type: string; data: Record<string, unknown> }> = [];
    const rejectLlm: LlmStreamPort = {
      async *stream(_c, req) {
        step += 1;
        if (step === 1) {
          seenToolNamesByDepth[2] = (req.tools ?? []).map((t) => t.name);
          yield {
            type: 'tool-call',
            toolCall: {
              toolCallId: 'tc_hnd_loop',
              toolName: 'handoff_to_agent',
              args: {
                toAgentCode: 'orchestrator',
                handoffType: 'LEAD_TRANSFER',
                goal: '移交回总管家',
                factsSummary: '环路测试',
                expectedDeliverable: '测试防环',
              },
            },
          };
          yield {
            type: 'finish',
            finishReason: 'tool-calls',
            usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 },
          };
        } else {
          yield { type: 'text-delta', delta: '交接被防环规则拦截，改为人工跟进。' };
          yield {
            type: 'finish',
            finishReason: 'stop',
            usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 },
          };
        }
      },
    };
    const rejectEngine = createAgentRuntimeEngine({
      llmPort: rejectLlm,
      archiveStore: {
        async loadSessionArchive() {
          return { header: testHeader, inheritedEventCount: 0, events: [], archiveVersion: 0, archiveFileId: null };
        },
        async saveSessionCheckpoint(_c, inp) {
          return { saved: true, nextVersion: inp.expectedVersion + 1 };
        },
      },
      toolPlane,
      outputPipelineFactory: makePassthroughPipeline,
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: makeNoopSink,
      presetResolver: {
        async resolve() {
          return {
            agentCode: 'content_creator',
            presetVersion: 1,
            displayName: '内容创作官',
            prompt: '你是内容创作官',
            allowedTools: ['delegate_to_agent', 'handoff_to_agent'],
          };
        },
      },
      plugins: [
        {
          name: 'capture',
          async afterRun(runCtx) {
            capturedEvents.push(...runCtx.events.map((e) => ({ type: e.type, data: e.data })));
          },
        },
      ],
      logger,
    });

    const rejectRes = await rejectEngine.executeRun({
      ctx,
      sessionId,
      threadId: IdFactory.agentThread(),
      turnId: IdFactory.agentTurn(),
      fencingToken: 1,
      runId: IdFactory.agentRun(),
      agentCode: 'content_creator',
      userText: '移交回总管家',
      collaboration: {
        delegation: delegationPort,
        handoff: handoffPort,
        depth: 2,
        parentThreadId: threadId,
      },
    });
    expect(seenToolNamesByDepth[2]).not.toContain('delegate_to_agent');
    expect(seenToolNamesByDepth[2]).toContain('handoff_to_agent');
    expect(initiateHandoff).toHaveBeenCalledTimes(1);
    const toolResultEvt = capturedEvents.find((e) => e.type === 'tool/result');
    expect(toolResultEvt?.data.ok).toBe(false);
    expect(rejectRes.status).toBe('COMPLETED');
  });

  it('AC-06: isolates pinned evidence & original summary per turn/thread across same-args versions and parallel child thread', async () => {
    const logger = createLogger('l5-fork-test');
    const sourceTenantId = IdFactory.tenant() as TenantId;
    const sessionId = IdFactory.session();
    const rootThreadId = IdFactory.agentThread();
    const childThreadId = IdFactory.agentThread();
    const turn1Id = IdFactory.agentTurn();
    const turn2Id = IdFactory.agentTurn();
    const childTurnId = IdFactory.agentTurn();
    const now = new Date('2026-12-14T00:00:00.000Z');

    const rawEvents = [
      { seq: 1, type: 'user/message', time: 1, threadId: rootThreadId, turnId: turn1Id, data: { text: '查退货政策' } },
      { seq: 2, type: 'tool/result', time: 2, threadId: rootThreadId, turnId: turn1Id, data: { toolName: 'kb_search', ok: true, output: '{"v":1}' } },
      { seq: 3, type: 'assistant/message', time: 3, threadId: rootThreadId, turnId: turn1Id, data: { text: '旧版回答：7天无理由退货' } },
      { seq: 4, type: 'user/message', time: 4, threadId: childThreadId, turnId: childTurnId, data: { text: '并行子线程任务' } },
      { seq: 5, type: 'user/message', time: 5, threadId: rootThreadId, turnId: turn2Id, data: { text: '再查一次退货政策' } },
      { seq: 6, type: 'tool/result', time: 6, threadId: rootThreadId, turnId: turn2Id, data: { toolName: 'kb_search', ok: true, output: '{"v":2}' } },
      { seq: 7, type: 'assistant/message', time: 7, threadId: rootThreadId, turnId: turn2Id, data: { text: '新版回答：15天无理由退货' } },
    ] as unknown as RawSessionReplaySnapshot['events'];

    const ledgerEntries = [
      {
        id: 'aldg_t1',
        tenantId: sourceTenantId,
        sessionId,
        threadId: rootThreadId,
        turnId: turn1Id,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        toolName: 'kb_search',
        status: 'COMPLETED',
        inputJson: { query: '退货政策' },
        resultJson: { ok: true },
        evidenceRefsJson: {
          pinnedEvidences: [
            {
              sourceType: 'KB_DOCUMENT',
              sourceId: 'kbd_return',
              sourceTitle: '退货政策',
              versionOrHash: 'hash_v1',
              snippetDigest: '7天无理由退货',
              capturedAt: '2026-12-14T00:00:01.000Z',
            },
          ],
        },
        appliedAtEventSeq: 2,
      },
      {
        id: 'aldg_t2',
        tenantId: sourceTenantId,
        sessionId,
        threadId: rootThreadId,
        turnId: turn2Id,
        stepSeq: 1,
        entryKind: 'TOOL_CALL',
        toolName: 'kb_search',
        status: 'COMPLETED',
        inputJson: { query: '退货政策' },
        resultJson: { ok: true },
        evidenceRefsJson: {
          pinnedEvidences: [
            {
              sourceType: 'KB_DOCUMENT',
              sourceId: 'kbd_return',
              sourceTitle: '退货政策',
              versionOrHash: 'hash_v2',
              snippetDigest: '15天无理由退货',
              capturedAt: '2026-12-14T00:05:00.000Z',
            },
          ],
        },
        appliedAtEventSeq: 6,
      },
    ] as unknown as AgentLedgerEntryRow[];

    const snapshot: RawSessionReplaySnapshot = {
      session: {
        id: sessionId,
        tenantId: sourceTenantId,
        agentCode: 'orchestrator',
        presetVersion: 1,
        lastEventSeq: 7,
        createdAt: now,
      } as unknown as RawSessionReplaySnapshot['session'],
      threads: [
        { id: rootThreadId, parentThreadId: null, agentCode: 'orchestrator', presetVersion: 1 },
        { id: childThreadId, parentThreadId: rootThreadId, agentCode: 'ops_analyst', presetVersion: 1 },
      ] as unknown as RawSessionReplaySnapshot['threads'],
      turns: [
        { id: turn1Id, threadId: rootThreadId },
        { id: turn2Id, threadId: rootThreadId },
        { id: childTurnId, threadId: childThreadId },
      ] as unknown as RawSessionReplaySnapshot['turns'],
      runs: [],
      ledgerEntries,
      handoffs: [],
      approvals: [],
      header: null,
      inheritedEventCount: 0,
      coldArchivedPurged: false,
      events: rawEvents,
    };

    const billingTenants: string[] = [];
    const seenToolOutputs: string[] = [];
    const baseLiveKb = vi.fn().mockResolvedValue({
      ok: true,
      output: JSON.stringify({
        ok: true,
        hits: [{ documentId: 'kbd_return', chunkId: 'c3', documentTitle: '退货政策', content: '30天无理由退货' }],
      }),
      durationMs: 3,
      spilled: false,
    });
    const baseToolPlane = {
      getToolDefinitions: () => [{ name: 'kb_search', description: 'kb', parameters: {} as never }],
      hasStaticTool: () => false,
      isPotentialHitlTool: () => false,
      getRecoveryPolicy: () => 'AUTO_RETRY' as const,
      executeTool: baseLiveKb,
    } as unknown as CoreToolPlane;

    const makeLlm = (): LlmStreamPort => {
      let step = 0;
      return {
        async *stream(c, req) {
          billingTenants.push(c.tenantId);
          step += 1;
          if (step === 1) {
            yield {
              type: 'tool-call',
              toolCall: { toolCallId: 'tc_kb', toolName: 'kb_search', args: { query: '退货政策' } },
            };
            yield {
              type: 'finish',
              finishReason: 'tool-calls',
              usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 },
            };
          } else {
            const toolMsg = [...req.messages].reverse().find((m) => m.role === 'tool');
            if (toolMsg && typeof toolMsg.content === 'string') seenToolOutputs.push(toolMsg.content);
            yield { type: 'text-delta', delta: `复现完成：${toolMsg?.content ?? ''}` };
            yield {
              type: 'finish',
              finishReason: 'stop',
              usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 0 },
            };
          }
        },
      };
    };

    const commonDeps = {
      replayQuery: {
        async getRawSnapshot() { return snapshot; },
        async getReplayTimeline() { throw new Error('unused'); },
      },
      toolPlane: baseToolPlane,
      outputPipelineFactory: (() => {
        let buf = '';
        let acc = '';
        return {
          async pushModelText(d: string) { buf += d; acc += d; },
          async drainStepSnapshot() {
            const plainText = buf;
            buf = '';
            return { plainText, a2uiSurfaces: [], annotations: [] };
          },
          async finalize() {
            return { finalPlainText: acc, a2uiSurfaces: [], annotations: [], complianceFallbackApplied: false };
          },
          getAccumulatedPlainText() { return acc; },
          getCollectedA2uiSurfaces() { return []; },
        };
      }) as OutputPipelineFactory,
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      presetResolver: {
        async resolve() {
          return { agentCode: 'orchestrator', presetVersion: 1, displayName: '总管家', prompt: 'sys', allowedTools: ['kb_search'] };
        },
      },
      logger,
    };

    const rawSnapshotBefore = JSON.stringify(rawEvents);

    // 1. 复现第一轮（PINNED_EVIDENCE）：命中 hash_v1，originalSummary 为第一轮回答，零穿透 live
    const r1 = await executeForkSandboxRun(
      { ...commonDeps, llmPort: makeLlm() },
      {
        traceId: IdFactory.trace() as TraceId,
        adminUserId: IdFactory.user() as UserId,
        sourceTenantId,
        sessionId,
        turnId: turn1Id,
        threadId: rootThreadId,
        fromStepSeq: 1,
        evidenceMode: 'PINNED_EVIDENCE',
      },
    );
    expect(r1.originalSummary).toBe('旧版回答：7天无理由退货');
    expect(seenToolOutputs[0]).toContain('hash_v1');
    expect(seenToolOutputs[0]).not.toContain('hash_v2');
    expect(baseLiveKb).not.toHaveBeenCalled();

    // 2. 复现第二轮（PINNED_EVIDENCE）：命中 hash_v2，originalSummary 为第二轮回答，零穿透 live
    const r2 = await executeForkSandboxRun(
      { ...commonDeps, llmPort: makeLlm() },
      {
        traceId: IdFactory.trace() as TraceId,
        adminUserId: IdFactory.user() as UserId,
        sourceTenantId,
        sessionId,
        turnId: turn2Id,
        threadId: rootThreadId,
        fromStepSeq: 1,
        evidenceMode: 'PINNED_EVIDENCE',
      },
    );
    expect(r2.originalSummary).toBe('新版回答：15天无理由退货');
    expect(seenToolOutputs[1]).toContain('hash_v2');
    expect(seenToolOutputs[1]).not.toContain('hash_v1');
    expect(baseLiveKb).not.toHaveBeenCalled();

    // 3. 复现第二轮（LIVE_REQUERY）：实时重查并记录 evidenceDiffs（v2 vs 30天新版）
    const r2Live = await executeForkSandboxRun(
      { ...commonDeps, llmPort: makeLlm() },
      {
        traceId: IdFactory.trace() as TraceId,
        adminUserId: IdFactory.user() as UserId,
        sourceTenantId,
        sessionId,
        turnId: turn2Id,
        threadId: rootThreadId,
        fromStepSeq: 1,
        evidenceMode: 'LIVE_REQUERY',
      },
    );
    expect(baseLiveKb).toHaveBeenCalledTimes(1);
    expect(r2Live.evidenceDiffs).toHaveLength(1);
    expect(r2Live.evidenceDiffs[0]?.changedIds).toEqual(['kbd_return']);

    // 4. 复现无助手回答的并行子线程：缺失时明示，绝不回退主线程答案
    const rChild = await executeForkSandboxRun(
      { ...commonDeps, llmPort: makeLlm() },
      {
        traceId: IdFactory.trace() as TraceId,
        adminUserId: IdFactory.user() as UserId,
        sourceTenantId,
        sessionId,
        turnId: childTurnId,
        threadId: childThreadId,
        fromStepSeq: 1,
        evidenceMode: 'PINNED_EVIDENCE',
      },
    );
    expect(rChild.originalSummary).toBe('当前所选轮次暂无历史助手回答');
    expect(rChild.pinnedEvidenceNotices.some((n) => n.matchMode === 'PINNED_MISS_EMPTY')).toBe(true);

    // 5. 全程使用 PLATFORM_TENANT_ID 零扣商家积分，且原会话事件未被篡改
    expect(billingTenants.every((t) => t === PLATFORM_TENANT_ID)).toBe(true);
    expect(JSON.stringify(rawEvents)).toBe(rawSnapshotBefore);
  });
});
