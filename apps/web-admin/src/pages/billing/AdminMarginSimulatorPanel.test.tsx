import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adminBillingApi } from '../../api/billing-api';
import { AdminMarginSimulatorPanel } from './AdminMarginSimulatorPanel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AdminMarginSimulatorPanel（真实 MarginSimulationReport 契约回归）', () => {
  it('正确渲染高峰健康与低谷红线告警（COPY-10）', async () => {
    vi.spyOn(adminBillingApi, 'simulateMargin').mockResolvedValue({
      meterKey: 'llm.deepseek.deepseek-chat',
      revenuePerPointMicros: 10000,
      minGrossMarginBps: 5000,
      peak: {
        scenario: 'PEAK',
        occurredAt: '2026-01-07T10:00:00+08:00',
        isOffPeak: false,
        points: 120,
        costCnyMicros: 400_000,
        estimatedRevenueMicros: 1_200_000,
        grossProfitMicros: 800_000,
        grossMarginBps: 6667,
        belowThreshold: false,
      },
      offPeak: {
        scenario: 'OFF_PEAK',
        occurredAt: '2026-01-07T23:00:00+08:00',
        isOffPeak: true,
        points: 50,
        costCnyMicros: 350_000,
        estimatedRevenueMicros: 500_000,
        grossProfitMicros: 150_000,
        grossMarginBps: 3000,
        belowThreshold: true,
      },
      belowThreshold: true,
      warnings: [],
    });

    render(
      <AdminMarginSimulatorPanel
        meterKey="llm.deepseek.deepseek-chat"
        mode="LLM_TOKEN"
        supportsPromptCache
        freeOnFailure
        planDiscountBps={{}}
        buildConfigs={() => ({
          costConfig: {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: 2_000_000,
            inputCachedPricePerMillionMicros: 0,
            outputPricePerMillionMicros: 8_000_000,
          },
          chargeConfig: {
            strategy: 'COST_MARKUP',
            markupBps: 30000,
            pointFaceValueMicros: 10000,
            offPeakBenefitMode: 'PASS_THROUGH',
            cacheBenefitMode: 'PASS_THROUGH',
          },
        })}
        onError={vi.fn()}
      />,
    );

    const simSpy = vi.spyOn(adminBillingApi, 'simulateMargin');
    fireEvent.change(screen.getByLabelText('缓存命中 Tokens'), { target: { value: '5000' } });
    fireEvent.click(screen.getByRole('button', { name: '运行试算' }));

    await waitFor(() => {
      expect(simSpy.mock.calls[0]?.[0].sampleUsage).toEqual({
        mode: 'LLM_TOKEN',
        inputUncachedTokens: 10000,
        inputCachedTokens: 5000,
        outputTokens: 2000,
      });
      expect(screen.getByText('120 分')).toBeTruthy();
      expect(screen.getByText('¥1.20')).toBeTruthy();
      expect(screen.getByText('66.67%')).toBeTruthy();
      expect(screen.getByText('30.00%')).toBeTruthy();
      expect(screen.getByText(/低谷时段毛利率为 30\.00%，低于预设红线（50\.00%）/)).toBeTruthy();
    });
  });

  it('平台承担项试算展示信息态提示且不触发单品毛利红线告警（AC-05）', async () => {
    vi.spyOn(adminBillingApi, 'simulateMargin').mockResolvedValue({
      meterKey: 'moderation.aliyun.text',
      isPlatformAbsorbed: true,
      revenuePerPointMicros: 10000,
      minGrossMarginBps: 5000,
      peak: {
        scenario: 'PEAK',
        occurredAt: '2026-01-07T10:00:00+08:00',
        isOffPeak: false,
        points: 0,
        costCnyMicros: 10_000_000,
        estimatedRevenueMicros: 0,
        grossProfitMicros: -10_000_000,
        grossMarginBps: -10000,
        belowThreshold: false,
      },
      offPeak: {
        scenario: 'OFF_PEAK',
        occurredAt: '2026-01-07T23:00:00+08:00',
        isOffPeak: true,
        points: 0,
        costCnyMicros: 10_000_000,
        estimatedRevenueMicros: 0,
        grossProfitMicros: -10_000_000,
        grossMarginBps: -10000,
        belowThreshold: false,
      },
      belowThreshold: false,
      warnings: [],
    });

    render(
      <AdminMarginSimulatorPanel
        meterKey="moderation.aliyun.text"
        mode="FLAT_UNIT"
        freeOnFailure
        planDiscountBps={{}}
        buildConfigs={() => ({
          costConfig: {
            mode: 'FLAT_UNIT',
            unitName: '次',
            unitStep: 1,
            roundingMode: 'CEIL',
            priceBasisUnits: 150_000,
            unitCostMicros: 10_000_000,
          },
          chargeConfig: { strategy: 'PLATFORM_ABSORBED' },
        })}
        onError={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '运行试算' }));

    await waitFor(() => {
      expect(screen.getByText(/平台承担项：本次样本对商家扣 0 积分，平台承担成本 ¥10\.00/)).toBeTruthy();
      expect(screen.queryByText(/低于预设红线/)).toBeNull();
    });
  });
});
