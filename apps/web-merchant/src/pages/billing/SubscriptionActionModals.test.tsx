import {useState} from 'react';
import {MemoryRouter} from 'react-router';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {MerchantSubscriptionViewDto, PublicCatalogSkuDto} from '@lingshu/shared';
import {merchantSubscriptionApi as api, type RenewalQuoteDto} from '../../api/subscription-api';
import {SubscriptionActionModals, type SubscriptionModalAction} from './SubscriptionActionModals';
import {canStartPlan, resolveEntry} from './subscription-routing';

vi.mock('../../session/merchant-session', () => ({useMerchantSession: () => ({tenant: null})}));

function makeView(
  overrides: Partial<MerchantSubscriptionViewDto['subscription']>,
): MerchantSubscriptionViewDto {
  return {
    subscription: {
      id: 'sub_01',
      status: 'ACTIVE',
      planCode: 'PRO',
      billingCycle: 'MONTHLY',
      skuCode: 'PLAN_PRO',
      skuVersion: 1,
      currentPeriodStart: '2026-12-01T00:00:00.000Z',
      currentPeriodEnd: '2027-01-01T00:00:00.000Z',
      gracePeriodEnd: null,
      frozenAt: null,
      pendingPlanCode: null,
      pendingEffectiveAt: null,
      pendingBillingCycle: null,
      hasEverSubscribedFormal: true,
      ...overrides,
    },
    quota: {
      maxStores: 50,
      maxSubAccounts: 100,
      maxDesktopNodes: 20,
      maxSocialAccounts: 100,
      freeStorageGb: 100,
      cloudConcurrencyLimit: 10,
      creditPackDiscountBps: 8500,
      carryoverRateBps: 5000,
      allowTempHire: false,
    },
    enabledAgents: ['orchestrator'],
    monthlyGrantPoints: 55000,
    usage: { activeStores: 1, activeSubAccounts: 1 },
    nextCreditGrantAt: null,
    pendingCreditScheduleCount: 0,
  };
}

function plan(planCode: 'LITE' | 'PRO' | 'ENTERPRISE'): PublicCatalogSkuDto {
  return {
    skuCode: 'PLAN_' + planCode, planCode, skuType: 'PLAN', purchaseChannel: planCode === 'ENTERPRISE' ? 'CONTACT_SALES' : 'SELF_SERVE',
    displayName: planCode === 'ENTERPRISE' ? '企业定制版' : planCode === 'LITE' ? '轻量获客组' : '全能增长小队', description: '',
    badgeText: null, highlight: false, sortOrder: 1, version: 1, basePriceMicros: 199000000,
    cycleDiscounts: {}, payload: {}, eligibilityRule: null,
  };
}

function Harness({entry = 'pricing'}: {entry?: SubscriptionModalAction}) {
  const [action, setAction] = useState<SubscriptionModalAction>(entry);
  return <MemoryRouter><SubscriptionActionModals view={null} canManage action={action}
    onActionChange={setAction} onRefreshAll={vi.fn()} /></MemoryRouter>;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('订阅入口', () => {
  it.each(['LITE', 'PRO'] as const)('已有轻量套餐，选择 %s 不请求首次购买报价', async target => {
    vi.spyOn(api, 'getCurrent').mockResolvedValue(makeView({planCode: 'LITE', billingCycle: 'QUARTERLY'}));
    vi.spyOn(api, 'listCatalogSkus').mockResolvedValue([plan('LITE'), plan('PRO'), plan('ENTERPRISE')]);
    const purchase = vi.spyOn(api, 'previewPurchase').mockRejectedValue(new Error());
    const renew = vi.spyOn(api, 'previewRenewal').mockReturnValue(new Promise(() => {}));
    const upgrade = vi.spyOn(api, 'previewUpgrade').mockReturnValue(new Promise(() => {}));
    render(<Harness />);
    const card = await screen.findByText(target === 'LITE' ? '轻量获客组' : '全能增长小队');
    expect(purchase).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(screen.getByText('当前套餐')).toBeTruthy();
    expect(screen.getByText('企业定制版')).toBeTruthy();
    fireEvent.click(card);
    expect(screen.getByRole('dialog')).toBe(dialog);
    if (target === 'PRO') {
      await waitFor(() => expect(upgrade).toHaveBeenCalledWith({targetSkuCode: 'PLAN_PRO', targetBillingCycle: 'QUARTERLY'}));
      expect(renew).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(renew).toHaveBeenCalledWith({targetPlanCode: 'LITE', billingCycle: 'QUARTERLY'}));
      expect(renew).toHaveBeenCalledTimes(1);
      expect(upgrade).not.toHaveBeenCalled();
    }
    expect(purchase).not.toHaveBeenCalled();
  });

  it('试用到期可开通，正式订阅到期走续费，企业合同联系顾问', () => {
    const trial = makeView({status: 'FROZEN_READONLY', planCode: 'TRIAL'}).subscription;
    expect(canStartPlan(trial)).toBe(true);
    expect(resolveEntry(trial, 'renewal')).toBe('pricing');
    for (const status of ['GRACE_PERIOD', 'FROZEN_READONLY'] as const) {
      const sub = makeView({status}).subscription;
      expect(canStartPlan(sub)).toBe(false);
      expect(resolveEntry(sub, 'upgrade')).toBe('renewal');
    }
    expect(resolveEntry(makeView({planCode: 'ENTERPRISE'}).subscription, 'pricing')).toBe('advisor');
  });

  it('预约降级后保留取消入口', () => {
    const sub = makeView({status: 'PENDING_DOWNGRADE', pendingPlanCode: 'LITE'}).subscription;
    expect(resolveEntry(sub, 'cancel-downgrade')).toBe('cancel-downgrade');
  });
});

function quote(total: number): RenewalQuoteDto {
  return {
    targetPlanCode: 'PRO', targetBillingCycle: 'MONTHLY', isAdvanceRenewal: false,
    newPeriodStart: '2026-12-15', newPeriodEnd: '2027-01-15', lineItems: [],
    totalListMicros: total, totalPayMicros: total,
  };
}

describe('订阅报价与顾问入口', () => {
  it('宽限期切换目标套餐时沿用弹窗，迟到的原报价不会覆盖新报价', async () => {
    vi.spyOn(api, 'getCurrent').mockResolvedValue(makeView({status: 'GRACE_PERIOD'}));
    vi.spyOn(api, 'listCatalogSkus').mockResolvedValue([plan('LITE'), plan('PRO'), plan('ENTERPRISE')]);
    let resolveFirst!: (value: RenewalQuoteDto) => void;
    const first = new Promise<RenewalQuoteDto>(resolve => { resolveFirst = resolve; });
    const renew = vi.spyOn(api, 'previewRenewal').mockReturnValueOnce(first)
      .mockResolvedValue({...quote(188000000), targetPlanCode: 'LITE'});
    render(<Harness entry="renewal" />);
    await waitFor(() => expect(renew).toHaveBeenCalledTimes(1));
    const dialog = screen.getByRole('dialog');
    expect(screen.getAllByText(/当前套餐 · 全能增长小队/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByText('轻量获客组'));
    await screen.findByText('¥188.00');
    await act(async () => resolveFirst(quote(599000000)));
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(screen.getByText('¥188.00')).toBeTruthy();
    expect(renew).toHaveBeenLastCalledWith({targetPlanCode: 'LITE', billingCycle: 'MONTHLY'});
  });

  it('点击企业定制只展示顾问信息', async () => {
    vi.spyOn(api, 'getCurrent').mockResolvedValue(makeView({}));
    vi.spyOn(api, 'listCatalogSkus').mockResolvedValue([plan('LITE'), plan('PRO'), plan('ENTERPRISE')]);
    const purchase = vi.spyOn(api, 'previewPurchase');
    const renew = vi.spyOn(api, 'previewRenewal');
    const upgrade = vi.spyOn(api, 'previewUpgrade');
    render(<Harness />);
    fireEvent.click(await screen.findByText('联系顾问'));
    expect(await screen.findByText('灵枢企业定制顾问团队')).toBeTruthy();
    expect(purchase).not.toHaveBeenCalled();
    expect(renew).not.toHaveBeenCalled();
    expect(upgrade).not.toHaveBeenCalled();
    expect(screen.queryByText('确认并去支付')).toBeNull();
  });
});
