import { describe, expect, it, vi } from 'vitest';
import type { HoldId, TenantContext } from '@lingshu/shared';
import { createViralCreditGateAdapter } from './adapters.js';
import { createGeoMeteringCreditAdapter } from '../geo/adapters.js';

const MOCK_CTX: TenantContext = {
  tenantId: 'tn_gate_test' as TenantContext['tenantId'],
  userId: 'usr_gate_test' as TenantContext['userId'],
  role: 'tenant_owner',
  traceId: 'tr_gate_test' as TenantContext['traceId'],
};

describe('viral 积分门禁与 geo CLOUD_LIGHT Hold 适配器', () => {
  it('createViralCreditGateAdapter 拦截 FROZEN 账户并透出扣除退款暂停桶后的可用净额', async () => {
    const frozenGate = createViralCreditGateAdapter({
      getSpendableSummary: vi.fn().mockResolvedValue({
        status: 'FROZEN',
        spendableNetAvailablePoints: 500,
      }),
    });
    await expect(frozenGate.getSpendablePoints(MOCK_CTX)).rejects.toMatchObject({
      code: 'CREDIT_ACCOUNT_FROZEN',
      httpStatus: 403,
    });

    const activeGate = createViralCreditGateAdapter({
      getSpendableSummary: vi.fn().mockResolvedValue({
        status: 'ACTIVE',
        spendableNetAvailablePoints: 42,
      }),
    });
    await expect(activeGate.getSpendablePoints(MOCK_CTX)).resolves.toBe(42);
  });

  it('createGeoMeteringCreditAdapter 正确执行 reserve/settle/release(forceCancel: true) 与 PLATFORM_ABSORBED 跳过 Hold', async () => {
    const estimateAndHold = vi.fn().mockResolvedValue({
      holdId: 'hold_geo_1' as HoldId,
      estimatedPoints: 15,
    });
    const settleCommit = vi.fn().mockResolvedValue({});
    const releaseHold = vi.fn().mockResolvedValue({});
    const meterAndConsume = vi.fn().mockResolvedValue({});

    const meteredAdapter = createGeoMeteringCreditAdapter({
      pricingService: {
        getActiveMeterByKey: vi.fn().mockResolvedValue({
          chargeConfig: { strategy: 'FLAT_UNIT', unitPoints: 5 },
        } as never),
      },
      meteringService: {
        meterAndConsume,
        estimateAndHold,
        settleCommit,
        releaseHold,
      },
    });

    const held = await meteredAdapter.reserveCloudProbeHold!(MOCK_CTX, {
      keywordCount: 3,
      idempotencyKey: 'geo_hold_k1',
    });
    expect(held).toEqual({ holdId: 'hold_geo_1', estimatedPoints: 15 });
    expect(estimateAndHold).toHaveBeenCalledWith(MOCK_CTX, {
      meterKey: 'geo.probe',
      estimatedUsage: { mode: 'FLAT_UNIT', quantity: 3 },
      idempotencyKey: 'geo_hold_k1',
      bizRefId: 'geo_hold_k1',
    });

    await meteredAdapter.settleCloudProbeHold!(MOCK_CTX, {
      holdId: 'hold_geo_1',
      keywordCount: 2,
    });
    expect(settleCommit).toHaveBeenCalledWith(MOCK_CTX, {
      holdId: 'hold_geo_1',
      actualUsage: { mode: 'FLAT_UNIT', quantity: 2 },
    });

    await meteredAdapter.releaseCloudProbeHold!(MOCK_CTX, {
      holdId: 'hold_geo_1',
      reason: 'CLOUD_PROBE_ZERO_RESULTS',
    });
    expect(releaseHold).toHaveBeenCalledWith(MOCK_CTX, {
      holdId: 'hold_geo_1',
      failureReason: 'CLOUD_PROBE_ZERO_RESULTS',
      forceCancel: true,
    });

    // PLATFORM_ABSORBED 应跳过 Hold 返回 holdId: null
    const absorbedAdapter = createGeoMeteringCreditAdapter({
      pricingService: {
        getActiveMeterByKey: vi.fn().mockResolvedValue({
          chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
        } as never),
      },
      meteringService: {
        meterAndConsume,
        estimateAndHold: vi.fn(),
        settleCommit,
        releaseHold,
      },
    });
    const skipped = await absorbedAdapter.reserveCloudProbeHold!(MOCK_CTX, {
      keywordCount: 3,
      idempotencyKey: 'geo_hold_absorbed',
    });
    expect(skipped).toEqual({ holdId: null, estimatedPoints: 0 });
  });
});
