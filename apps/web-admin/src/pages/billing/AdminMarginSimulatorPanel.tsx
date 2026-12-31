import { useState } from 'react';
import type {
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
  PricingMeterMode,
} from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import { adminBillingApi, type MarginSimulationReportDto } from '../../api/billing-api';

const SIM_PLAN_OPTIONS = [
  { value: 'TRIAL', label: '面试体验版' },
  { value: 'LITE', label: '轻量获客组' },
  { value: 'PRO', label: '全能增长小队' },
  { value: 'ENTERPRISE', label: '企业定制版' },
];

export interface AdminMarginSimulatorPanelProps {
  readonly meterKey: string;
  readonly mode: PricingMeterMode;
  /** 按词元计费时是否包含输出 Token（向量/重排仅输入 Token，缺省 true） */
  readonly hasOutputTokens?: boolean;
  /** 按词元计费时是否支持前缀隐式缓存命中 */
  readonly supportsPromptCache?: boolean;
  readonly freeOnFailure: boolean;
  readonly planDiscountBps: PlanDiscountBpsMap;
  readonly buildConfigs: () => {
    readonly costConfig: PricingCostConfig;
    readonly chargeConfig: PricingChargeConfig;
  };
  readonly onError: (message: string | null) => void;
}

/** 改价前实时毛利试算面板（FR-11 / COPY-10，严格对齐后端 MarginSimulationReport 契约） */
export function AdminMarginSimulatorPanel(props: AdminMarginSimulatorPanelProps) {
  const hasOutputTokens = props.hasOutputTokens ?? true;
  const supportsPromptCache = props.supportsPromptCache ?? false;
  const [simPlan, setSimPlan] = useState<PlanCode>('PRO');
  const [simThresholdPct, setSimThresholdPct] = useState('50');
  const [simSampleQty, setSimSampleQty] = useState('1');
  const [simInputTokens, setSimInputTokens] = useState('10000');
  const [simCachedTokens, setSimCachedTokens] = useState('0');
  const [simOutputTokens, setSimOutputTokens] = useState('2000');
  const [simLoading, setSimLoading] = useState(false);
  const [simReport, setSimReport] = useState<MarginSimulationReportDto | null>(null);

  async function handleRunSimulate() {
    props.onError(null);
    setSimLoading(true);
    try {
      const { costConfig, chargeConfig } = props.buildConfigs();
      const parsedThreshold = Number.parseFloat(simThresholdPct);
      const thresholdBps = Math.round((Number.isFinite(parsedThreshold) ? parsedThreshold : 50) * 100);
      const report = await adminBillingApi.simulateMargin({
        draftRule: {
          meterKey: props.meterKey.trim() || 'draft.meter',
          mode: props.mode,
          costConfig,
          chargeConfig,
          freeOnFailure: props.freeOnFailure,
          planDiscountBps: props.planDiscountBps,
        },
        sampleUsage:
          props.mode === 'LLM_TOKEN'
            ? {
                mode: 'LLM_TOKEN',
                inputUncachedTokens: Math.max(0, Number.parseInt(simInputTokens, 10) || 0),
                ...(supportsPromptCache
                  ? { inputCachedTokens: Math.max(0, Number.parseInt(simCachedTokens, 10) || 0) }
                  : {}),
                outputTokens: hasOutputTokens ? Math.max(0, Number.parseInt(simOutputTokens, 10) || 0) : 0,
              }
            : {
                mode: 'FLAT_UNIT',
                quantity: Math.max(1, Number.parseInt(simSampleQty, 10) || 1),
              },
        revenuePerPointMicros: 10000,
        minGrossMarginBps: thresholdBps,
        planCode: simPlan,
      });
      setSimReport(report);
    } catch (err) {
      props.onError(err instanceof Error ? err.message : '毛利试算失败，请核对成本与计费参数');
    } finally {
      setSimLoading(false);
    }
  }

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="md" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Text weight="semibold">改价前毛利试算</Text>
        <Button type="button" size="sm" variant="secondary" loading={simLoading} onClick={() => void handleRunSimulate()}>
          运行试算
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <FormField label="测试档位" id="sim-plan">
          {(c) => <SelectInput {...c} value={simPlan} onValueChange={(v) => setSimPlan(v as PlanCode)} options={SIM_PLAN_OPTIONS} />}
        </FormField>
        <FormField label="毛利红线（%）" id="sim-threshold">
          {(c) => (
            <TextInput
              {...c}
              name="simThresholdPct"
              autoComplete="off"
              type="number"
              min={0}
              value={simThresholdPct}
              onChange={(e) => setSimThresholdPct(e.target.value)}
            />
          )}
        </FormField>
        {props.mode === 'FLAT_UNIT' ? (
          <FormField label="样本用量" id="sim-qty">
            {(c) => (
              <TextInput
                {...c}
                name="simSampleQty"
                autoComplete="off"
                type="number"
                min={1}
                step={1}
                value={simSampleQty}
                onChange={(e) => setSimSampleQty(e.target.value)}
              />
            )}
          </FormField>
        ) : (
          <>
            <FormField label="未缓存输入 Tokens" id="sim-in-tok">
              {(c) => (
                <TextInput
                  {...c}
                  name="simInputTokens"
                  inputMode="numeric"
                  autoComplete="off"
                  type="number"
                  min={0}
                  step={1}
                  value={simInputTokens}
                  onChange={(e) => setSimInputTokens(e.target.value)}
                />
              )}
            </FormField>
            {supportsPromptCache ? (
              <FormField label="缓存命中 Tokens" id="sim-cached-tok">
                {(c) => (
                  <TextInput
                    {...c}
                    name="simCachedTokens"
                    inputMode="numeric"
                    autoComplete="off"
                    type="number"
                    min={0}
                    step={1}
                    value={simCachedTokens}
                    onChange={(e) => setSimCachedTokens(e.target.value)}
                  />
                )}
              </FormField>
            ) : null}
            {hasOutputTokens ? (
              <FormField label="输出 Tokens" id="sim-out-tok">
                {(c) => (
                  <TextInput
                    {...c}
                    name="simOutputTokens"
                    inputMode="numeric"
                    autoComplete="off"
                    type="number"
                    min={0}
                    step={1}
                    value={simOutputTokens}
                    onChange={(e) => setSimOutputTokens(e.target.value)}
                  />
                )}
              </FormField>
            ) : null}
          </>
        )}
      </div>

      {simReport ? (
        <div className="space-y-2 pt-1" aria-live="polite">
          {simReport.isPlatformAbsorbed ? (
            <InlineCallout tone="info">
              平台承担项：本次样本对商家扣 0 积分，平台承担成本 ¥{microsToYuanString(simReport.peak.costCnyMicros)}，计入租户综合 COGS，不触发单品毛利红线告警。
            </InlineCallout>
          ) : null}
          {[
            { label: '高峰时段', data: simReport.peak },
            ...(simReport.offPeak ? [{ label: '低谷时段', data: simReport.offPeak }] : []),
          ].map((item) => {
            const marginPct = (item.data.grossMarginBps / 100).toFixed(2);
            const thresholdPct = (simReport.minGrossMarginBps / 100).toFixed(2);
            return (
              <div key={item.label} className="space-y-1.5">
                <Surface tone="plain" border="hairline" radius="md" padding="sm" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div>
                    <Text size="label" tone="muted">{item.label}成本</Text>
                    <Text as="div" size="label" mono>¥{microsToYuanString(item.data.costCnyMicros)}</Text>
                  </div>
                  <div>
                    <Text size="label" tone="muted">扣减积分</Text>
                    <Text as="div" size="label" mono>{item.data.points.toLocaleString()} 分</Text>
                  </div>
                  <div>
                    <Text size="label" tone="muted">预估收入</Text>
                    <Text as="div" size="label" mono>¥{microsToYuanString(item.data.estimatedRevenueMicros)}</Text>
                  </div>
                  <div>
                    <Text size="label" tone="muted">毛利率</Text>
                    <div className="flex items-center gap-1">
                      {simReport.isPlatformAbsorbed ? (
                        <Tag tone="wathet">平台承担</Tag>
                      ) : (
                        <>
                          <Text size="label" weight="semibold" mono tone={item.data.belowThreshold ? 'danger' : 'success'}>
                            {marginPct}%
                          </Text>
                          <Tag tone={item.data.belowThreshold ? 'red' : 'green'}>
                            {item.data.belowThreshold ? '低于红线' : '健康'}
                          </Tag>
                        </>
                      )}
                    </div>
                  </div>
                </Surface>
                {!simReport.isPlatformAbsorbed && item.data.belowThreshold ? (
                  <InlineCallout tone="error">
                    {item.label}毛利率为 {marginPct}%，低于预设红线（{thresholdPct}%），建议提高加价倍率或将红利归属调整为平台留存。
                  </InlineCallout>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </Surface>
  );
}
