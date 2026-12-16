import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentPresetVersionDto } from '@lingshu/shared';
import { parseAdminTestSseFrame } from '../../../api/admin-test-sse';
import { adminCapabilityApi } from '../../../api/capability-api';
import { resolveAdminSidebarActivePath } from '../../../layout/AdminAppShell';
import { AdminAgentDetailPage } from './AdminAgentDetailPage';
import { AgentTestRunTab } from './AgentTestRunTab';
import { AgentVersionCompareTab } from './AgentVersionCompareTab';
import { HitlRuleBatchModal } from './HitlRuleBatchModal';
import { useDraftAutoSave, versionToFormState } from './useDraftAutoSave';

const mockUseAdminSession = vi.fn(() => ({
  permissions: ['admin.agent.read'],
  user: { id: 'usr_audit', displayName: '只读审计员' },
}));

vi.mock('../../../session/admin-session', () => ({
  useAdminSession: () => mockUseAdminSession(),
}));

const BASE_VERSION_V1: AgentPresetVersionDto = {
  id: 'aprsv_1',
  presetId: 'aprs_1',
  agentCode: 'orchestrator',
  version: 1,
  status: 'PUBLISHED',
  systemPrompt: '你是灵枢总管家。',
  modelProfileKey: 'chat.default',
  allowedTools: ['kb_search', 'delegate_to_agent'],
  featuredSkillCodes: null,
  connectorPolicy: { mode: 'ALL', allowedCategories: [], allowedConnectorIds: [] },
  kbPolicy: { mode: 'ALL', recommendedBizScopes: [], recommendedPlatformKbIds: [] },
  profileGuide: null,
  delegateTargetCodes: ['geo'],
  handoffTargetCodes: null,
  boundSkillCodes: null,
  harnessPolicy: {
    maxSteps: 12,
    memoryEnabled: true,
    keepRecentMessages: 6,
    consecutiveToolFailureLimit: 2,
    repeatToolCallThreshold: 3,
    sessionQueuePolicy: 'QUEUE_COALESCE',
    debounceMs: 1500,
  },
  hitlActionOverrides: { 'agent.handoff': 'L2_INLINE_CONFIRM' },
  changeNote: '首发正式版',
  lastTestedAt: null,
  configRevision: 1,
  publishedAt: '2026-12-15T00:00:00.000Z',
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

const BASE_VERSION_V2_DRAFT: AgentPresetVersionDto = {
  ...BASE_VERSION_V1,
  id: 'aprsv_2',
  version: 2,
  status: 'DRAFT',
  systemPrompt: '你是升级版灵枢总管家。',
  delegateTargetCodes: ['geo', 'radar'],
  harnessPolicy: {
    ...BASE_VERSION_V1.harnessPolicy,
    consecutiveToolFailureLimit: 4,
    repeatToolCallThreshold: 5,
    sessionQueuePolicy: 'DEBOUNCE_COALESCE',
    debounceMs: 2500,
  },
  changeNote: '草稿优化',
  publishedAt: null,
};

vi.mock('../../../api/capability-api', () => ({
  adminCapabilityApi: {
    getPresetDetail: vi.fn(),
    listPresetVersions: vi.fn(),
    listChatRoutingProfiles: vi.fn(),
    getHitlActionCatalog: vi.fn(),
    listSkills: vi.fn(),
    listPresets: vi.fn(),
    createPresetVersion: vi.fn(),
    updateDraftPresetVersion: vi.fn(),
    listTestSessions: vi.fn(),
    getTestSessionMessages: vi.fn(),
    createTestSession: vi.fn(),
    deleteTestSession: vi.fn(),
    sendTestMessage: vi.fn(),
    cancelTestTurn: vi.fn(),
    decideTestApproval: vi.fn(),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockUseAdminSession.mockReturnValue({
    permissions: ['admin.agent.read'],
    user: { id: 'usr_audit', displayName: '只读审计员' },
  });
  vi.mocked(adminCapabilityApi.getPresetDetail).mockResolvedValue({
    id: 'aprs_1',
    agentCode: 'orchestrator',
    name: '灵枢总管家',
    description: '全能协同总管家',
    icon: 'mecha:orchestrator',
    category: 'GENERAL',
    status: 'ACTIVE',
    publishedVersion: 1,
    canaryVersion: null,
    canaryPercent: 0,
    planSummaries: [{ planCode: 'PRO', planName: '专业版' }],
  } as never);
  vi.mocked(adminCapabilityApi.listPresetVersions).mockResolvedValue({
    items: [BASE_VERSION_V1],
  });
  vi.mocked(adminCapabilityApi.listChatRoutingProfiles).mockResolvedValue({
    items: [
      {
        profileKey: 'chat.default',
        displayName: '默认对话路由',
        description: '通用对话模型',
        status: 'ACTIVE',
        capabilitiesSummary: '标准对话',
        hasBoundModels: true,
      },
    ],
  });
  vi.mocked(adminCapabilityApi.getHitlActionCatalog).mockResolvedValue({
    builtinActions: [],
    connectorGroups: [],
    categoryWildcards: [],
  });
  vi.mocked(adminCapabilityApi.listSkills).mockResolvedValue({ items: [] });
  vi.mocked(adminCapabilityApi.listPresets).mockResolvedValue({ items: [] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AdminAgentDetailPage & 侧栏前缀高亮（Feature 953）', () => {
  it('resolveAdminSidebarActivePath 将 /agents/:agentCode 映射至 /agent-templates', () => {
    expect(resolveAdminSidebarActivePath('/agents/orchestrator')).toBe('/agent-templates');
    expect(resolveAdminSidebarActivePath('/agent-templates')).toBe('/agent-templates');
    expect(resolveAdminSidebarActivePath('/connectors')).toBe('/connectors');
  });

  it('只读审计员直达 /agents/:agentCode 可展示档案摘要、3 Tab 与中文路由名', async () => {
    render(
      <MemoryRouter initialEntries={['/agents/orchestrator']}>
        <Routes>
          <Route path="/agents/:agentCode" element={<AdminAgentDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '灵枢总管家' })).toBeTruthy();
    });
    expect(screen.getByText('orchestrator')).toBeTruthy();
    expect(screen.getByText('专业版')).toBeTruthy();
    expect(screen.getByRole('tab', { name: '版本与能力编排' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '对话试跑' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: '版本对比' })).toBeTruthy();
    expect(screen.getByText('当前账号为只读权限，可查看全量编排配置与版本差异。')).toBeTruthy();
  });
});

describe('V3：useDraftAutoSave 自动派生防丢字、IME 防抖与 409 冲突', () => {
  it('正式版自动派生请求飞行期间继续输入，不丢字并紧接着 PATCH 新草稿', async () => {
    let resolveCreate!: (val: AgentPresetVersionDto) => void;
    vi.mocked(adminCapabilityApi.createPresetVersion).mockImplementation(
      () =>
        new Promise<AgentPresetVersionDto>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const patchedV2: AgentPresetVersionDto = {
      ...BASE_VERSION_V2_DRAFT,
      systemPrompt: '第一次输入 + 飞行期追加输入',
      configRevision: 2,
    };
    vi.mocked(adminCapabilityApi.updateDraftPresetVersion).mockResolvedValue(patchedV2);

    const onVersionSaved = vi.fn();
    const { result } = renderHook(() =>
      useDraftAutoSave({
        agentCode: 'orchestrator',
        activeVersion: BASE_VERSION_V1,
        existingDraft: null,
        canManage: true,
        onVersionSaved,
      }),
    );

    // 1. 立即触发派生草稿请求（进入飞行期）
    act(() => {
      result.current.scheduleSave(
        { ...versionToFormState(BASE_VERSION_V1), systemPrompt: '第一次输入' },
        'IMMEDIATE',
      );
    });
    expect(adminCapabilityApi.createPresetVersion).toHaveBeenCalledTimes(1);

    // 2. 飞行期间用户继续输入
    act(() => {
      result.current.scheduleSave(
        { ...versionToFormState(BASE_VERSION_V1), systemPrompt: '第一次输入 + 飞行期追加输入' },
        'IMMEDIATE',
      );
    });

    // 3. 派生请求返回 v2 草稿，串行队列应立刻基于 v2(r1) 发起 PATCH 保存追加输入
    await act(async () => {
      resolveCreate({ ...BASE_VERSION_V2_DRAFT, systemPrompt: '第一次输入', configRevision: 1 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(adminCapabilityApi.updateDraftPresetVersion).toHaveBeenCalledTimes(1);
    });
    expect(adminCapabilityApi.updateDraftPresetVersion).toHaveBeenCalledWith(
      'orchestrator',
      2,
      expect.objectContaining({
        expectedRevision: 1,
        systemPrompt: '第一次输入 + 飞行期追加输入',
      }),
    );
    expect(onVersionSaved).toHaveBeenNthCalledWith(1, expect.objectContaining({ version: 2 }), true);
    expect(onVersionSaved).toHaveBeenNthCalledWith(2, expect.objectContaining({ configRevision: 2 }), false);
  });

  it('中文 IME 组词期间不触发防抖请求，409 冲突保留本地输入进入 CONFLICT 态', async () => {
    vi.useFakeTimers();
    vi.mocked(adminCapabilityApi.updateDraftPresetVersion).mockRejectedValue({
      code: 'AGENT_PRESET_VERSION_CONFLICT',
      message: '草稿已被其他管理员更新',
      meta: { latestVersion: { ...BASE_VERSION_V2_DRAFT, configRevision: 3 } },
    });

    const { result } = renderHook(() =>
      useDraftAutoSave({
        agentCode: 'orchestrator',
        activeVersion: BASE_VERSION_V2_DRAFT,
        existingDraft: BASE_VERSION_V2_DRAFT,
        canManage: true,
        onVersionSaved: vi.fn(),
      }),
    );

    // IME 组词中：450ms 后不应发请求
    act(() => {
      result.current.isComposingRef.current = true;
      result.current.scheduleSave(
        { ...versionToFormState(BASE_VERSION_V2_DRAFT), systemPrompt: '正在组词' },
        'DEBOUNCED',
      );
      vi.advanceTimersByTime(600);
    });
    expect(adminCapabilityApi.updateDraftPresetVersion).not.toHaveBeenCalled();

    // 结束组词后立即保存 -> 命中 409 CONFLICT
    act(() => {
      result.current.isComposingRef.current = false;
      result.current.scheduleSave(
        { ...versionToFormState(BASE_VERSION_V2_DRAFT), systemPrompt: '组词完成' },
        'IMMEDIATE',
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.state).toBe('CONFLICT');
    expect(result.current.conflictServerVersion?.configRevision).toBe(3);
  });
});

describe('V3：HitlRuleBatchModal 跨组搜索保留勾选、组内全选与自定义动作键', () => {
  it('支持跨组搜索保留已勾选、组内全选未配项及手动输入合法自定义动作键', () => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      <HitlRuleBatchModal
        open
        catalog={{
          builtinActions: [
            {
              actionKey: 'agent.handoff',
              label: '业务移交',
              description: '移交给其他数字员工',
              defaultLevel: 'L2_INLINE_CONFIRM',
              isExternalWrite: false,
              isHardRedline: false,
              matchScope: 'EXACT',
            },
          ],
          categoryWildcards: [
            {
              actionKey: 'connector.write.*',
              label: '所有外部写操作',
              description: '全局写操作通配',
              defaultLevel: 'L2_INLINE_CONFIRM',
              isExternalWrite: true,
              isHardRedline: false,
              matchScope: 'CATEGORY_WILDCARD',
            },
          ],
          connectorGroups: [],
        }}
        existingOverrides={{}}
        onClose={onClose}
        onApply={onApply}
      />,
    );

    // 搜索并勾选「业务移交」
    const searchInput = screen.getByLabelText('搜索审批动作');
    fireEvent.change(searchInput, { target: { value: '移交' } });
    fireEvent.click(screen.getByRole('button', { name: /全选未配项/ }));

    // 切换搜索关键词后保留已勾选，并添加合法自定义键
    fireEvent.change(searchInput, { target: { value: '全局' } });
    const customInput = screen.getByPlaceholderText('例如：connector.custom.send_msg…');
    fireEvent.change(customInput, { target: { value: 'connector.crm.send_sms' } });
    fireEvent.click(screen.getByRole('button', { name: '加入待选' }));

    // 确认添加 2 条规则
    fireEvent.click(screen.getByRole('button', { name: '添加 2 条规则' }));
    expect(onApply).toHaveBeenCalledWith({
      'agent.handoff': 'L2_INLINE_CONFIRM',
      'connector.crm.send_sms': 'L2_INLINE_CONFIRM',
    });
  });
});

describe('V3：AgentTestRunTab 双轨命名 SSE 帧解析、StepRail 与运行指标', () => {
  it('parseAdminTestSseFrame 正确解析命名预览帧与事实帧并忽略心跳注释', () => {
    expect(parseAdminTestSseFrame(': keepalive')).toBeNull();
    expect(
      parseAdminTestSseFrame('event: text.delta\ndata: {"turnId":"t1","delta":"你好"}'),
    ).toEqual({
      id: '',
      type: 'text.delta',
      data: { turnId: 't1', delta: '你好' },
    });
    expect(
      parseAdminTestSseFrame('id: 12\nevent: a2ui.surface\ndata: {"surfaceId":"s1"}'),
    ).toEqual({
      id: '12',
      type: 'a2ui.surface',
      data: { surfaceId: 's1' },
    });
  });

  it('订阅双轨命名 SSE 流：实时拼接 text.delta、渲染 StepRail，并在 turn.state 终态刷新消息与中文指标', async () => {
    const encoder = new TextEncoder();
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controllerRef = ctrl;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      ),
    );

    vi.mocked(adminCapabilityApi.listTestSessions).mockResolvedValue({
      items: [
        {
          id: 'sess_1',
          agentCode: 'orchestrator',
          presetVersion: 2,
          presetConfigRevision: 1,
          title: '试跑会话 1',
          isStale: false,
          presetSnapshot: null,
          lastActiveAt: '2026-12-15T00:00:00.000Z',
          createdAt: '2026-12-15T00:00:00.000Z',
        },
      ],
    });
    vi.mocked(adminCapabilityApi.getTestSessionMessages)
      .mockResolvedValueOnce({
        session: { id: 'sess_1' },
        messages: [],
        activeTurn: null,
        presetConfigRevision: 1,
        presetSnapshot: null,
        isStale: false,
        runMetrics: [],
      } as never)
      .mockResolvedValueOnce({
        session: { id: 'sess_1' },
        messages: [
          {
            seq: 1,
            role: 'assistant',
            content: '试跑已完成回复',
            createdAt: '2026-12-15T00:01:00.000Z',
          },
        ],
        activeTurn: null,
        presetConfigRevision: 1,
        presetSnapshot: null,
        isStale: false,
        runMetrics: [
          {
            runId: 'run_1',
            turnId: 'turn_1',
            status: 'COMPLETED',
            turnEndReason: 'COMPLETED',
            thinkingMode: 'DEEP',
            stepCount: 3,
            maxSteps: 12,
            totalDurationMs: 2400,
            toolCallCount: 1,
            createdAt: '2026-12-15T00:00:58.000Z',
            finishedAt: '2026-12-15T00:01:00.000Z',
          },
        ],
      } as never);

    render(
      <AgentTestRunTab
        agentCode="orchestrator"
        versions={[BASE_VERSION_V2_DRAFT]}
        initialVersion={2}
        canManage
        onTestRunActivity={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    // 推送命名预览帧：tool.progress + text.delta
    act(() => {
      controllerRef.enqueue(
        encoder.encode(
          'event: tool.progress\ndata: {"step":"kb_search","status":"running","summary":"检索知识库"}\n\n' +
            'event: text.delta\ndata: {"turnId":"turn_1","delta":"流式增量片段"}\n\n',
        ),
      );
    });

    await waitFor(() => {
      expect(screen.getByText('检索知识库')).toBeTruthy();
      expect(screen.getByText('流式增量片段')).toBeTruthy();
    });

    // 推送命名事实帧：turn.state COMPLETED -> 刷新消息并展示中文结束态与指标
    act(() => {
      controllerRef.enqueue(
        encoder.encode('id: 5\nevent: turn.state\ndata: {"turnId":"turn_1","status":"COMPLETED"}\n\n'),
      );
      controllerRef.close();
    });

    await waitFor(() => {
      expect(screen.getByText('试跑已完成回复')).toBeTruthy();
      expect(screen.getByText('正常完成')).toBeTruthy();
      expect(screen.getByText('3/12 步')).toBeTruthy();
      expect(screen.getByText('耗时 2.4s')).toBeTruthy();
    });
  });
});

describe('V3：AgentVersionCompareTab 默认正式版 vs 草稿、中文排队策略与员工中文名', () => {
  it('默认对比正式版 vs 草稿，展示中文排队策略、员工中文名及两项失败/重复护栏', () => {
    render(
      <AgentVersionCompareTab
        versions={[BASE_VERSION_V2_DRAFT, BASE_VERSION_V1]}
        chatProfiles={[
          {
            profileKey: 'chat.default',
            displayName: '默认对话路由',
            description: '通用对话模型',
            status: 'ACTIVE',
            capabilitiesSummary: '标准对话',
            hasBoundModels: true,
          },
        ]}
        allPresets={[
          { agentCode: 'geo', name: '增长内容专员' } as never,
          { agentCode: 'radar', name: '商机雷达专员' } as never,
        ]}
        initialRightVersion={null}
      />,
    );

    expect(screen.getByText('增长内容专员、商机雷达专员')).toBeTruthy();
    expect(screen.getByText('排队合并（防抖 1500ms）')).toBeTruthy();
    expect(screen.getByText('防抖合并（防抖 2500ms）')).toBeTruthy();
    expect(screen.getByText('连续工具失败熔断')).toBeTruthy();
    expect(screen.getByText('重复调用死循环阈值')).toBeTruthy();
  });
});
