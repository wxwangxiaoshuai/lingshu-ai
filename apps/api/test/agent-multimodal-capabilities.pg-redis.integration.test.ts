import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import {
  agentEventRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  createDbPool,
  fileRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  IdFactory,
  createLogger,
  type AgentTurnId,
  type EffectiveCapabilities,
  type FileId,
  type SessionId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { createMerchantAgentService } from '../src/modules/agent/agent.service.js';
import { createAgentTurnControlService } from '../src/modules/agent/agent-turn-control.service.js';
import { requireTestEnv } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env['TEST_DATABASE_URL'];
const TEST_REDIS_URL = process.env['TEST_REDIS_URL'];
const describePgRedis = describe;

describePgRedis('Feature 956 商家端多模态能力契约、消息/编辑门禁与失败 Turn 原位重试（真机 PG+Redis）', () => {
  const logger = createLogger('test:agent-multimodal-956');
  const tenantA = IdFactory.tenant();
  const tenantB = IdFactory.tenant();
  const userA = IdFactory.user();
  const userB = IdFactory.user();
  const ctxA: TenantContext = {
    tenantId: tenantA,
    userId: userA,
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
  };
  const ctxB: TenantContext = {
    tenantId: tenantB,
    userId: userB,
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
  };

  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let creditAvailable = 100;
  let audioStatus: 'BRIDGE' | 'OFF' | 'DEGRADED' = 'BRIDGE';
  let capabilitiesError: Error | null = null;
  const createdSessionIds: Array<{ tenantId: TenantId; sessionId: SessionId }> = [];
  const createdFileIds: Array<{ tenantId: TenantId; fileId: FileId }> = [];

  beforeAll(() => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
  });

  afterAll(async () => {
    for (const item of createdSessionIds) {
      await withTenantTransaction(dbHandle.db, item.tenantId, async (tx) => {
        await agentSessionRepository.softDelete(tx, item.tenantId, item.sessionId);
      }).catch(() => undefined);
    }
    for (const item of createdFileIds) {
      await withTenantTransaction(dbHandle.db, item.tenantId, async (tx) => {
        await fileRepository.markDeleted(tx, item.tenantId, item.fileId, new Date());
      }).catch(() => undefined);
    }
    await redisHandle.close().catch(() => undefined);
    await dbHandle.pool.end().catch(() => undefined);
  });

  function buildServices() {
    const fileStore = createPgFileStore(dbHandle.db);
    const mockCos = createMockTencentCosAdapter();
    const cos = mockCos.adapter;
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(cos);
    const policyRegistry = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policyRegistry);
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

    const creditQueryPort = {
      async getAccountSummary() {
        return {
          status: 'ACTIVE' as const,
          availablePoints: creditAvailable,
          frozenPoints: 0,
          signedNetAvailablePoints: creditAvailable,
        };
      },
    } as never;

    const modelRuntime = {
      async resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities> {
        if (capabilitiesError) throw capabilitiesError;
        return {
          profileKey,
          policyFingerprint: 'fp_956_test01',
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
            audio: {
              status: audioStatus,
              ...(audioStatus === 'BRIDGE'
                ? { bridgeProfileKey: 'asr_secret_internal', bridgeStrategyVersion: 'v_secret_123' }
                : {}),
              ...(audioStatus === 'DEGRADED' ? { degradedReason: '音频识别暂时繁忙，请稍后再试' } : {}),
              allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.allowedMimeTypes,
              maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.audio.maxSizeBytes,
              maxDurationSeconds: 300,
            },
            video: { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 },
            document: {
              status: 'BRIDGE',
              bridgeProfileKey: 'ocr_secret_internal',
              bridgeStrategyVersion: 'v_ocr_123',
              allowedMimeTypes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.allowedMimeTypes,
              maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.document.maxSizeBytes,
            },
          },
        };
      },
    };

    const presetResolver = {
      async exists(_ctx: TenantContext, agentCode: string) {
        return agentCode === 'orchestrator';
      },
      async resolve() {
        return {
          agentCode: 'orchestrator',
          name: 'AI 经营总管家',
          prompt: 'sys',
          modelProfileKey: 'chat.default',
        };
      },
    } as never;

    const agentService = createMerchantAgentService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort,
      creditQueryPort,
      modelRuntime,
      presetResolver,
      logger,
    });

    const turnControlService = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      creditQueryPort,
      fileQueryPort,
      presetResolver,
      modelRuntime,
      logger,
    });

    return { agentService, turnControlService, fileService, cos };
  }

  async function createConfirmedTestFile(
    fileService: ReturnType<typeof createFileService>,
    cos: ReturnType<typeof createMockTencentCosAdapter>['adapter'],
    ctx: TenantContext,
    fileName: string,
    mimeType: string,
    content: Buffer,
  ): Promise<FileId> {
    const presign = await fileService.presignUpload(ctx, {
      bizDomain: 'agent',
      bizScene: 'chat_attachment',
      fileName,
      mimeType,
      declaredSizeBytes: content.byteLength,
      idempotencyKey: `idem_${IdFactory.file()}`,
    });
    const row = await withTenantTransaction(dbHandle.db, ctx.tenantId, (tx) =>
      fileRepository.findById(tx, ctx.tenantId, presign.fileId),
    );
    await cos.putObjectStream({
      objectKey: row!.objectKey,
      contentType: mimeType,
      contentLength: content.byteLength,
      body: (await import('node:stream')).Readable.from([content]),
    });
    await fileService.confirmUpload(ctx, presign.fileId);
    createdFileIds.push({ tenantId: ctx.tenantId, fileId: presign.fileId });
    return presign.fileId;
  }

  it('覆盖能力契约脱敏、余额最前置、模态门禁、纯附件发送、PATCH 门禁与原位重试', async () => {
    const { agentService, turnControlService, fileService, cos } = buildServices();

    // 1. GET /agent/capabilities 严格脱敏
    const caps = await agentService.getCapabilities(ctxA, { agentCode: 'orchestrator' });
    const serializedCaps = JSON.stringify(caps);
    expect(caps.thinkingControl).toBe('LOCKED_ON');
    expect(caps.modalities.audio.status).toBe('BRIDGE');
    expect(serializedCaps).not.toContain('asr_secret_internal');
    expect(serializedCaps).not.toContain('chat.default');
    expect(serializedCaps).not.toContain('profileKey');

    // 创建会话与测试文件（含跨租户文件）
    const session = await agentService.createSession(ctxA, {});
    createdSessionIds.push({ tenantId: tenantA, sessionId: session.id });

    const audioFileA = await createConfirmedTestFile(fileService, cos, ctxA, '客户语音.wav', 'audio/wav', Buffer.from('RIFF0000WAVE'));
    const videoFileA = await createConfirmedTestFile(fileService, cos, ctxA, '门店视频.mp4', 'video/mp4', Buffer.from('00000018ftypmp42'));
    const imgFileB = await createConfirmedTestFile(fileService, cos, ctxB, '他租户图.png', 'image/png', Buffer.from('PNGDATA'));

    // 2. 余额不足最前置拦截（402），即使携带非法视频文件也不进入模态校验
    creditAvailable = 0;
    await expect(
      agentService.sendMessage(ctxA, session.id, {
        content: '',
        fileIds: [videoFileA],
        idempotencyKey: `msg_low_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 402, code: 'BILLING_INSUFFICIENT_CREDITS' });
    creditAvailable = 100;

    // 3. 跨租户 fileId 返回 404 FILE_NOT_FOUND
    await expect(
      agentService.sendMessage(ctxA, session.id, {
        content: '帮我看图',
        fileIds: [imgFileB],
        idempotencyKey: `msg_xtenant_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 404, code: 'FILE_NOT_FOUND' });

    // 4. 关闭模态（video=OFF）拦截返回 400 MODEL_CAPABILITY_MISMATCH
    await expect(
      agentService.sendMessage(ctxA, session.id, {
        content: '看视频',
        fileIds: [videoFileA],
        idempotencyKey: `msg_vid_off_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 400, code: 'MODEL_CAPABILITY_MISMATCH' });
    const mismatchDetail = await agentService.getSessionDetail(ctxA, session.id);
    expect(mismatchDetail.messages.some((m) => m.role === 'user' && m.content === '看视频')).toBe(true);
    expect(mismatchDetail.messages.some((m) => m.role === 'assistant' && m.content.includes('没有开始执行'))).toBe(true);

    // 5. 纯附件直发（content='' + audioFileA）成功入队 QUEUED
    const receipt = await agentService.sendMessage(ctxA, session.id, {
      content: '',
      fileIds: [audioFileA],
      attachmentMetas: [{ fileId: audioFileA, declaredDurationSeconds: 18 }],
      idempotencyKey: `msg_pure_att_${Date.now()}`,
    });
    expect(receipt.status).toBe('QUEUED');

    // 6. PATCH /turns/:turnId 门禁（F-04）：拦截塞入 OFF 模态视频与跨租户 fileId
    await expect(
      turnControlService.editQueuedTurn(ctxA, receipt.turnId, {
        text: '改带视频',
        fileIds: [videoFileA],
      }),
    ).rejects.toMatchObject({ httpStatus: 400, code: 'MODEL_CAPABILITY_MISMATCH' });

    await expect(
      turnControlService.editQueuedTurn(ctxA, receipt.turnId, {
        text: '改带他租户图',
        fileIds: [imgFileB],
      }),
    ).rejects.toMatchObject({ httpStatus: 404, code: 'FILE_NOT_FOUND' });

    // 7. POST /turns/:turnId/retry：非 FAILED 返 409；置 FAILED 后原位重置为 QUEUED 且 activeTurnId 同步
    await expect(
      turnControlService.retryFailedTurn(ctxA, receipt.turnId),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'TURN_NOT_RETRYABLE' });

    // 模拟 Worker 认领后物化失败并释放 thread.activeTurnId
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      const fencingToken = await agentTurnRepository.claimForHeadlessExecution(tx, tenantA, {
        turnId: receipt.turnId,
        workerId: 'test-worker',
        leaseTtlMs: 30_000,
      });
      await agentTurnRepository.transitionStatusFenced(tx, tenantA, {
        turnId: receipt.turnId,
        fencingToken,
        targetStatus: 'FAILED',
        errorCode: 'ATTACHMENT_MATERIALIZE_FAILED',
      });
      await agentThreadRepository.updateActiveTurn(tx, tenantA, receipt.threadId, null);
    });

    const retried = await turnControlService.retryFailedTurn(ctxA, receipt.turnId);
    expect(retried).toEqual({ turnId: receipt.turnId, status: 'QUEUED' });

    const [reloadedTurn, reloadedThread] = await withTenantTransaction(dbHandle.db, tenantA, async (tx) =>
      Promise.all([
        agentTurnRepository.findById(tx, tenantA, receipt.turnId),
        agentThreadRepository.findById(tx, tenantA, receipt.threadId),
      ]),
    );
    expect(reloadedTurn?.status).toBe('QUEUED');
    expect(reloadedTurn?.errorCode).toBeNull();
    expect(reloadedTurn?.retryCount).toBe(0);
    expect(reloadedThread?.activeTurnId).toBe(receipt.turnId);

    // 8. P1-1：能力自省异常时，纯文本对话降级放行，携带附件在 sendMessage / editQueuedTurn 必须 fail-closed 拦截
    capabilitiesError = new Error('Redis capability cache unavailable');
    try {
      await expect(
        agentService.sendMessage(ctxA, session.id, {
          content: '带附件但在能力自省异常时必须拦截',
          fileIds: [audioFileA],
          idempotencyKey: `msg_cap_err_att_${Date.now()}`,
        }),
      ).rejects.toMatchObject({ httpStatus: 503, code: 'MODEL_CAPABILITY_UNAVAILABLE' });

      await expect(
        turnControlService.editQueuedTurn(ctxA, receipt.turnId, {
          text: '编辑排队消息带附件也必须拦截',
          fileIds: [audioFileA],
        }),
      ).rejects.toMatchObject({ httpStatus: 503, code: 'MODEL_CAPABILITY_UNAVAILABLE' });

      const textOnlyReceipt = await agentService.sendMessage(ctxA, session.id, {
        content: '能力自省异常时纯文本仍可排队',
        idempotencyKey: `msg_cap_err_text_${Date.now()}`,
      });
      expect(textOnlyReceipt.status).toBe('QUEUED');
    } finally {
      capabilitiesError = null;
    }
  });
});
