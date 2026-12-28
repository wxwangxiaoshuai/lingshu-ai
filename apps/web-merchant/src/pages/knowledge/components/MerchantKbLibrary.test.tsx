import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KbDocumentId, KbId, KbParentChunkId, StoreId } from '@lingshu/shared';
import { merchantKbApi, type MerchantKbDto } from '../../../api/kb-api';
import { KbAnalyticsTab } from './KbAnalyticsTab';
import { KbFormModal } from './KbFormModal';
import { KbSandboxTab } from './KbSandboxTab';
import { MerchantKbLibrary } from './MerchantKbLibrary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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
    boundAgentNames: [],
    createdAt: '2026-12-14T10:00:00.000Z',
    updatedAt: '2026-12-14T10:00:00.000Z',
    ...overrides,
  };
}

describe('MerchantKbLibrary & Knowledge UX Redesign', () => {
  const ownEmptyKb = makeKb({
    id: 'kb_own_1' as KbId,
    name: '门店售后规范',
    bizScope: 'service_faq',
    docCount: 0,
    boundAgentNames: ['AI 客服专员'],
  });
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

  it('展示中文业务分类、关联数字员工且按名称/分类/门店实时搜索', () => {
    window.localStorage.removeItem('ls.merchant.kb.view');
    render(<MerchantKbLibrary {...baseProps} />);

    expect(screen.getByText('接待规范与常见问答')).toBeTruthy();
    expect(screen.queryByText('service_faq')).toBeNull();
    expect(screen.getByText('AI 客服专员')).toBeTruthy();

    const search = screen.getByRole('searchbox', { name: '搜索知识库' });
    fireEvent.change(search, { target: { value: '静安旗舰店' } });
    expect(screen.getByText('静安店价目表')).toBeTruthy();
    expect(screen.queryByText('门店售后规范')).toBeNull();

    fireEvent.change(search, { target: { value: '不存在的关键词' } });
    expect(screen.getByText('没有匹配的知识库')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByText('门店售后规范')).toBeTruthy();
  });

  it('支持卡片与列表双视图切换并持久化选择，且店长不展示官方库管理菜单', () => {
    window.localStorage.removeItem('ls.merchant.kb.view');
    const { rerender } = render(<MerchantKbLibrary {...baseProps} />);
    expect(screen.getByRole('button', { name: '卡片', pressed: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: '管理 医美合规行业库' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(screen.getByRole('button', { name: '列表', pressed: true })).toBeTruthy();
    expect(window.localStorage.getItem('ls.merchant.kb.view')).toBe('list');

    rerender(
      <MerchantKbLibrary
        {...baseProps}
        roleCtx={{ role: 'store_manager', storeCount: 2, currentStoreId: 'st_jingan' as StoreId }}
      />,
    );
    expect(screen.queryByRole('button', { name: '管理 医美合规行业库' })).toBeNull();
  });

  it('KbFormModal 支持场景模板一键填充，且归档已关联库弹出确认框', async () => {
    const refSpy = vi.spyOn(merchantKbApi, 'getKbReferences').mockResolvedValue({
      affectedAgents: [{ agentCode: 'acquisition', agentName: 'AI 获客官' }],
    });
    const updateSpy = vi.spyOn(merchantKbApi, 'updateKb').mockResolvedValue({
      ...storeKb,
      status: 'ARCHIVED',
    });

    const { rerender } = render(
      <MemoryRouter>
        <KbFormModal
          open
          onOpenChange={vi.fn()}
          editingKb={null}
          roleCtx={{ role: 'tenant_owner', currentStoreId: null, storeCount: 1 }}
          stores={[]}
          onSaved={vi.fn()}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: '产品与价目手册' }));
    expect((screen.getByLabelText('知识库名称') as HTMLInputElement).value).toBe('产品与价目手册');

    rerender(
      <MemoryRouter>
        <KbFormModal
          open
          onOpenChange={vi.fn()}
          editingKb={storeKb}
          roleCtx={{ role: 'tenant_owner', currentStoreId: null, storeCount: 1 }}
          stores={[]}
          onSaved={vi.fn()}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByLabelText('状态'));
    fireEvent.click(await screen.findByText('已归档（停止被 AI 引用）'));
    fireEvent.click(screen.getByRole('button', { name: '保存更改' }));

    await waitFor(() => expect(refSpy).toHaveBeenCalledWith(storeKb.id));
    expect(await screen.findByText(/AI 获客官/)).toBeTruthy();
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '解除关联并归档' }));
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(storeKb.id, expect.objectContaining({ status: 'ARCHIVED' })));
  });

  it('KbSandboxTab 真实 AI 试问渲染句内引用泡泡（无切片列表），0 命中提供一键补充标准问答', async () => {
    const askSpy = vi.spyOn(merchantKbApi, 'askSandbox').mockResolvedValueOnce({
      status: 'ANSWERED',
      answer: '门店每日 09:30 至 21:30 营业，周末正常接待 [kb:1]。',
      citations: [
        {
          index: 1,
          citationKey: 'kb_1_chunk_1',
          kbId: ownEmptyKb.id,
          kbName: ownEmptyKb.name,
          scope: 'TENANT_GLOBAL',
          documentId: 'kbdoc_1' as KbDocumentId,
          documentTitle: '门店营业说明',
          parentChunkId: 'kbpc_1' as KbParentChunkId,
          chunkType: 'TEXT',
          sectionPath: ['营业时间'],
          pageNo: 1,
          content: '门店每日 09:30 至 21:30 营业。',
          matchLevel: 'HIGH',
          matchReasons: ['文本内容', '关键词命中'],
          attachments: [],
        },
      ],
    }).mockResolvedValueOnce({
      status: 'ZERO_HIT',
      answer: null,
      citations: [],
    });

    render(
      <MemoryRouter>
        <KbSandboxTab
          roleCtx={{ role: 'tenant_owner', currentStoreId: null, storeCount: 1 }}
          stores={[]}
          allKbs={[ownEmptyKb]}
          onJumpToQaEdit={vi.fn()}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByLabelText('像客户一样向 AI 提问');
    fireEvent.change(textarea, { target: { value: '几点营业？' } });
    fireEvent.click(screen.getByRole('button', { name: '开始试问' }));

    await waitFor(() => expect(askSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/门店每日 09:30 至 21:30 营业/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看来源：门店营业说明' })).toBeTruthy();

    fireEvent.change(textarea, { target: { value: '支持宠物进店吗？' } });
    fireEvent.click(screen.getByRole('button', { name: '开始试问' }));

    expect(await screen.findByText('知识库里暂时没有相关资料')).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即补充为标准问答' })).toBeTruthy();
  });

  it('KbAnalyticsTab 不展示 P95 耗时，且高频引用资料支持点击跳转', async () => {
    vi.spyOn(merchantKbApi, 'getAnalyticsOverview').mockResolvedValue({
      days: 7,
      totalSearches: 100,
      zeroHitCount: 15,
      zeroHitRateBps: 1500,
      p95LatencyMs: 240,
      topZeroHitQueries: [{ querySummary: '停车收费吗', count: 6 }],
      topHitDocuments: [
        {
          documentId: 'kbdoc_9' as KbDocumentId,
          kbId: storeKb.id,
          title: '静安店2026价目表',
          hitCount: 42,
          lastHitAt: '2026-12-27T10:00:00.000Z',
        },
      ],
    });
    const onOpenKb = vi.fn();

    render(
      <KbAnalyticsTab
        roleCtx={{ role: 'tenant_owner', currentStoreId: null, storeCount: 1 }}
        allKbs={[storeKb]}
        onVerifyInSandbox={vi.fn()}
        onOpenKb={onOpenKb}
      />,
    );

    expect(await screen.findByText('累计回答引用')).toBeTruthy();
    expect(screen.queryByText(/P95/)).toBeNull();
    expect(screen.getByText('85.0%')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '静安店2026价目表' }));
    expect(onOpenKb).toHaveBeenCalledWith(storeKb.id);
  });
});
