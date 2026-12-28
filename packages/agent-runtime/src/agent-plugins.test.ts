import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createLogger, IdFactory, resolveHarnessRunPolicy, type TenantContext } from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  assembleFiveLayerMessages,
  COMPLIANCE_SAFE_FALLBACK_TEXT,
  createDualChannelOutputPipeline,
  createNoopHitlGatePort,
  createToolPlane,
  decodeSessionArchiveZstd,
  encodeSessionArchiveZstd,
  HarnessGuardTracker,
  projectDisplayMessages,
  spillToolResultIfNeeded,
  type LingshuSessionEvent,
} from './index.js';

const testCtx: TenantContext = {
  traceId: IdFactory.trace(),
  tenantId: IdFactory.tenant(),
  userId: IdFactory.user(),
  role: 'tenant_owner',
};
const silentLogger = createLogger('test-agent-runtime');

describe('T5 packages/agent-runtime core unit tests (AC-06 ~ AC-10 / F-03 / F-07 / F-08)', () => {
  it('AC-06 / F-07: five-layer assembler keeps stablePrefixHash identical regardless of tool order or layer-5 time', () => {
    const toolA = { name: 'compliance_check', description: '检查合规', parameters: z.object({ text: z.string() }) };
    const toolB = { name: 'kb_search', description: '检索知识库', parameters: z.object({ query: z.string() }) };

    const r1 = assembleFiveLayerMessages({
      platformBaselinePrompt: '平台底线',
      presetPrompt: '总管家',
      toolDefinitions: [toolB, toolA],
      tenantProfileSummary: '租户A',
      historyMessages: [],
      shanghaiNowIso: '2026-12-09T10:00:00+08:00',
      documentAttachments: [],
      userText: '问题1',
      userImages: [],
    });

    const r2 = assembleFiveLayerMessages({
      platformBaselinePrompt: '平台底线',
      presetPrompt: '总管家',
      toolDefinitions: [toolA, toolB],
      tenantProfileSummary: '租户A',
      historyMessages: [],
      shanghaiNowIso: '2026-12-09T11:30:00+08:00',
      documentAttachments: [],
      userText: '问题2',
      userImages: [],
    });

    expect(r1.sortedTools.map((t) => t.name)).toEqual(['compliance_check', 'kb_search']);
    expect(r1.stablePrefixHash).toBe(r2.stablePrefixHash);
    expect(r1.messages[0]?.cacheable).toBe(true);
  });

  it('F-08: async Zstd encode/decode round-trip preserves header and events and projects display messages', async () => {
    const sessionId = IdFactory.session();
    const events: LingshuSessionEvent[] = [
      { type: 'user/message', seq: 0, time: 1700000000000, data: { text: '你好' }, surfaceOp: 'append' },
      { type: 'assistant/message', seq: 1, time: 1700000001000, data: { text: '您好！', thinking: '思考中' }, surfaceOp: 'append' },
    ];
    const buf = await encodeSessionArchiveZstd(
      { version: 4, id: sessionId, createdAt: 1700000000000, isSeeded: false },
      0,
      events,
    );
    const decoded = await decodeSessionArchiveZstd(buf);
    expect(decoded.header.id).toBe(sessionId);
    expect(decoded.events).toHaveLength(2);
    const display = projectDisplayMessages(decoded.events);
    expect(display).toHaveLength(2);
    expect(display[1]?.thinking).toBe('思考中');
  });

  it('AC-07: micro tool spill redacts sensitive text and truncates over threshold', async () => {
    const huge = `手机号 13812345678 密钥 sk-abcdef1234567890 ${'甲'.repeat(9000)}`;
    const res = await spillToolResultIfNeeded({
      ctx: testCtx,
      toolName: 'kb_search',
      toolCallId: 'tc_1',
      rawOutput: huge,
      thresholdChars: 8000,
      logger: silentLogger,
    });
    expect(res.spilled).toBe(true);
    expect(res.content).toContain('138****5678');
    expect(res.content).not.toContain('13812345678');
    expect(res.content).not.toContain('sk-abcdef1234567890');
    expect(res.content.length).toBeLessThan(2500);
  });

  it('AC-08: ToolPlane degrades timeout and runtime error to structured JSON without crashing Run', async () => {
    const plane = createToolPlane({
      tools: [
        {
          name: 'slow_tool',
          description: 'slow',
          parameters: z.object({}),
          timeoutMs: 1_000,
          async execute(_ctx, _args, signal) {
            if (signal.aborted) {
              const err = new Error('aborted');
              err.name = 'TimeoutError';
              throw err;
            }
            await new Promise((resolve, reject) => {
              const t = setTimeout(resolve, 5000);
              signal.addEventListener('abort', () => {
                clearTimeout(t);
                const err = new Error('aborted');
                err.name = 'TimeoutError';
                reject(err);
              });
            });
            return 'never';
          },
        },
        {
          name: 'boom_tool',
          description: 'boom',
          parameters: z.object({}),
          async execute() {
            throw new Error('upstream exploded');
          },
        },
      ],
      hitlGate: createNoopHitlGatePort(),
      logger: silentLogger,
    });

    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();
    const boomRes = await plane.executeTool({
      ctx: testCtx,
      sessionId,
      runId,
      agentCode: 'orchestrator',
      toolCallId: 'c1',
      toolName: 'boom_tool',
      rawArgs: {},
      runSignal: new AbortController().signal,
    });
    expect(boomRes.ok).toBe(false);
    expect(JSON.parse(boomRes.output)).toMatchObject({ ok: false, errorCode: 'TOOL_EXECUTION_FAILED' });

    const preAborted = new AbortController();
    preAborted.abort();
    const timeoutRes = await plane.executeTool({
      ctx: testCtx,
      sessionId,
      runId,
      agentCode: 'orchestrator',
      toolCallId: 'c2',
      toolName: 'slow_tool',
      rawArgs: {},
      runSignal: preAborted.signal,
    });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.errorCode).toBe('TOOL_TIMEOUT');
  });

  it('AC-09: HarnessGuardTracker trips on maxSteps, budget, repeat loop, and consecutive tool failures', () => {
    const policy = resolveHarnessRunPolicy({
      maxSteps: 2,
      maxRunCredits: 100,
      repeatToolCallThreshold: 3,
      consecutiveToolFailureLimit: 2,
    });
    const guard = new HarnessGuardTracker(policy);

    expect(guard.checkBeforeStep()).toBeNull();
    expect(guard.checkAndRecordToolCall('kb_search', { q: 'a', b: 1 })).toBeNull();
    expect(guard.checkAndRecordToolCall('kb_search', { b: 1, q: 'a' })).toBeNull();
    expect(guard.checkAndRecordToolCall('kb_search', { q: 'a', b: 1 })).toBe('LOOP_DETECTED');

    expect(guard.recordToolOutcome(false)).toBeNull();
    expect(guard.recordToolOutcome(false)).toBe('TOOL_FAILURE_CIRCUIT_OPEN');

    guard.recordStepCredits(100);
    expect(guard.checkBeforeStep()).toBe('BUDGET_EXCEEDED');
  });

  it('AC-10 / F-03: BUFFER_BEFORE_SEND never leaks blocked text when secondary DFA rewrite still fails', async () => {
    const emitted: string[] = [];
    const mockGuard: ComplianceGuardService = {
      checkFields: vi.fn().mockResolvedValue({
        decision: 'BLOCK',
        fields: [{ fieldPath: 'text', decision: 'BLOCK', hits: [] }],
      }),
      rewriteFields: vi.fn().mockResolvedValue({
        passed: false,
        decision: 'BLOCK',
        rewrittenText: '仍含全网第一违禁词',
        remainingFields: [{ fieldPath: 'text', decision: 'BLOCK', hits: [{ matchedText: '全网第一', severity: 'BLOCK' }] }],
        changes: [],
        providerMode: 'rule_static',
      }),
    };

    const pipe = createDualChannelOutputPipeline({
      ctx: testCtx,
      mode: 'BUFFER_BEFORE_SEND',
      complianceGuard: mockGuard,
      emitter: {
        async emitThinking() {},
        async emitText(d) {
          emitted.push(d);
        },
        async emitA2ui() {},
        async emitComplianceAnnotate() {},
      },
      logger: silentLogger,
    });

    await pipe.pushModelText('这是全网第一的爆款');
    // BUFFER_BEFORE_SEND must not emit during streaming
    expect(emitted).toHaveLength(0);

    const finalized = await pipe.finalize();
    expect(finalized.complianceFallbackApplied).toBe(true);
    expect(finalized.finalPlainText).toBe(COMPLIANCE_SAFE_FALLBACK_TEXT);
    expect(emitted).toEqual([COMPLIANCE_SAFE_FALLBACK_TEXT]);
  });

  it('AC-10: POST_AUDIT_ANNOTATE streams immediately and emits UTF-16 compliance.annotate offsets', async () => {
    const emittedTexts: string[] = [];
    const emittedAnnotations: unknown[] = [];
    const mockGuard: ComplianceGuardService = {
      checkFields: vi.fn().mockResolvedValue({
        decision: 'WARN',
        fields: [
          {
            fieldPath: 'text',
            decision: 'WARN',
            hits: [
              {
                start: 2,
                end: 6,
                matchedText: '全网第一',
                severity: 'WARN',
                category: 'AD_LAW',
                suggestedReplacement: '品质优选',
              },
            ],
          },
        ],
      }),
      rewriteFields: vi.fn(),
    };

    const pipe = createDualChannelOutputPipeline({
      ctx: testCtx,
      mode: 'POST_AUDIT_ANNOTATE',
      complianceGuard: mockGuard,
      emitter: {
        async emitThinking() {},
        async emitText(d) {
          emittedTexts.push(d);
        },
        async emitA2ui() {},
        async emitComplianceAnnotate(ann) {
          emittedAnnotations.push(...ann);
        },
      },
      logger: silentLogger,
    });

    await pipe.pushModelText('这是全网第一产品');
    expect(emittedTexts).toEqual(['这是全网第一产品']);

    const finalized = await pipe.finalize();
    expect(finalized.annotations).toEqual([
      {
        start: 2,
        end: 6,
        matchedText: '全网第一',
        severity: 'WARN',
        suggestedReplacement: '品质优选',
        reason: 'AD_LAW',
      },
    ]);
    expect(emittedAnnotations).toHaveLength(1);
  });

  it('OFF 模式实时透传流式文本且跳过尾帧广告法扫描（内部顾问对话不误报）', async () => {
    const emittedTexts: string[] = [];
    const emittedAnnotations: unknown[] = [];
    const mockGuard: ComplianceGuardService = {
      checkFields: vi.fn(),
      rewriteFields: vi.fn(),
    };

    const pipe = createDualChannelOutputPipeline({
      ctx: testCtx,
      mode: 'OFF',
      complianceGuard: mockGuard,
      emitter: {
        async emitThinking() {},
        async emitText(d) {
          emittedTexts.push(d);
        },
        async emitA2ui() {},
        async emitComplianceAnnotate(ann) {
          emittedAnnotations.push(...ann);
        },
      },
      logger: silentLogger,
    });

    await pipe.pushModelText('第一周先做三件事');
    expect(emittedTexts).toEqual(['第一周先做三件事']);

    const finalized = await pipe.finalize();
    expect(finalized.finalPlainText).toBe('第一周先做三件事');
    expect(finalized.annotations).toEqual([]);
    expect(emittedAnnotations).toHaveLength(0);
    expect(mockGuard.checkFields).not.toHaveBeenCalled();
  });
});
