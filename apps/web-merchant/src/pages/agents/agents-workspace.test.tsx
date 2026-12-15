import type { ConnectorDto, ConnectorId } from '@lingshu/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { merchantAgentApi } from '../../api/agent-api';
import { merchantCapabilityApi } from '../../api/capability-api';
import { AgentsWorkspacePage } from './AgentsWorkspacePage';

let mockRole: 'tenant_owner' | 'store_operator' = 'tenant_owner';

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => ({
    status: 'authenticated',
    user: { id: 'usr_1', displayName: '测试用户', role: mockRole, mobile: '13800138000' },
  }),
}));

const MOCK_CONNECTORS: ConnectorDto[] = [
  {
    id: 'conn_user_1' as ConnectorId,
    ownerScope: 'USER',
    ownerUserId: 'usr_1' as never,
    slug: 'my_tool',
    name: '个人日程助手',
    description: '个人私有连接器',
    icon: null,
    category: 'office',
    transportType: 'HTTP_BRIDGE',
    endpointConfig: {},
    authScope: 'USER_PERSONAL',
    authType: 'API_KEY',
    authConfig: {},
    status: 'ACTIVE',
    toolsSnapshot: [],
    toolCount: 0,
    toolsSyncedAt: null,
    installedEnabled: true,
    toolOverrides: {},
    credentialStatus: 'CONFIGURED',
    credentialMaskedHint: 'sk-••••1234',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'conn_official_1' as ConnectorId,
    ownerScope: 'PLATFORM',
    ownerUserId: null,
    slug: 'crm_official',
    name: '官方客户管理',
    description: '官方内置连接器',
    icon: null,
    category: 'crm',
    transportType: 'NATIVE',
    endpointConfig: {},
    authScope: 'TENANT_SHARED',
    authType: 'API_KEY',
    authConfig: {},
    status: 'ACTIVE',
    toolsSnapshot: [],
    toolCount: 0,
    toolsSyncedAt: null,
    installedEnabled: true,
    toolOverrides: {},
    credentialStatus: 'CONFIGURED',
    credentialMaskedHint: 'sk-••••8f2a',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

describe('AgentsWorkspacePage (T4)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockRole = 'tenant_owner';
  });

  function setupMocks() {
    vi.spyOn(merchantAgentApi, 'listPresets').mockResolvedValue({
      items: [{ agentCode: 'orchestrator', name: '经营总管家', roleSummary: '统筹门店日常经营与增长任务' }],
    });
    vi.spyOn(merchantAgentApi, 'listSkills').mockResolvedValue({
      items: [
        {
          id: 'sk_1',
          skillCode: 'weekend_recap',
          scope: 'TENANT',
          title: '周末促销复盘',
          summary: '汇总周末核销与客流转化',
          content: '读取订单并输出总结',
          requiredConnectors: ['crm_official'],
          enabled: true,
        },
      ],
    });
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({
      items: MOCK_CONNECTORS,
    });
  }

  it('renders 3 tabs, sorts official connectors first, and enforces operator read-only boundary without calling listAudits', async () => {
    mockRole = 'store_operator';
    setupMocks();
    const auditsSpy = vi.spyOn(merchantCapabilityApi, 'listAudits');

    render(
      <MemoryRouter initialEntries={['/agents?tab=skills']}>
        <Routes>
          <Route path="/agents" element={<AgentsWorkspacePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('周末促销复盘')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('紧凑清单'));
    expect(screen.getByText('周末促销复盘').closest('[data-layout]')?.getAttribute('data-layout')).toBe('rows');
    // 执行专员不可见「新建技能」「编辑」「删除」
    expect(screen.queryByRole('button', { name: '新建技能' })).toBeNull();
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();

    // 切到连接器 Tab，验证官方内置排在个人私有之前
    const connectorsTab = screen.getByRole('tab', { name: '连接器' });
    fireEvent.mouseDown(connectorsTab);
    fireEvent.click(connectorsTab);
    await waitFor(() => {
      expect(screen.getByText('个人日程助手')).toBeTruthy();
    });
    expect(screen.getByText('个人日程助手').closest('[data-layout]')?.getAttribute('data-layout')).toBe('cards');
    fireEvent.click(screen.getByText('紧凑清单'));
    expect(screen.getByText('个人日程助手').closest('[data-layout]')?.getAttribute('data-layout')).toBe('rows');
    const headings = screen.getAllByRole('heading', { level: 3 }).map((el) => el.textContent);
    expect(headings.indexOf('官方客户管理')).toBeLessThan(headings.indexOf('个人日程助手'));

    // 打开官方连接器弹窗：专员以只读「查看」进入，且不应触发 listAudits 请求
    const viewBtn = screen.getByRole('button', { name: '查看' });
    fireEvent.click(viewBtn);
    await waitFor(() => {
      expect(screen.getByText(/由老板或店长统一管理/)).toBeTruthy();
    });
    expect(auditsSpy).not.toHaveBeenCalled();
  });

  it('hides connect button for unconfigured PLATFORM_SHARED connectors to prevent 403 redirect', async () => {
    mockRole = 'tenant_owner';
    setupMocks();
    vi.spyOn(merchantCapabilityApi, 'listConnectors').mockResolvedValue({
      items: [
        {
          ...MOCK_CONNECTORS[0]!,
          id: 'conn_platform_shared_unconfigured' as ConnectorId,
          slug: 'platform_oauth',
          name: '平台托管企查',
          authScope: 'PLATFORM_SHARED',
          authType: 'OAUTH_2_1',
          credentialStatus: 'NOT_CONFIGURED',
          credentialMaskedHint: null,
        },
      ],
    });
    const oauthSpy = vi.spyOn(merchantCapabilityApi, 'authorizeOAuth');

    const { unmount } = render(
      <MemoryRouter initialEntries={['/agents?tab=connectors']}>
        <Routes>
          <Route path="/agents" element={<AgentsWorkspacePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('平台托管企查')).toBeTruthy();
    });
    expect(screen.getByText('平台配置中')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '一键连接' })).toBeNull();
    expect(oauthSpy).not.toHaveBeenCalled();
    unmount();
  });

  it('requires successful connectivity check and enables the same tested draft', async () => {
    mockRole = 'tenant_owner';
    setupMocks();
    vi.spyOn(merchantCapabilityApi, 'parseHttp').mockResolvedValue({
      tools: [
        {
          rawToolName: 'get_orders',
          displayName: '查询订单',
          description: '查询门店订单列表',
          inputJsonSchema: { type: 'object', properties: {} },
          httpSpec: { method: 'GET', urlTemplate: 'https://api.example.com/orders' },
        },
      ],
    });
    const createSpy = vi.spyOn(merchantCapabilityApi, 'createConnector').mockResolvedValue({
      ...MOCK_CONNECTORS[1]!,
      id: 'conn_new_draft' as ConnectorId,
      slug: 'custom_abc',
      name: '自建订单系统',
    });
    const updateSpy = vi.spyOn(merchantCapabilityApi, 'updateConnector').mockResolvedValue({
      ...MOCK_CONNECTORS[1]!,
      id: 'conn_new_draft' as ConnectorId,
      status: 'ACTIVE',
    });
    const probeSpy = vi.spyOn(merchantCapabilityApi, 'probeConnector')
      .mockRejectedValueOnce(new Error('目标不可用')).mockResolvedValueOnce({ ok: true, durationMs: 12 });
    const deleteSpy = vi.spyOn(merchantCapabilityApi, 'deleteConnector').mockResolvedValue({ deleted: true });

    render(
      <MemoryRouter initialEntries={['/agents?tab=connectors']}>
        <Routes>
          <Route path="/agents" element={<AgentsWorkspacePage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '接入自定义系统' })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '接入自定义系统' }));
    const curlBox = screen.getByLabelText(/cURL 命令示例/);
    fireEvent.change(curlBox, { target: { value: 'curl https://api.example.com/orders' } });
    fireEvent.click(screen.getByRole('button', { name: '解析能力' }));

    await waitFor(() => {
      expect(screen.getByText('已解析 1 项能力')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '下一步：范围与认证' }));
    fireEvent.click(screen.getByTitle('门店'));
    fireEvent.change(screen.getByLabelText(/连接器名称/), { target: { value: '自建订单系统' } });
    fireEvent.click(screen.getByRole('button', { name: '下一步：连通测试' }));
    const enable = screen.getByRole<HTMLButtonElement>('button', { name: '完成并启用' });
    expect(enable.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '执行连通性测试' }));
    await screen.findByText('目标不可用');
    expect(deleteSpy).toHaveBeenCalledWith('conn_new_draft');
    expect(enable.disabled).toBe(true);
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '执行连通性测试' }));
    await waitFor(() => expect(enable.disabled).toBe(false));
    fireEvent.click(enable);

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '自建订单系统',
          icon: 'store',
          slug: expect.stringMatching(/^custom_[a-z0-9]+$/),
          skipDiscovery: true,
          initialStatus: 'DISABLED',
        }),
      );
      expect(probeSpy).toHaveBeenCalledTimes(2);
      expect(createSpy).toHaveBeenCalledTimes(2);
      expect(updateSpy).toHaveBeenCalledWith('conn_new_draft', { status: 'ACTIVE' });
    });
  });

  it('uses real probeConnector in ConnectorDetailModal instead of dryRun sandboxRun', async () => {
    const { toast } = await import('@lingshu/ui');
    const { ConnectorDetailModal } = await import('./ConnectorDetailModal');
    const sandboxSpy = vi.spyOn(merchantCapabilityApi, 'sandboxRun');
    const probeSpy = vi
      .spyOn(merchantCapabilityApi, 'probeConnector')
      .mockRejectedValueOnce(new Error('外部接口返回 401，请检查凭证及接口是否支持 HEAD'))
      .mockResolvedValueOnce({ ok: true, durationMs: 38 });
    const toastErrorSpy = vi.spyOn(toast, 'error').mockImplementation(() => 'toast-error' as never);
    const toastSuccessSpy = vi.spyOn(toast, 'success').mockImplementation(() => 'toast-success' as never);

    const firstConnector = MOCK_CONNECTORS[0]!;
    render(
      <ConnectorDetailModal
        connector={firstConnector}
        open
        onOpenChange={vi.fn()}
        canManageTeam
        onUpdated={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '测试连通' }));
    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/连通异常：外部接口返回 401/));
    });

    fireEvent.click(screen.getByRole('button', { name: '测试连通' }));
    await waitFor(() => {
      expect(toastSuccessSpy).toHaveBeenCalledWith(expect.stringMatching(/连通正常 · 耗时 38ms/));
    });
    expect(probeSpy).toHaveBeenCalledTimes(2);
    expect(sandboxSpy).not.toHaveBeenCalled();
  });

  it('allows unchecking legacy connector bound by id in TenantSkillModal', async () => {
    const { TenantSkillModal } = await import('./TenantSkillModal');
    const updateSkillSpy = vi.spyOn(merchantAgentApi, 'updateSkill').mockResolvedValue({
      id: 'sk_legacy_id',
      skillCode: 'legacy_skill',
      scope: 'TENANT',
      title: '存量技能',
      summary: '按 connector.id 绑定',
      content: '步骤说明',
      requiredConnectors: [],
      enabled: true,
    });

    const firstConnector = MOCK_CONNECTORS[0]!;
    render(
      <TenantSkillModal
        open
        onOpenChange={vi.fn()}
        editingSkill={{
          id: 'sk_legacy_id',
          skillCode: 'legacy_skill',
          scope: 'TENANT',
          title: '存量技能',
          summary: '按 connector.id 绑定',
          content: '步骤说明',
          requiredConnectors: [firstConnector.id],
          enabled: true,
        }}
        connectors={MOCK_CONNECTORS}
        onSaved={vi.fn()}
      />,
    );

    const checkbox = screen.getByRole('checkbox', { name: firstConnector.name });
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(checkbox);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '保存技能' }));
    await waitFor(() => {
      expect(updateSkillSpy).toHaveBeenCalledWith(
        'sk_legacy_id',
        expect.objectContaining({ requiredConnectors: [] }),
      );
    });
  });
});
