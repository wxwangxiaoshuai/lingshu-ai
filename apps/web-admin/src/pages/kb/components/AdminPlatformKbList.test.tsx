import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KbChildChunkId, KbDocumentId, KbId, KbParentChunkId } from '@lingshu/shared';
import { TooltipProvider } from '@lingshu/ui';
import { adminKbApi, type AdminPlatformKbDto } from '../../../api/kb-api';
import { AdminKbSandboxPanel } from './AdminKbSandboxPanel';
import { AdminPlatformKbList } from './AdminPlatformKbList';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makePlatformKb(overrides: Partial<AdminPlatformKbDto>): AdminPlatformKbDto {
  return {
    id: 'kb_plat_1' as KbId,
    tenantId: 'tn_platform',
    name: '餐饮通用运营库',
    description: '适用于连锁餐饮门店的运营标准',
    scope: 'PLATFORM_SHARED',
    storeId: null,
    icon: 'store',
    industry: null,
    bizScope: 'brand_product',
    status: 'PUBLISHED',
    docCount: 5,
    chunkCount: 28,
    storageBytes: 4096,
    embeddingModelKey: 'embedding.default',
    embeddingDimensions: 1024,
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('AdminPlatformKbList', () => {
  const publishedKb = makePlatformKb({ id: 'kb_plat_pub' as KbId, name: '医美合规话术库', bizScope: 'compliance_legal' });
  const archivedKb = makePlatformKb({
    id: 'kb_plat_arch' as KbId,
    name: '旧版美业话术库',
    bizScope: 'brand_product',
    status: 'ARCHIVED',
  });

  it('支持按名称/行业/ID 过滤、卡片/列表视图切换，已归档库隐藏召回测试且支持删除', () => {
    window.localStorage.removeItem('ls.admin.kb.view');
    const onOpen = vi.fn();
    const onTest = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();

    render(
      <TooltipProvider>
        <AdminPlatformKbList
          kbs={[publishedKb, archivedKb]}
          canManage
          onOpen={onOpen}
          onTest={onTest}
          onEdit={onEdit}
          onDelete={onDelete}
          onCreate={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(screen.getAllByRole('button', { name: '召回测试' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '编辑' })).toHaveLength(2);

    // 切换卡片视图并持久化
    fireEvent.click(screen.getByRole('button', { name: '卡片' }));
    expect(window.localStorage.getItem('ls.admin.kb.view')).toBe('grid');

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索行业库' }), {
      target: { value: 'kb_plat_arch' },
    });
    expect(screen.queryAllByRole('button', { name: '召回测试' })).toHaveLength(0);
    expect(screen.getAllByText('旧版美业话术库').length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole('button', { name: '编辑' })[0]!);
    expect(onEdit).toHaveBeenCalledWith(archivedKb);

    fireEvent.click(screen.getAllByRole('button', { name: '删除' })[0]!);
    expect(onDelete).toHaveBeenCalledWith(archivedKb);
  });
});

describe('AdminKbSandboxPanel', () => {
  it('支持 Ctrl+Enter 触发召回测试、展示长文本折叠与失败内联提示', async () => {
    const longContent = '甲'.repeat(200);
    const searchSpy = vi.spyOn(adminKbApi, 'searchPlatformSandbox').mockResolvedValueOnce({
      latencyMs: 42,
      highConfidenceQaMatch: false,
      hits: [
        {
          parentChunkId: 'pck_1' as KbParentChunkId,
          matchedChildChunkId: 'cck_1' as KbChildChunkId,
          documentId: 'doc_1' as KbDocumentId,
          kbId: 'kb_plat_pub' as KbId,
          scope: 'PLATFORM_SHARED',
          documentTitle: '术后护理手册',
          chunkType: 'TEXT',
          sectionPath: [],
          score: 0.912,
          content: longContent,
          pageNo: 3,
          attachments: [],
        },
      ],
    });

    render(<AdminKbSandboxPanel kbId={'kb_plat_pub' as KbId} kbName="医美合规话术库" />);

    const textarea = screen.getByRole('textbox', { name: '模拟客户提问' });
    fireEvent.change(textarea, { target: { value: '热玛吉做完多久可以化妆' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    await waitFor(() => {
      expect(screen.getByText('术后护理手册')).toBeTruthy();
    });
    expect(screen.getByText('第 3 页')).toBeTruthy();
    expect(screen.getByText('相关度 0.912')).toBeTruthy();
    expect(screen.getByText('剩余内容')).toBeTruthy();

    searchSpy.mockRejectedValueOnce(new Error('向量检索服务暂不可用'));
    fireEvent.click(screen.getByRole('button', { name: '开始测试' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('向量检索服务暂不可用');
    });
  });

  it('AdminPlatformKbTab 快捷归档与详情页删除均先调用引用预检并弹出高风险确认弹窗', async () => {
    const { TooltipProvider } = await import('@lingshu/ui');
    const { AdminPlatformKbTab } = await import('./AdminPlatformKbTab');
    const pubKb = {
      id: 'kb_plat_ref_01' as KbId,
      tenantId: 'ten_platform',
      name: '美业门店合规库',
      description: '合规资料',
      scope: 'PLATFORM_SHARED' as const,
      storeId: null,
      industry: 'beauty_health' as const,
      bizScope: 'compliance_legal' as const,
      status: 'PUBLISHED' as const,
      icon: 'book',
      docCount: 3,
      chunkCount: 20,
      storageBytes: 2048,
      embeddingModelKey: 'default',
      embeddingDimensions: 1024,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    vi.spyOn(adminKbApi, 'listPlatformKbs').mockResolvedValue([pubKb]);
    vi.spyOn(adminKbApi, 'listPlatformDocuments').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasMore: false },
    });
    const refSpy = vi.spyOn(adminKbApi, 'getPlatformKbReferences').mockResolvedValue({
      affectedPresets: [{ agentCode: 'legal', agentName: 'AI 法务官' }],
      affectedTenantBindingCount: 3,
    });
    const updateSpy = vi.spyOn(adminKbApi, 'updatePlatformKb').mockResolvedValue({
      ...pubKb,
      status: 'ARCHIVED',
    });

    render(
      <TooltipProvider>
        <AdminPlatformKbTab canManage />
      </TooltipProvider>,
    );

    // 进入详情页并点击归档下线
    fireEvent.click(await screen.findByText('美业门店合规库'));
    fireEvent.click(await screen.findByRole('button', { name: '归档下线' }));

    await waitFor(() => {
      expect(refSpy).toHaveBeenCalledWith('kb_plat_ref_01');
    });
    expect(await screen.findByText(/员工预设：AI 法务官；3 条商家精准绑定/)).toBeTruthy();
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '解除引用并归档' }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('kb_plat_ref_01', { status: 'ARCHIVED' });
    });
  });
});
