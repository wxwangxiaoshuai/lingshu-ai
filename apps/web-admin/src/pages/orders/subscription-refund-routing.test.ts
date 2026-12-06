import { describe, expect, it } from 'vitest';
import type { OrderDetailDto, OrderSummaryDto } from '@lingshu/shared';
import { SUBSCRIPTION_BIZ_DOMAIN_KEY } from '@lingshu/shared/subscription-views';
import { shouldUseSubscriptionRefundWizard } from './AdminSubscriptionRefundModal';

const baseOrder = {
  id: 'ord_sub_01',
  bizDomain: SUBSCRIPTION_BIZ_DOMAIN_KEY,
  paidTxId: 'tx_main_01',
} as unknown as OrderSummaryDto;

const mainTx = {
  id: 'tx_main_01',
  status: 'SUCCEEDED',
  channelCode: 'WECHAT_NATIVE',
} as unknown as OrderDetailDto['transactions'][number];

describe('shouldUseSubscriptionRefundWizard', () => {
  it('routes subscription main paid transaction to 984 wizard', () => {
    expect(shouldUseSubscriptionRefundWizard(baseOrder, mainTx)).toBe(true);
  });

  it('keeps DUPLICATE_PAID transaction on 994 refund flow', () => {
    const dupTx = { ...mainTx, id: 'tx_dup_02', status: 'DUPLICATE_PAID' } as typeof mainTx;
    expect(shouldUseSubscriptionRefundWizard(baseOrder, dupTx)).toBe(false);
  });

  it('excludes ZERO_AMOUNT transaction and non-subscription orders', () => {
    const zeroTx = { ...mainTx, channelCode: 'ZERO_AMOUNT' } as typeof mainTx;
    expect(shouldUseSubscriptionRefundWizard(baseOrder, zeroTx)).toBe(false);

    const otherOrder = { ...baseOrder, bizDomain: 'telecom' } as OrderSummaryDto;
    expect(shouldUseSubscriptionRefundWizard(otherOrder, mainTx)).toBe(false);
  });
});
