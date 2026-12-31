import type {
  BenefitAllocationMode,
  FlatUnitRoundingMode,
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
} from '@lingshu/shared';
import {
  Accordion,
  FormField,
  SelectInput,
  Tag,
  TextInput,
} from '@lingshu/ui';
import { AdminMarginSimulatorPanel } from '../../pages/billing/AdminMarginSimulatorPanel';
import {
  BENEFIT_OPTIONS,
  PLAN_DISCOUNT_FIELDS,
  ROUNDING_MODE_OPTIONS,
  type PeakWindowDraft,
  type PricingMeterFormState,
} from './pricing-meter-form.model';
import { PricingMeterOffPeakEditor } from './PricingMeterOffPeakEditor';

export interface PricingMeterAdvancedSectionProps {
  readonly form: PricingMeterFormState;
  readonly supportsPromptCache: boolean;
  readonly hasOutputTokens: boolean;
  readonly isPlatformAbsorbed: boolean;
  readonly hasCustomAdvanced: boolean;
  readonly planDiscountBpsPreview: PlanDiscountBpsMap;
  readonly buildConfigs: () => { costConfig: PricingCostConfig; chargeConfig: PricingChargeConfig };
  readonly onError: (message: string | null) => void;
  readonly onPatch: (patch: Partial<PricingMeterFormState>) => void;
  readonly onPeakWindowsChange: (updater: (prev: readonly PeakWindowDraft[]) => readonly PeakWindowDraft[]) => void;
  readonly onPlanDiscountChange: (code: PlanCode, value: string) => void;
}

/** 高级计价设置与毛利试算折叠区（缓存进价、红利归属、峰谷时段、套餐折数、备注与毛利试算） */
export function PricingMeterAdvancedSection(props: PricingMeterAdvancedSectionProps) {
  const { form, supportsPromptCache, isPlatformAbsorbed } = props;

  return (
    <Accordion
      showActionLabel
      type="single"
      collapsible
      items={[
        {
          value: 'advanced',
          title: '高级计价设置与毛利试算',
          meta: props.hasCustomAdvanced ? <Tag tone="wathet">已自定义</Tag> : '可选',
          content: (
            <div className="space-y-4 pt-2">
              {form.mode === 'FLAT_UNIT' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    label="计费步长"
                    id="meter-unit-step"
                    tooltip="按量计量时每多少原始单位计作 1 个计费块，默认 1。"
                  >
                    {(c) => (
                      <TextInput
                        {...c}
                        name="unitStepText"
                        inputMode="numeric"
                        autoComplete="off"
                        value={form.unitStepText}
                        onChange={(e) => props.onPatch({ unitStepText: e.target.value })}
                      />
                    )}
                  </FormField>
                  <FormField label="取整方式" id="meter-rounding-mode">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={form.roundingMode}
                        onValueChange={(v) =>
                          props.onPatch({ roundingMode: v as FlatUnitRoundingMode })
                        }
                        options={ROUNDING_MODE_OPTIONS}
                      />
                    )}
                  </FormField>
                </div>
              ) : null}

              {form.mode === 'LLM_TOKEN' && supportsPromptCache ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    label="百万缓存命中输入成本（元）"
                    id="meter-cache-hit-cost"
                    tooltip="重复系统提示词命中厂商前缀隐式缓存时的优惠输入进价；无优惠填 0。"
                  >
                    {(c) => (
                      <TextInput
                        {...c}
                        name="inputCachedYuan"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="无缓存优惠填 0…"
                        value={form.inputCachedYuan}
                        onChange={(e) => props.onPatch({ inputCachedYuan: e.target.value })}
                      />
                    )}
                  </FormField>
                  {form.strategy === 'FIXED_POINTS' ? (
                    <FormField
                      label="百万缓存命中输入固定扣分（积分）"
                      id="meter-fixed-cached-pts"
                      tooltip="仅在缓存命中红利让渡商家时生效。"
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          name="inputCachedPointsPerMillion"
                          inputMode="numeric"
                          autoComplete="off"
                          type="number"
                          min={0}
                          step={1}
                          value={form.inputCachedPointsPerMillion}
                          onChange={(e) =>
                            props.onPatch({ inputCachedPointsPerMillion: e.target.value })
                          }
                        />
                      )}
                    </FormField>
                  ) : null}
                </div>
              ) : null}

              {form.mode === 'LLM_TOKEN' && supportsPromptCache && !isPlatformAbsorbed ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    label="缓存命中红利归属"
                    id="meter-cache-benefit"
                    tooltip="前缀隐式缓存命中省下的成本归属：让渡商家或归平台毛利。"
                  >
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={form.cacheBenefitMode}
                        onValueChange={(v) =>
                          props.onPatch({ cacheBenefitMode: v as BenefitAllocationMode })
                        }
                        options={BENEFIT_OPTIONS}
                      />
                    )}
                  </FormField>
                  <FormField
                    label="低谷时段红利归属"
                    id="meter-offpeak-benefit"
                    tooltip="厂商低谷时段降价省下的成本归属：让渡商家或归平台毛利。"
                  >
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={form.offPeakBenefitMode}
                        onValueChange={(v) =>
                          props.onPatch({ offPeakBenefitMode: v as BenefitAllocationMode })
                        }
                        options={BENEFIT_OPTIONS}
                      />
                    )}
                  </FormField>
                </div>
              ) : null}

              {form.mode === 'LLM_TOKEN' && supportsPromptCache ? (
                <PricingMeterOffPeakEditor
                  enabled={form.offPeakEnabled}
                  peakWindows={form.peakWindows}
                  offPeakDiscountText={form.offPeakDiscountText}
                  holidayDatesText={form.holidayDatesText}
                  onEnabledChange={(offPeakEnabled) => props.onPatch({ offPeakEnabled })}
                  onPeakWindowsChange={props.onPeakWindowsChange}
                  onOffPeakDiscountChange={(offPeakDiscountText) =>
                    props.onPatch({ offPeakDiscountText })
                  }
                  onHolidayDatesChange={(holidayDatesText) => props.onPatch({ holidayDatesText })}
                />
              ) : null}

              {!isPlatformAbsorbed ? (
                <div className="grid grid-cols-2 gap-3">
                  {PLAN_DISCOUNT_FIELDS.map(({ code, label }) => (
                    <FormField key={code} label={label} id={`meter-disc-${code}`}>
                      {(c) => (
                        <TextInput
                          {...c}
                          name={`discount_${code}`}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="留空按原价（如 8.5）…"
                          value={form.planDiscountTexts[code]}
                          onChange={(e) => props.onPlanDiscountChange(code, e.target.value)}
                        />
                      )}
                    </FormField>
                  ))}
                </div>
              ) : null}

              <FormField label="变更备注" id="meter-note">
                {(c) => (
                  <TextInput
                    {...c}
                    name="changeNote"
                    autoComplete="off"
                    value={form.changeNote}
                    onChange={(e) => props.onPatch({ changeNote: e.target.value })}
                    placeholder="记录本次成本或扣分调整说明…"
                  />
                )}
              </FormField>

              <AdminMarginSimulatorPanel
                meterKey={form.meterKey}
                mode={form.mode}
                hasOutputTokens={props.hasOutputTokens}
                supportsPromptCache={supportsPromptCache}
                freeOnFailure={form.freeOnFailure}
                planDiscountBps={props.planDiscountBpsPreview}
                buildConfigs={props.buildConfigs}
                onError={props.onError}
              />
            </div>
          ),
        },
      ]}
    />
  );
}
