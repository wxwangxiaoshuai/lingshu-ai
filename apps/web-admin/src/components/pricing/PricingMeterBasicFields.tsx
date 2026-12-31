import type { ChargingStrategy, PricingMeterMode } from '@lingshu/shared';
import {
  Button,
  FormField,
  InlineCallout,
  SelectInput,
  Switch,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import {
  MULTIPLIER_PRESETS,
  STRATEGY_OPTIONS,
  type PricingMeterFormState,
} from './pricing-meter-form.model';

export interface PricingMeterBasicFieldsProps {
  readonly form: PricingMeterFormState;
  readonly isLockedModel: boolean;
  readonly lockFreeOnFailure?: boolean;
  readonly currentModeLabel: string;
  readonly visibleModeOptions: readonly { readonly value: string; readonly label: string }[];
  readonly isMeterModeLocked: boolean;
  readonly hasOutputTokens: boolean;
  readonly supportsPromptCache: boolean;
  readonly isPlatformAbsorbed: boolean;
  readonly grossMargin: string | null;
  readonly unitBasisPreview: string | null;
  readonly onPatch: (patch: Partial<PricingMeterFormState>) => void;
}

/** 计价规则成本单价与对外扣分策略区域 */
export function PricingMeterBasicFields(props: PricingMeterBasicFieldsProps) {
  const { form, isLockedModel, isPlatformAbsorbed } = props;

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!props.isMeterModeLocked ? (
          <FormField label="计费模式" id="meter-mode">
            {(c) => (
              <SelectInput
                {...c}
                value={form.mode}
                onValueChange={(v) => props.onPatch({ mode: v as PricingMeterMode })}
                options={[...props.visibleModeOptions]}
              />
            )}
          </FormField>
        ) : !isLockedModel ? (
          <div className="flex flex-col justify-center gap-1">
            <Text size="label" tone="muted">
              计费模式
            </Text>
            <div>
              <Tag tone="gray">{props.currentModeLabel}</Tag>
            </div>
          </div>
        ) : null}

        <FormField label="对外扣分策略" id="meter-strategy">
          {(c) => (
            <SelectInput
              {...c}
              value={form.strategy}
              onValueChange={(v) => props.onPatch({ strategy: v as ChargingStrategy })}
              options={STRATEGY_OPTIONS}
            />
          )}
        </FormField>

        {form.mode === 'LLM_TOKEN' ? (
          <>
            <FormField
              label={props.supportsPromptCache ? '百万未缓存输入成本（元）' : '百万输入成本（元）'}
              id="meter-in-cost"
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="inputUncachedYuan"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="如 0.50…"
                  value={form.inputUncachedYuan}
                  onChange={(e) => props.onPatch({ inputUncachedYuan: e.target.value })}
                />
              )}
            </FormField>
            {props.hasOutputTokens ? (
              <FormField label="百万输出成本（元）" id="meter-out-cost">
                {(c) => (
                  <TextInput
                    {...c}
                    name="outputYuan"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="如 8.00…"
                    value={form.outputYuan}
                    onChange={(e) => props.onPatch({ outputYuan: e.target.value })}
                  />
                )}
              </FormField>
            ) : null}
          </>
        ) : (
          <>
            <div className="sm:col-span-2">
              <FormField label="计费单位名称" id="meter-unit-name">
                {(c) => (
                  <TextInput
                    {...c}
                    name="unitName"
                    autoComplete="off"
                    value={form.unitName}
                    onChange={(e) => props.onPatch({ unitName: e.target.value })}
                  />
                )}
              </FormField>
            </div>
            <FormField
              label="采购总价（元）"
              id="meter-unit-cost"
              description={props.unitBasisPreview ?? undefined}
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="unitCostYuan"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="如 0.05 或 10.00…"
                  value={form.unitCostYuan}
                  onChange={(e) => props.onPatch({ unitCostYuan: e.target.value })}
                />
              )}
            </FormField>
            <FormField
              label={`采购数量（${form.unitName.trim() || '次'}）`}
              id="meter-price-basis"
              description={`例如 100 ${form.unitName.trim() || '次'}共 10 元，总价填 10，数量填 100。`}
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="priceBasisUnits"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="默认 1（如 150000）…"
                  value={form.priceBasisText}
                  onChange={(e) => props.onPatch({ priceBasisText: e.target.value })}
                />
              )}
            </FormField>
          </>
        )}
      </div>

      {isPlatformAbsorbed ? (
        <InlineCallout tone="info">
          商家调用不扣积分，系统仍按真实租户记录采购成本，用于毛利核算与异常用量监控。
        </InlineCallout>
      ) : form.strategy === 'COST_MARKUP' ? (
        <div className="space-y-2">
          <FormField
            label="对外加价倍率（倍）"
            id="meter-multiplier"
            description={
              props.grossMargin !== null
                ? `按当前倍率测算，平台毛利率约 ${props.grossMargin}%`
                : '请输入 1.00 ~ 100.00 之间的加价倍率（如 2.5 表示 2.5 倍）'
            }
          >
            {(c) => (
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <TextInput
                    {...c}
                    name="multiplier"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="如 2.5…"
                    value={form.multiplierText}
                    onChange={(e) => props.onPatch({ multiplierText: e.target.value })}
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {MULTIPLIER_PRESETS.map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      aria-pressed={form.multiplierText.trim() === preset}
                      variant={form.multiplierText.trim() === preset ? 'primary' : 'secondary'}
                      onClick={() => props.onPatch({ multiplierText: preset })}
                    >
                      {preset}×
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </FormField>
        </div>
      ) : form.mode === 'LLM_TOKEN' ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="百万未缓存输入固定扣分（积分）" id="meter-fixed-in-pts">
            {(c) => (
              <TextInput
                {...c}
                name="inputUncachedPointsPerMillion"
                inputMode="numeric"
                autoComplete="off"
                type="number"
                min={0}
                step={1}
                value={form.inputUncachedPointsPerMillion}
                onChange={(e) => props.onPatch({ inputUncachedPointsPerMillion: e.target.value })}
              />
            )}
          </FormField>
          {props.hasOutputTokens ? (
            <FormField label="百万输出固定扣分（积分）" id="meter-fixed-out-pts">
              {(c) => (
                <TextInput
                  {...c}
                  name="outputPointsPerMillion"
                  inputMode="numeric"
                  autoComplete="off"
                  type="number"
                  min={0}
                  step={1}
                  value={form.outputPointsPerMillion}
                  onChange={(e) => props.onPatch({ outputPointsPerMillion: e.target.value })}
                />
              )}
            </FormField>
          ) : null}
        </div>
      ) : (
        <FormField
          label={`每${form.unitName.trim() || '次'}固定扣分（积分）`}
          id="meter-fixed-pts"
        >
          {(c) => (
            <TextInput
              {...c}
              name="pointsPerUnit"
              inputMode="numeric"
              autoComplete="off"
              type="number"
              value={form.pointsPerUnit}
              onChange={(e) => props.onPatch({ pointsPerUnit: e.target.value })}
            />
          )}
        </FormField>
      )}

      {!isPlatformAbsorbed ? (
        <div className="flex items-center justify-between gap-2">
          <div className="space-y-0.5">
            <Text size="label" weight="medium">
              任务失败免扣积分
            </Text>
            {props.lockFreeOnFailure ? (
              <Text as="p" size="label" tone="muted">
                连接器工具调用失败/超时强制退还预冻结积分
              </Text>
            ) : null}
          </div>
          <Switch
            checked={props.lockFreeOnFailure ? true : form.freeOnFailure}
            disabled={props.lockFreeOnFailure}
            onCheckedChange={(freeOnFailure) => props.onPatch({ freeOnFailure })}
            aria-label="任务失败免扣积分"
          />
        </div>
      ) : null}
    </>
  );
}
