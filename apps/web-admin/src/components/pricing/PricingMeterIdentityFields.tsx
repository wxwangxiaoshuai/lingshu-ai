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
  type ConnectorToolPricingOption,
  type LockedPricingConnectorTool,
  type LockedPricingModel,
  type PricingMeterFormState,
} from './pricing-meter-form.model';

export interface PricingMeterIdentityFieldsProps {
  readonly form: PricingMeterFormState;
  readonly isEdit: boolean;
  readonly isLockedModel: boolean;
  readonly lockedModel?: LockedPricingModel | null;
  readonly lockedConnectorTool?: LockedPricingConnectorTool | null;
  readonly editingMeter: PricingMeterEntity | null;
  readonly modelAssets: readonly AdminModelAssetDto[];
  readonly connectorToolOptions: readonly ConnectorToolPricingOption[];
  readonly typeLabel: string;
  readonly currentModeLabel: string;
  readonly allowedMeterModes: readonly PricingMeterMode[];
  readonly isMeterModeLocked: boolean;
  readonly hasOutputTokens: boolean;
  readonly onPatch: (patch: Partial<PricingMeterFormState>) => void;
}

/** 计价规则身份区：锁定模型/连接器工具概览卡、提示条、正向关联资源下拉与规则标识/名称 */
export function PricingMeterIdentityFields(props: PricingMeterIdentityFieldsProps) {
  const { form, isEdit, isLockedModel, lockedConnectorTool, editingMeter } = props;
  const isLockedConnectorTool = Boolean(lockedConnectorTool);
  const isLockedResource = isLockedModel || isLockedConnectorTool;

  const selectableModelOptions = props.modelAssets.map((a) => ({
    value: a.modelKey,
    label:
      a.meterStatus === 'UNPRICED'
        ? `【模型】${a.displayName}（${a.modelKey}）`
        : `【模型】${a.displayName}（已配价）`,
    disabled: a.meterStatus !== 'UNPRICED',
  }));

  const selectableConnectorOptions = props.connectorToolOptions.map((c) => ({
    value: c.meterKey,
    label: c.alreadyPriced
      ? `【连接器工具】${c.displayName}（已配价）`
      : `【连接器工具】${c.displayName}`,
    disabled: c.alreadyPriced,
  }));

  const selectableResourceOptions = [...selectableModelOptions, ...selectableConnectorOptions];

  function handleResourceSelect(val: string) {
    if (val === '__manual__') {
      props.onPatch({
        meterKey: '',
        mode: 'FLAT_UNIT',
        strategy: 'FIXED_POINTS',
        unitName: '次',
      });
      return;
    }
    const foundModel = props.modelAssets.find((a) => a.modelKey === val);
    if (foundModel) {
      const preset = resolveRecommendedPricingPreset(foundModel.modelType, foundModel.protocol);
      props.onPatch({
        meterKey: val,
        ...(form.displayName ? {} : { displayName: foundModel.displayName }),
        mode: preset.mode,
        strategy: preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP',
        unitName: preset.unitName,
      });
      return;
    }
    const foundTool = props.connectorToolOptions.find((t) => t.meterKey === val);
    if (foundTool) {
      props.onPatch({
        meterKey: foundTool.meterKey,
        displayName: foundTool.displayName,
        mode: 'FLAT_UNIT',
        strategy: 'FIXED_POINTS',
        unitName: '次',
        freeOnFailure: true,
      });
      return;
    }
    props.onPatch({ meterKey: val });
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

      {isLockedConnectorTool && lockedConnectorTool ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text size="body" weight="semibold">
                  {lockedConnectorTool.connectorName} · {lockedConnectorTool.toolDisplayName}
                </Text>
                <Tag tone="wathet">连接器工具</Tag>
              </div>
              <Text as="div" size="label" tone="muted" mono>
                {lockedConnectorTool.meterKey}
              </Text>
              {editingMeter?.status === 'ACTIVE' && editingMeter.costConfig.mode === 'FLAT_UNIT' ? (
                <Text as="div" size="label" tone="muted">
                  当前生效 · 采购 ¥{microsToYuanString(editingMeter.costConfig.unitCostMicros)} /{' '}
                  {editingMeter.costConfig.priceBasisUnits ?? 1} {editingMeter.costConfig.unitName}
                </Text>
              ) : null}
            </div>
            <Tag tone="gray">{props.currentModeLabel}</Tag>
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

      {!isEdit && isLockedConnectorTool ? (
        <InlineCallout tone="info">
          已锁定该工具唯一计费标识，按量计费且调用失败自动免扣。请填写上游采购成本与对外扣分策略。
        </InlineCallout>
      ) : null}

      {!isLockedResource ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!isEdit && selectableResourceOptions.length > 0 ? (
            <>
              <FormField label="关联计费资源（模型 / 连接器工具）" id="meter-model-select">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={
                      selectableResourceOptions.some((opt) => opt.value === form.meterKey)
                        ? form.meterKey
                        : '__manual__'
                    }
                    onValueChange={handleResourceSelect}
                    options={[
                      { value: '__manual__', label: '手工填写规则标识（系统内置业务项）' },
                      ...selectableResourceOptions,
                    ]}
                    placeholder="请选择待配价资源"
                  />
                )}
              </FormField>
              {!selectableResourceOptions.some((opt) => opt.value === form.meterKey) ? (
                <FormField label="规则唯一标识" id="meter-key">
                  {(c) => (
                    <TextInput
                      {...c}
                      name="meterKey"
                      autoComplete="off"
                      spellCheck={false}
                      value={form.meterKey}
                      onChange={(e) => props.onPatch({ meterKey: e.target.value })}
                      placeholder="如 kb.ingest / geo.probe…"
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
