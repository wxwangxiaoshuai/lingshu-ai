import { describe, expect, it, vi } from 'vitest';
import type { ComplianceGuardService } from '@lingshu/compliance';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  IdFactory,
  createLogger,
  type EffectiveCapabilities,
  type FileId,
  type TenantContext,
} from '@lingshu/shared';
import {
  createAgentRuntimeEngine,
  createCoreToolPlane,
  createDualChannelOutputPipeline,
  createNoopHitlGatePort,
  type ArchiveStorePort,
  type CoreChatMessage,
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
const silentLogger = createLogger('test-multimodal-engine');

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

function makeNativeImageCapabilities(overrides?: Partial<EffectiveCapabilities>): EffectiveCapabilities {
  return {
    profileKey: 'chat.default',
    policyFingerprint: 'fp_engine_test',
    thinkingPolicy: 'always_on',
    thinkingControl: 'LOCKED_ON',
    defaultThinkingEnabled: true,
    effectiveContextWindowTokens: 128_000,
    maxAttachmentsPerMessage: 10,
    modalities: {
      image: {
        status: 'NATIVE',
        allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.allowedMimeTypes,
        maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.image.maxSizeBytes,
      },
      audio: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      document: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
    },
    ...overrides,
  };
}

interface CapturedLlmCall {
  readonly messages: readonly CoreChatMessage[];
  readonly enableThinking?: boolean;
  readonly affinityKey?: string;
}

describe('Feature 956 Engine 回归（原位重试无双 user、Compaction 多模态保留、AC-10 always_on）', () => {
  it('F-01 & AC-10：原位重试发给 LLM 无连续两条 user 消息；always_on 放行 reasoning-delta 且透传 affinityKey=sessionId', async () => {
    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const turnId = IdFactory.agentTurn();
    const runId = IdFactory.agentRun();

    // 模拟首轮失败前已落盘 turn/start 与 user/message（带当前 turnId），原位重试再次执行同一 turnId
    const storedEvents: LingshuSessionEvent[] = [
      {
        type: 'user/message',
        seq: 1,
        time: 1700000001000,
        data: { text: '上一轮问题' },
        surfaceOp: 'append',
      },
      {
        type: 'assistant/message',
        seq: 2,
        time: 1700000002000,
        data: { text: '上一轮回答' },
        surfaceOp: 'append',
      },
      {
        type: 'turn/start',
        seq: 3,
        time: 1700000003000,
        data: { runId: IdFactory.agentRun(), agentCode: 'orchestrator' },
      },
      {
        type: 'user/message',
        seq: 4,
        time: 1700000004000,
        data: { turnId, text: '需要重试的用户问题' },
        surfaceOp: 'append',
      },
    ];

    const capturedRequests: CapturedLlmCall[] = [];
    const emittedThinking: string[] = [];

    const llmPort: LlmStreamPort = {
      async *stream(_ctx, req) {
        capturedRequests.push({
          messages: req.messages,
          enableThinking: req.enableThinking,
          affinityKey: req.affinityKey,
        });
        yield { type: 'reasoning-delta', delta: '深度推理片段' };
        yield { type: 'text-delta', delta: '重试成功回复' };
        yield {
          type: 'finish',
          usage: { inputTokens: 20, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 },
        };
      },
    };

    const archiveStore: ArchiveStorePort = {
      async loadSessionArchive() {
        return {
          header: { version: 4, id: sessionId, createdAt: 1700000000000, isSeeded: false },
          inheritedEventCount: 0,
          events: [...storedEvents],
          archiveVersion: 1,
          archiveFileId: null,
        };
      },
      async saveSessionCheckpoint() {
        return { saved: true, nextVersion: 2 };
      },
    };

    const sink: StreamSinkPort = {
      async emitStepUpdate() {},
      async emitThinking(d) {
        emittedThinking.push(d);
      },
      async emitText() {},
      async emitA2ui() {},
      async emitComplianceAnnotate() {},
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore,
      toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
      outputPipelineFactory: ({ ctx, mode, sink: s }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: s }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => sink,
      capabilityIntrospector: async () => makeNativeImageCapabilities({ thinkingPolicy: 'always_on' }),
      logger: silentLogger,
    });

    const result = await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId,
      agentCode: 'orchestrator',
      userText: '需要重试的用户问题',
      policy: { thinkingMode: 'AUTO' },
      threadId,
      turnId,
      fencingToken: 1,
      durableStore: {
        async hasTurnEventType(_ctx: TenantContext, _turnId: string, eventType: string) {
          return eventType === 'user/message';
        },
        async commitMilestone() {
          return { assignedSeqs: [] };
        },
        async checkTurnControlAndConsumeSteers() {
          return { cancelRequested: false, paused: false, consumedSteers: [] };
        },
        async listLedgerEntries() {
          return [];
        },
        async isLeaseActive() {
          return true;
        },
      } as never,
    });

    expect(result.status).toBe('COMPLETED');
    expect(capturedRequests).toHaveLength(1);
    const req = capturedRequests[0]!;

    // F-01 断言：发给 LLM 的消息中无连续两条 role === 'user'
    for (let i = 1; i < req.messages.length; i += 1) {
      expect(
        req.messages[i - 1]?.role === 'user' && req.messages[i]?.role === 'user',
      ).toBe(false);
    }

    // AC-10 断言：always_on 强制开启 enableThinking、放行 reasoning-delta 且 affinityKey 透传 sessionId
    expect(req.enableThinking).toBe(true);
    expect(req.affinityKey).toBe(sessionId);
    expect(emittedThinking).toEqual(['深度推理片段']);
  });

  it('P1-4：Compaction 触发当轮仍对尾部未压缩消息执行 NATIVE 图片签名刷新保留', async () => {
    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();
    const recentImgId = IdFactory.file();

    // 预置 8 条早期长消息 + 2 条尾部消息（其中倒数第 2 条带 NATIVE 图片），触发 Compaction
    const storedEvents: LingshuSessionEvent[] = [];
    for (let i = 0; i < 8; i += 1) {
      storedEvents.push({
        type: i % 2 === 0 ? 'user/message' : 'assistant/message',
        seq: i + 1,
        time: 1700000000000 + i * 1000,
        data: { text: `早期历史消息-${i}-${'较长业务背景上下文'.repeat(120)}` },
        surfaceOp: 'append',
      });
    }
    storedEvents.push(
      {
        type: 'user/message',
        seq: 9,
        time: 1700000010000,
        data: { text: '请结合这张门店海报分析', fileIds: [recentImgId] },
        surfaceOp: 'append',
      },
      {
        type: 'assistant/message',
        seq: 10,
        time: 1700000011000,
        data: { text: '好的，我已查看海报' },
        surfaceOp: 'append',
      },
    );

    const capturedRequests: CapturedLlmCall[] = [];
    const llmPort: LlmStreamPort = {
      async summarize() {
        return {
          text: '压缩后的早期摘要',
          usage: { inputTokens: 100, outputTokens: 20, cacheHitTokens: 0, chargedPoints: 1 },
        };
      },
      async *stream(_ctx, req) {
        capturedRequests.push({
          messages: req.messages,
          enableThinking: req.enableThinking,
          affinityKey: req.affinityKey,
        });
        yield { type: 'text-delta', delta: '基于保留海报继续分析' };
        yield {
          type: 'finish',
          usage: { inputTokens: 40, outputTokens: 10, cacheHitTokens: 0, chargedPoints: 1 },
        };
      },
    };

    const getSignedReadUrl = vi.fn(async (_tid: string, fid: FileId) => ({
      url: `https://cos.local/refreshed/${fid}`,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    const getConfirmedFile = async (_tid: unknown, fileId: FileId) => {
      if (fileId !== recentImgId) throw new Error(`File not found: ${fileId}`);
      return {
        fileId,
        tenantId: testCtx.tenantId,
        bizDomain: 'agent',
        bizScene: 'chat_attachment',
        originalFileName: '门店海报.png',
        mimeType: 'image/png',
        sizeBytes: 2048,
        objectKey: `test/${fileId}`,
        storageProvider: 'TENCENT_COS',
        status: 'CONFIRMED',
        confirmedAt: new Date().toISOString(),
      };
    };
    const fileQueryPort = {
      getConfirmedFile,
      async getConfirmedFilesBatch(tid: unknown, fileIds: readonly FileId[]) {
        const list = await Promise.all(
          fileIds.map((fid) => getConfirmedFile(tid, fid).catch(() => null)),
        );
        return list.filter((x): x is NonNullable<typeof x> => x !== null);
      },
      getSignedReadUrl,
      async getObjectBuffer() {
        return {
          buffer: Buffer.from('PNG'),
          mimeType: 'image/png',
          sizeBytes: 3,
          originalFileName: '门店海报.png',
        };
      },
    } as unknown as FileQueryPort;

    const archiveStore: ArchiveStorePort = {
      async loadSessionArchive() {
        return {
          header: { version: 4, id: sessionId, createdAt: 1700000000000, isSeeded: false },
          inheritedEventCount: 0,
          events: [...storedEvents],
          archiveVersion: 1,
          archiveFileId: null,
        };
      },
      async saveSessionCheckpoint() {
        return { saved: true, nextVersion: 2 };
      },
    };

    const sink: StreamSinkPort = {
      async emitStepUpdate() {},
      async emitThinking() {},
      async emitText() {},
      async emitA2ui() {},
      async emitComplianceAnnotate() {},
    };

    const engine = createAgentRuntimeEngine({
      llmPort,
      archiveStore,
      toolPlane: createCoreToolPlane({ tools: [], hitlGate: createNoopHitlGatePort(), logger: silentLogger }),
      outputPipelineFactory: ({ ctx, mode, sink: s }) =>
        createDualChannelOutputPipeline({ ctx, mode, complianceGuard: createNoopComplianceGuard(), emitter: s }),
      attachmentResolver: { async resolve() { return { userImages: [], documentAttachments: [] }; } },
      coordination: {
        async isCancelled() { return false; },
        async renewLockAndSlot() { return true; },
      },
      metricsRecorder: { async completeRun() {} },
      createStreamSink: () => sink,
      fileQueryPort,
      capabilityIntrospector: async () =>
        makeNativeImageCapabilities({ effectiveContextWindowTokens: 1_000 }),
      maxHistoryTokens: 500,
      keepRecentMessages: 2,
      logger: silentLogger,
    });

    const result = await engine.executeRun({
      ctx: testCtx,
      sessionId,
      runId,
      agentCode: 'orchestrator',
      userText: '继续优化这张海报的标题',
    });

    expect(result.status).toBe('COMPLETED');
    expect(capturedRequests).toHaveLength(1);
    const messages = capturedRequests[0]!.messages;

    // 确认首条历史消息为 Compaction 压缩摘要
    expect(
      messages.some(
        (m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('[历史对话压缩摘要]'),
      ),
    ).toBe(true);
    // 确认尾部保留的用户消息刷新了 NATIVE 图片签名 URL
    expect(getSignedReadUrl).toHaveBeenCalledWith(testCtx.tenantId, recentImgId, 300);
    const imageHistoryMsg = messages.find(
      (m) =>
        m.role === 'user' &&
        Array.isArray(m.content) &&
        m.content.some((p) => p.type === 'image' && p.imageUrl === `https://cos.local/refreshed/${recentImgId}`),
    );
    expect(imageHistoryMsg).toBeTruthy();
  });
});
