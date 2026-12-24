import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { KbSearchPort } from '@lingshu/kb';
import {
  AppError,
  createLogger,
  IdFactory,
  type A2UIV1Message,
  type FileId,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type KbChildChunkId,
  type TenantContext,
} from '@lingshu/shared';
import {
  compactHistoryIfNeeded,
  createAgentRuntimeEngine,
  createBuiltinAgentTools,
  createCoreToolPlane,
  createDualChannelOutputPipeline,
  createNoopHitlGatePort,
  createReadAttachmentTool,
  projectDisplayMessages,
  projectHistoryToChatMessages,
  projectHistoryWithSeqs,
  type ArchiveStorePort,
  type LingshuSessionEvent,
  type LlmStreamPort,
  type StreamSinkPort,
} from '../index.js';

const testCtx: TenantContext = {
  traceId: IdFactory.trace(),
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  role: 'tenant_owner',
};
const silentLogger = createLogger('test-runtime-hardening');

function createRecordingSink() {
  const events: Array<{ readonly type: string; readonly payload: unknown }> = [];
  const sink: StreamSinkPort = {
    async emitStepUpdate(p) { events.push({ type: 'step.update', payload: p }); },
    async emitThinking(d) { events.push({ type: 'thinking.delta', payload: d }); },
    async emitText(d) { events.push({ type: 'text.delta', payload: d }); },
    async emitA2ui(m) { events.push({ type: 'a2ui.surface', payload: m }); },
    async emitComplianceAnnotate(a) { events.push({ type: 'compliance.annotate', payload: a }); },
  };
  return { sink, events };
}

function createNoopComplianceGuard(): ComplianceGuardService {
  return {
    checkFields: vi.fn().mockResolvedValue({ decision: 'ALLOW', fields: [] }),
    rewriteFields: vi.fn().mockResolvedValue({
      passed: true,
      decision: 'ALLOW',
      rewrittenText: '',
      remainingFields: [],
      changes: [],
      providerMode: 'rule_static',
    }),
  };
}

describe('972 Hardening Core & Adapter Regression Suite (H-01 ~ H-13)', () => {
  it('H-01 & H-13: compaction runs before user/message, preserves keepRecent + turn N+1, and attributes usage', async () => {
    const sessionId = IdFactory.session();
    let storedEvents: LingshuSessionEvent[] = [];
    let archiveVersion = 0;

    // 预置 8 条早期对话消息（4 轮）
    for (let i = 0; i < 8; i += 1) {
      storedEvents.push({
        type: i % 2 === 0 ? 'user/message' : 'assistant/message',
        seq: i,
        time: 1700000000000 + i * 1000,
        data: { text: `历史消息-${i}-${'内容'.repeat(20)}` },
        surfaceOp: 'append',
      });
    }

    const archiveStore: ArchiveStorePort = {
      async loadSessionArchive() {
        return {
          header: { version: 4, id: sessionId, createdAt: 1700000000000, isSeeded: false },
          inheritedEventCount: 0,
          events: [...storedEvents],
          archiveVersion,
          archiveFileId: null,
        };
      },
      async saveSessionCheckpoint(_ctx, input) {
        storedEvents = [...input.events];
        archiveVersion = input.expectedVersion + 1;
        return { saved: true, nextVersion: archiveVersion };
      },
    };

    const seenMessagesPerTurn: Array<readonly unknown[]> = [];
    const llmPort: LlmStreamPort = {
      async *stream(_ctx, input) {
        seenMessagesPerTurn.push(input.messages);
        yield { type: 'text-delta', delta: '收到本轮消息' };
        yield {
          type: 'finish',
          usage: { inputTokens: 100, outputTokens: 20, cacheHitTokens: 50, chargedPoints: 5 },
        };
      },
      async summarize() {
        return {
          text: '早期 6 条对话核心摘要',
          usage: { inputTokens: 80, outputTokens: 30, cacheHitTokens: 10, chargedPoints: 3 },
        };
      },
    };

    const recordedMetrics: Array<Record<string, unknown>> = [];
    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore,
      toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
      outputPipelineFactory: ({ ctx, mode, sink }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: sink }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
      },
      metricsRecorder: {
        async completeRun(_t, _r, metrics) { recordedMetrics.push(metrics); },
      },
      createStreamSink: () => createRecordingSink().sink,
      maxHistoryTokens: 50,
      keepRecentMessages: 2,
      logger: silentLogger,
    });

    // 第 N 轮：触发 Compaction（压缩 seq 0..5，保留 seq 6,7）
    const resN = await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      userText: '第 N 轮关键问题',
    });
    expect(resN.status).toBe('COMPLETED');
    // H-13：5(主推理) + 3(Compaction 摘要) = 8 积分
    expect(resN.consumedCredits).toBe(8);
    expect(recordedMetrics[0]?.['inputTokens']).toBe(180);

    // 验证 compaction/summary 事件位于第 N 轮 user/message 之前，且带 coveredUntilSeq = 5
    const compIdx = storedEvents.findIndex((e) => e.type === 'compaction/summary');
    const turnNUserIdx = storedEvents.findIndex((e) => e.type === 'user/message' && e.data['text'] === '第 N 轮关键问题');
    expect(compIdx).toBeGreaterThanOrEqual(0);
    expect(compIdx).toBeLessThan(turnNUserIdx);
    expect(storedEvents[compIdx]?.data['coveredUntilSeq']).toBe(5);

    // 第 N+1 轮：投影历史必须包含 [summary] + seq 6,7 + 第 N 轮 user/assistant
    const projectedForTurnNPlus1 = projectHistoryToChatMessages(storedEvents);
    const texts = projectedForTurnNPlus1.map((m) => String(m.content));
    expect(texts[0]).toContain('早期 6 条对话核心摘要');
    expect(texts.some((t) => t.includes('历史消息-6-'))).toBe(true);
    expect(texts.some((t) => t.includes('历史消息-7-'))).toBe(true);
    expect(texts.some((t) => t.includes('第 N 轮关键问题'))).toBe(true);
    expect(texts.some((t) => t.includes('收到本轮消息'))).toBe(true);
    expect(texts.some((t) => t.includes('历史消息-0-'))).toBe(false);
  });

  it('FR-03: AUTO 深度思考档丢弃 reasoning-delta（不展示不归档），DEEP 档保留', async () => {
    const sessionId = IdFactory.session();
    let storedEvents: LingshuSessionEvent[] = [];
    let archiveVersion = 0;
    const archiveStore: ArchiveStorePort = {
      async loadSessionArchive() {
        return {
          header: { version: 4, id: sessionId, createdAt: 1700000000000, isSeeded: false },
          inheritedEventCount: 0,
          events: [],
          archiveVersion,
          archiveFileId: null,
        };
      },
      async saveSessionCheckpoint(_ctx, input) {
        storedEvents = [...input.events];
        archiveVersion = input.expectedVersion + 1;
        return { saved: true, nextVersion: archiveVersion };
      },
    };

    async function runWithMode(thinkingMode: 'AUTO' | 'DEEP') {
      const { sink, events } = createRecordingSink();
      const llmPort: LlmStreamPort = {
        async *stream() {
          yield { type: 'reasoning-delta', delta: '这是一段思考' };
          yield { type: 'text-delta', delta: '正文内容' };
          yield {
            type: 'finish',
            usage: { inputTokens: 10, outputTokens: 5, cacheHitTokens: 0, chargedPoints: 1 },
          };
        },
        async summarize() {
          return { text: '', usage: { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, chargedPoints: 0 } };
        },
      };
      const engine = createAgentRuntimeEngine({
        llmPort,
        archiveStore,
        toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
        outputPipelineFactory: ({ ctx, mode, sink: outSink }) =>
          createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: outSink }),
        attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
        coordination: {
          async isCancelled() { return false; },
          },
        metricsRecorder: { async completeRun() {} },
        createStreamSink: () => sink,
        logger: silentLogger,
      });
      const res = await engine.executeRun({
        ctx: testCtx,
        sessionId,
        runId: IdFactory.agentRun(),
        userText: '测试思考开关',
        policy: { thinkingMode },
      });
      return { res, events, archived: [...storedEvents] };
    }

    const auto = await runWithMode('AUTO');
    expect(auto.res.status).toBe('COMPLETED');
    expect(auto.events.some((e) => e.type === 'thinking.delta')).toBe(false);
    expect(
      auto.archived.some((e) => e.type === 'assistant/message' && typeof e.data['thinking'] === 'string'),
    ).toBe(false);

    const deep = await runWithMode('DEEP');
    expect(deep.res.status).toBe('COMPLETED');
    expect(deep.events.some((e) => e.type === 'thinking.delta')).toBe(true);
  });

  it('H-02: ToolPlane SUSPEND_HITL never executes tool and gracefully converges Run as HITL_SUSPENDED', async () => {
    const sessionId = IdFactory.session();
    const executeSpy = vi.fn().mockResolvedValue({ sent: true });
    const approvalCard: A2UIV1Message = {
      version: '1.0',
      createSurface: {
        surfaceId: IdFactory.surface(),
        catalogId: 'lingshu.basic',
        catalogVersion: '1.0',
        title: '请审批外发动作',
      },
    };

    const toolPlane = createCoreToolPlane({
      tools: [
        {
          name: 'send_campaign',
          description: '发送群发营销',
          parameters: z.object({ title: z.string() }),
          execute: executeSpy,
        },
      ],
      hitlGate: {
        async evaluateBeforeTool() {
          return {
            decision: 'SUSPEND_HITL',
            approvalId: 'apr_test_001',
            a2uiCard: approvalCard,
            summary: '需老板审批后方可发送',
          };
        },
      },
      logger: silentLogger,
    });

    const { sink, events: streamedEvents } = createRecordingSink();
    const llmPort: LlmStreamPort = {
      async *stream() {
        yield {
          type: 'tool-call',
          toolCall: { toolCallId: 'tc_hitl_1', toolName: 'send_campaign', args: { title: '双十二大促' } },
        };
        yield { type: 'finish', usage: { inputTokens: 20, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 } };
      },
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint(_c, i) { return { saved: true, nextVersion: i.expectedVersion + 1 }; },
      },
      toolPlane,
      outputPipelineFactory: ({ ctx, mode, sink: s }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: s }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => sink,
      presetResolver: {
        async resolve() {
          return { agentCode: 'orchestrator', presetVersion: 1, prompt: 'test', allowedTools: ['send_campaign'] };
        },
      },
      logger: silentLogger,
    });

    const res = await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      userText: '帮我群发双十二活动',
    });

    expect(executeSpy).not.toHaveBeenCalled();
    expect(res.turnEndReason).toBe('HITL_SUSPENDED');
    expect(res.hitlApprovalId).toBe('apr_test_001');
    expect(streamedEvents.some((e) => e.type === 'a2ui.surface')).toBe(true);
  });

  it('H-03: Watchdog lock loss immediately aborts Run with AGENT_LOCK_LOST and skips COS overwrite', async () => {
    vi.useFakeTimers();
    try {
      const sessionId = IdFactory.session();
      const saveSpy = vi.fn().mockResolvedValue({ saved: true, nextVersion: 1 });
      const llmPort: LlmStreamPort = {
        async *stream(_ctx, input) {
          yield { type: 'text-delta', delta: '开始推理' };
          await new Promise<void>((_, reject) => {
            input.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        },
      };

      const engine = createAgentRuntimeEngine({
        llmPort,
        archiveStore: {
          async loadSessionArchive() {
            return {
              header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
              inheritedEventCount: 0,
              events: [],
              archiveVersion: 0,
              archiveFileId: null,
            };
          },
          saveSessionCheckpoint: saveSpy,
        },
        toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
        outputPipelineFactory: ({ ctx, mode, sink }) =>
          createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: sink }),
        attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
        coordination: {
          async isCancelled() { return false; },

          },
        metricsRecorder: { async completeRun() {} },
        createStreamSink: () => createRecordingSink().sink,
        logger: silentLogger,
      });

      const loss = new AbortController();
      setTimeout(() => loss.abort('LOCK_LOST'), 10_000);
      const runPromise = engine.executeRun({
        externalAbortSignal: loss.signal,
        ctx: testCtx,
        sessionId,
        runId: IdFactory.agentRun(),
        userText: '长耗时任务',
      });

      await vi.advanceTimersByTimeAsync(10_500);
      const res = await runPromise;

      expect(res.status).toBe('FAILED');
      expect(res.errorCode).toBe('AGENT_LOCK_LOST');
      expect(saveSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('H-06: persists structured a2uiSurfaces with exact UTF-16 compliance offsets and clears unreviewed BUFFER_BEFORE_SEND text on abort', async () => {
    const sessionId = IdFactory.session();
    let savedEvents: LingshuSessionEvent[] = [];
    const surfaceId = IdFactory.surface();
    const a2uiBlock = `<a2ui>\n${JSON.stringify({
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'lingshu.basic',
        catalogVersion: '1.0',
        title: '营销卡片',
      },
    })}\n</a2ui>`;

    const mockGuard: ComplianceGuardService = {
      checkFields: vi.fn().mockImplementation(async (_ctx, req: { text: string }) => {
        const idx = req.text.indexOf('极限词');
        return {
          decision: idx >= 0 ? 'WARN' : 'ALLOW',
          fields: idx >= 0
            ? [{
                fieldPath: 'text',
                decision: 'WARN',
                hits: [{ start: idx, end: idx + 3, matchedText: '极限词', severity: 'WARN', category: 'AD_LAW' }],
              }]
            : [],
        };
      }),
      rewriteFields: vi.fn(),
    };

    const engine = createAgentRuntimeEngine({
      llmPort: {
        async *stream() {
          yield { type: 'text-delta', delta: `前置说明\n${a2uiBlock}\n包含极限词文案` };
          yield { type: 'finish', usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 } };
        },
      },
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint(_c, i) {
          savedEvents = [...i.events];
          return { saved: true, nextVersion: i.expectedVersion + 1 };
        },
      },
      toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
      outputPipelineFactory: ({ ctx, mode, sink }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: mockGuard, emitter: sink }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => createRecordingSink().sink,
      logger: silentLogger,
    });

    await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      userText: '生成卡片',
    });

    const displayed = projectDisplayMessages(savedEvents);
    const assistantMsg = displayed.find((m) => m.role === 'assistant');
    expect(assistantMsg?.a2uiSurfaces).toHaveLength(1);
    expect(assistantMsg?.annotations).toHaveLength(1);
    const ann = assistantMsg!.annotations![0]!;
    expect(assistantMsg!.content.slice(ann.start, ann.end)).toBe('极限词');

    // 验证 BUFFER_BEFORE_SEND 提前异常退出时清空未审改的中间文本
    let abortedEvents: LingshuSessionEvent[] = [];
    const abortEngine = createAgentRuntimeEngine({
      llmPort: {
        async *stream(_c, input) {
          if (input.idempotencyKey.endsWith(':step:1')) {
            yield { type: 'text-delta', delta: '未审改全网第一违禁词' };
            yield { type: 'tool-call', toolCall: { toolCallId: 't1', toolName: 'noop', args: {} } };
            yield { type: 'finish', usage: { inputTokens: 5, outputTokens: 5, cacheHitTokens: 0, chargedPoints: 1 } };
          } else {
            throw AppError.insufficientCredits('积分不足');
          }
        },
      },
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint(_c, i) {
          abortedEvents = [...i.events];
          return { saved: true, nextVersion: i.expectedVersion + 1 };
        },
      },
      toolPlane: createCoreToolPlane({
        tools: [{ name: 'noop', description: 'noop', parameters: z.object({}), async execute() { return 'ok'; } }],
        hitlGate: createNoopHitlGatePort(),
        logger: silentLogger,
      }),
      outputPipelineFactory: ({ ctx, mode, sink }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: mockGuard, emitter: sink }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => createRecordingSink().sink,
      presetResolver: { async resolve() { return { agentCode: 'orchestrator', presetVersion: 1, prompt: 'p', allowedTools: ['noop'] }; } },
      logger: silentLogger,
    });

    const errRes = await abortEngine.executeRun({
      ctx: testCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      userText: '触发异常',
      policy: { outputComplianceMode: 'BUFFER_BEFORE_SEND' },
    });

    // H-07：透传 BILLING_INSUFFICIENT_CREDITS 与 TOPUP_CREDITS
    expect(errRes.status).toBe('FAILED');
    expect(errRes.errorCode).toBe('BILLING_INSUFFICIENT_CREDITS');
    expect(errRes.appError?.action).toBe('TOPUP_CREDITS');
    const leaked = abortedEvents.some((e) => e.type === 'assistant/message' && String(e.data['text'] ?? '').includes('违禁词'));
    expect(leaked).toBe(false);
  });

  it('H-09 & H-10: read_attachment covers meta/range/search + cross-tenant deny, and kb_search exposes provenance', async () => {
    const fileId = IdFactory.file();
    const otherTenantId = IdFactory.tenant();
    const docText = '# 经营手册\n第一段普通说明。\n第二段包含核心指标 GMV 增长 35%。\n# 售后规则\n七天无理由退货。';

    const mockFileQuery: FileQueryPort = {
      async getConfirmedFile(tenantId, fid) {
        if (tenantId !== testCtx.tenantId || fid !== fileId) {
          throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '引用的文件不存在' });
        }
        return {
          fileId,
          tenantId,
          bizDomain: 'agent',
          bizScene: 'chat_attachment',
          originalFileName: 'manual.md',
          mimeType: 'text/markdown',
          sizeBytes: Buffer.byteLength(docText),
          confirmedAt: new Date().toISOString(),
        };
      },
      async getSignedReadUrl() { return { url: 'https://example.com', expiresAt: new Date().toISOString() }; },
      async getObjectBuffer(tenantId, fid) {
        if (tenantId !== testCtx.tenantId || fid !== fileId) {
          throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
        }
        return { buffer: Buffer.from(docText, 'utf8'), mimeType: 'text/markdown', originalFileName: 'manual.md' };
      },
      async getSignedReadUrlPlatform() { throw new Error('unused'); },
      async markFileDeleted() {},
    };

    const readTool = createReadAttachmentTool(mockFileQuery);
    const meta = (await readTool.execute(testCtx, { fileId, mode: 'meta', offset: 0, limit: 3000 }, new AbortController().signal)) as Record<string, unknown>;
    expect(meta['ok']).toBe(true);
    expect(meta['headings']).toEqual(['经营手册', '售后规则']);

    const range = (await readTool.execute(testCtx, { fileId, mode: 'range', offset: 0, limit: 10 }, new AbortController().signal)) as Record<string, unknown>;
    expect(range['hasMore']).toBe(true);
    expect(range['content']).toBe(docText.slice(0, 10));

    const search = (await readTool.execute(testCtx, { fileId, mode: 'search', offset: 0, limit: 3000, keyword: 'GMV' }, new AbortController().signal)) as { matchCount: number; matches: Array<{ snippet: string }> };
    expect(search.matchCount).toBe(1);
    expect(search.matches[0]?.snippet).toContain('GMV 增长 35%');

    // 跨租户读取必须拒绝
    await expect(
      readTool.execute({ ...testCtx, tenantId: otherTenantId }, { fileId, mode: 'meta', offset: 0, limit: 3000 }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });

    // H-10：kb_search 透出 documentId / chunkId / attachments
    const mockKbPort: KbSearchPort = {
      async search() {
        return {
          highConfidenceQaMatch: false,
          latencyMs: 12,
          hits: [
            {
              kbId: 'kb_01' as KbId,
              scope: 'TENANT_GLOBAL',
              documentId: 'kbdoc_01' as KbDocumentId,
              parentChunkId: 'kbpc_01' as KbParentChunkId,
              matchedChildChunkId: 'kbcc_01' as KbChildChunkId,
              documentTitle: '门店SOP',
              chunkType: 'TEXT',
              sectionPath: ['第一章'],
              pageNo: 2,
              content: '开业流程标准',
              score: 0.92,
              attachments: [{ assetId: 'kba_1', fileId, caption: '示意图' } as never],
            },
          ],
        };
      },
    };
    const tools = createBuiltinAgentTools({ kbSearchPort: mockKbPort, complianceGuard: createNoopComplianceGuard(), fileQueryPort: mockFileQuery });
    const kbTool = tools.find((t) => t.name === 'kb_search')!;
    const kbRaw = (await kbTool.execute(
      testCtx,
      { query: '开业', topK: 5, includePlatformShared: true },
      new AbortController().signal,
    )) as {
      __a2uiSurfaces: Array<Record<string, unknown>>;
      data: { hits: Array<Record<string, unknown>> };
    };
    expect(kbRaw.data.hits[0]).toMatchObject({
      documentId: 'kbdoc_01',
      chunkId: 'kbpc_01',
      documentTitle: '门店SOP',
      score: 0.92,
    });
    expect(kbRaw.data.hits[0]?.['attachments']).toHaveLength(1);
    // 929 FR-10：kb_search 发射 kb_citations 业务卡且绝不暴露 documentId / chunkId
    expect(kbRaw.__a2uiSurfaces).toHaveLength(1);
    const serializedCard = JSON.stringify(kbRaw.__a2uiSurfaces[0]);
    expect(serializedCard).toContain('kb_citations');
    expect(serializedCard).toContain('门店SOP');
    expect(serializedCard).not.toContain('kbdoc_01');
    expect(serializedCard).not.toContain('kbpc_01');
  });

  it('HR-01: secondary compaction with splitIdx=1 skips redundant summary and preserves keepRecent messages', async () => {
    // 构造一次历史压缩后的事件流：seq 0..5 已被摘要覆盖（compaction/summary 自身 seq=11），seq 6,7 为保留的 keepRecent
    const events: LingshuSessionEvent[] = [
      { type: 'user/message', seq: 0, time: 1700000000000, data: { text: '旧消息0' } },
      { type: 'assistant/message', seq: 5, time: 1700000005000, data: { text: '旧消息5' } },
      { type: 'user/message', seq: 6, time: 1700000006000, data: { text: `保留消息6-${'内容'.repeat(40)}` } },
      { type: 'assistant/message', seq: 7, time: 1700000007000, data: { text: `保留消息7-${'内容'.repeat(40)}` } },
      {
        type: 'compaction/summary',
        seq: 11,
        time: 1700000011000,
        data: { summary: '第一轮压缩摘要', startSeq: 0, coveredUntilSeq: 5 },
        surfaceOp: { op: 'replace', startSeq: 0, endSeq: 5 },
      },
    ];

    const projected = projectHistoryWithSeqs(events);
    // 摘要投影序号应使用 coveredUntilSeq(5) 而非 evt.seq(11)，确保整体序号严格单调 [5, 6, 7]
    expect(projected.map((item) => item.seq)).toEqual([5, 6, 7]);
    expect(projected[0]?.isSummary).toBe(true);

    const summarizeSpy = vi.fn().mockResolvedValue({
      text: '二次摘要',
      usage: { inputTokens: 10, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 },
    });

    // 场景 A：splitIdx === 1（仅剩 [summary, msg6, msg7]，keepRecent=2）时应跳过无意义重压缩，不丢失 msg6/msg7
    const skipped = await compactHistoryIfNeeded({
      ctx: testCtx,
      llmPort: { async *stream() {}, summarize: summarizeSpy },
      sequencedHistory: projected,
      maxHistoryTokens: 10,
      keepRecentMessages: 2,
      idempotencyKey: 'compact_skip_test',
      logger: silentLogger,
    });
    expect(skipped.compacted).toBe(false);
    expect(summarizeSpy).not.toHaveBeenCalled();
    expect(skipped.messages.map((m) => String(m.content)).some((t) => t.includes('保留消息6'))).toBe(true);
    expect(skipped.messages.map((m) => String(m.content)).some((t) => t.includes('保留消息7'))).toBe(true);

    // 场景 B：再追加 seq 12,13 后触发真正的二次压缩，新 coveredUntilSeq 应为 7，且无损保留 seq 12,13
    const extendedEvents: LingshuSessionEvent[] = [
      ...events,
      { type: 'user/message', seq: 12, time: 1700000012000, data: { text: `新增消息12-${'内容'.repeat(30)}` } },
      { type: 'assistant/message', seq: 13, time: 1700000013000, data: { text: `新增消息13-${'内容'.repeat(30)}` } },
    ];
    const extendedProjected = projectHistoryWithSeqs(extendedEvents);
    expect(extendedProjected.map((item) => item.seq)).toEqual([5, 6, 7, 12, 13]);

    const secondCompaction = await compactHistoryIfNeeded({
      ctx: testCtx,
      llmPort: { async *stream() {}, summarize: summarizeSpy },
      sequencedHistory: extendedProjected,
      maxHistoryTokens: 10,
      keepRecentMessages: 2,
      idempotencyKey: 'compact_second_test',
      logger: silentLogger,
    });
    expect(secondCompaction.compacted).toBe(true);
    expect(secondCompaction.startSeq).toBe(5);
    expect(secondCompaction.coveredUntilSeq).toBe(7);
    expect(summarizeSpy).toHaveBeenCalledTimes(1);

    const afterSecond = projectHistoryToChatMessages([
      ...extendedEvents,
      {
        type: 'compaction/summary',
        seq: 14,
        time: 1700000014000,
        data: {
          summary: secondCompaction.summaryText,
          startSeq: secondCompaction.startSeq,
          coveredUntilSeq: secondCompaction.coveredUntilSeq,
        },
        surfaceOp: { op: 'replace', startSeq: secondCompaction.startSeq!, endSeq: secondCompaction.coveredUntilSeq! },
      },
    ]);
    const finalTexts = afterSecond.map((m) => String(m.content));
    expect(finalTexts[0]).toContain('二次摘要');
    expect(finalTexts.some((t) => t.includes('新增消息12'))).toBe(true);
    expect(finalTexts.some((t) => t.includes('新增消息13'))).toBe(true);
    expect(finalTexts.some((t) => t.includes('保留消息6'))).toBe(false);
  });

  it('HR-02: plugin beforeTool SUSPEND_HITL writes paired tool/result event and step.update for protocol symmetry', async () => {
    const sessionId = IdFactory.session();
    let savedEvents: LingshuSessionEvent[] = [];
    const { sink, events: streamedEvents } = createRecordingSink();

    const engine = createAgentRuntimeEngine({
      llmPort: {
        async *stream() {
          yield {
            type: 'tool-call',
            toolCall: { toolCallId: 'tc_plugin_hitl_1', toolName: 'send_notice', args: { msg: 'hello' } },
          };
          yield { type: 'finish', usage: { inputTokens: 15, outputTokens: 8, cacheHitTokens: 0, chargedPoints: 1 } };
        },
      },
      archiveStore: {
        async loadSessionArchive() {
          return {
            header: { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false },
            inheritedEventCount: 0,
            events: [],
            archiveVersion: 0,
            archiveFileId: null,
          };
        },
        async saveSessionCheckpoint(_c, i) {
          savedEvents = [...i.events];
          return { saved: true, nextVersion: i.expectedVersion + 1 };
        },
      },
      toolPlane: createCoreToolPlane({
        tools: [{ name: 'send_notice', description: '发送通知', parameters: z.object({ msg: z.string() }), async execute() { return 'ok'; } }],
        hitlGate: createNoopHitlGatePort(),
        logger: silentLogger,
      }),
      outputPipelineFactory: ({ ctx, mode, sink: s }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: s }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => sink,
      presetResolver: { async resolve() { return { agentCode: 'orchestrator', presetVersion: 1, prompt: 'p', allowedTools: ['send_notice'] }; } },
      plugins: [
        {
          name: 'test-hitl-plugin',
          async beforeTool() {
            return { decision: 'SUSPEND_HITL', approvalId: 'apr_plugin_001', summary: '插件触发审批拦截' };
          },
        },
      ],
      logger: silentLogger,
    });

    const res = await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId: IdFactory.agentRun(),
      userText: '发送通知',
    });

    expect(res.turnEndReason).toBe('HITL_SUSPENDED');
    expect(res.hitlApprovalId).toBe('apr_plugin_001');
    // 962 D4：挂起阶段严禁写入假 tool/result，由原位恢复期闭合
    const fakeToolResult = savedEvents.find(
      (e) => e.type === 'tool/result' && e.data['toolCallId'] === 'tc_plugin_hitl_1',
    );
    expect(fakeToolResult).toBeUndefined();
    const suspendedEvt = savedEvents.find(
      (e) => e.type === 'plugin:lingshu/hitl-suspended' && e.data['approvalId'] === 'apr_plugin_001',
    );
    expect(suspendedEvt).toBeDefined();
    expect(
      streamedEvents.some(
        (e) => e.type === 'step.update' && (e.payload as { step?: string; status?: string }).step === 'tool_send_notice' && (e.payload as { status?: string }).status === 'done',
      ),
    ).toBe(true);
  });

  it('HR-03: drainStepSnapshot awaits async emitter flush before resolving to prevent out-of-order done frames', async () => {
    let emitFinished = false;
    const emittedTexts: string[] = [];

    const pipeline = createDualChannelOutputPipeline({
      ctx: testCtx,
      mode: 'POST_AUDIT_ANNOTATE',
      complianceGuard: createNoopComplianceGuard(),
      emitter: {
        async emitThinking() {},
        async emitText(delta) {
          await new Promise((r) => setTimeout(r, 25));
          emittedTexts.push(delta);
          emitFinished = true;
        },
        async emitA2ui() {},
        async emitComplianceAnnotate() {},
      },
    });

    // 写入未闭合标签前缀，使内容停留在 parser 缓冲中，直到 drainStepSnapshot() 触发 flush() 才吐出
    await pipeline.pushModelText('<a2ui');
    expect(emitFinished).toBe(false);

    const snapshot = await pipeline.drainStepSnapshot();
    expect(emitFinished).toBe(true);
    expect(emittedTexts.join('')).toContain('<a2ui');
    expect(snapshot.plainText).toContain('<a2ui');
  });

  it('AC-10: kb_search 产出卡片通过协议校验、同轮多次调用不互相覆盖、超 200 字标题截断', async () => {
    const { createScopedKbSearchTool } = await import('../adapters/builtin-tools.js');
    const { validateA2UIMessage } = await import('@lingshu/shared');
    const longTitle = '超长企业知识库文档标题'.repeat(25); // > 200 chars
    const kbPort = {
      async search(_ctx: unknown, input: { query: string }) {
        return {
          query: input.query,
          hits: [
            {
              documentId: 'kdoc_secret_1' as never,
              parentChunkId: 'kpc_secret_1' as never,
              matchedChildChunkId: 'kcc_secret_1' as never,
              documentTitle: longTitle,
              score: 0.92,
              content: '门店会员卡充值满 1000 送 200。',
              pageNo: 3,
              sectionPath: ['会员权益', '充值活动'],
              attachments: [],
            },
          ],
          totalScanned: 1,
          latencyMs: 12,
          degraded: false,
        };
      },
    };
    const tool = createScopedKbSearchTool(kbPort as never, { mode: 'ALL' });
    const turnId = 'atrn_same_turn_kbc';
    const r1 = (await tool.execute(testCtx, { query: '会员充值', topK: 5, includePlatformShared: true }, new AbortController().signal, {
      turnId: turnId as never,
      executionId: 'exec_kbc_001' as never,
    })) as { __a2uiSurfaces: A2UIV1Message[]; data: { hits: Array<{ citationKey?: string }> } };
    const r2 = (await tool.execute(testCtx, { query: '退卡规则', topK: 5, includePlatformShared: true }, new AbortController().signal, {
      turnId: turnId as never,
      executionId: 'exec_kbc_002' as never,
    })) as { __a2uiSurfaces: A2UIV1Message[]; data: { hits: Array<{ citationKey?: string }> } };

    expect(r1.__a2uiSurfaces).toHaveLength(1);
    expect(r2.__a2uiSurfaces).toHaveLength(1);
    const s1 = r1.__a2uiSurfaces[0]!;
    const s2 = r2.__a2uiSurfaces[0]!;
    expect(validateA2UIMessage(s1, { allowServerBusinessCatalog: true }).ok).toBe(true);
    expect(validateA2UIMessage(s2, { allowServerBusinessCatalog: true }).ok).toBe(true);
    const sid1 = 'updateComponents' in s1 ? s1.updateComponents.surfaceId : '';
    const sid2 = 'updateComponents' in s2 ? s2.updateComponents.surfaceId : '';
    expect(sid1).not.toBe(sid2);
    const rawJson = JSON.stringify(s1);
    expect(rawJson).not.toContain('kdoc_secret_1');
    expect(rawJson).not.toContain('kpc_secret_1');
    const titleOut = (
      ('updateComponents' in s1 ? s1.updateComponents.components[0]?.props['items'] : []) as Array<{
        documentTitle: string;
      }>
    )[0]!.documentTitle;
    expect(titleOut.length).toBeLessThanOrEqual(200);
    expect(r1.data.hits[0]?.citationKey).toBeTruthy();
  });
});
