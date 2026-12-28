// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  LeadAttributionSummaryDto,
  LeadDetailDto,
  LeadId,
  LeadListItemDto,
  StoreId,
  UserId,
} from '@lingshu/shared';
import { LeadCenterPage } from './LeadCenterPage';
import { merchantLeadApi, type LeadListResponseDto } from './lead-api';

const mockSession = {
  user: { id: 'usr_owner1' as UserId, displayName: '王老板', role: 'tenant_owner' as const },
  stores: [{ id: 'str_1' as StoreId, name: '静安店' }],
};

vi.mock('../../session/merchant-session', () => ({
  useMerchantSession: () => mockSession,
}));

vi.mock('./CommentSoftAttributionBanner', () => ({
  CommentSoftAttributionBanner: () => null,
}));

const sampleLead: LeadListItemDto = {
  id: 'ld_1' as LeadId,
  storeId: 'str_1' as StoreId,
  storeName: '静安店',
  customerName: '王女士',
  phoneMasked: '138****8000',
  hasPhone: true,
  contactNote: null,
  status: 'CONTACTING',
  statusLabel: '跟进中',
  intentLevel: 'A',
  intentLevelLabel: 'A 级高意向',
  assigneeUserId: 'usr_owner1' as UserId,
  assigneeName: '王老板',
  firstTouchChannel: 'GEO_PAGE',
  firstTouchChannelLabel: 'AI 品牌名片页',
  firstTouchAttributionMode: 'STRONG',
  firstTouchObjectName: '春季隐形矫正页',
  firstTouchIntentTag: '隐形矫正报价',
  lastTouchChannel: 'GEO_PAGE',
  lastTouchChannelLabel: 'AI 品牌名片页',
  lastTouchIntentTag: '隐形矫正报价',
  touchpointCount: 2,
  handoffState: 'DEGRADED',
  handoffStateLabel: '降级待人工',
  latestHandoffId: null,
  handoffTargetAgentCode: 'private_sales',
  handoffTargetAgentName: '私域导购',
  handoffDegradedReason: '积分不足，请充值后重试',
  handoffDegradedCode: 'INSUFFICIENT_CREDITS',
  dealAmountCents: null,
  dealCount: 0,
  lostReason: null,
  invalidReason: null,
  lastFollowedAt: null,
  nextFollowUpAt: new Date(Date.now() - 3600_000).toISOString(),
  firstTouchAt: new Date(Date.now() - 7200_000).toISOString(),
  lastTouchAt: new Date(Date.now() - 600_000).toISOString(),
};

const sampleListRes: LeadListResponseDto = {
  items: [sampleLead],
  total: 1,
  page: 1,
  pageSize: 20,
  storeCount: 1,
  sourceChannels: [{ code: 'GEO_PAGE', label: 'AI 品牌名片页' }],
  assignees: [
    { id: 'usr_owner1' as UserId, displayName: '王老板' },
    { id: 'usr_sales2' as UserId, displayName: '李顾问' },
  ],
};

const sampleSummary: LeadAttributionSummaryDto = {
  totals: {
    totalCount: 12,
    validCount: 11,
    qualifiedCount: 4,
    wonCount: 2,
    pricedWonCount: 2,
    totalDealAmountCents: 680000,
    degradedCount: 1,
    overdueCount: 2,
    needsAttentionCount: 2,
    validConversionRate: 0.1818,
  },
  groups: [
    {
      groupKey: 'GEO_PAGE',
      groupLabel: 'AI 品牌名片页',
      totalCount: 12,
      validCount: 11,
      qualifiedCount: 4,
      wonCount: 2,
      pricedWonCount: 2,
      totalDealAmountCents: 680000,
      validConversionRate: 0.1818,
    },
  ],
  lostReasons: [{ reason: 'PRICE_HIGH', label: '价格偏高', count: 3 }],
  invalidReasons: [],
};

const sampleDetail: LeadDetailDto = {
  ...sampleLead,
  wecomExternalUserId: null,
  externalPlatform: null,
  externalAccountId: null,
  firstTouchObjectType: null,
  firstTouchObjectId: null,
  firstTouchEngine: null,
  firstTouchRuleId: null,
  lastTouchAttributionMode: 'STRONG',
  lastTouchObjectType: null,
  lastTouchObjectId: null,
  lastTouchObjectName: null,
  lastTouchEngine: null,
  promisedOffer: '免费 3D 口扫',
  wonAt: null,
  closeNote: null,
  touchpoints: [],
  activities: [],
  recentDealAmountsCents: [298000],
  latestIcebreakerAdvisory: {
    mode: 'ICEBREAKER_ADVISORY',
    openingScript: '王女士您好，预约免费口扫可享专属优惠',
    sellingPoints: ['免费口扫'],
  },
  mapProspectMeta: null,
};

describe('LeadCenterPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockSession.user = { id: 'usr_owner1' as UserId, displayName: '王老板', role: 'tenant_owner' };
    vi.spyOn(merchantLeadApi, 'listLeads').mockResolvedValue(sampleListRes);
    vi.spyOn(merchantLeadApi, 'getSummary').mockResolvedValue(sampleSummary);
    vi.spyOn(merchantLeadApi, 'getDetail').mockResolvedValue(sampleDetail);
    vi.spyOn(merchantLeadApi, 'updateProgress').mockResolvedValue(sampleDetail);
    vi.spyOn(merchantLeadApi, 'batchUpdateLeads').mockResolvedValue({
      totalCount: 1,
      succeededCount: 1,
      failedItems: [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('首屏展示 4 张联动指标卡、快捷视角，切换视角不重复请求 summary', async () => {
    render(
      <MemoryRouter>
        <LeadCenterPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('王女士')).toBeTruthy();
    expect(screen.getByText('需处理（逾期/异常）')).toBeTruthy();
    expect(merchantLeadApi.getSummary).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('radio', { name: '已逾期' }));
    await waitFor(() => {
      expect(merchantLeadApi.listLeads).toHaveBeenLastCalledWith(
        expect.objectContaining({ overdueOnly: true, range: '30d' }),
      );
    });
    expect(merchantLeadApi.getSummary).toHaveBeenCalledTimes(1);
  });

  it('点击整行打开双栏详情并直接展示 AI 破冰建议，未保存修改关窗弹确认', async () => {
    render(
      <MemoryRouter>
        <LeadCenterPage />
      </MemoryRouter>,
    );

    const rowCell = await screen.findByText('王女士');
    fireEvent.click(rowCell);

    expect(await screen.findByText('数字员工《首响破冰建议》')).toBeTruthy();
    expect(screen.getByText('王女士您好，预约免费口扫可享专属优惠')).toBeTruthy();

    const saveBtn = screen.getByRole('button', { name: '保存进度' });
    expect((saveBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText('记录本次沟通要点…'), {
      target: { value: '客户约周末到店' },
    });
    expect((saveBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(merchantLeadApi.updateProgress).toHaveBeenCalledWith(
        'ld_1',
        expect.objectContaining({ note: '客户约周末到店' }),
      );
    });
  });

  it('勾选行浮现批量操作栏且不误触行点击打开详情', async () => {
    render(
      <MemoryRouter>
        <LeadCenterPage />
      </MemoryRouter>,
    );

    await screen.findByText('王女士');
    fireEvent.click(screen.getByLabelText('选择线索 王女士'));

    expect(await screen.findByText('批量派发数字员工')).toBeTruthy();
    expect(merchantLeadApi.getDetail).not.toHaveBeenCalled();
  });

  it('打开渠道复盘可点击「查看已流失线索」下钻主列表，随后点高意向指标卡自动清理冲突状态', async () => {
    render(
      <MemoryRouter>
        <LeadCenterPage />
      </MemoryRouter>,
    );

    await screen.findByText('王女士');
    fireEvent.click(screen.getByRole('button', { name: '渠道复盘' }));
    const drillBtn = await screen.findByRole('button', { name: '查看已流失线索' });
    fireEvent.click(drillBtn);

    await waitFor(() => {
      expect(merchantLeadApi.listLeads).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: 'LOST' }),
      );
    });

    fireEvent.click(screen.getByText('高意向（含成交）'));
    await waitFor(() => {
      expect(merchantLeadApi.listLeads).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: undefined, statuses: ['QUALIFIED', 'WON'] }),
      );
    });
  });

  it('详情输入非法成交额时原位提示拦截，不静默丢弃提交', async () => {
    render(
      <MemoryRouter>
        <LeadCenterPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByText('王女士'));
    await screen.findByText('数字员工《首响破冰建议》');

    fireEvent.click(screen.getByRole('button', { name: '已成交' }));
    fireEvent.change(screen.getByPlaceholderText('选填，如 2980…'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: '保存进度' }));

    expect(await screen.findByText('请输入大于 0 的有效金额（元）')).toBeTruthy();
    expect(merchantLeadApi.updateProgress).not.toHaveBeenCalled();
  });
});
