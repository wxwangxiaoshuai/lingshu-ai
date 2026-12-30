import type { ConnectorDto, ConnectorId, PermissionCode } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { adminModelGatewayApi } from '../../api/model-gateway-api';
import { AdminDigitalEmployeesPage } from '../agents/AdminDigitalEmployeesPage';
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
  category: 'data_bi',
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
    cleanup();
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

  it('数字员工模块新建草稿时提交选定的 3D 机甲形象并支持版本发布闭环', async () => {
    setupMocks();
    vi.spyOn(adminModelGatewayApi, 'listProfiles').mockResolvedValue([]);
    vi.spyOn(adminBillingApi, 'listSkus').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, total: 0, totalPages: 0, hasMore: false },
    });
    vi.spyOn(adminCapabilityApi, 'listPresets').mockResolvedValue({ items: [] });
    const create = vi.spyOn(adminCapabilityApi, 'createPreset').mockResolvedValue({
      preset: { agentCode: 'reporter', name: '经营分析师', icon: 'mecha:acquisition', publishedVersion: null },
      version: {
        id: 'ver_1',
        presetId: 'pre_1',
        agentCode: 'reporter',
        version: 1,
        status: 'DRAFT',
        systemPrompt: '制作日报',
        modelProfileKey: 'chat.standard',
        allowedTools: ['read_attachment', 'skill_load'],
        featuredSkillCodes: null,
        connectorPolicy: { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
        kbPolicy: { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
        delegateTargetCodes: null,
        handoffTargetCodes: null,
        boundSkillCodes: null,
        hitlActionOverrides: {},
        changeNote: '初始草稿 v1',
        lastTestedAt: null,
        configRevision: 1,
        publishedAt: null,
        createdAt: '2026-12-14T00:00:00.000Z',
      },
    });
    render(<MemoryRouter initialEntries={['/agent-templates']}><AdminDigitalEmployeesPage /></MemoryRouter>);
    fireEvent.click(await screen.findByText('新建数字员工'));
    fireEvent.click(screen.getByTitle('获客官'));
    fireEvent.change(screen.getByLabelText(/显示名称/), { target: { value: '经营分析师' } });
    fireEvent.change(screen.getByLabelText(/员工编码/), { target: { value: 'reporter' } });
    fireEvent.change(screen.getByLabelText(/初始工作指令/), { target: { value: '制作日报' } });
    fireEvent.click(screen.getByText('创建并进入编排'));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ icon: 'mecha:acquisition' })),
    );
  });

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

  it('shows read-only pricing without manual meterKey input when lacking pricing permission and runs 720px sandbox + emergency suspend', async () => {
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

    // 1. 编辑弹窗：无定价权限时只读展示，不暴露手填 meterKey 输入框或跨规则下拉框
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(await screen.findByText('仅计费管理员可调价')).toBeTruthy();
    expect(screen.queryByLabelText('query_company计费项标识')).toBeNull();
    expect(screen.queryByLabelText('query_company计费项')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    // 2. 720px 沙箱试跑弹窗：填入示例 + 运行试跑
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

    // 关闭弹窗（按 Esc）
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

    // 4. 界面文案不包含内部需求编号 985 或 Skill 2.0
    expect(document.body.textContent).not.toMatch(/985|Skill 2\.0/);
  });

  it('hides HITL/auth dropdowns for SYSTEM_INTERNAL connectors and opens locked inline pricing modal', async () => {
    mockPermissions = ['admin.agent.read', 'admin.agent.manage', 'admin.pricing.manage'];
    const internalConnector: ConnectorDto = {
      ...MOCK_OFFICIAL,
      id: 'conn_pkulaw_internal' as ConnectorId,
      visibility: 'SYSTEM_INTERNAL',
      slug: 'pkulaw_mcp',
      name: '北大法宝 MCP（平台内部底座）',
      toolsSnapshot: [
        {
          ...MOCK_OFFICIAL.toolsSnapshot[0]!,
          rawToolName: 'search_laws',
          namespacedToolName: 'pkulaw_mcp__search_laws',
          displayName: '法规检索',
          meterKey: 'mcp.pkulaw.search_laws',
        },
      ],
    };
    vi.spyOn(adminCapabilityApi, 'listConnectors').mockResolvedValue({ items: [internalConnector] });
    vi.spyOn(adminCapabilityApi, 'listSkills').mockResolvedValue({ items: [] });
    vi.spyOn(adminBillingApi, 'listMeters').mockResolvedValue({
      items: [
        {
          id: 'pm_pkulaw_laws' as never,
          meterKey: 'mcp.pkulaw.search_laws',
          displayName: '北大法宝 MCP · 现行有效法规检索',
          mode: 'FLAT_UNIT',
          status: 'ACTIVE',
          version: 1,
          costConfig: {
            mode: 'FLAT_UNIT',
            unitName: '次',
            unitStep: 1,
            roundingMode: 'CEIL',
            unitCostMicros: 30_000,
          },
          chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 1 },
          freeOnFailure: true,
          planDiscountBps: {},
          updatedBy: 'usr_admin_1' as never,
          changeNote: '初始定价',
          createdAt: new Date('2026-12-10T00:00:00.000Z'),
          updatedAt: new Date('2026-12-10T00:00:00.000Z'),
        },
      ],
      pagination: { page: 1, pageSize: 200, total: 1, totalPages: 1, hasMore: false },
    });

    render(
      <MemoryRouter initialEntries={['/connectors']}>
        <Routes>
          <Route path="/connectors" element={<AdminConnectorsPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('北大法宝 MCP（平台内部底座）')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));

    // 平台内部底座隐藏无效的确认级别与认证归属下拉，直接展示 1:1 计价摘要与改价入口
    expect(await screen.findByText('1 点 / 次')).toBeTruthy();
    expect(screen.queryByLabelText('search_laws默认确认级别')).toBeNull();
    expect(screen.queryByLabelText('search_laws计费项')).toBeNull();

    // 点击「改价」唤起锁定该工具的共享配价弹窗
    fireEvent.click(screen.getByRole('button', { name: '法规检索改价' }));
    expect(await screen.findByText('配置工具单价 · 法规检索')).toBeTruthy();
    expect(screen.getByText('mcp.pkulaw.search_laws')).toBeTruthy();
    expect(screen.getByText('连接器工具')).toBeTruthy();
  });

  it('supports character-by-character editing for array/object fields and empty-property schema in SchemaArgsForm', async () => {
    const { SchemaArgsForm } = await import('./SchemaArgsForm');
    const { useState } = await import('react');

    function Harness({ schema }: { readonly schema: Record<string, unknown> }) {
      const [val, setVal] = useState<Record<string, unknown>>({});
      return (
        <div>
          <SchemaArgsForm schema={schema} value={val} onChange={setVal} />
          <output data-testid="form-val">{JSON.stringify(val)}</output>
        </div>
      );
    }

    const { rerender } = render(
      <Harness
        schema={{
          type: 'object',
          properties: {
            tags: { type: 'array', title: '标签列表' },
            filter: { type: 'object', title: '筛选条件' },
          },
        }}
      />,
    );

    const tagsInput = screen.getByLabelText('标签列表（JSON）') as HTMLTextAreaElement;
    fireEvent.change(tagsInput, { target: { value: '[' } });
    expect(tagsInput.value).toBe('[');
    expect(screen.getByText('JSON 格式无效，请检查语法')).toBeTruthy();
    fireEvent.change(tagsInput, { target: { value: '["vip"]' } });
    expect(tagsInput.value).toBe('["vip"]');
    expect(screen.queryByText('JSON 格式无效，请检查语法')).toBeNull();
    expect(screen.getByTestId('form-val').textContent).toContain('"tags":["vip"]');

    const filterInput = screen.getByLabelText('筛选条件（JSON）') as HTMLTextAreaElement;
    fireEvent.change(filterInput, { target: { value: '{' } });
    expect(filterInput.value).toBe('{');
    fireEvent.change(filterInput, { target: { value: '{"city":"shanghai"}' } });
    expect(screen.getByTestId('form-val').textContent).toContain('"filter":{"city":"shanghai"}');

    // 空属性 Schema 也能逐字编辑不回弹
    rerender(<Harness schema={{ type: 'object' }} />);
    const rawJsonInput = screen.getByLabelText('参数 JSON 对象') as HTMLTextAreaElement;
    fireEvent.change(rawJsonInput, { target: { value: '{' } });
    expect(rawJsonInput.value).toBe('{');
    expect(screen.getByText('JSON 格式无效')).toBeTruthy();
    fireEvent.change(rawJsonInput, { target: { value: '{"limit":10}' } });
    expect(rawJsonInput.value).toBe('{"limit":10}');
    expect(screen.queryByText('JSON 格式无效')).toBeNull();
    expect(screen.getByTestId('form-val').textContent).toContain('"limit":10');
  });

  it('allows unchecking legacy connector id and namespacedToolName in PlatformSkillModal', async () => {
    const { PlatformSkillModal } = await import('./PlatformSkillModal');
    const updateSkillSpy = vi.spyOn(adminCapabilityApi, 'updateSkill').mockResolvedValue({
      id: 'sk_plat_legacy',
      skillCode: 'plat_legacy',
      scope: 'PLATFORM',
      title: '存量平台技能',
      summary: '按 ID 与命名空间工具名绑定',
      content: '操作指令',
      requiredConnectors: [],
      requiredTools: [],
      enabled: true,
    });

    render(
      <PlatformSkillModal
        open
        onOpenChange={vi.fn()}
        editingSkill={{
          id: 'sk_plat_legacy',
          skillCode: 'plat_legacy',
          scope: 'PLATFORM',
          title: '存量平台技能',
          summary: '按 ID 与命名空间工具名绑定',
          content: '操作指令',
          requiredConnectors: [MOCK_OFFICIAL.id],
          requiredTools: ['conn_biz_lookup__query_company'],
          enabled: true,
        }}
        connectors={[MOCK_OFFICIAL]}
        onSaved={vi.fn()}
      />,
    );

    const code = screen.getByDisplayValue('plat_legacy');
    expect(code.hasAttribute('readonly')).toBe(true);
    expect(screen.queryByRole('button', { name: /AI.*生成/ })).toBeNull();

    const toolCheckbox = screen.getByRole('checkbox', { name: '工商企查官方连接器 · 查询企业工商信息' });
    expect(toolCheckbox.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toolCheckbox);
    expect(toolCheckbox.getAttribute('aria-checked')).toBe('false');

    const connCheckbox = screen.getByRole('checkbox', { name: '工商企查官方连接器（1 个工具）' });
    expect(connCheckbox.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(connCheckbox);
    expect(connCheckbox.getAttribute('aria-checked')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '保存技能' }));
    await waitFor(() => {
      expect(updateSkillSpy).toHaveBeenCalledWith(
        'sk_plat_legacy',
        expect.objectContaining({
          requiredConnectors: [],
          requiredTools: [],
        }),
      );
    });
  });

  it('停用已被数字员工引用的平台技能前先弹出引用预检确认弹窗', async () => {
    const { PlatformSkillsTab } = await import('./PlatformSkillsTab');
    vi.spyOn(adminCapabilityApi, 'listConnectors').mockResolvedValue({ items: [MOCK_OFFICIAL] });
    vi.spyOn(adminCapabilityApi, 'listSkills').mockResolvedValue({
      items: [
        {
          id: 'sk_plat_ref',
          skillCode: 'xhs_note_copy',
          scope: 'PLATFORM',
          title: '小红书种草笔记',
          summary: '生成爆款笔记',
          content: 'SOP',
          requiredConnectors: [],
          requiredTools: [],
          enabled: true,
        },
      ],
      pagination: { page: 1, pageSize: 10, total: 1, totalPages: 1, hasMore: false },
    });
    const refSpy = vi.spyOn(adminCapabilityApi, 'getSkillReferences').mockResolvedValue({
      affectedPresets: [{ agentCode: 'acquisition', agentName: 'AI 获客官', inFeatured: true }],
    });
    const updateSpy = vi.spyOn(adminCapabilityApi, 'updateSkill').mockResolvedValue({
      id: 'sk_plat_ref',
      skillCode: 'xhs_note_copy',
      scope: 'PLATFORM',
      title: '小红书种草笔记',
      summary: '生成爆款笔记',
      content: 'SOP',
      requiredConnectors: [],
      requiredTools: [],
      enabled: false,
    });

    render(<PlatformSkillsTab canManage createTriggerCount={0} />);

    const toggle = await screen.findByRole('switch', { name: '启用小红书种草笔记' });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(refSpy).toHaveBeenCalledWith('sk_plat_ref');
    });
    expect(await screen.findByText(/AI 获客官（精选招式）/)).toBeTruthy();
    expect(updateSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '解除引用并停用' }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith('sk_plat_ref', { enabled: false });
    });
  });

  it('新建官方连接器仅支持标准 MCP Streamable HTTP 与 HTTP 接口桥接，并完成 HTTP 桥接解析建连闭环', async () => {
    const { ConnectorFormModal } = await import('./ConnectorFormModal');
    vi.spyOn(adminBillingApi, 'listMeters').mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, total: 0, totalPages: 1, hasMore: false },
    });
    const parseSpy = vi.spyOn(adminCapabilityApi, 'parseHttp').mockResolvedValue({
      tools: [
        {
          rawToolName: 'get_company',
          displayName: '查询企业信息',
          description: 'GET https://api.example.com/v1/company',
          inputJsonSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
          isWriteExternal: false,
          hitlLevel: 'L1_AUTO',
          inferenceSource: 'SEMANTIC_HEURISTIC',
          httpSpec: {
            method: 'GET',
            urlTemplate: 'https://api.example.com/v1/company?name={{name}}',
          },
        },
      ],
    });
    const createSpy = vi.spyOn(adminCapabilityApi, 'createConnector').mockResolvedValue({
      ...MOCK_OFFICIAL,
      transportType: 'HTTP_BRIDGE',
    });

    render(
      <ConnectorFormModal
        open
        onOpenChange={() => undefined}
        editingConnector={null}
        onSaved={() => undefined}
      />,
    );

    // 打开传输协议下拉，确认不包含已移除的「内置能力」与「标准 MCP（SSE）」
    const transportTrigger = screen.getByRole('combobox', { name: '传输协议' });
    fireEvent.click(transportTrigger);
    expect(screen.queryByRole('option', { name: '内置能力' })).toBeNull();
    expect(screen.queryByRole('option', { name: '标准 MCP（SSE）' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'HTTP 接口桥接' }));

    // 切换为 HTTP_BRIDGE 后隐藏 MCP 服务端点地址，展示 cURL/OpenAPI 导入区
    expect(screen.queryByLabelText('服务端点地址')).toBeNull();
    fireEvent.change(screen.getByLabelText('连接器中文名'), { target: { value: '企查 HTTP 官方版' } });
    fireEvent.change(screen.getByLabelText(/连接器标识/), { target: { value: 'biz_http' } });
    fireEvent.change(screen.getByLabelText('cURL 命令'), {
      target: { value: 'curl "https://api.example.com/v1/company?name={{name}}"' },
    });
    fireEvent.click(screen.getByRole('button', { name: '解析并加入接口列表' }));

    await waitFor(() => {
      expect(parseSpy).toHaveBeenCalledWith({
        mode: 'curl',
        curl: 'curl "https://api.example.com/v1/company?name={{name}}"',
      });
    });
    expect(await screen.findByDisplayValue('查询企业信息')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'biz_http',
          transportType: 'HTTP_BRIDGE',
          endpointConfig: {},
          httpTools: [
            expect.objectContaining({
              rawToolName: 'get_company',
              displayName: '查询企业信息',
            }),
          ],
        }),
      );
    });
  });
});
