import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  BillingHero,
  BillingMoneyStrip,
  CreditBucketMixRing,
  BillingCoinStack,
} from './billing-stage.js';

describe('BillingHero / BillingMoneyStrip / CreditBucketMixRing', () => {
  it('渲染增长小队英雄区与净可用积分焦点', () => {
    render(
      <BillingHero
        title="轻量获客组"
        subtitle="本周期至 2026 年 12 月 31 日"
        benefits={[
          { label: '每月赠送', value: '15,000 点' },
          { label: '免费空间', value: '20 GB' },
        ]}
        actions={<button type="button">升级方案</button>}
      />,
    );
    expect(screen.getByRole('region', { name: '轻量获客组' })).toBeTruthy();
    expect(screen.getByText('每月赠送')).toBeTruthy();
    expect(screen.getByRole('button', { name: '升级方案' })).toBeTruthy();
  });

  it('净可用积分与环形占比在零值时不出现 NaN', () => {
    const { container } = render(
      <>
        <BillingMoneyStrip
          netAvailable={0}
          totalRemaining={0}
          heldPoints={0}
          overdraftPoints={0}
        />
        <CreditBucketMixRing
          totalPoints={0}
          segments={[{ key: 'a', label: '套餐月赠', points: 0, hue: 'blue' }]}
        />
        <BillingCoinStack count={2} />
      </>,
    );
    expect(container.innerHTML).not.toContain('NaN');
    expect(screen.getByText('净可用积分 · 点')).toBeTruthy();
    expect(screen.getByLabelText('活跃积分桶构成')).toBeTruthy();
  });
});
