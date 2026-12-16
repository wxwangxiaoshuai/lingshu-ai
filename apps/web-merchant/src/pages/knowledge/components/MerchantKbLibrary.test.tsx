import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KbId, StoreId } from '@lingshu/shared';
import type { MerchantKbDto } from '../../../api/kb-api';
import { MerchantKbLibrary } from './MerchantKbLibrary';

afterEach(cleanup);

function makeKb(overrides: Partial<MerchantKbDto>): MerchantKbDto {
  return {
    id: 'kb_001' as KbId,
    tenantId: 'tn_001',
    name: '品牌话术库',
    description: '标准客服应答规范',
    scope: 'TENANT_GLOBAL',
    storeId: null,
    icon: 'faq',
    industry: null,
    bizScope: 'service_faq',
    status: 'ACTIVE',
    docCount: 0,
    chunkCount: 0,
    storageBytes: 0,
    embeddingModelKey: 'embedding.default',
    embeddingDimensions: 1024,
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('MerchantKbLibrary', () => {
  const ownEmptyKb = makeKb({ id: 'kb_own_1' as KbId, name: '门店售后规范', bizScope: 'service_faq', docCount: 0 });
  const storeKb = makeKb({
    id: 'kb_store_1' as KbId,
    name: '静安店价目表',
    scope: 'STORE_SCOPED',
    storeId: 'st_jingan' as StoreId,
    bizScope: 'brand_product',
    docCount: 3,
    chunkCount: 12,
  });
  const mountedKb = makeKb({
    id: 'kb_plat_1' as KbId,
    tenantId: 'tn_platform',
    name: '医美合规行业库',
    scope: 'PLATFORM_SHARED',
    bizScope: 'compliance_legal',
    status: 'PUBLISHED',
    docCount: 8,
    chunkCount: 45,
  });

  const baseProps = {
    kbs: [ownEmptyKb, storeKb, mountedKb],
    mountedIds: new Set<string>([mountedKb.id]),
    storeNameMap: { st_jingan: '静安旗舰店' },
    roleCtx: { role: 'tenant_owner' as const, storeCount: 2, currentStoreId: 'st_jingan' as StoreId },
    onOpen: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    onUnmount: vi.fn(),
  };

  it('按名称、标签、门店和 ID 过滤知识库，无结果时支持一键清除搜索', () => {
    render(<MerchantKbLibrary {...baseProps} />);

    const search = screen.getByRole('searchbox', { name: '搜索知识库' });
    fireEvent.change(search, { target: { value: '静安旗舰店' } });
    expect(screen.getByText('静安店价目表')).toBeTruthy();
    expect(screen.queryByText('门店售后规范')).toBeNull();

    fireEvent.change(search, { target: { value: '不存在的关键词' } });
    expect(screen.getByText('没有匹配的知识库')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByText('门店售后规范')).toBeTruthy();
    expect(screen.getByText('医美合规行业库')).toBeTruthy();
  });

  it('空库显示添加资料、有文档显示查看资料，且仅允许挂载权限角色取消挂载', () => {
    const { rerender } = render(<MerchantKbLibrary {...baseProps} />);
    expect(screen.getByRole('button', { name: '添加资料' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: '查看资料' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: '取消挂载' })).toBeTruthy();

    rerender(
      <MerchantKbLibrary
        {...baseProps}
        roleCtx={{ role: 'store_manager', storeCount: 2, currentStoreId: 'st_jingan' as StoreId }}
      />,
    );
    expect(screen.queryByRole('button', { name: '取消挂载' })).toBeNull();
  });

  it('支持卡片与列表双视图切换并持久化选择', () => {
    window.localStorage.removeItem('ls.merchant.kb.view');
    render(<MerchantKbLibrary {...baseProps} />);
    expect(screen.getByRole('button', { name: '卡片', pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(screen.getByRole('button', { name: '列表', pressed: true })).toBeTruthy();
    expect(window.localStorage.getItem('ls.merchant.kb.view')).toBe('list');
  });

  it('KbFormModal 将已绑定知识库切换为已归档保存时，先调用 getKbReferences 并弹出高风险确认弹窗', async () => {
    const { MemoryRouter } = await import('react-router');
    const { waitFor } = await import('@testing-library/react');
    const { merchantKbApi } = await import('../../../api/kb-api');
    const { KbFormModal } = await import('./KbFormModal');

    const editingKb = {
      id: 'kb_own_ref_01' as KbId,
      tenantId: 'ten_01',
      name: '门店爆款价目表',
      description: '价格资料',
      scope: 'TENANT_GLOBAL' as const,
      storeId: null,
      industry: null,
      bizScope: 'brand_product' as const,
      status: 'ACTIVE' as const,
      icon: 'book',
      docCount: 5,
      chunkCount: 18,
      storageBytes: 1024,
      embeddingModelKey: 'default',
      embeddingDimensions: 1024,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const refSpy = vi.spyOn(merchantKbApi, 'getKbReferences').mockResolvedValue({
      affectedAgents: [{ agentCode: 'acquisition', agentName: 'AI 获客官' }],
    });
    const updateSpy = vi.spyOn(merchantKbApi, 'updateKb').mockResolvedValue({
      ...editingKb,
      status: 'ARCHIVED',
    });

    render(
      <MemoryRouter>
        <KbFormModal
          open
          onOpenChange={vi.fn()}
          editingKb={editingKb}
          roleCtx={{ role: 'tenant_owner', currentStoreId: null, storeCount: 1 }}
          stores={[]}
          onSaved={vi.fn()}
        />
      </MemoryRouter>,
    );

    // 切换状态为 ARCHIVED
    const statusTrigger = screen.getByLabelText('状态');
    fireEvent.click(statusTrigger);
    fireEvent.click(await screen.findByText('已归档（停止检索）'));

    fireEvent.click(screen.getByRole('button', { name: '保存更改' }));
    await waitFor(() => {
      expect(refSpy).toHaveBeenCalledWith('kb_own_ref_01');
    });
    expect(await screen.findByText(/AI 获客官/)).toBeTruthy();
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '解除绑定并归档' }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        'kb_own_ref_01',
        expect.objectContaining({ status: 'ARCHIVED' }),
      );
    });
  });
});
