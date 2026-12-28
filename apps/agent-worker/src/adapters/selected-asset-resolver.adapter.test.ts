import { describe, expect, it, vi } from 'vitest';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import type { LingShuDb } from '@lingshu/db';
import {
  createLogger,
  IdFactory,
  WORKBENCH_MAX_VISION_ASSETS,
  type AssetId,
  type FileId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';

const mockFindAssetsByIds = vi.fn();

vi.mock('@lingshu/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lingshu/db')>();
  return {
    ...actual,
    withTenantTransaction: async (_db: unknown, _tenantId: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
    findAssetsByIds: (...args: unknown[]) => mockFindAssetsByIds(...args),
  };
});

import { createSelectedAssetResolverAdapter } from './selected-asset-resolver.adapter.js';

describe('SelectedAssetResolverAdapter (AC-05)', () => {
  const logger = createLogger('test:selected-asset-resolver', 'silent');
  const tenantId = 'tn_test_920' as TenantId;
  const storeA = 'st_a' as StoreId;
  const storeB = 'st_b' as StoreId;
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: 'usr_920' as UserId,
    role: 'store_operator',
    storeId: storeA,
  };

  function makeAssetRow(overrides: Record<string, unknown>) {
    return {
      id: 'ast_1',
      title: '门店实拍图',
      description: '',
      tags: ['实拍'],
      semanticTags: ['门头'],
      mediaType: 'IMAGE',
      mimeType: 'image/jpeg',
      status: 'ACTIVE',
      analysis: 'READY',
      light: 'PASS',
      scope: 'BRAND_SHARED',
      storeId: null,
      shotRole: 'HOOK',
      aspectRatio: '16:9',
      durationMs: null,
      sizeBytes: 1024,
      fileId: 'fil_1',
      coverFileId: null,
      aiSummary: '干净明亮的门店实景',
      ocrText: null,
      transcript: null,
      ...overrides,
    };
  }

  it('视觉开启时：6项素材（5图+1视频含WARNING）全量注入元数据，图片按顺序截断至前4张', async () => {
    const ids = ['ast_1', 'ast_2', 'ast_3', 'ast_4', 'ast_5', 'ast_6'] as AssetId[];
    mockFindAssetsByIds.mockResolvedValueOnce([
      makeAssetRow({ id: 'ast_1', title: '图1-门头', fileId: 'fil_1', light: 'WARNING' }),
      makeAssetRow({ id: 'ast_2', title: '图2-内景', fileId: 'fil_2' }),
      makeAssetRow({ id: 'ast_3', title: '图3-海报', fileId: 'fil_3' }),
      makeAssetRow({ id: 'ast_4', title: '图4-产品', fileId: 'fil_4' }),
      makeAssetRow({ id: 'ast_5', title: '图5-细节', fileId: 'fil_5' }),
      makeAssetRow({ id: 'ast_6', title: '视频6-探店', mediaType: 'VIDEO', fileId: 'fil_6', durationMs: 18_000 }),
    ]);

    const getSignedReadUrl = vi.fn(async (_tid: TenantId, fid: FileId) => ({
      url: `https://cos.example.com/${fid}`,
      expiresAt: new Date().toISOString(),
    }));

    const adapter = createSelectedAssetResolverAdapter({
      db: {} as LingShuDb,
      fileQueryPort: { getSignedReadUrl } as unknown as FileQueryPort,
      logger,
    });

    const result = await adapter.resolve({
      ctx,
      assetIds: ids,
      supportsVision: true,
      maxVisionImages: WORKBENCH_MAX_VISION_ASSETS,
    });

    expect(result.visionImages).toHaveLength(4);
    expect(result.visionImages.map((v) => v.imageUrl)).toEqual([
      'https://cos.example.com/fil_1',
      'https://cos.example.com/fil_2',
      'https://cos.example.com/fil_3',
      'https://cos.example.com/fil_4',
    ]);
    expect(result.contextBlock).toContain('assetId=ast_1');
    expect(result.contextBlock).toContain('合规提醒');
    expect(result.contextBlock).toContain('assetId=ast_5');
    expect(result.contextBlock).toContain('assetId=ast_6');
    expect(result.contextBlock).toContain('18秒');
    expect(result.contextBlock).toContain('sys_assets');
  });

  it('纯文本模型时：不拉取视觉URL，仍完整注入全部元数据上下文', async () => {
    const ids = ['ast_1', 'ast_2'] as AssetId[];
    mockFindAssetsByIds.mockResolvedValueOnce([
      makeAssetRow({ id: 'ast_1', title: '门店图1', fileId: 'fil_1' }),
      makeAssetRow({ id: 'ast_2', title: '音频2', mediaType: 'AUDIO', fileId: 'fil_2', transcript: '欢迎光临' }),
    ]);
    const getSignedReadUrl = vi.fn();

    const adapter = createSelectedAssetResolverAdapter({
      db: {} as LingShuDb,
      fileQueryPort: { getSignedReadUrl } as unknown as FileQueryPort,
      logger,
    });

    const result = await adapter.resolve({
      ctx,
      assetIds: ids,
      supportsVision: false,
      maxVisionImages: WORKBENCH_MAX_VISION_ASSETS,
    });

    expect(getSignedReadUrl).not.toHaveBeenCalled();
    expect(result.visionImages).toHaveLength(0);
    expect(result.contextBlock).toContain('门店图1');
    expect(result.contextBlock).toContain('欢迎光临');
  });

  it('执行前瞬间被删除、合规下线或跨店素材被过滤并如实标注，单张图片签名失败不阻断', async () => {
    const ids = ['ast_ok', 'ast_trashed', 'ast_blocked', 'ast_other_store', 'ast_sign_fail'] as AssetId[];
    mockFindAssetsByIds.mockResolvedValueOnce([
      makeAssetRow({ id: 'ast_ok', title: '正常图', fileId: 'fil_ok' }),
      makeAssetRow({ id: 'ast_trashed', title: '已删图', status: 'TRASHED', fileId: 'fil_t' }),
      makeAssetRow({ id: 'ast_blocked', title: '违规图', light: 'BLOCKED', fileId: 'fil_b' }),
      makeAssetRow({ id: 'ast_other_store', title: '别店图', scope: 'STORE_ONLY', storeId: storeB, fileId: 'fil_o' }),
      makeAssetRow({ id: 'ast_sign_fail', title: '签名失败图', fileId: 'fil_fail' }),
    ]);

    const getSignedReadUrl = vi.fn(async (_tid: TenantId, fid: FileId) => {
      if (fid === ('fil_fail' as FileId)) throw new Error('COS timeout');
      return { url: `https://cos.example.com/${fid}`, expiresAt: new Date().toISOString() };
    });

    const adapter = createSelectedAssetResolverAdapter({
      db: {} as LingShuDb,
      fileQueryPort: { getSignedReadUrl } as unknown as FileQueryPort,
      logger,
    });

    const result = await adapter.resolve({
      ctx,
      assetIds: ids,
      supportsVision: true,
      maxVisionImages: WORKBENCH_MAX_VISION_ASSETS,
    });

    expect(result.visionImages).toHaveLength(1);
    expect(result.visionImages[0]?.imageUrl).toBe('https://cos.example.com/fil_ok');
    expect(result.contextBlock).toContain('正常图');
    expect(result.contextBlock).toContain('签名失败图');
    expect(result.contextBlock).toContain('[已失效] assetId=ast_trashed');
    expect(result.contextBlock).toContain('[已合规下线] assetId=ast_blocked');
    expect(result.contextBlock).toContain('[已失效] assetId=ast_other_store');
    expect(result.contextBlock).not.toContain('违规图');
    expect(result.contextBlock).not.toContain('别店图');
  });
});
