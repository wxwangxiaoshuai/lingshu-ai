import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssetView } from '@lingshu/shared';
import { LibraryAnchor, LibraryCapacity, LibraryCard, LibraryDrop, LibraryPreview } from './media-library.js';

afterEach(cleanup);

const sampleAsset = {
  id: 'ast_01HQTEST0000000000000001' as AssetView['id'],
  revision: 1,
  title: '新品拿铁拉花特写',
  description: '门店实拍',
  tags: ['新品', '特写'],
  semanticTags: ['饮品', '慢动作'],
  mediaType: 'IMAGE',
  mimeType: 'image/jpeg',
  source: 'WEB_UPLOAD',
  status: 'ACTIVE',
  analysis: 'READY',
  light: 'BLOCKED',
  complianceHits: [
    {
      field: 'title',
      matchedText: '全网第一',
      severity: 'BLOCK',
      category: 'ABSOLUTE',
      legalBasis: '广告法第九条',
      suggestedReplacement: '门店人气',
    },
  ],
  scope: 'BRAND_SHARED',
  storeId: null,
  shotRole: 'DEMO',
  aspectRatio: '9:16',
  durationMs: null,
  sizeBytes: 2 * 1024 ** 2,
  aiSummary: '画面清晰',
  ocrText: null,
  transcript: null,
  usageCount: 3,
  leads: 5,
  trashUntil: null,
  createdAt: new Date().toISOString(),
} satisfies AssetView;

describe('media-library 组件套件', () => {
  it('LibraryDrop 上传热区按内容撑开', () => {
    render(<LibraryDrop choose={() => undefined} disabled={false} trial={false} />);
    const drop = screen.getByRole('button', { name: /拖放文件到这里/ });
    expect(drop.className).toContain('h-auto');
    expect(drop.className).toContain('flex-col');
    expect(screen.getByText('图片 ≤ 20 MB')).toBeTruthy();
  });

  it('LibraryCapacity 点击展开存储空间明细浮层并触发快捷操作', () => {
    const onOpenTrash = vi.fn();
    render(
      <LibraryCapacity
        quota={{
          usedBytes: 8.6 * 1024 ** 3,
          quotaBytes: 10 * 1024 ** 3,
          archivedBytes: 1.1 * 1024 ** 3,
          trashedBytes: 1.7 * 1024 ** 3,
        }}
        onOpenTrash={onOpenTrash}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '查看存储空间明细' }));
    expect(screen.getByText('存储空间明细')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清理回收站' }));
    expect(onOpenTrash).toHaveBeenCalledOnce();
  });

  it('LibraryCard 展示锚点徽标、区分手动与 AI 标签及 +N 溢出', () => {
    render(
      <LibraryCard
        asset={sampleAsset}
        url="/preview"
        onOpen={() => undefined}
        anchorLabel="主推产品"
        storeName="静安寺店"
        shotRoleLabel="产品展示"
      />,
    );
    expect(screen.getByText('主推产品')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByText('静安寺店 · 产品展示')).toBeTruthy();
  });

  it('LibraryAnchor 紧凑胶囊态支持点击筛选与独立管理按钮', () => {
    const onClick = vi.fn();
    const onManage = vi.fn();
    render(
      <LibraryAnchor
        compact
        count={2}
        label="品牌 Logo"
        title="主Logo"
        selected={false}
        manage
        onClick={onClick}
        onManage={onManage}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '品牌 Logo，已配 2 条' }));
    expect(onClick).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '管理品牌 Logo' }));
    expect(onManage).toHaveBeenCalledOnce();
  });

  it('LibraryPreview 支持左右翻页按钮、键盘导航与合规建议一键采纳', () => {
    const onPrev = vi.fn();
    const onNext = vi.fn();
    const onAdopt = vi.fn();
    render(
      <LibraryPreview
        asset={sampleAsset}
        url="/preview"
        onClose={() => undefined}
        stepIndex={1}
        stepTotal={5}
        onPrev={onPrev}
        onNext={onNext}
        onAdoptReplacement={onAdopt}
      />,
    );
    expect(screen.getByText('2 / 5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下一张素材' }));
    expect(onNext).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(onPrev).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '一键采纳替换' }));
    expect(onAdopt).toHaveBeenCalledWith(sampleAsset.complianceHits[0]);
  });
});
