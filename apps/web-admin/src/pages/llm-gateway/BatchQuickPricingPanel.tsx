import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { PricingMeterMode } from '@lingshu/shared';
import {
  MODEL_TYPE_MANIFEST,
  resolveAllowedMeterModes,
  resolveRecommendedMeterMode,
} from '@lingshu/shared/model-runtime';
import {
  FormField,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import type { AdminModelAssetDto } from '../../api/model-gateway-api';
import { yuanStringToMicros } from '@lingshu/shared/money';
import {
  computeGrossMarginPercent,
  formatUnitBasisCostPreview,
  parseMultiplierToMarkupBps,
} from '../../components/pricing/pricing-units';

interface QuickPricingRow {
  readonly model: AdminModelAssetDto;
  readonly mode: PricingMeterMode;
  readonly unitName: string;
  readonly inputUncachedYuan: string;
  readonly inputCachedYuan: string;
  readonly cacheWriteYuan: string;
  readonly outputYuan: string;
  readonly unitCostYuan: string;
  readonly priceBasisText: string;
  readonly flatChargeMode: 'FIXED_POINTS' | 'PLATFORM_ABSORBED';
  readonly multiplierText: string;
  readonly pointsPerUnit: string;
  readonly status: 'idle' | 'saving' | 'saved' | 'error';
  readonly errorMsg?: string;
}

const FLAT_CHARGE_MODE_OPTIONS = [
  { value: 'FIXED_POINTS', label: '固定积分单价' },
  { value: 'PLATFORM_ABSORBED', label: '平台承担（不扣分）' },
];

/** 判断该行是否已开始填写进价；完成并返回时据此决定保存还是暂跳过 */
function rowHasPriceDraft(row: QuickPricingRow): boolean {
  if (row.mode === 'LLM_TOKEN') {
    return Boolean(
      row.inputUncachedYuan.trim() ||
        row.outputYuan.trim() ||
        row.inputCachedYuan.trim() ||
        row.cacheWriteYuan.trim(),
    );
  }
  return Boolean(row.unitCostYuan.trim());
}

function buildInitialRows(models: readonly AdminModelAssetDto[]): QuickPricingRow[] {
  return models
    .filter((m) => m.meterStatus !== 'ACTIVE' && m.modelType !== 'realtime_voice')
    .map((model) => {
      const manifest = MODEL_TYPE_MANIFEST[model.modelType];
      const mode = resolveRecommendedMeterMode(model.modelType, model.protocol);
      return {
        model,
        mode,
        unitName: manifest.recommendedUnitName || '次',
        inputUncachedYuan: '',
        inputCachedYuan: '',
        cacheWriteYuan: '',
        outputYuan: '',
        unitCostYuan: '',
        priceBasisText: '1',
        flatChargeMode: 'FIXED_POINTS',
        multiplierText: '2.5',
        pointsPerUnit: '10',
        status: 'idle',
      };
    });
}

export interface BatchQuickPricingPanelHandle {
  /** 完成并返回前落库：已填进价则保存，全部留空则视为暂跳过 */
  savePending: () => Promise<boolean>;
}

export interface BatchQuickPricingPanelProps {
  readonly canManagePricing: boolean;
  readonly models: readonly AdminModelAssetDto[];
  readonly onPricingSaved: () => void;
  readonly ref?: Ref<BatchQuickPricingPanelHandle>;
}

/**
 * UI-02 / FR-11：新挂载模型批量快捷配价面板（提纯复用，支持按词元/按次/按页/平台承担；无定价权优雅降级 COPY-09）
 */
export function BatchQuickPricingPanel({
  canManagePricing,
  models,
  onPricingSaved,
  ref,
}: BatchQuickPricingPanelProps) {
  const [rows, setRows] = useState<QuickPricingRow[]>(() => buildInitialRows(models));
  const [saving, setSaving] = useState(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  function patchRow(modelKey: string, patch: Partial<QuickPricingRow>) {
    setRows((prev) => prev.map((r) => (r.model.modelKey === modelKey ? { ...r, ...patch } : r)));
  }

  async function handleSaveAll(): Promise<boolean> {
    if (saving) return false;
    const currentRows = rowsRef.current;
    // 完成并返回：已填进价的行一并落库，全部留空则视为暂跳过
    if (currentRows.every((row) => row.status === 'saved' || !rowHasPriceDraft(row))) {
      return true;
    }
    setSaving(true);
    try {
      let savedCount = 0;
      let failed = false;
      const nextRows = [...currentRows];

      for (let i = 0; i < nextRows.length; i += 1) {
        const row = nextRows[i]!;
        if (row.status === 'saved') continue;
        if (!rowHasPriceDraft(row)) continue;
        nextRows[i] = { ...row, status: 'saving', errorMsg: undefined };
        setRows([...nextRows]);

        try {
          const manifest = MODEL_TYPE_MANIFEST[row.model.modelType];
          if (row.mode === 'LLM_TOKEN') {
            const inMicros = yuanStringToMicros(row.inputUncachedYuan.trim());
            const cachedMicros =
              manifest.supportsPromptCache && row.inputCachedYuan.trim()
                ? yuanStringToMicros(row.inputCachedYuan.trim())
                : 0;
            const cacheWriteMicros =
              manifest.supportsPromptCache && row.cacheWriteYuan.trim()
                ? yuanStringToMicros(row.cacheWriteYuan.trim())
                : 0;
            const outMicros = manifest.hasOutputTokens ? yuanStringToMicros(row.outputYuan.trim()) : 0;
            const parsedMul = parseMultiplierToMarkupBps(row.multiplierText);
            if (!parsedMul.ok) throw new Error(parsedMul.error);
            await adminBillingApi.createMeter({
              meterKey: row.model.modelKey,
              displayName: row.model.displayName,
              mode: 'LLM_TOKEN',
              status: 'ACTIVE',
              costConfig: {
                mode: 'LLM_TOKEN',
                inputUncachedPricePerMillionMicros: inMicros,
                inputCachedPricePerMillionMicros: cachedMicros,
                cacheWritePricePerMillionMicros: cacheWriteMicros,
                outputPricePerMillionMicros: outMicros,
              },
              chargeConfig: {
                strategy: 'COST_MARKUP',
                markupBps: parsedMul.bps,
                pointFaceValueMicros: 10_000,
                offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
                cacheBenefitMode: 'PASS_THROUGH',
              },
              freeOnFailure: true,
              planDiscountBps: {},
              changeNote: '发现弹窗批量快捷配价',
            });
          } else {
            const unitCostMicros = yuanStringToMicros(row.unitCostYuan.trim());
            const priceBasis = Math.max(1, Math.trunc(Number(row.priceBasisText || '1')));
            const points = Math.max(0, Math.trunc(Number(row.pointsPerUnit || '0')));
            await adminBillingApi.createMeter({
              meterKey: row.model.modelKey,
              displayName: row.model.displayName,
              mode: 'FLAT_UNIT',
              status: 'ACTIVE',
              costConfig: {
                mode: 'FLAT_UNIT',
                unitName: row.unitName,
                unitStep: 1,
                roundingMode: 'CEIL',
                unitCostMicros,
                ...(priceBasis > 1 ? { priceBasisUnits: priceBasis } : {}),
              },
              chargeConfig:
                row.flatChargeMode === 'PLATFORM_ABSORBED'
                  ? { strategy: 'PLATFORM_ABSORBED' }
                  : { strategy: 'FIXED_POINTS', pointsPerUnit: points },
              freeOnFailure: true,
              planDiscountBps: {},
              changeNote: '发现弹窗批量快捷配价',
            });
          }
          nextRows[i] = { ...row, status: 'saved', errorMsg: undefined };
          savedCount += 1;
        } catch (err) {
          nextRows[i] = {
            ...row,
            status: 'error',
            errorMsg: err instanceof Error ? err.message : '保存计价规则失败',
          };
          failed = true;
        }
        setRows([...nextRows]);
      }

      if (savedCount > 0) {
        toast.success(`已生效 ${savedCount} 条模型计价规则`);
        onPricingSaved();
      }
      return !failed;
    } finally {
      // 无论保存成功、失败或中途抛错，都要解除 saving，避免完成并返回被永久卡住
      setSaving(false);
    }
  }

  useImperativeHandle(ref, () => ({
    savePending: async () => {
      if (!canManagePricing || rowsRef.current.length === 0) return true;
      return handleSaveAll();
    },
  }));

  if (!canManagePricing) {
    return (
      <InlineCallout tone="info">
        当前账号无定价管理权限，新挂载模型已登记为「待配价」，请联系定价管理员配置单价。
      </InlineCallout>
    );
  }

  if (rows.length === 0) {
    return (
      <InlineCallout tone="success">
        本次挂载的模型均已完成计价配置或无需独立计价。
      </InlineCallout>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <Text size="body" weight="semibold">
          快捷批量配价（{rows.filter((r) => r.status !== 'saved').length} 项待配价）
        </Text>
        <Text size="label" tone="muted">
          填写进价后点击「完成并返回」，将一并保存并生效。
        </Text>
      </div>

      <div className="gw-quick-list">
        {rows.map((row) => {
          const manifest = MODEL_TYPE_MANIFEST[row.model.modelType];
          const allowedModes = resolveAllowedMeterModes(row.model.modelType, row.model.protocol);
          const isSaved = row.status === 'saved';
          const margin = computeGrossMarginPercent(row.multiplierText);
          return (
            <Surface key={row.model.modelKey} tone="plain" border="hairline" radius="md" padding="sm">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="body" weight="semibold">
                        {row.model.displayName}
                      </Text>
                      <Tag tone="wathet">{manifest.label}</Tag>
                      {allowedModes.length > 1 ? (
                        <div className="w-36">
                          <SelectInput
                            aria-label="计费模式"
                            disabled={isSaved}
                            value={row.mode}
                            onValueChange={(v) =>
                              patchRow(row.model.modelKey, { mode: v as PricingMeterMode })
                            }
                            options={allowedModes.map((m) => ({
                              value: m,
                              label: m === 'LLM_TOKEN' ? '按词元计费' : `按${row.unitName}计费`,
                            }))}
                          />
                        </div>
                      ) : (
                        <Tag tone="gray">{row.mode === 'LLM_TOKEN' ? '按词元计费' : `按${row.unitName}计费`}</Tag>
                      )}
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
                      label={manifest.supportsPromptCache ? '百万未缓存输入进价（元）' : '百万输入进价（元）'}
                      id={`bqp-in-${row.model.id}`}
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          name={`inputUncachedYuan-${row.model.id}`}
                          disabled={isSaved}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="如 2.00…"
                          value={row.inputUncachedYuan}
                          onChange={(e) => patchRow(row.model.modelKey, { inputUncachedYuan: e.target.value })}
                        />
                      )}
                    </FormField>
                    {manifest.hasOutputTokens ? (
                      <FormField label="百万输出进价（元）" id={`bqp-out-${row.model.id}`}>
                        {(c) => (
                          <TextInput
                            {...c}
                            name={`outputYuan-${row.model.id}`}
                            disabled={isSaved}
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder="如 8.00…"
                            value={row.outputYuan}
                            onChange={(e) => patchRow(row.model.modelKey, { outputYuan: e.target.value })}
                          />
                        )}
                      </FormField>
                    ) : null}
                    <FormField
                      label="加价倍率（倍）"
                      id={`bqp-mul-${row.model.id}`}
                      description={margin !== null ? `毛利率约 ${margin}%` : undefined}
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          name={`multiplierText-${row.model.id}`}
                          disabled={isSaved}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="如 2.5…"
                          value={row.multiplierText}
                          onChange={(e) => patchRow(row.model.modelKey, { multiplierText: e.target.value })}
                        />
                      )}
                    </FormField>
                    {manifest.supportsPromptCache ? (
                      <>
                        <FormField
                          label="百万命中缓存进价（元）"
                          id={`bqp-cached-${row.model.id}`}
                          description="选填，留空按 0"
                        >
                          {(c) => (
                            <TextInput
                              {...c}
                              name={`inputCachedYuan-${row.model.id}`}
                              disabled={isSaved}
                              inputMode="decimal"
                              autoComplete="off"
                              placeholder="如 0.20…"
                              value={row.inputCachedYuan}
                              onChange={(e) => patchRow(row.model.modelKey, { inputCachedYuan: e.target.value })}
                            />
                          )}
                        </FormField>
                        <FormField
                          label="百万写缓存进价（元）"
                          id={`bqp-cache-write-${row.model.id}`}
                          description="选填，留空按 0"
                        >
                          {(c) => (
                            <TextInput
                              {...c}
                              name={`cacheWriteYuan-${row.model.id}`}
                              disabled={isSaved}
                              inputMode="decimal"
                              autoComplete="off"
                              placeholder="如 0.50…"
                              value={row.cacheWriteYuan}
                              onChange={(e) => patchRow(row.model.modelKey, { cacheWriteYuan: e.target.value })}
                            />
                          )}
                        </FormField>
                      </>
                    ) : null}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <FormField
                      label="进价（元 / 基数）"
                      id={`bqp-unit-${row.model.id}`}
                      description={
                        formatUnitBasisCostPreview(row.unitCostYuan, row.priceBasisText, row.unitName) ?? undefined
                      }
                    >
                      {(c) => (
                        <TextInput
                          {...c}
                          disabled={isSaved}
                          inputMode="decimal"
                          autoComplete="off"
                          placeholder="如 0.05…"
                          value={row.unitCostYuan}
                          onChange={(e) => patchRow(row.model.modelKey, { unitCostYuan: e.target.value })}
                        />
                      )}
                    </FormField>
                    <FormField label={`计价基数（${row.unitName}）`} id={`bqp-basis-${row.model.id}`}>
                      {(c) => (
                        <TextInput
                          {...c}
                          disabled={isSaved}
                          inputMode="numeric"
                          autoComplete="off"
                          value={row.priceBasisText}
                          onChange={(e) => patchRow(row.model.modelKey, { priceBasisText: e.target.value })}
                        />
                      )}
                    </FormField>
                    <FormField label="扣分方式" id={`bqp-mode-${row.model.id}`}>
                      {(c) => (
                        <SelectInput
                          {...c}
                          disabled={isSaved}
                          value={row.flatChargeMode}
                          onValueChange={(v) =>
                            patchRow(row.model.modelKey, {
                              flatChargeMode: v as 'FIXED_POINTS' | 'PLATFORM_ABSORBED',
                            })
                          }
                          options={FLAT_CHARGE_MODE_OPTIONS}
                        />
                      )}
                    </FormField>
                    {row.flatChargeMode === 'FIXED_POINTS' ? (
                      <FormField label={`单次固定扣分（点 / ${row.unitName}）`} id={`bqp-pts-${row.model.id}`}>
                        {(c) => (
                          <TextInput
                            {...c}
                            disabled={isSaved}
                            inputMode="numeric"
                            autoComplete="off"
                            value={row.pointsPerUnit}
                            onChange={(e) => patchRow(row.model.modelKey, { pointsPerUnit: e.target.value })}
                          />
                        )}
                      </FormField>
                    ) : null}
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
