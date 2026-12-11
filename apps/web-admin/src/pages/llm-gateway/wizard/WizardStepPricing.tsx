import type { PricingMeterMode } from '@lingshu/shared';
import { MODEL_TYPE_MANIFEST } from '@lingshu/shared/model-runtime';
import { FormField, InlineCallout, SelectInput, StatusBadge, Surface, Tag, Text, TextInput } from '@lingshu/ui';
import type { AdminModelAssetDto } from '../../../api/model-gateway-api';
import { computeGrossMarginPercent, formatUnitBasisCostPreview } from '../../../components/pricing/pricing-units';

export interface WizardPricingRowDraft {
  readonly model: AdminModelAssetDto;
  readonly mode: PricingMeterMode;
  readonly unitName: string;
  readonly inputUncachedYuan: string;
  readonly outputYuan: string;
  readonly unitCostYuan: string;
  readonly priceBasisText?: string;
  readonly flatChargeMode?: 'FIXED_POINTS' | 'PLATFORM_ABSORBED';
  readonly multiplierText: string;
  readonly pointsPerUnit: string;
  readonly status: 'idle' | 'saving' | 'saved' | 'error';
  readonly errorMsg?: string;
}

const FLAT_CHARGE_MODE_OPTIONS = [
  { value: 'FIXED_POINTS', label: '固定积分单价' },
  { value: 'PLATFORM_ABSORBED', label: '平台承担（不扣分）' },
];

export interface WizardStepPricingProps {
  readonly canManagePricing: boolean;
  readonly rows: readonly WizardPricingRowDraft[];
  readonly onPatchRow: (modelKey: string, patch: Partial<WizardPricingRowDraft>) => void;
}

/** 向导步骤 3：批量人话化快捷配价（含无定价权限优雅降级与逐条错误保留） */
export function WizardStepPricing({
  canManagePricing,
  rows,
  onPatchRow,
}: WizardStepPricingProps) {
  if (!canManagePricing) {
    return (
      <InlineCallout tone="info">
        当前账号无定价管理权限，已挂载的模型已登记为「待配价」，请联系定价管理员配置单价；您可直接进入下一步进行试跑验证。
      </InlineCallout>
    );
  }

  if (rows.length === 0) {
    return (
      <InlineCallout tone="info">
        本次尚未挂载新模型，可直接进入下一步或随时在「渠道与模型」中补充挂载与配价。
      </InlineCallout>
    );
  }

  return (
    <div className="space-y-3">
      <InlineCallout tone="info">
        填写厂商采购进价（元）与加价倍率/固定点数，保存后立即生效。也可点击下方「暂跳过，稍后配价」先完成连通与试跑验证。
      </InlineCallout>

      <div className="space-y-3">
        {rows.map((row) => {
          const manifest = MODEL_TYPE_MANIFEST[row.model.modelType];
          const isSaved = row.status === 'saved';
          const margin = computeGrossMarginPercent(row.multiplierText);

          return (
            <Surface key={row.model.modelKey} tone="subtle" border="hairline" radius="md" padding="sm">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="semibold">
                        {row.model.displayName}
                      </Text>
                      <Tag tone="wathet">{manifest.label}</Tag>
                      <Tag tone="gray">{row.mode === 'LLM_TOKEN' ? '按词元计费' : `按${row.unitName}计费`}</Tag>
                    </div>
                    <Text as="div" size="label" tone="muted" mono>
                      {row.model.modelKey}
                    </Text>
                  </div>
                  {isSaved ? (
                    <StatusBadge tone="green">已生效</StatusBadge>
                  ) : row.status === 'error' ? (
                    <StatusBadge tone="red">待修正</StatusBadge>
                  ) : (
                    <StatusBadge tone="orange">待配价</StatusBadge>
                  )}
                </div>

                {row.errorMsg ? <InlineCallout tone="error">{row.errorMsg}</InlineCallout> : null}

                {row.mode === 'LLM_TOKEN' ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <FormField
                      label="百万输入进价（元）"
                      id={`wiz-p-in-${row.model.id}`}
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          disabled={isSaved}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="如 2.00…"
                          value={row.inputUncachedYuan}
                          onChange={(e) =>
                            onPatchRow(row.model.modelKey, { inputUncachedYuan: e.target.value })
                          }
                        />
                      )}
                    </FormField>
                    {manifest.hasOutputTokens ? (
                      <FormField
                        label="百万输出进价（元）"
                        id={`wiz-p-out-${row.model.id}`}
                      >
                        {(c) => (
                          <TextInput
                            {...c}
                            disabled={isSaved}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="如 8.00…"
                            value={row.outputYuan}
                            onChange={(e) =>
                              onPatchRow(row.model.modelKey, { outputYuan: e.target.value })
                            }
                          />
                        )}
                      </FormField>
                    ) : null}
                    <FormField
                      label="加价倍率（倍）"
                      id={`wiz-p-mul-${row.model.id}`}
                      description={margin !== null ? `毛利率约 ${margin}%` : undefined}
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          disabled={isSaved}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="如 2.5…"
                          value={row.multiplierText}
                          onChange={(e) =>
                            onPatchRow(row.model.modelKey, { multiplierText: e.target.value })
                          }
                        />
                      )}
                    </FormField>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FormField
                        label={`进价（元 / 基数）`}
                        id={`wiz-p-unit-${row.model.id}`}
                        description={
                          formatUnitBasisCostPreview(
                            row.unitCostYuan,
                            row.priceBasisText ?? '1',
                            row.unitName,
                          ) ?? undefined
                        }
                      >
                        {(c) => (
                          <TextInput
                            {...c}
                            disabled={isSaved}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="如 0.05 或 10.00…"
                            value={row.unitCostYuan}
                            onChange={(e) =>
                              onPatchRow(row.model.modelKey, { unitCostYuan: e.target.value })
                            }
                          />
                        )}
                      </FormField>
                      <FormField
                        label={`计价基数（${row.unitName}）`}
                        id={`wiz-p-basis-${row.model.id}`}
                      >
                        {(c) => (
                          <TextInput
                            {...c}
                            disabled={isSaved}
                            inputMode="numeric"
                            autoComplete="off"
                            placeholder="默认 1（如 150000）…"
                            value={row.priceBasisText ?? '1'}
                            onChange={(e) =>
                              onPatchRow(row.model.modelKey, { priceBasisText: e.target.value })
                            }
                          />
                        )}
                      </FormField>
                      <FormField label="扣分方式" id={`wiz-p-mode-${row.model.id}`}>
                        {(c) => (
                          <SelectInput
                            {...c}
                            disabled={isSaved}
                            value={row.flatChargeMode ?? 'FIXED_POINTS'}
                            onValueChange={(v) =>
                              onPatchRow(row.model.modelKey, {
                                flatChargeMode: v as 'FIXED_POINTS' | 'PLATFORM_ABSORBED',
                              })
                            }
                            options={FLAT_CHARGE_MODE_OPTIONS}
                          />
                        )}
                      </FormField>
                    </div>
                    {(row.flatChargeMode ?? 'FIXED_POINTS') === 'PLATFORM_ABSORBED' ? (
                      <InlineCallout tone="info">
                        平台承担：商家调用不扣能量点，仅按真实租户记录采购成本。
                      </InlineCallout>
                    ) : (
                      <FormField
                        label={`单次固定扣分（点 / ${row.unitName}）`}
                        id={`wiz-p-pts-${row.model.id}`}
                      >
                        {(c) => (
                          <TextInput
                            {...c}
                            disabled={isSaved}
                            inputMode="numeric"
                            type="number"
                            autoComplete="off"
                            placeholder="如 10…"
                            value={row.pointsPerUnit}
                            onChange={(e) =>
                              onPatchRow(row.model.modelKey, { pointsPerUnit: e.target.value })
                            }
                          />
                        )}
                      </FormField>
                    )}
                  </div>
                )}
              </div>
            </Surface>
          );
        })}
      </div>
    </div>
  );
}
