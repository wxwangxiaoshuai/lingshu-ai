import type { ConnectorDto, ConnectorId, PermissionCode } from '@lingshu/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { AdminConnectorsPage } from './AdminConnectorsPage';

let mockPermissions: PermissionCode[] = ['admin.agent.read', 'admin.agent.manage'];

vi.mock('../../session/admin-session', () => ({
  useAdminSession: () => ({
    status: 'authenticated',
    permissions: mockPermissions,
  }),
}));

const MOCK_OFFICIAL: ConnectorDto = {
  id: 'conn_official_968' as ConnectorId,
  ownerScope: 'PLATFORM',
  ownerUserId: null,
  slug: 'biz_lookup',
  name: '工商企查官方连接器',
  description: '查询企业工商注册信息',
  icon: null,
  category: 'data',
  transportType: 'MCP_STREAMABLE_HTTP',
  endpointConfig: { url: 'https://mcp.example.com/biz' },
  authScope: 'PLATFORM_SHARED',
  authType: 'API_KEY',
  authConfig: {},
  status: 'ACTIVE',
  toolsSnapshot: [
    {
      rawToolName: 'query_company',
      namespacedToolName: 'conn_biz_lookup__query_company',
      displayName: '查询企业工商信息',
      description: '按企业名查询',
      inputJsonSchema: {
        type: 'object',
        properties: {
          companyName: { type: 'string', title: '企业名称' },
        },
        required: ['companyName'],
      },
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'PROTOCOL_ANNOTATION',
      meterKey: 'tool_biz_lookup',
    },
  ],
  toolCount: 1,
  toolsSyncedAt: '2026-12-10T00:00:00.000Z',
  installedEnabled: true,
  toolOverrides: {},
  credentialStatus: 'CONFIGURED',
  credentialMaskedHint: 'sk-••••8888',
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

describe('AdminConnectorsPage (T6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mockPermissions = ['admin.agent.read', 'admin.agent.manage'];
  });

  function setupMocks() {
    vi.spyOn(adminCapabilityApi, 'listConnectors').mockResolvedValue({ items: [MOCK_OFFICIAL] });
    vi.spyOn(adminCapabilityApi, 'listSkills').mockResolvedValue({
      items: [
        {
          id: 'sk_plat_1',
          skillCode: 'industry_biz_check',
          scope: 'INDUSTRY',
          title: '客户背调助手',
          summary: '签单前自动核查工商信息',
          content: '调用工商企查核验客户资质',
          requiredConnectors: ['biz_lookup'],
          enabled: true,
        },
      ],
    });
  }

  it('hides all write actions for read-only admin (admin.agent.read only)', async () => {
    mockPermissions = ['admin.agent.read'];
    setupMocks();

    render(
      <MemoryRouter initialEntries={['/connectors']}>
        <Routes>
          <Route path="/connectors" element={<AdminConnectorsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('工商企查官方连接器')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: '新建官方连接器' })).toBeNull();
    expect(screen.queryByRole('button', { name: '试跑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '紧急下线' })).toBeNull();
  });

  it('degrades meterKey selector to manual input on 403 (R-03) and runs 720px sandbox + emergency suspend', async () => {
    mockPermissions = ['admin.agent.read', 'admin.agent.manage'];
    setupMocks();
    vi.spyOn(adminBillingApi, 'listMeters').mockRejectedValue({ httpStatus: 403, message: 'Forbidden' });
    const sandboxSpy = vi.spyOn(adminCapabilityApi, 'sandboxRun').mockResolvedValue({
      ok: true,
      durationMs: 142,
      responseBytes: 256,
      dryRun: true,
      responsePreview: '{"company":"示例科技"}',
      responseTruncated: false,
      chargedPoints: 0,
      estimatedPoints: 30,
      meterKey: 'tool_biz_lookup',
    });
    const updateSpy = vi.spyOn(adminCapabilityApi, 'updateConnector').mockResolvedValue({
      ...MOCK_OFFICIAL,
      status: 'SUSPENDED_BY_PLATFORM',
    });

    render(
      <MemoryRouter initialEntries={['/connectors']}>
        <Routes>
          <Route path="/connectors" element={<AdminConnectorsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('工商企查官方连接器')).toBeTruthy();
    });

    // 1. 编辑抽屉：listMeters 403 降级为手动输入
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(await screen.findByText(/当前账号无计费目录读取权限/)).toBeTruthy();
    expect(screen.getByLabelText('query_company计费项标识')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // 2. 720px 沙箱试跑抽屉：填入示例 + 运行试跑
    fireEvent.click(screen.getByRole('button', { name: '试跑' }));
    fireEvent.click(await screen.findByRole('button', { name: '填入示例' }));
    fireEvent.click(screen.getByRole('button', { name: '运行试跑' }));
    await waitFor(() => {
      expect(sandboxSpy).toHaveBeenCalledWith(
        'conn_official_968',
        expect.objectContaining({
          rawToolName: 'query_company',
          args: { companyName: '示例_companyName' },
          dryRun: true,
        }),
      );
      expect(screen.getByText(/耗时 142ms/)).toBeTruthy();
      expect(screen.getByText(/预估 30 积分/)).toBeTruthy();
    });

    // 关闭抽屉（按 Esc）
    fireEvent.keyDown(document, { key: 'Escape' });

    // 3. 紧急下线 AlertDialog 二次确认
    fireEvent.click(screen.getByRole('button', { name: '紧急下线' }));
    expect(await screen.findByText(/已授权凭证会保留/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '确认紧急下线' }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('conn_official_968', {
        status: 'SUSPENDED_BY_PLATFORM',
      });
    });
  });
});
