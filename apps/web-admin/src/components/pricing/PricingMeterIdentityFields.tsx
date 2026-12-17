import type { PricingMeterEntity, PricingMeterMode } from '@lingshu/shared';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Tag,
  Text,
  TextInput,
} from '@lingshu/ui';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';
import {
  resolveRecommendedPricingPreset,
  type LockedPricingModel,
  type PricingMeterFormState,
} from './pricing-meter-form.model';

export interface PricingMeterIdentityFieldsProps {
  readonly form: PricingMeterFormState;
  readonly isEdit: boolean;
  readonly isLockedModel: boolean;
  readonly lockedModel?: LockedPricingModel | null;
  readonly editingMeter: PricingMeterEntity | null;
  readonly modelAssets: readonly AdminModelAssetDto[];
  readonly typeLabel: string;
  readonly currentModeLabel: string;
  readonly allowedMeterModes: readonly PricingMeterMode[];
  readonly isMeterModeLocked: boolean;
  readonly hasOutputTokens: boolean;
  readonly onPatch: (patch: Partial<PricingMeterFormState>) => void;
}

/** 计价规则身份区：锁定模型概览卡、提示条、模型资产下拉与规则标识/名称 */
export function PricingMeterIdentityFields(props: PricingMeterIdentityFieldsProps) {
  const { form, isEdit, isLockedModel, editingMeter } = props;
  const selectableModelOptions = props.modelAssets.map((a) => ({
    value: a.modelKey,
    label:
      a.meterStatus === 'UNPRICED'
        ? `${a.displayName}（${a.modelKey}）`
        : `${a.displayName}（已配价）`,
    disabled: a.meterStatus !== 'UNPRICED',
  }));

  function handleModelAssetSelect(val: string) {
    if (val === '__manual__') {
      props.onPatch({
        meterKey: '',
        mode: 'FLAT_UNIT',
        strategy: 'FIXED_POINTS',
        unitName: '次',
      });
      return;
    }
    const found = props.modelAssets.find((a) => a.modelKey === val);
    if (!found) {
      props.onPatch({ meterKey: val });
      return;
    }
    const preset = resolveRecommendedPricingPreset(found.modelType, found.protocol);
    props.onPatch({
      meterKey: val,
      ...(form.displayName ? {} : { displayName: found.displayName }),
      mode: preset.mode,
      strategy: preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP',
      unitName: preset.unitName,
    });
  }

  return (
    <>
      {isLockedModel && props.lockedModel ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text size="body" weight="semibold">
                  {props.lockedModel.displayName}
                </Text>
                <Tag tone="wathet">{props.typeLabel}</Tag>
              </div>
              <Text as="div" size="label" tone="muted" mono>
                {props.lockedModel.modelKey}
              </Text>
              {editingMeter?.status === 'ACTIVE' ? (
                <Text as="div" size="label" tone="muted">
                  当前生效 ·{' '}
                  {editingMeter.costConfig.mode === 'FLAT_UNIT'
                    ? `采购 ¥${microsToYuanString(editingMeter.costConfig.unitCostMicros)} / ${editingMeter.costConfig.priceBasisUnits ?? 1} ${editingMeter.costConfig.unitName}`
                    : `每百万词元采购价 · 输入 ¥${microsToYuanString(editingMeter.costConfig.inputUncachedPricePerMillionMicros)} / 输出 ¥${microsToYuanString(editingMeter.costConfig.outputPricePerMillionMicros)}`}
                </Text>
              ) : null}
            </div>
            {props.isMeterModeLocked ? <Tag tone="gray">{props.currentModeLabel}</Tag> : null}
          </div>
        </Surface>
      ) : null}

      {!isEdit && isLockedModel ? (
        <InlineCallout tone="info">
          {form.mode === 'LLM_TOKEN'
            ? props.hasOutputTokens
              ? '请对照厂商最新计费文档填写人民币采购成本（单位：元 / 百万 Token）。'
              : `已按「${props.typeLabel}」适配为仅按输入词元计费，请填写人民币输入采购成本（单位：元 / 百万 Token）。`
            : props.allowedMeterModes.length > 1
              ? `已按「${props.typeLabel}」推荐按量计价（单位：${form.unitName || '次'}），如需按词元计费可切换计费模式。`
              : `已按「${props.typeLabel}」锁定为按量计价（单位：${form.unitName || '次'}），请填写采购总价和对应数量。`}
        </InlineCallout>
      ) : null}

      {!isLockedModel ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!isEdit && selectableModelOptions.length > 0 ? (
            <>
              <FormField
                label={form.mode === 'LLM_TOKEN' ? '关联模型资产' : '关联模型资产（可选）'}
                id="meter-model-select"
              >
                {(c) => (
                  <SelectInput
                    {...c}
                    value={
                      selectableModelOptions.some((opt) => opt.value === form.meterKey)
                        ? form.meterKey
                        : '__manual__'
                    }
                    onValueChange={handleModelAssetSelect}
                    options={[
                      { value: '__manual__', label: '手工填写规则标识（非模型类）' },
                      ...selectableModelOptions,
                    ]}
                    placeholder="请选择待配价模型"
                  />
                )}
              </FormField>
              {form.mode === 'FLAT_UNIT' &&
              !selectableModelOptions.some((opt) => opt.value === form.meterKey) ? (
                <FormField label="规则唯一标识" id="meter-key">
                  {(c) => (
                    <TextInput
                      {...c}
                      name="meterKey"
                      autoComplete="off"
                      spellCheck={false}
                      value={form.meterKey}
                      onChange={(e) => props.onPatch({ meterKey: e.target.value })}
                      placeholder="如 kb.ingest / ocr.local.mineru…"
                    />
                  )}
                </FormField>
              ) : null}
            </>
          ) : (
            <FormField label="规则唯一标识" id="meter-key">
              {(c) => (
                <TextInput
                  {...c}
                  name="meterKey"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={isEdit}
                  value={form.meterKey}
                  onChange={(e) => props.onPatch({ meterKey: e.target.value })}
                  placeholder="如 llm.deepseek.deepseek-chat…"
                />
              )}
            </FormField>
          )}
          <FormField label="规则名称" id="meter-name">
            {(c) => (
              <TextInput
                {...c}
                name="displayName"
                autoComplete="off"
                value={form.displayName}
                onChange={(e) => props.onPatch({ displayName: e.target.value })}
              />
            )}
          </FormField>
        </div>
      ) : null}
    </>
  );
}
