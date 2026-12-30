import type { DashboardPinId, DashboardSnapshotDto, StoreId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MerchantApiError } from '../../api-client';
import { merchantDashboardApi } from './dashboard-api';
import { DashboardPage } from './DashboardPage';

const mockNavigate = vi.fn();

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => ({
    user: { id: 'usr_owner1', role: 'tenant_owner', displayName: '张老板', mobile: '13800000000' },
    stores: [
      { id: 'str_1' as StoreId, name: '杭州滨江店', city: '杭州', address: '滨江路', status: 'ACTIVE' },
    ],
    currentStoreId: 'str_1' as StoreId,
  }),
}));

vi.mock('./dashboard-api', () => ({
  merchantDashboardApi: {
    getSnapshot: vi.fn(),
    askQuestion: vi.fn(),
    createPin: vi.fn(),
    updatePin: vi.fn(),
    deletePin: vi.fn(),
    getPinData: vi.fn(),
  },
}));

function makeSnapshot(overrides: Partial<DashboardSnapshotDto> = {}): DashboardSnapshotDto {
  return {
    viewMode: 'NORMAL',
    updatedAt: '2026-12-29T01:30:00.000Z',
    scope: {
      range: '7D',
      selectedStoreId: 'ALL',
      stores: [{ id: 'str_1' as StoreId, name: '杭州滨江店' }],
      isMultiStore: false,
      canSwitchStore: false,
      canCompareStores: false,
      canViewFinancial: true,
      canManageRoutines: true,
    },
    onboardingSteps: [
      {
        key: 'CONNECT_CHANNEL',
        title: '连接企微或电脑助手',
        description: '打通获客与自动回复链路',
        completed: false,
        actionType: 'INSPECT_NAV',
        targetPath: '/scrm?tab=config',
        ctaLabel: '立即配置',
      },
    ],
    latestBrief: {
      id: 'pbi_1',
      title: '今日 AI 经营早报',
      summary: '近 7 天新增线索 128 条，小红书贡献最高。',
      broadcastKind: 'BRIEF',
      createdAt: '2026-12-29T00:30:00.000Z',
      isToday: true,
      unreadCount: 1,
    },
    alerts: [],
    kpis: [
      { key: 'NEW_LEADS', label: '新增线索', value: 128, unit: 'COUNT', deltaPct: 18.5 },
      { key: 'DEAL_AMOUNT', label: '已成交金额', value: 4280000, unit: 'CNY_CENTS', deltaPct: 24.2 },
      { key: 'SCRM_ACCEPTED', label: '私域承接', value: 86, unit: 'COUNT', deltaPct: 9.4 },
      { key: 'AI_SAVED_HOURS', label: 'AI 帮省人工', value: 38.4, unit: 'HOURS', deltaPct: 15.1 },
    ],
    aiRoi: {
      savedHours: 38.4,
      totalMinutes: 2304,
      actions: {
        wecomAutoReply: 412,
        contentGenerated: 26,
        matrixPublished: 48,
        publicLeadMined: 64,
        nurtureTriggered: 44,
      },
      creditConsumedPoints: 320,
      creditAvailablePoints: 1800,
    },
    publicVoice: {
      viralImpressions: { value: 84200, available: true },
      geoMentionRatePct: { value: 62.5, sampleCount: 16, available: true },
      publishedContents: { value: 48, available: true },
    },
    funnel: [
      { key: 'NEW', label: '新增线索入池', count: 128, conversionPct: null },
      { key: 'CONTACTED', label: '已触达', count: 94, conversionPct: 73.4 },
      { key: 'HIGH_INTENT', label: 'A 级高意向', count: 46, conversionPct: 48.9 },
      { key: 'WON', label: '已成交', count: 18, conversionPct: 39.1 },
    ],
    rankings: {
      channels: [
        { channel: 'XHS', label: '小红书评论', leadsCount: 54, highIntentCount: 22, wonCount: 9, sharePct: 42.2, dealAmountCents: 2100000 },
      ],
      agents: [
        { domain: 'wecom', label: '企微私域顾问', completedActions: 412, savedHours: 13.7, consumedPoints: 110 },
      ],
      stores: [],
    },
    pins: [],
    ...overrides,
  };
}

describe('DashboardPage（908 液态经营驾驶舱）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('日常态渲染早报、4 格 KPI、AI 省人战绩、0 异常平静条与漏斗下钻', async () => {
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(makeSnapshot());
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('¥42,800')).toBeTruthy();
    expect(screen.getByText(/累计节省人工约/)).toBeTruthy();
    expect(screen.getByText('运行正常')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /A 级高意向/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/crm?status=QUALIFIED');
  });

  it('冷启动态折叠空图表并展示 3 步点亮画布', async () => {
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(
      makeSnapshot({ viewMode: 'COLD_START' }),
    );
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('3 步点亮你的 AI 经营驾驶舱')).toBeTruthy();
    expect(screen.queryByText('公域声量与全域转化漏斗')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /连接企微或电脑助手/ }));
    expect(mockNavigate).toHaveBeenCalledWith('/scrm?tab=config');
  });

  it('支持问数生图并一键固定为 Pin 卡片，以及 402 积分不足原位引导', async () => {
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(makeSnapshot());
    vi.mocked(merchantDashboardApi.askQuestion)
      .mockResolvedValueOnce({
        status: 'OK',
        title: '近 7 天渠道线索分布',
        summary: '小红书评论排名首位（54 条）。',
        consumedPoints: 1,
        canPin: true,
        querySpec: {
          specVersion: 1,
          toolId: 'query_channel_ranking',
          range: '7D',
          chartType: 'DISTRIBUTION',
        },
        payload: {
          kind: 'DISTRIBUTION',
          unit: 'COUNT',
          items: [{ label: '小红书评论', value: 54, sharePct: 42.2 }],
        },
      })
      .mockRejectedValueOnce(
        new MerchantApiError({
          code: 'BILLING_INSUFFICIENT_CREDITS',
          httpStatus: 402,
          message: '当前积分余额不足，请先充值',
        }),
      );

    vi.mocked(merchantDashboardApi.createPin).mockResolvedValueOnce({
      id: 'dpv_pin123456' as DashboardPinId,
      title: '近 7 天渠道线索分布',
      toolId: 'query_channel_ranking',
      chartType: 'DISTRIBUTION',
      defaultRange: '7D',
      specVersion: 1,
      querySpec: {
        specVersion: 1,
        toolId: 'query_channel_ranking',
        range: '7D',
        chartType: 'DISTRIBUTION',
      },
      sortOrder: 0,
      createdAt: '2026-12-29T01:35:00.000Z',
      updatedAt: '2026-12-29T01:35:00.000Z',
      status: 'OK',
      effectiveRange: '7D',
      summary: '小红书评论排名首位（54 条）。',
      payload: {
        kind: 'DISTRIBUTION',
        unit: 'COUNT',
        items: [{ label: '小红书评论', value: 54, sharePct: 42.2 }],
      },
    });

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    const input = await screen.findByLabelText('输入经营分析问题');
    fireEvent.change(input, { target: { value: '近 7 天各渠道线索排行' } });
    fireEvent.click(screen.getByRole('button', { name: '生成视图' }));

    expect(await screen.findByText('近 7 天渠道线索分布')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /固定到驾驶舱/ }));

    await waitFor(() => {
      expect(screen.getByText('我的固定视角（1 / 3）')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: '生成视图' }));
    expect(await screen.findByText('当前积分余额不足')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '前往补充积分' }));
    expect(mockNavigate).toHaveBeenCalledWith('/settings/billing');
  });

  it('PRO 多店老板切换「门店」Tab 展示企业版升级引导，企业版多店老板点击门店行可切换顶栏门店视角', async () => {
    const base = makeSnapshot();
    const multiStores = [
      { id: 'str_1' as StoreId, name: '杭州滨江店' },
      { id: 'str_2' as StoreId, name: '杭州西湖店' },
    ];

    // 1. PRO 多店老板：可见「门店」Tab，切入后展示升级企业版引导
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(
      makeSnapshot({
        scope: {
          ...base.scope,
          stores: multiStores,
          isMultiStore: true,
          canSwitchStore: true,
          canCompareStores: false,
        },
      }),
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('效能排行')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '门店' }));
    expect(await screen.findByText('按门店对比排行需升级企业定制版')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '了解并升级企业定制版' }));
    expect(mockNavigate).toHaveBeenCalledWith('/settings/billing');
    unmount();

    // 2. 企业版多店老板：点击门店行触发切换该门店视角
    const enterpriseSnap = makeSnapshot({
      scope: {
        ...base.scope,
        stores: multiStores,
        isMultiStore: true,
        canSwitchStore: true,
        canCompareStores: true,
      },
      rankings: {
        ...base.rankings,
        stores: [
          {
            storeId: 'str_2' as StoreId,
            storeName: '杭州西湖店',
            leadsCount: 66,
            wonCount: 11,
            conversionPct: 16.7,
            dealAmountCents: 2680000,
          },
        ],
      },
    });
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValue(enterpriseSnap);

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('效能排行')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '门店' }));
    fireEvent.click(await screen.findByRole('button', { name: '切换到 杭州西湖店 经营视角' }));

    await waitFor(() => {
      expect(merchantDashboardApi.getSnapshot).toHaveBeenCalledWith(
        expect.objectContaining({ storeId: 'str_2' }),
      );
    });
  });

  it('冷启动态已固定的 Pin 卡片仍可见并支持一键问总管家，异常雷达超 4 条支持折叠展开', async () => {
    const pinnedItem = {
      id: 'dpv_coldpin1' as DashboardPinId,
      title: '近 7 天渠道线索分布',
      toolId: 'query_channel_ranking' as const,
      chartType: 'DISTRIBUTION' as const,
      defaultRange: '7D' as const,
      specVersion: 1 as const,
      querySpec: {
        specVersion: 1 as const,
        toolId: 'query_channel_ranking' as const,
        range: '7D' as const,
        chartType: 'DISTRIBUTION' as const,
      },
      sortOrder: 0,
      createdAt: '2026-12-29T01:35:00.000Z',
      updatedAt: '2026-12-29T01:35:00.000Z',
      status: 'OK' as const,
      effectiveRange: '7D' as const,
      summary: '冷启动期仍可查看已固定视角。',
      payload: {
        kind: 'DISTRIBUTION' as const,
        unit: 'COUNT' as const,
        items: [{ label: '小红书评论', value: 12, sharePct: 100 }],
      },
    };

    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(
      makeSnapshot({ viewMode: 'COLD_START', pins: [pinnedItem] }),
    );

    const { unmount } = render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('3 步点亮你的 AI 经营驾驶舱')).toBeTruthy();
    expect(screen.getByText('我的固定视角（1 / 3）')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '问总管家' }));
    expect(mockNavigate).toHaveBeenCalledWith(
      '/workbench',
      expect.objectContaining({
        state: expect.objectContaining({
          prefillPrompt: expect.stringContaining('近 7 天渠道线索分布'),
        }),
      }),
    );
    unmount();

    // 异常雷达超 4 条默认折叠并可展开
    vi.mocked(merchantDashboardApi.getSnapshot).mockResolvedValueOnce(
      makeSnapshot({
        viewMode: 'FIREFIGHT',
        alerts: [
          { code: 'CREDIT_LOW', severity: 'CRITICAL', title: '告警1', detail: '明细1', count: 1, actionType: 'INSPECT_NAV', actionLabel: '去处理', targetPath: '/settings/billing' },
          { code: 'DESKTOP_OFFLINE', severity: 'CRITICAL', title: '告警2', detail: '明细2', count: 1, actionType: 'INSPECT_NAV', actionLabel: '去处理', targetPath: '/desktop' },
          { code: 'WECOM_ERROR', severity: 'CRITICAL', title: '告警3', detail: '明细3', count: 1, actionType: 'INSPECT_NAV', actionLabel: '去处理', targetPath: '/scrm?tab=config' },
          { code: 'LEAD_OVERDUE', severity: 'WARNING', title: '告警4', detail: '明细4', count: 1, actionType: 'INSPECT_NAV', actionLabel: '去处理', targetPath: '/crm?overdueOnly=true' },
          { code: 'APPROVAL_BACKLOG', severity: 'WARNING', title: '告警5', detail: '明细5', count: 1, actionType: 'INSPECT_NAV', actionLabel: '去处理', targetPath: '/approvals' },
        ],
      }),
    );

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('告警4')).toBeTruthy();
    expect(screen.queryByText('告警5')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开其余 1 条' }));
    expect(screen.getByText('告警5')).toBeTruthy();
  });
});
