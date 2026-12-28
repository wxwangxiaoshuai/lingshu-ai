import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { GeoSyndicateItemDto } from '@lingshu/shared';
import { GeoVariantReviewPane } from './GeoVariantReviewPane';

const updateVariantMock = vi.fn();
const uploadMock = vi.fn();

vi.mock('../../api/geo-api', () => ({
  geoApi: {
    updateVariant: (...args: unknown[]) => updateVariantMock(...args),
    regenerateInfoCards: vi.fn(),
    submitBacklink: vi.fn(),
  },
}));

vi.mock('../../api/file-api', () => ({
  previewUploadedFile: vi.fn(async () => 'blob:mock'),
}));

vi.mock('../../hooks/use-file-upload', () => ({
  useFileUpload: () => uploadMock,
}));

vi.mock('./GeoAnchorMedia', () => ({
  AssetLibraryPicker: ({ onPick }: { onPick: (asset: { id: string; title: string }) => void }) => (
    <button type="button" onClick={() => onPick({ id: 'ast_store_1', title: '门店门头实拍' })}>
      选择门店门头实拍
    </button>
  ),
}));

const sampleItem: GeoSyndicateItemDto = {
  id: 'gsc_review_1',
  keywordId: 'gk_1',
  channel: 'XIAOHONGSHU',
  publishMode: 'AUTO_DRAFT',
  title: '春熙路宝藏咖啡店实测',
  summary: '真实体验分享',
  bodyMarkdown: '手冲豆子很新鲜，环境安静适合办公。',
  complianceState: 'PASS',
  publishStatus: 'DRAFT',
  publishedUrl: null,
  desktopExecutionId: null,
  softAttributionCode: null,
  mediaFileIds: [],
  updatedAt: '2026-12-28T00:00:00.000Z',
};

describe('GeoVariantReviewPane 预览态配图修改保存回归 (C-02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        blob: async () => new Blob(['img'], { type: 'image/png' }),
      })),
    );
    uploadMock.mockResolvedValue({
      fileId: 'fil_uploaded_01',
      name: '门店门头实拍.png',
      sizeBytes: 3,
      mimeType: 'image/png',
    });
    updateVariantMock.mockResolvedValue({
      data: {
        content: {
          ...sampleItem,
          mediaFileIds: ['fil_uploaded_01'],
          updatedAt: '2026-12-28T01:00:00.000Z',
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('默认预览态从门店素材库选图后立即显示「保存修改并重检」并提交最新 mediaFileIds', async () => {
    const onItemUpdated = vi.fn();
    render(
      <GeoVariantReviewPane
        item={sampleItem}
        storeId="str_a"
        edit
        publish={false}
        onItemUpdated={onItemUpdated}
      />,
    );

    // 默认在预览态且未改图时不显示保存按钮
    expect(screen.queryByRole('button', { name: '保存修改并重检' })).toBeNull();

    // 在预览态打开素材库并选图
    fireEvent.click(screen.getByRole('button', { name: '从门店素材库选图' }));
    fireEvent.click(await screen.findByRole('button', { name: '选择门店门头实拍' }));

    // 选图完成后回到审稿面板，预览态即展示保存按钮
    const saveBtn = await screen.findByRole('button', { name: '保存修改并重检' });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(updateVariantMock).toHaveBeenCalledWith(
        'gsc_review_1',
        expect.objectContaining({
          mediaFileIds: ['fil_uploaded_01'],
          mediaSource: 'UPLOADED',
          expectedUpdatedAt: '2026-12-28T00:00:00.000Z',
        }),
      );
    });
    expect(onItemUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ mediaFileIds: ['fil_uploaded_01'] }),
    );
  });
});
