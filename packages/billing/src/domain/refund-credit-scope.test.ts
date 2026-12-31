import { describe, expect, it } from 'vitest';
import {
  isServiceMonthAfterCutoff,
  selectRefundRevokeBucketIds,
  shouldCancelPendingGrant,
} from './refund-credit-scope.js';
import { serviceMonthBoundary } from './refund-value.js';

const anchor = new Date('2026-01-31T16:00:00.000Z');
const cutoff = serviceMonthBoundary(anchor, 3);

describe('预约退款成功的积分回收范围', () => {
  it('第 3 月末截止时保留第 3 月及结转，回收第 4 月、未用赠分和赠分结转', () => {
    const ids = selectRefundRevokeBucketIds([
      { id: 'm3', sourceType: 'PLAN_MONTHLY_GRANT', meta: { periodIndex: 3 } },
      { id: 'm3c', sourceType: 'PLAN_MONTHLY_CARRYOVER', meta: { isCarryover: true, sourceBucketId: 'm3' } },
      { id: 'm4', sourceType: 'PLAN_MONTHLY_GRANT', meta: { periodIndex: 4 } },
      { id: 'bonus', sourceType: 'PLAN_YEARLY_BONUS', meta: {} },
      { id: 'bonusC', sourceType: 'PLAN_MONTHLY_CARRYOVER', meta: { isCarryover: true, sourceBucketId: 'bonus' } },
      { id: 'plain', sourceType: 'TOPUP', meta: {} },
    ], anchor, cutoff);
    expect(ids.sort()).toEqual(['bonus', 'bonusC', 'm4']);
    expect(isServiceMonthAfterCutoff(anchor, 3, cutoff)).toBe(false);
    expect(isServiceMonthAfterCutoff(anchor, 4, cutoff)).toBe(true);
  });

  it('未发月赠只取消截止后的期次，未发额外赠分一并取消', () => {
    expect(shouldCancelPendingGrant('MONTHLY_GRANT', 3, anchor, cutoff)).toBe(false);
    expect(shouldCancelPendingGrant('MONTHLY_GRANT', 4, anchor, cutoff)).toBe(true);
    expect(shouldCancelPendingGrant('YEARLY_BONUS', 0, anchor, cutoff)).toBe(true);
  });

  it('899 B-05: 乱序多跳结转链应闭包收敛，并纳入 PLAN_UPGRADE_DELTA 升级增量桶', () => {
    const ids = selectRefundRevokeBucketIds([
      // 刻意将第 2 跳 c2 放在第 1 跳 c1 之前
      { id: 'c2', sourceType: 'PLAN_MONTHLY_CARRYOVER', meta: { isCarryover: true, sourceBucketId: 'c1' } },
      { id: 'c1', sourceType: 'PLAN_MONTHLY_CARRYOVER', meta: { isCarryover: true, sourceBucketId: 'm4' } },
      { id: 'm4', sourceType: 'PLAN_MONTHLY_GRANT', meta: { periodIndex: 4 } },
      { id: 'upgDelta', sourceType: 'PLAN_UPGRADE_DELTA', meta: {} },
    ], anchor, cutoff);
    expect(ids.sort()).toEqual(['c1', 'c2', 'm4', 'upgDelta']);
  });
});
