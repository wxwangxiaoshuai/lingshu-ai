import type { OrderSummaryDto, PlanCode } from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import { SUBSCRIPTION_BIZ_DOMAIN_KEY } from '@lingshu/shared/subscription-views';
import type { CashierSuccessReceiptItem } from '@lingshu/ui';
import { PLAN_DISPLAY_NAMES } from '../../layout/subscription-banner';
import { formatDateOnly } from '../../pages/billing/credit-labels';

export interface ExtractedCashierBenefit {
  readonly isSubscriptionOrder: boolean;
  readonly stripSummary: string | null;
  readonly savingsText: string | null;
  readonly successTitle: string;
  readonly successSubtitle: string;
  readonly receiptItems: readonly CashierSuccessReceiptItem[];
}

interface SnapshotLineLike {
  readonly skuType?: string;
  readonly planCode?: PlanCode | null;
  readonly monthlyGrantPoints?: number;
  readonly bonusGrantPoints?: number;
  readonly quantity?: number;
}

interface SubscriptionSnapshotLike {
  readonly bizType?: string;
  readonly servicePeriodEnd?: string | null;
  readonly isFirstMonthPromo?: boolean;
  readonly lineItems?: readonly SnapshotLineLike[];
  readonly upgradeContext?: {
    readonly immediateMonthlyGrantPoints?: number;
    readonly immediateYearlyBonusPoints?: number;
  };
}

/** 从订单摘要与 bizSnapshot 安全提取收银台权益摘要与成交回执（FR-C04） */
export function extractCashierBenefitInfo(order: OrderSummaryDto): ExtractedCashierBenefit {
  const isSubscriptionOrder = order.bizDomain === SUBSCRIPTION_BIZ_DOMAIN_KEY;
  const savingsText =
    order.discountAmountMicros > 0
      ? `已省 ¥${microsToYuanString(order.discountAmountMicros)}`
      : null;

  if (!isSubscriptionOrder) {
    return {
      isSubscriptionOrder: false,
      stripSummary: null,
      savingsText,
      successTitle: '支付已完成',
      successSubtitle: '相关权益已开通，可前往订单与账单查看完整记录。',
      receiptItems: [
        { label: '实付金额', value: `¥${microsToYuanString(order.payableAmountMicros)}` },
      ],
    };
  }

  const snap = (order.bizSnapshot ?? {}) as SubscriptionSnapshotLike;
  const firstLine = Array.isArray(snap.lineItems) ? (snap.lineItems[0] as SnapshotLineLike | undefined) : undefined;
  const rawPlanCode = firstLine?.planCode;
  const planName =
    typeof rawPlanCode === 'string' && rawPlanCode in PLAN_DISPLAY_NAMES
      ? PLAN_DISPLAY_NAMES[rawPlanCode as PlanCode]
      : order.subject;
  const bizType = snap.bizType ?? order.bizType;

  let immediatePoints = 0;
  if (bizType === 'PLAN_UPGRADE' && snap.upgradeContext) {
    immediatePoints =
      (snap.upgradeContext.immediateMonthlyGrantPoints ?? 0) +
      (snap.upgradeContext.immediateYearlyBonusPoints ?? 0);
  } else if (bizType === 'CREDIT_PACK_PURCHASE') {
    immediatePoints = (firstLine?.monthlyGrantPoints ?? 0) * Math.max(1, firstLine?.quantity ?? 1);
  } else {
    immediatePoints = (firstLine?.monthlyGrantPoints ?? 0) + (firstLine?.bonusGrantPoints ?? 0);
  }

  const stripParts: string[] = [
    snap.isFirstMonthPromo ? `${planName}（首月特惠）` : order.subject,
  ];
  if (immediatePoints > 0) {
    stripParts.push(`支付后立得 ${immediatePoints.toLocaleString()} 能量点`);
  }

  const receiptItems: CashierSuccessReceiptItem[] = [
    { label: '实付金额', value: `¥${microsToYuanString(order.payableAmountMicros)}` },
  ];
  if (immediatePoints > 0) {
    receiptItems.push({ label: '已到账能量点', value: `+${immediatePoints.toLocaleString()} 点` });
  }
  if (snap.servicePeriodEnd) {
    receiptItems.push({ label: '服务有效期至', value: formatDateOnly(snap.servicePeriodEnd) });
  }

  if (bizType === 'CREDIT_PACK_PURCHASE') {
    return {
      isSubscriptionOrder: true,
      stripSummary: stripParts.join(' · '),
      savingsText,
      successTitle:
        immediatePoints > 0 ? `${immediatePoints.toLocaleString()} 能量点已到账！` : '能量点加油包已到账！',
      successSubtitle: '能量点已充入算力账户，12 个月内灵活调用，随时助力业务增长。',
      receiptItems,
    };
  }

  return {
    isSubscriptionOrder: true,
    stripSummary: stripParts.join(' · '),
    savingsText,
    successTitle: `${planName}已就位！`,
    successSubtitle: '在编 AI 员工与对应权益已秒级生效，现在即可前往工作台协同开展业务。',
    receiptItems,
  };
}
