import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  AppError,
  IdFactory,
  createLogger,
  type TenantContext,
} from '@lingshu/shared';
import {
  createAgentRuntimeEngine,
  createCoreToolPlane,
  createDualChannelOutputPipeline,
  createNoopHitlGatePort,
  type ArchiveStorePort,
  type DurableCommitPort,
  type LlmStreamPort,
  type StreamSinkPort,
} from '../index.js';

const testCtx: TenantContext = {
  traceId: IdFactory.trace(),
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  role: 'tenant_owner',
};
const logger = createLogger('compliance-fail-closed-test', 'silent');

function createNoopSink(): StreamSinkPort {
  return {
    async emitStepUpdate() {},
    async emitThinking() {},
    async emitText() {},
    async emitA2ui() {},
    async emitComplianceAnnotate() {},
  };
}

describe('936 AC-04：上游 Agent Runtime 合规 fail-closed 闭环', () => {
  it('BUFFER_BEFORE_SEND 下合规抛 COMPLIANCE_UNAVAILABLE 时，清空已落盘 PG assistant/message 草稿原文', async () => {
    const patchesRecorded: Array<readonly { readonly seq: number; readonly patch: Record<string, unknown> }[]> = [];
    let nextSeq = 1;
    let shouldFailPatch = false;

    const durableStore: DurableCommitPort = {
      async commitMilestone(
        _ctx: TenantContext,
        input: Parameters<DurableCommitPort['commitMilestone']>[1],
      ) {
        if (input.eventPayloadPatches && input.eventPayloadPatches.length > 0) {
          patchesRecorded.push(input.eventPayloadPatches);
          if (shouldFailPatch) throw new Error('PG_PATCH_FAILED');
        }
        const assignedSeqs = input.events.map(() => nextSeq++);
        return { assignedSeqs };
      },
      async loadContextFromPg() {
        return { events: [], latestSeq: 0, archivedUntilSeq: null };
      },
      async listTurnLedgerEntries() {
        return [];
      },
      async hasTurnEventType() {
        return false;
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
      async resolveSpilledPayload() {
        return null;
      },
    } as unknown as DurableCommitPort;

    const sessionId = IdFactory.session();
    const archiveStore: ArchiveStorePort = {
      async loadSessionArchive() {
        return {
          header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
          inheritedEventCount: 0,
          events: [],
          archiveVersion: 0,
          archiveFileId: null,
        };
      },
      async saveSessionCheckpoint(_ctx, input) {
        return { saved: true, nextVersion: input.expectedVersion + 1 };
      },
    };

    const llmPort: LlmStreamPort = {
      async *stream() {
        yield { type: 'text-delta', delta: '含违禁词全网第一的未审草稿' };
        yield {
          type: 'finish',
          usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 },
        };
      },
      async summarize() {
        return { text: '', usage: { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, chargedPoints: 0 } };
      },
    };

    const failingComplianceGuard: ComplianceGuardService = {
      checkFields: vi.fn().mockRejectedValue(AppError.complianceUnavailable('合规服务不可用')),
      rewriteFields: vi.fn().mockRejectedValue(AppError.complianceUnavailable('合规服务不可用')),
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore,
      toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger }),
      outputPipelineFactory: ({ ctx, mode, sink }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: failingComplianceGuard, emitter: sink }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: { async isCancelled() { return false; } },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => createNoopSink(),
      logger,
    });

    const runOnce = async () =>
      engine.executeRun({
        ctx: testCtx,
        sessionId,
        runId: IdFactory.agentRun(),
        userText: '写一段推广文案',
        policy: { outputComplianceMode: 'BUFFER_BEFORE_SEND' },
        durableStore,
        threadId: IdFactory.agentThread(),
        turnId: IdFactory.agentTurn(),
        fencingToken: 1,
      });

    // 场景 1：PG 可写补丁 -> 成功提交 text:'' 清空草稿原文，并返回 FAILED(COMPLIANCE_UNAVAILABLE)
    const res1 = await runOnce();
    expect(res1.status).toBe('FAILED');
    expect(res1.errorCode).toBe('COMPLIANCE_UNAVAILABLE');
    expect(res1.finalText).toBe('');
    expect(patchesRecorded.length).toBe(1);
    expect(patchesRecorded[0]!.every((p) => p.patch['text'] === '')).toBe(true);

    // 场景 2：PG 补丁也失败 -> 仍发起补丁调用且不掩盖原始 COMPLIANCE_UNAVAILABLE 返回值
    shouldFailPatch = true;
    const res2 = await runOnce();
    expect(res2.status).toBe('FAILED');
    expect(res2.errorCode).toBe('COMPLIANCE_UNAVAILABLE');
    expect(res2.finalText).toBe('');
    expect(patchesRecorded.length).toBe(2);
  });

  it('ToolPlane executeTool 与 executeApprovedTool 透传 COMPLIANCE_UNAVAILABLE 且保留 retryable=true', async () => {
    const plane = createCoreToolPlane({
      tools: [
        {
          name: 'mock_media_gen',
          description: 'mock',
          parameters: z.object({ prompt: z.string() }),
          hitlLevel: 'L1_AUTO',
          isWriteExternal: true,
          recoveryPolicy: 'IDEMPOTENT_REPLAY',
          retryable: false,
          beforeHitlGuard: async () => {
            throw AppError.complianceUnavailable('合规词库暂不可用');
          },
          execute: async () => ({ ok: true, output: {} }),
        },
      ],
      hitlGate: createNoopHitlGatePort(),
      logger,
    });

    const abortController = new AbortController();
    const out1 = await plane.executeTool({
      ctx: testCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolCallId: 'tc_1',
      toolName: 'mock_media_gen',
      rawArgs: { prompt: '测试' },
      runSignal: abortController.signal,
    });
    expect(out1.ok).toBe(false);
    expect(out1.errorCode).toBe('COMPLIANCE_UNAVAILABLE');
    expect((JSON.parse(out1.output) as { retryable?: boolean }).retryable).toBe(true);

    const out2 = await plane.executeApprovedTool({
      ctx: testCtx,
      requestedBy: testCtx.userId,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      toolName: 'mock_media_gen',
      args: { prompt: '测试' },
      signal: abortController.signal,
    });
    expect(out2.ok).toBe(false);
    expect(out2.errorCode).toBe('COMPLIANCE_UNAVAILABLE');
    expect((JSON.parse(out2.output) as { retryable?: boolean }).retryable).toBe(true);
  });
});
