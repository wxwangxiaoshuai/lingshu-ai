import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetId, AssetView, StoreId } from '@lingshu/shared';
import { WorkbenchUserBubble } from '@lingshu/ui';
import { WorkbenchAssetPickerModal } from './WorkbenchAssetPickerModal';

const mockMerchantFetch = vi.fn();

vi.mock('../../api-client', () => ({
  merchantFetch: (...args: unknown[]) => mockMerchantFetch(...args),
}));

function makeAssetView(overrides: Omit<Partial<AssetView>, 'id'> & { id: string; title: string }): AssetView {
  return {
    revision: 1,
    description: '',
    tags: [],
    semanticTags: [],
    mediaType: 'IMAGE',
    mimeType: 'image/jpeg',
    source: 'WEB_UPLOAD',
    status: 'ACTIVE',
    analysis: 'READY',
    light: 'PASS',
    scope: 'BRAND_SHARED',
    storeId: null,
    shotRole: 'GENERAL',
    aspectRatio: '16:9',
    durationMs: null,
    sizeBytes: 2048,
    transcript: null,
    usageCount: 0,
    leads: 0,
    trashUntil: null,
    createdAt: '2026-12-28T00:00:00.000Z',
    ...overrides,
    id: overrides.id as AssetId,
  };
}

describe('Feature 920 工作台素材库挑选弹窗与历史气泡', () => {
  beforeEach(() => {
    mockMerchantFetch.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('AC-01：对接真实 /api/v1/merchant/assets（limit=24&status=ACTIVE），过滤 BLOCKED，多选回显并确认', async () => {
    mockMerchantFetch.mockResolvedValue({
      items: [
        makeAssetView({ id: 'ast_1', title: '春季门店门头实拍' }),
        makeAssetView({ id: 'ast_2', title: '周末买一送一海报', light: 'WARNING' }),
        makeAssetView({ id: 'ast_blocked', title: '违规广告素材', light: 'BLOCKED' }),
      ],
      nextCursor: null,
      hasMore: false,
    });

    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <WorkbenchAssetPickerModal
        open={true}
        initialSelected={[]}
        currentStoreId={'st_main' as StoreId}
        isSingleStore={false}
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('春季门店门头实拍')).toBeTruthy();
    });

    expect(mockMerchantFetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/merchant/assets?limit=24&status=ACTIVE&storeId=st_main'),
    );
    expect(screen.queryByText('违规广告素材')).toBeNull();
    expect(screen.getByText('需留意')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: /春季门店门头实拍/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /周末买一送一海报/ }));

    expect(screen.getByText('已选 2/6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认选用（2）' }));

    expect(onConfirm).toHaveBeenCalledWith([
      { assetId: 'ast_1', title: '春季门店门头实拍', mediaType: 'IMAGE', light: 'PASS' },
      { assetId: 'ast_2', title: '周末买一送一海报', mediaType: 'IMAGE', light: 'WARNING' },
    ]);
    expect(onClose).toHaveBeenCalled();
  });

  it('AC-02：最多选择 6 项素材，满 6 项后点击第 7 项不追加', async () => {
    mockMerchantFetch.mockResolvedValue({
      items: Array.from({ length: 7 }, (_, i) =>
        makeAssetView({ id: `ast_${i + 1}`, title: `门店素材${i + 1}` }),
      ),
      nextCursor: null,
      hasMore: false,
    });

    const onConfirm = vi.fn();
    render(
      <WorkbenchAssetPickerModal
        open={true}
        initialSelected={[]}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('门店素材7')).toBeTruthy();
    });

    for (let i = 1; i <= 7; i += 1) {
      fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`门店素材${i}`) }));
    }

    expect(screen.getByText('已选 6/6')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认选用（6）' }));
    expect(onConfirm.mock.calls[0]?.[0]).toHaveLength(6);
  });

  it('首屏请求失败时只展示重试，不叠加空素材提示', async () => {
    mockMerchantFetch.mockRejectedValue(new Error('网络异常，请稍后重试'));

    render(
      <WorkbenchAssetPickerModal
        open={true}
        initialSelected={[]}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onGoToAssets={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('网络异常，请稍后重试')).toBeTruthy();
    });

    expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    expect(screen.queryByText('素材库里还没有可用素材')).toBeNull();
    expect(screen.queryByText('没有找到匹配的素材')).toBeNull();
    expect(screen.queryByRole('button', { name: '前往素材库' })).toBeNull();
  });

  it('首屏成功且无素材时展示空素材引导，不展示重试', async () => {
    mockMerchantFetch.mockResolvedValue({
      items: [],
      nextCursor: null,
      hasMore: false,
    });

    render(
      <WorkbenchAssetPickerModal
        open={true}
        initialSelected={[]}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onGoToAssets={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('素材库里还没有可用素材')).toBeTruthy();
    });

    expect(screen.getByRole('button', { name: '前往素材库' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '重新加载' })).toBeNull();
  });

  it('首屏失败后点击重新加载可恢复素材列表', async () => {
    mockMerchantFetch
      .mockRejectedValueOnce(new Error('网络异常，请稍后重试'))
      .mockResolvedValueOnce({
        items: [makeAssetView({ id: 'ast_retry', title: '重试后加载的门头图' })],
        nextCursor: null,
        hasMore: false,
      });

    render(
      <WorkbenchAssetPickerModal
        open={true}
        initialSelected={[]}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));

    await waitFor(() => {
      expect(screen.getByText('重试后加载的门头图')).toBeTruthy();
    });

    expect(screen.queryByText('网络异常，请稍后重试')).toBeNull();
    expect(screen.queryByText('素材库里还没有可用素材')).toBeNull();
  });

  it('AC-06：WorkbenchUserBubble 正常渲染有效素材并支持点击预览，已移除/已下线降级为灰态禁用', () => {
    const onPreviewAsset = vi.fn();
    render(
      <WorkbenchUserBubble
        content="帮我写小红书"
        selectedAssets={[
          { assetId: 'ast_ok', title: '正常实拍图', mediaType: 'IMAGE', light: 'PASS', thumbUrl: '/preview/ok' },
          { assetId: 'ast_del', title: '已移除素材', mediaType: 'IMAGE', unavailableReason: 'DELETED' },
          { assetId: 'ast_blk', title: '已下线素材', mediaType: 'VIDEO', unavailableReason: 'BLOCKED' },
        ]}
        onPreviewAsset={onPreviewAsset}
      />,
    );

    const okBtn = screen.getByRole('button', { name: '预览素材 正常实拍图' });
    const delBtn = screen.getByRole('button', { name: '已移除素材' });
    const blkBtn = screen.getByRole('button', { name: '已下线素材' });

    expect((delBtn as HTMLButtonElement).disabled).toBe(true);
    expect((blkBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(okBtn);
    expect(onPreviewAsset).toHaveBeenCalledWith('ast_ok');
  });
});
