import { afterAll, describe, expect, it, vi } from 'vitest';
import { createDbPool, fileParseCacheRepository, withTenantTransaction } from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';
import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  IdFactory,
  RedisKeys,
  createLogger,
  type EffectiveCapabilities,
  type FileId,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { applyMultimodalHistoryRetention } from '../core/context.js';
import { projectHistoryWithSeqs } from '../core/session-format.js';
import type { LingshuSessionEvent, StreamSinkPort } from '../core/types.js';
import { probeMediaDurationSeconds } from './media-duration-probe.js';
import {
  computeDynamicCompactionBudget,
  createInputMaterializer,
  isScannedPdf,
  runBoundedMaterialization,
} from './input-materializer.js';

function makeWavBuffer(durationSeconds: number): Buffer {
  const sampleRate = 16_000;
  const byteRate = sampleRate * 2;
  const dataSize = Math.round(durationSeconds * byteRate);
  const buf = Buffer.alloc(44 + Math.min(dataSize, 64));
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeMp4Buffer(durationSeconds: number): Buffer {
  const buf = Buffer.alloc(36);
  buf.writeUInt32BE(36, 0);
  buf.write('moov', 4, 'ascii');
  buf.writeUInt32BE(28, 8);
  buf.write('mvhd', 12, 'ascii');
  buf[16] = 0;
  buf.writeUInt32BE(1000, 16 + 12);
  buf.writeUInt32BE(Math.round(durationSeconds * 1000), 16 + 16);
  return buf;
}

describe('input-materializer & multimodal runtime', () => {
  it('computeDynamicCompactionBudget 按 65% 钳制在 [16K, 160K]', () => {
    expect(computeDynamicCompactionBudget(16_000)).toBe(16_000);
    expect(computeDynamicCompactionBudget(128_000)).toBe(83_200);
    expect(computeDynamicCompactionBudget(1_000_000)).toBe(160_000);
  });

  it('isScannedPdf 正确区分文字版与扫描版 PDF', () => {
    expect(isScannedPdf('短字', 1)).toBe(true);
    expect(isScannedPdf('这是一段足够长的中文合同正文内容'.repeat(10), 2)).toBe(false);
  });

  it('probeMediaDurationSeconds 精准识别 WAV 容器头真实时长', () => {
    const wav12s = makeWavBuffer(12);
    expect(probeMediaDurationSeconds(wav12s, 'audio/wav')).toBeCloseTo(12, 1);
    const wav360s = makeWavBuffer(360);
    expect(probeMediaDurationSeconds(wav360s, 'audio/wav')).toBeCloseTo(360, 1);
  });

  it('runBoundedMaterialization 任一任务失败立即触发 batchAbort 中止同批任务', async () => {
    const parent = new AbortController();
    let secondAborted = false;
    await expect(
      runBoundedMaterialization([1, 2], 2, parent.signal, async (item, _idx, sig) => {
        if (item === 1) throw new Error('boom');
        await new Promise<void>((resolve) => {
          sig.addEventListener('abort', () => {
            secondAborted = true;
            resolve();
          });
          setTimeout(resolve, 200);
        });
        return item;
      }),
    ).rejects.toThrow('boom');
    expect(secondAborted).toBe(true);
  });

  it('projectHistoryWithSeqs 合并 attachment/materialized 供次轮追问并保留 turnId/fileIds', () => {
    const f1 = IdFactory.file();
    const turnId = IdFactory.agentTurn();
    const events: LingshuSessionEvent[] = [
      {
        type: 'user/message',
        seq: 1,
        time: 1000,
        data: { text: '', turnId, fileIds: [f1] },
      },
      {
        type: 'attachment/materialized',
        seq: 2,
        time: 1001,
        ignorable: true,
        data: {
          turnId,
          items: [
            {
              fileId: f1,
              fileName: '客户语音.wav',
              modality: 'audio',
              mode: 'INLINE',
              inlineText: '麻烦帮我把明天下午三点的会议改到周五上午十点。',
              charCount: 22,
            },
          ],
        },
      },
      {
        type: 'assistant/message',
        seq: 3,
        time: 1002,
        data: { text: '好的，已为您记录改期需求。' },
      },
    ];

    const projected = projectHistoryWithSeqs(events);
    expect(projected).toHaveLength(2);
    expect(projected[0]!.turnId).toBe(turnId);
    expect(projected[0]!.fileIds).toEqual([f1]);
    expect(projected[0]!.message.content).toContain('客户语音.wav');
    expect(projected[0]!.message.content).toContain('周五上午十点');
  });

  it('applyMultimodalHistoryRetention 遵循方案 C：最近 2 轮最多 4 张原图，旧图与音视频折叠', async () => {
    const f1 = IdFactory.file();
    const f2 = IdFactory.file();
    const f3 = IdFactory.file();
    const fAudio = IdFactory.file();
    const metaMap = new Map([
      [f1, { fileId: f1, fileName: 'old.png', mimeType: 'image/png', modality: 'image' as const }],
      [f2, { fileId: f2, fileName: 'mid.png', mimeType: 'image/png', modality: 'image' as const }],
      [f3, { fileId: f3, fileName: 'new.png', mimeType: 'image/png', modality: 'image' as const }],
      [fAudio, { fileId: fAudio, fileName: 'rec.wav', mimeType: 'audio/wav', modality: 'audio' as const }],
    ]);

    const history = [
      { seq: 1, message: { role: 'user' as const, content: '第一轮图' }, fileIds: [f1] },
      { seq: 2, message: { role: 'user' as const, content: '第二轮图+音' }, fileIds: [f2, fAudio] },
      { seq: 3, message: { role: 'user' as const, content: '第三轮图' }, fileIds: [f3] },
    ];

    const retained = await applyMultimodalHistoryRetention(history, {
      nativeImageEnabled: true,
      attachmentMetaMap: metaMap,
      signUrlFn: async (fid) => `https://signed.example/${fid}`,
    });

    // 第一轮（倒数第 3 轮）图片折叠为文本占位
    expect(typeof retained[0]!.content).toBe('string');
    expect(retained[0]!.content).toContain('[历史图片：old.png]');
    // 第二轮保留原图 + 音频折叠占位
    expect(Array.isArray(retained[1]!.content)).toBe(true);
    // 第三轮保留原图
    expect(Array.isArray(retained[2]!.content)).toBe(true);
  });

  const itPgRedis = it;
  let dbHandle: ReturnType<typeof createDbPool> | null = null;
  let redisHandle: RedisHandle | null = null;

  afterAll(async () => {
    if (redisHandle) await redisHandle.close().catch(() => undefined);
    if (dbHandle) await dbHandle.pool.end().catch(() => undefined);
  });

  itPgRedis('真机 PG+Redis：BRIDGE 语音转写缓存命中零重复调用，超 5 分钟容器头直接拦截', async () => {
    const live = requireTestEnv({ database: true, redis: true });
    const testDbUrl = live.databaseUrl ?? live.rlsDatabaseUrl!;
    const testRedisUrl = live.redisUrl!;
    dbHandle = createDbPool({ connectionString: testDbUrl });
    redisHandle = createRedisClient({
      url: testRedisUrl,
      purpose: 'general',
      logger: createLogger('test:input-materializer'),
    });

    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    await assertTestPing(await redisHandle.ping(), 'Redis');
    const tenantId = IdFactory.tenant();
    const fileOk = IdFactory.file();
    const fileTooLong = IdFactory.file();
    const bridgeVer = 'asr_ver_test1';
    const ctx: TenantContext = {
      tenantId,
      userId: IdFactory.user(),
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };

    const wavOk = makeWavBuffer(10);
    const wavTooLong = makeWavBuffer(360);

    const fileQueryPort = {
      async getConfirmedFile(_tid: unknown, fid: FileId) {
        if (fid === fileOk) {
          return {
            fileId: fileOk,
            originalFileName: '短语音.wav',
            mimeType: 'audio/wav',
            sizeBytes: wavOk.byteLength,
          };
        }
        return {
          fileId: fileTooLong,
          originalFileName: '超长语音.wav',
          mimeType: 'audio/wav',
          sizeBytes: wavTooLong.byteLength,
        };
      },
      async getObjectBuffer(_tid: unknown, fid: FileId) {
        return { buffer: fid === fileOk ? wavOk : wavTooLong, mimeType: 'audio/wav' };
      },
      async getSignedReadUrl(_tid: unknown, fid: FileId) {
        return { url: `https://cos.example/${fid}`, expiresAt: new Date() };
      },
    } as unknown as FileQueryPort;

    const transcribeSpy = vi.fn(async () => ({
      text: '你好，帮我查一下本月订单总额',
      segments: [],
      durationMs: 10_000,
      meta: {} as never,
      billingSummary: { billingMode: 'CREDIT_HOLD_COMMIT' as const, points: 5, costCnyMicros: 100 },
    }));

    const modelRuntime = {
      speech: { transcribe: transcribeSpy },
    } as unknown as ModelRuntimeClient;

    const capabilities: EffectiveCapabilities = {
      profileKey: 'chat_default',
      policyFingerprint: 'fp1234567890',
      thinkingPolicy: 'user_controlled',
      thinkingControl: 'TOGGLEABLE',
      defaultThinkingEnabled: false,
      effectiveContextWindowTokens: 128_000,
      maxAttachmentsPerMessage: 10,
      modalities: {
        image: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        audio: {
          status: 'BRIDGE',
          bridgeProfileKey: 'asr_default',
          bridgeStrategyVersion: bridgeVer,
          allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
          maxDurationSeconds: 300,
        },
        video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        document: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      },
    };

    const progressFrames: unknown[] = [];
    const sink: StreamSinkPort = {
      async emitStepUpdate(payload) {
        progressFrames.push(payload);
      },
      async emitThinking() {},
      async emitText() {},
      async emitA2ui() {},
      async emitComplianceAnnotate() {},
    };

    const materializer = createInputMaterializer({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      modelRuntime,
      logger: createLogger('test:input-materializer'),
    });

    try {
      // 第一次调用：触发 ASR 并记账 5 积分，写 PG + Redis 缓存
      let billedFirst = 0;
      const res1 = await materializer.materialize({
        ctx,
        fileIds: [fileOk],
        capabilities,
        sessionId: IdFactory.session() as SessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        sink,
        signal: new AbortController().signal,
        onAttachmentBilling: (pts) => {
          billedFirst += pts;
        },
      });
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
      expect(billedFirst).toBe(5);
      expect(res1.inlineBlocks[0]?.text).toBe('你好，帮我查一下本月订单总额');

      // 第二次调用同文件同版本：命中缓存，零 ASR 调用、零积分扣费
      let billedSecond = 0;
      const res2 = await materializer.materialize({
        ctx,
        fileIds: [fileOk],
        capabilities,
        sessionId: IdFactory.session() as SessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        sink,
        signal: new AbortController().signal,
        onAttachmentBilling: (pts) => {
          billedSecond += pts;
        },
      });
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
      expect(billedSecond).toBe(0);
      expect(res2.inlineBlocks[0]?.text).toBe('你好，帮我查一下本月订单总额');

      // 超 5 分钟容器头直接拦截 MEDIA_DURATION_EXCEEDED，绝不调 ASR
      await expect(
        materializer.materialize({
          ctx,
          fileIds: [fileTooLong],
          capabilities,
          sessionId: IdFactory.session() as SessionId,
          runId: IdFactory.agentRun(),
          agentCode: 'orchestrator',
          sink,
          signal: new AbortController().signal,
        }),
      ).rejects.toMatchObject({ code: 'MEDIA_DURATION_EXCEEDED' });
      expect(transcribeSpy).toHaveBeenCalledTimes(1);
    } finally {
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        fileParseCacheRepository.deleteByFileId(tx, tenantId, fileOk),
      );
      await redisHandle.client.del(RedisKeys.agentFileParseCache(tenantId, fileOk, bridgeVer));
    }
  });

  it('P1-2 & AC-09：NATIVE 视频超 120s 拦截、异步 ASR 超限时长拦截与 AbortSignal 取消止损', async () => {
    const tenantId = IdFactory.tenant();
    const ctx: TenantContext = {
      tenantId,
      userId: IdFactory.user(),
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
    };
    const videoTooLong = IdFactory.file();
    const audioLongAsync = IdFactory.file();
    const audioAbortAsync = IdFactory.file();

    const fileMap = new Map<FileId, { fileName: string; mimeType: string; buf: Buffer }>([
      [videoTooLong, { fileName: '门店巡检.mp4', mimeType: 'video/mp4', buf: makeMp4Buffer(150) }],
      [audioLongAsync, { fileName: '长录音超限.wav', mimeType: 'audio/wav', buf: makeWavBuffer(90) }],
      [audioAbortAsync, { fileName: '长录音取消.wav', mimeType: 'audio/wav', buf: makeWavBuffer(90) }],
    ]);

    const getConfirmedFile = async (_tid: unknown, fileId: FileId) => {
      const entry = fileMap.get(fileId);
      if (!entry) throw new Error(`File not found: ${fileId}`);
      return {
        fileId,
        tenantId,
        bizDomain: 'agent',
        bizScene: 'chat_attachment',
        originalFileName: entry.fileName,
        mimeType: entry.mimeType,
        sizeBytes: entry.buf.byteLength,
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
      async getSignedReadUrl(_tid: unknown, fileId: FileId) {
        return { url: `https://cos.local/${fileId}`, expiresAt: new Date(Date.now() + 300_000).toISOString() };
      },
      async getObjectBuffer(_tid: unknown, fileId: FileId) {
        const entry = fileMap.get(fileId)!;
        return {
          buffer: entry.buf,
          mimeType: entry.mimeType,
          sizeBytes: entry.buf.byteLength,
          originalFileName: entry.fileName,
        };
      },
    } as unknown as FileQueryPort;

    const submitTranscribeJob = vi.fn(async (_ctx, req: { source: { cosFileId: FileId } }) => ({
      jobId: `job_${req.source.cosFileId}`,
    }));
    const cancelJob = vi.fn(async () => undefined);
    const getJob = vi.fn(async (_ctx, jobId: string) => {
      if (jobId === `job_${audioLongAsync}`) {
        return {
          status: 'SUCCEEDED',
          result: { text: '超长转写文本', durationMs: 320_000 },
          billingSummary: { chargedPoints: 8 },
        };
      }
      return { status: 'RUNNING' };
    });

    const modelRuntime = {
      speech: { submitTranscribeJob },
      media: { getJob, cancelJob },
    } as unknown as ModelRuntimeClient;

    const capabilities: EffectiveCapabilities = {
      profileKey: 'chat_default',
      policyFingerprint: 'fp_p1_2_test',
      thinkingPolicy: 'user_controlled',
      thinkingControl: 'TOGGLEABLE',
      defaultThinkingEnabled: false,
      effectiveContextWindowTokens: 128_000,
      maxAttachmentsPerMessage: 10,
      modalities: {
        image: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
        audio: {
          status: 'BRIDGE',
          bridgeProfileKey: 'asr_default',
          bridgeStrategyVersion: 'asr_v1',
          allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
          maxDurationSeconds: 300,
        },
        video: {
          status: 'NATIVE',
          allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.allowedMimeTypes,
          maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.maxSizeBytes,
          maxDurationSeconds: 120,
        },
        document: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
      },
    };

    const sink: StreamSinkPort = {
      async emitStepUpdate() {},
      async emitThinking() {},
      async emitText() {},
      async emitA2ui() {},
      async emitComplianceAnnotate() {},
    };

    const materializer = createInputMaterializer({
      db: {
        transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
          fn({ execute: async () => undefined }),
      } as never,
      fileParseCacheRepo: {
        findByFileAndVersion: async () => null,
      } as never,
      fileQueryPort,
      modelRuntime,
      logger: createLogger('test:input-materializer-p1-2'),
    });

    // 1. NATIVE 视频超过 120s 上限直接拦截
    await expect(
      materializer.materialize({
        ctx,
        fileIds: [videoTooLong],
        capabilities,
        sessionId: IdFactory.session() as SessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        sink,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_DURATION_EXCEEDED', httpStatus: 400 });

    // 2. 长音频走异步 ASR，返回 durationMs=320000 (>300s) 记账后拦截 MEDIA_DURATION_EXCEEDED
    let billedPoints = 0;
    await expect(
      materializer.materialize({
        ctx,
        fileIds: [audioLongAsync],
        capabilities,
        sessionId: IdFactory.session() as SessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        sink,
        signal: new AbortController().signal,
        onAttachmentBilling: (pts) => {
          billedPoints += pts;
        },
      }),
    ).rejects.toMatchObject({ code: 'MEDIA_DURATION_EXCEEDED', httpStatus: 400 });
    expect(billedPoints).toBe(8);

    // 3. 异步 ASR 轮询期间触发 AbortSignal，立即调用 media.cancelJob 并抛 MODEL_ABORTED
    const abortCtrl = new AbortController();
    getJob.mockImplementationOnce(async () => {
      abortCtrl.abort();
      return { status: 'RUNNING' };
    });
    await expect(
      materializer.materialize({
        ctx,
        fileIds: [audioAbortAsync],
        capabilities,
        sessionId: IdFactory.session() as SessionId,
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        sink,
        signal: abortCtrl.signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_ABORTED' });
    expect(cancelJob).toHaveBeenCalledWith(ctx, `job_${audioAbortAsync}`);
  });
});
