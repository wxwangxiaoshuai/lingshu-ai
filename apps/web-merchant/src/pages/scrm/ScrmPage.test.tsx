// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import { ScrmPage } from './ScrmPage';
import { scrmApi } from './scrm.api';

const mockSessionState = {
  currentStoreId: 'store_1' as StoreId,
  stores: [
    { id: 'store_1' as StoreId, name: '静安旗舰店' },
    { id: 'store_2' as StoreId, name: '徐汇门店' },
  ],
  user: {
    id: 'usr_1' as UserId,
    name: '王老板',
    role: 'tenant_owner' as 'tenant_owner' | 'store_manager',
  },
  tenant: {
    id: 'ten_1' as TenantId,
    name: '测试企业',
  },
};

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => mockSessionState,
}));

vi.mock('../../api-client', () => ({
  merchantTeamApi: {
    listMembers: vi.fn().mockResolvedValue({ items: [], pendingJoinRequestCount: 0 }),
  },
}));

vi.mock('./scrm.api', () => ({
  scrmApi: {
    getOverview: vi.fn(),
    getConnection: vi.fn(),
    listSessions: vi.fn(),
    getSessionDetail: vi.fn(),
    listChannelEntries: vi.fn(),
    listTags: vi.fn(),
    updateWelcomeRule: vi.fn(),
    updateHandoffKeywords: vi.fn(),
    updateTagPolicy: vi.fn(),
    updateTagMappings: vi.fn(),
    syncResources: vi.fn(),
    disconnectConnection: vi.fn(),
  },
}));

const paidOverview = {
  planCode: 'PRO',
  isTrialSandbox: false,
  connectionStatus: 'ACTIVE' as const,
  corpName: '灵枢测试企业',
  aiHostedCount: 4,
  pendingHumanCount: 2,
  humanActiveCount: 1,
  todayLeadsCount: 18,
  enabledChannelCodeCount: 1,
  maxChannelCodes: 50,
  kfAccountCount: 2,
  maxKfAccounts: 10,
  maxCustomHandoffKeywords: 10,
  overdraftUsedPoints: 12,
  emergencyOverdraftLimitPoints: 50,
};

describe('ScrmPage component tests (Gap #6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSessionState.user.role = 'tenant_owner';
    vi.mocked(scrmApi.listSessions).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(scrmApi.listChannelEntries).mockResolvedValue({
      items: [
        {
          id: 'wce_1',
          entryType: 'CONTACT_WAY',
          name: '抖音探店活码',
          storeId: 'store_1',
          sourceChannel: 'DOUYIN',
          kfAccountId: null,
          servicerWecomUserIdsJson: ['emp_1'],
          stateCode: 'ls_1',
          sceneCode: null,
          qrCodeUrl: 'https://work.weixin.qq.com/qr/1',
          kfUrl: null,
          intentTag: '护理体验',
          promisedOffer: '到店免费检测一次',
          entryVersion: 1,
          secretCode: '探店88',
          isEnabled: true,
          leadCount: 5,
        },
      ],
    });
    vi.mocked(scrmApi.listTags).mockResolvedValue({
      configVersion: 1,
      tagPolicy: { groupIds: ['grp_1'], exclusiveGroupId: null, overrides: [] },
      tags: [
        { id: 'wct_1', wecomTagId: 'et_1', wecomGroupId: 'grp_1', groupName: '意向等级', tagName: '高意向' },
      ],
      mappings: [],
    });
  });

  it('renders TRIAL sandbox with 3 steps, COPY-01 and Link to billing without L0 jargon', async () => {
    vi.mocked(scrmApi.getOverview).mockResolvedValue({
      ...paidOverview,
      planCode: 'TRIAL',
      isTrialSandbox: true,
      connectionStatus: 'DISCONNECTED',
      corpName: null,
      aiHostedCount: 0,
      pendingHumanCount: 0,
      humanActiveCount: 0,
      todayLeadsCount: 0,
      enabledChannelCodeCount: 0,
      maxChannelCodes: 0,
      overdraftUsedPoints: 0,
      emergencyOverdraftLimitPoints: 0,
    });
    vi.mocked(scrmApi.getConnection).mockResolvedValue(null);

    render(
      <MemoryRouter initialEntries={['/scrm']}>
        <ScrmPage />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: '私域中心' })).toBeTruthy();
    expect(await screen.findByText(/当前为体验沙箱模式/)).toBeTruthy();
    expect(screen.getByRole('link', { name: '升级解锁真实企微' }).getAttribute('href')).toBe('/settings/billing');

    fireEvent.click(screen.getByRole('button', { name: '3 · 转人工提醒' }));
    expect(screen.getByText(/命中底价与人工请求/)).toBeTruthy();
    expect(screen.queryByText(/\bL0\b/)).toBeNull();
  });

  it('renders paid mode overdraft CTA, settings welcome offer editor, local keyword test, AI tag rules, and multi-store read-only guard', async () => {
    vi.mocked(scrmApi.getOverview).mockResolvedValue(paidOverview);
    vi.mocked(scrmApi.getConnection).mockResolvedValue({
      id: 'wconn_1',
      connectMode: 'SELF_BUILT',
      corpId: 'ww_test',
      corpName: '灵枢测试企业',
      agentId: 1000001,
      status: 'ACTIVE',
      configVersion: 1,
      tagPolicy: { groupIds: ['grp_1'], exclusiveGroupId: null, overrides: [] },
      welcomeTemplateText: '您好{customerName}！\n预约福利：{promisedOffer}。',
      customHandoffKeywords: ['开发票'],
      lastSyncedAt: null,
      kfAccounts: [],
      members: [],
    });

    const { rerender } = render(
      <MemoryRouter initialEntries={['/scrm?tab=settings']}>
        <ScrmPage />
      </MemoryRouter>,
    );

    expect((await screen.findByRole('link', { name: '立即充值' })).getAttribute('href')).toBe('/settings/billing');
    expect(await screen.findByText('今日入池线索')).toBeTruthy();
    expect(await screen.findByRole('button', { name: '解除绑定' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'AI 接待规则' }));
    expect(await screen.findByRole('button', { name: '编辑福利' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '试一句客户消息' }));
    const testInput = await screen.findByLabelText('客户消息');
    fireEvent.change(testInput, { target: { value: '我想找人工问底价' } });
    expect(await screen.findByText(/提到「找人工、底价」/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    fireEvent.click(screen.getByRole('button', { name: /遇到特定情况/ }));
    vi.mocked(scrmApi.updateTagMappings).mockResolvedValue({ configVersion: 2 });
    fireEvent.click((await screen.findAllByRole('button', { name: '选择标签' }))[0]!);
    fireEvent.click(await screen.findByRole('checkbox', { name: '高意向' }));
    fireEvent.click(screen.getByRole('button', { name: /保存规则/ }));
    await waitFor(() => expect(scrmApi.updateTagMappings).toHaveBeenCalledTimes(1));

    mockSessionState.user.role = 'store_manager';
    rerender(
      <MemoryRouter initialEntries={['/scrm?tab=settings']}>
        <ScrmPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/多门店模式下，企业微信连接、全局欢迎语与标签授权仅限企业老板修改/)).toBeTruthy();
  });
});
