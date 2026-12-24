import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PricingMeterEntity } from '@lingshu/shared';
import { adminBillingApi } from '../../api/billing-api';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';
import {
  BatchQuickPricingPanel,
  type BatchQuickPricingPanelHandle,
} from './BatchQuickPricingPanel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const llmModel = {
  id: 'mdl_minimax_m4',
  providerId: 'prv_qianwen',
  providerCode: 'qianwen',
  providerName: '通义千问',
  preset: 'qianwen',
  protocol: 'openai_chat',
  protocolOverride: null,
  modelKey: 'llm.qianwen.minimax-minimax-m4',
  providerModelId: 'MiniMax/MiniMax-M4',
  modelSlug: 'minimax-minimax-m4',
  displayName: 'MiniMax/MiniMax-M4',
  modelType: 'llm',
  capabilities: ['chat'],
  thinkingMode: 'none',
  capabilitySource: 'catalog',
  lockedFields: [],
  lastProbedAt: null,
  probeEvidence: null,
  configJson: {},
  status: 'ACTIVE',
  meterStatus: 'UNPRICED',
  meterMode: null,
  unitName: null,
  unitCostMicros: null,
  pointsPerUnit: null,
  inputUncachedPricePerMillionMicros: null,
  inputCachedPricePerMillionMicros: null,
  cacheWritePricePerMillionMicros: null,
  outputPricePerMillionMicros: null,
} as unknown as AdminModelAssetDto;

it('完成并返回前会把已填进价按元转微元写入计价规则', async () => {
  const createSpy = vi.spyOn(adminBillingApi, 'createMeter').mockResolvedValue({} as PricingMeterEntity);
  const onPricingSaved = vi.fn();
  const ref = createRef<BatchQuickPricingPanelHandle>();

  render(
    <BatchQuickPricingPanel
      ref={ref}
      canManagePricing
      models={[llmModel]}
      onPricingSaved={onPricingSaved}
    />,
  );

  fireEvent.change(screen.getByLabelText('百万未缓存输入进价（元）'), { target: { value: '2.00' } });
  fireEvent.change(screen.getByLabelText('百万输出进价（元）'), { target: { value: '8.00' } });
  fireEvent.change(screen.getByLabelText('百万命中缓存进价（元）'), { target: { value: '0.20' } });
  fireEvent.change(screen.getByLabelText('百万写缓存进价（元）'), { target: { value: '0.50' } });

  expect(screen.queryByRole('button', { name: '保存并生效配价' })).toBeNull();
  await expect(ref.current?.savePending()).resolves.toBe(true);
  await waitFor(() => expect(createSpy).toHaveBeenCalledOnce());

  expect(createSpy.mock.calls[0]?.[0]).toMatchObject({
    meterKey: 'llm.qianwen.minimax-minimax-m4',
    mode: 'LLM_TOKEN',
    status: 'ACTIVE',
    costConfig: {
      mode: 'LLM_TOKEN',
      inputUncachedPricePerMillionMicros: 2_000_000,
      inputCachedPricePerMillionMicros: 200_000,
      cacheWritePricePerMillionMicros: 500_000,
      outputPricePerMillionMicros: 8_000_000,
    },
    chargeConfig: {
      strategy: 'COST_MARKUP',
      markupBps: 25_000,
    },
  });
  expect(onPricingSaved).toHaveBeenCalledOnce();
});

it('进价全部留空时完成并返回视为暂跳过，不创建计价规则', async () => {
  const createSpy = vi.spyOn(adminBillingApi, 'createMeter').mockResolvedValue({} as PricingMeterEntity);
  const ref = createRef<BatchQuickPricingPanelHandle>();

  render(
    <BatchQuickPricingPanel
      ref={ref}
      canManagePricing
      models={[llmModel]}
      onPricingSaved={vi.fn()}
    />,
  );

  await expect(ref.current?.savePending()).resolves.toBe(true);
  expect(createSpy).not.toHaveBeenCalled();
});
