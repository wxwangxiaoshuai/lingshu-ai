import type {
  BenefitAllocationMode,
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
              {form.mode === 'LLM_TOKEN' && supportsPromptCache ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FormField
                    label="百万缓存命中输入成本（元）"
                    id="meter-cache-hit-cost"
                    tooltip="重复系统提示词命中厂商 Prompt 缓存时的优惠输入进价；无优惠填 0。"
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
                  <FormField
                    label="百万缓存写入成本（元）"
                    id="meter-cache-write-cost"
                    tooltip="首次写入厂商 Prompt 缓存时收取的写入进价，国产厂商通常填 0。"
                  >
                    {(c) => (
                      <TextInput
                        {...c}
                        name="cacheWriteYuan"
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder="无写入费用填 0…"
                        value={form.cacheWriteYuan}
                        onChange={(e) => props.onPatch({ cacheWriteYuan: e.target.value })}
                      />
                    )}
                  </FormField>
                </div>
              ) : null}

              {form.strategy === 'COST_MARKUP' && supportsPromptCache ? (
                <FormField
                  label="低谷/缓存红利归属"
                  id="meter-benefit"
                  tooltip="厂商缓存命中或低谷降价省下的成本归属：让利商家或归平台毛利。"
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
