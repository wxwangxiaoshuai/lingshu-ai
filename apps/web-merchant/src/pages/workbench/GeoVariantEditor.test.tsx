import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { GeoSyndicateItemDto, UserRole } from '@lingshu/shared';
import { GeoVariantEditor } from './GeoVariantEditor';

let mockReadOnly = false;
let mockRole: UserRole | null = 'tenant_owner';

vi.mock('../../session/merchant-session', () => ({
  useMerchantReadOnly: () => mockReadOnly,
  useMerchantSession: () => ({
    user: mockRole ? { id: 'usr_1', role: mockRole } : null,
    currentStoreId: 'str_a',
  }),
}));

vi.mock('../../api/geo-api', () => ({
  geoApi: {
    updateVariant: vi.fn(),
    regenerateInfoCards: vi.fn(),
    submitBacklink: vi.fn(),
  },
}));

vi.mock('../../api/file-api', () => ({
  previewUploadedFile: vi.fn(async () => 'blob:mock'),
}));

vi.mock('../../hooks/use-file-upload', () => ({
  useFileUpload: () => vi.fn(),
}));

const sampleItem: GeoSyndicateItemDto = {
  id: 'gsc_wb_1',
  keywordId: 'gk_1',
  channel: 'XIAOHONGSHU',
  publishMode: 'AUTO_DRAFT',
  title: '工作台文章精修测试',
  summary: '摘要',
  bodyMarkdown: '正文内容',
  complianceState: 'PASS',
  publishStatus: 'DRAFT',
  publishedUrl: null,
  desktopExecutionId: null,
  softAttributionCode: null,
  updatedAt: '2026-12-28T00:00:00.000Z',
};

describe('GeoVariantEditor 只读态与 content.generate 权限门禁回归 (C-03)', () => {
  beforeEach(() => {
    mockReadOnly = false;
    mockRole = 'tenant_owner';
  });

  afterEach(() => {
    cleanup();
  });

  it('订阅冻结只读态时隐藏「我要改文字」「从门店素材库选图」「重新生成配图卡」', () => {
    mockReadOnly = true;
    mockRole = 'tenant_owner';

    render(<GeoVariantEditor item={sampleItem} onSaved={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText('工作台文章精修测试')).toBeTruthy();
    expect(screen.queryByText('我要改文字')).toBeNull();
    expect(screen.queryByRole('button', { name: '从门店素材库选图' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新生成配图卡' })).toBeNull();
  });

  it('无 content.generate 权限时隐藏全部写操作按钮', () => {
    mockReadOnly = false;
    mockRole = 'platform_admin';

    render(<GeoVariantEditor item={sampleItem} onSaved={vi.fn()} onClose={vi.fn()} />);

    expect(screen.queryByText('我要改文字')).toBeNull();
    expect(screen.queryByRole('button', { name: '从门店素材库选图' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重新生成配图卡' })).toBeNull();
  });

  it('有 content.generate 权限且非只读时允许进入编辑与选图', () => {
    mockReadOnly = false;
    mockRole = 'store_operator';

    render(<GeoVariantEditor item={sampleItem} onSaved={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText('我要改文字')).toBeTruthy();
    expect(screen.getByRole('button', { name: '从门店素材库选图' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '重新生成配图卡' })).toBeTruthy();
  });
});
