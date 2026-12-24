import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  AppError,
  type FileId,
  type KbId,
  type KbParentChunkId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import * as dbModule from '@lingshu/db';
import { splitModerationTextWindows } from './kb-ingest.pipeline.js';
import { createKbManagementService } from './kb-management.service.js';

describe('kb-ingest & kb-management: 2000 字窗口、IMAGE_DESC 分流、429 快速失败与 Hold 心跳 Fail-Close（P1-08）', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('splitModerationTextWindows 精确按 Unicode 字符数切分 2000 / 2001 字窗口', () => {
    expect(splitModerationTextWindows('')).toEqual([]);
    expect(splitModerationTextWindows('   ')).toEqual([]);

    const exact2000 = '中'.repeat(2000);
    expect(splitModerationTextWindows(exact2000)).toHaveLength(1);

    const over2001 = '中'.repeat(2001);
    const wins = splitModerationTextWindows(over2001);
    expect(wins).toHaveLength(2);
    expect([...wins[0]!].length).toBe(2000);
    expect([...wins[1]!].length).toBe(1);

    // Emoji 代理对按码点计 1 字，不被 UTF-16 length 拆坏
    const emoji2001 = '🔥'.repeat(2001);
    const emojiWins = splitModerationTextWindows(emoji2001);
    expect(emojiWins).toHaveLength(2);
    expect([...emojiWins[0]!].length).toBe(2000);
    expect([...emojiWins[1]!].length).toBe(1);
  });

  it('updateChunk 对 IMAGE_DESC 切片仅走纯文字 2000 字窗口审核，不误拉取图片做图文联合审核', async () => {
    const ctx: TenantContext = {
      tenantId: 'ten_kb_unit' as TenantId,
      userId: 'usr_kb_1' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_kb_1' as TraceId,
    };
    const kbId = 'kb_unit_1' as KbId;
    const chunkId = 'kpc_unit_1' as KbParentChunkId;

    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.kbRepository, 'findById').mockResolvedValue({
      id: kbId,
      tenantId: ctx.tenantId,
      scope: 'TENANT_GLOBAL',
      storeId: null,
      embeddingModelKey: 'emb.aliyun.text-embedding-v3',
      embeddingDimensions: 4,
      activeIndexVersion: 1,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'findParentChunkById').mockResolvedValue({
      id: chunkId,
      kbId,
      documentId: 'kdoc_1',
      docVersion: 1,
      chunkType: 'IMAGE_DESC',
      content: '旧描述',
      sectionPath: ['图1'],
      pageStart: 1,
      isEnabled: true,
      effectiveFrom: null,
      expiresAt: null,
    } as never);
    const listAssetsSpy = vi.spyOn(dbModule.kbDocumentRepository, 'listAssetsByParentIds').mockResolvedValue([
      { id: 'kca_1', mediaType: 'IMAGE', storageFileId: 'file_img_1' as FileId },
    ] as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'updateParentChunkAndChildrenFlags').mockResolvedValue({
      id: chunkId,
      isEnabled: true,
      effectiveFrom: null,
      expiresAt: null,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'replaceChildrenForParent').mockResolvedValue(undefined as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'insertChildChunks').mockResolvedValue(undefined as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'insertChunkVectors').mockResolvedValue(undefined as never);

    const modCheck = vi.fn(async (_c: unknown, _req: { items: unknown[]; idempotencyKey: string }) => ({
      decision: 'pass',
      categories: [],
      meta: { invocationId: 'inv_1', modelKey: 'mod.aliyun.llm_query_moderation' },
      billingSummary: { points: 1, costCnyMicros: 10 },
    }));
    const embedBatch = vi.fn(async (_c, req: { texts: string[] }) => ({
      meta: { invocationId: 'inv_emb_1', modelKey: 'emb.aliyun.text-embedding-v3' },
      dimensions: 4,
      vectors: req.texts.map(() => [0.1, 0.2, 0.3, 0.4]),
      billingSummary: { points: 1, costCnyMicros: 10 },
    }));

    const svc = createKbManagementService({
      db: {} as dbModule.LingShuDb,
      modelRuntime: {
        moderation: { check: modCheck },
        embedding: { embedBatch },
      } as never,
      meteringService: {
        estimateAndHold: vi.fn(async () => ({ holdId: 'hold_kb_1' })),
        settleAggregatedCommit: vi.fn(async () => undefined),
        releaseHold: vi.fn(async () => undefined),
      } as never,
      tokenizer: { tokenizeForIndex: (s: string) => s } as never,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    } as never);

    await svc.updateChunk(ctx, kbId, chunkId, { content: '文'.repeat(2001) });

    // IMAGE_DESC 切片不查图片资产，按 2000/2001 字拆 2 次纯文字审核
    expect(listAssetsSpy).not.toHaveBeenCalled();
    expect(modCheck).toHaveBeenCalledTimes(2);
    expect(modCheck.mock.calls[0]![1].items).toEqual([{ type: 'text', text: '文'.repeat(2000) }]);
    expect(modCheck.mock.calls[1]![1].items).toEqual([{ type: 'text', text: '文' }]);
    expect(modCheck.mock.calls[0]![1].idempotencyKey).toMatch(/:t0$/);
    expect(modCheck.mock.calls[1]![1].idempotencyKey).toMatch(/:t1$/);
  });

  it('updateChunk 遇 429 限流立即快速返回 429 且释放 Hold，不做 65s 阻塞等待', async () => {
    const ctx: TenantContext = {
      tenantId: 'ten_kb_429' as TenantId,
      userId: 'usr_kb_1' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_kb_429' as TraceId,
    };
    const kbId = 'kb_429_1' as KbId;
    const chunkId = 'kpc_429_1' as KbParentChunkId;

    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.kbRepository, 'findById').mockResolvedValue({
      id: kbId,
      tenantId: ctx.tenantId,
      scope: 'TENANT_GLOBAL',
      storeId: null,
      embeddingModelKey: 'emb.aliyun.text-embedding-v3',
      embeddingDimensions: 4,
      activeIndexVersion: 1,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'findParentChunkById').mockResolvedValue({
      id: chunkId,
      kbId,
      documentId: 'kdoc_1',
      docVersion: 1,
      chunkType: 'TEXT',
      content: '旧文本',
      sectionPath: [],
      pageStart: 1,
      isEnabled: true,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'listAssetsByParentIds').mockResolvedValue([]);

    const releaseHold = vi.fn(async () => undefined);
    const modCheck = vi.fn(async () => {
      throw AppError.of({ code: 'MODEL_RATE_LIMITED', httpStatus: 429, retryable: true, message: 'rate limited' });
    });

    const svc = createKbManagementService({
      db: {} as dbModule.LingShuDb,
      modelRuntime: { moderation: { check: modCheck } } as never,
      meteringService: {
        estimateAndHold: vi.fn(async () => ({ holdId: 'hold_kb_429' })),
        releaseHold,
      } as never,
      tokenizer: { tokenizeForIndex: (s: string) => s } as never,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    } as never);

    const start = Date.now();
    await expect(svc.updateChunk(ctx, kbId, chunkId, { content: '新切片正文' })).rejects.toMatchObject({
      code: 'MODEL_RATE_LIMITED',
      httpStatus: 429,
    });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(releaseHold).toHaveBeenCalledTimes(1);
  });

  it('updateChunk Hold 心跳续期失败时触发 Fail-Close 阻断后续向量化与落库（P1-08）', async () => {
    vi.useFakeTimers();
    const ctx: TenantContext = {
      tenantId: 'ten_kb_hb' as TenantId,
      userId: 'usr_kb_1' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_kb_hb' as TraceId,
    };
    const kbId = 'kb_hb_1' as KbId;
    const chunkId = 'kpc_hb_1' as KbParentChunkId;

    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.kbRepository, 'findById').mockResolvedValue({
      id: kbId,
      tenantId: ctx.tenantId,
      scope: 'TENANT_GLOBAL',
      storeId: null,
      embeddingModelKey: 'emb.aliyun.text-embedding-v3',
      embeddingDimensions: 4,
      activeIndexVersion: 1,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'findParentChunkById').mockResolvedValue({
      id: chunkId,
      kbId,
      documentId: 'kdoc_1',
      docVersion: 1,
      chunkType: 'TEXT',
      content: '旧文本',
      sectionPath: [],
      pageStart: 1,
      isEnabled: true,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'listAssetsByParentIds').mockResolvedValue([]);

    const embedBatch = vi.fn();
    const releaseHold = vi.fn(async () => undefined);
    const modCheck = vi.fn(async () => {
      // 推进定时器 60s 触发 renewHold 心跳失败
      await vi.advanceTimersByTimeAsync(60_500);
      return {
        decision: 'pass',
        categories: [],
        meta: { invocationId: 'inv_1', modelKey: 'mod.aliyun.llm_query_moderation' },
        billingSummary: { points: 1, costCnyMicros: 10 },
      };
    });

    const svc = createKbManagementService({
      db: {} as dbModule.LingShuDb,
      modelRuntime: {
        moderation: { check: modCheck },
        embedding: { embedBatch },
      } as never,
      meteringService: {
        estimateAndHold: vi.fn(async () => ({ holdId: 'hold_kb_hb' })),
        renewHold: vi.fn(async () => {
          throw new Error('redis timeout');
        }),
        releaseHold,
      } as never,
      tokenizer: { tokenizeForIndex: (s: string) => s } as never,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    } as never);

    await expect(svc.updateChunk(ctx, kbId, chunkId, { content: '正文更新' })).rejects.toMatchObject({
      code: 'LEASE_LOST',
      httpStatus: 503,
    });
    expect(embedBatch).not.toHaveBeenCalled();
    expect(releaseHold).toHaveBeenCalledTimes(1);
  });

  it('updateChunk Hold 心跳续期返回 { renewed: false } 时同样触发 Fail-Close（P1-08 复评补强）', async () => {
    vi.useFakeTimers();
    const ctx: TenantContext = {
      tenantId: 'ten_kb_hb2' as TenantId,
      userId: 'usr_kb_1' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_kb_hb2' as TraceId,
    };
    const kbId = 'kb_hb_2' as KbId;
    const chunkId = 'kpc_hb_2' as KbParentChunkId;

    vi.spyOn(dbModule, 'withTenantTransaction').mockImplementation(async (_db, _tid, fn) => fn({} as never));
    vi.spyOn(dbModule.kbRepository, 'findById').mockResolvedValue({
      id: kbId,
      tenantId: ctx.tenantId,
      scope: 'TENANT_GLOBAL',
      storeId: null,
      embeddingModelKey: 'emb.aliyun.text-embedding-v3',
      embeddingDimensions: 4,
      activeIndexVersion: 1,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'findParentChunkById').mockResolvedValue({
      id: chunkId,
      kbId,
      documentId: 'kdoc_1',
      docVersion: 1,
      chunkType: 'TEXT',
      content: '旧文本',
      sectionPath: [],
      pageStart: 1,
      isEnabled: true,
    } as never);
    vi.spyOn(dbModule.kbDocumentRepository, 'listAssetsByParentIds').mockResolvedValue([]);

    const embedBatch = vi.fn();
    const releaseHold = vi.fn(async () => undefined);
    const modCheck = vi.fn(async () => {
      await vi.advanceTimersByTimeAsync(60_500);
      return {
        decision: 'pass',
        categories: [],
        meta: { invocationId: 'inv_1', modelKey: 'mod.aliyun.llm_query_moderation' },
        billingSummary: { points: 1, costCnyMicros: 10 },
      };
    });

    const svc = createKbManagementService({
      db: {} as dbModule.LingShuDb,
      modelRuntime: {
        moderation: { check: modCheck },
        embedding: { embedBatch },
      } as never,
      meteringService: {
        estimateAndHold: vi.fn(async () => ({ holdId: 'hold_kb_hb2' })),
        renewHold: vi.fn(async () => ({ renewed: false, status: 'EXPIRED', reason: 'NON_HELD_STATUS' })),
        releaseHold,
      } as never,
      tokenizer: { tokenizeForIndex: (s: string) => s } as never,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
    } as never);

    await expect(svc.updateChunk(ctx, kbId, chunkId, { content: '正文更新2' })).rejects.toMatchObject({
      code: 'LEASE_LOST',
      httpStatus: 503,
    });
    expect(embedBatch).not.toHaveBeenCalled();
    expect(releaseHold).toHaveBeenCalledTimes(1);
  });
});
