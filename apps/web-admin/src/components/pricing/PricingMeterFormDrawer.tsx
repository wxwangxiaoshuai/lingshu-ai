import { useEffect, useState } from 'react';
import type {
  BenefitAllocationMode,
  ChargingStrategy,
  ModelType,
  ModelWireProtocol,
  OffPeakScheduleRule,
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
  PricingMeterEntity,
  PricingMeterMode,
} from '@lingshu/shared';
import {
  inferModelTypeFromMeterKey,
  MODEL_TYPE_MANIFEST,
  resolveAllowedMeterModes,
  resolveRecommendedMeterMode,
} from '@lingshu/shared/model-runtime';
import { microsToYuanString, yuanStringToMicros } from '@lingshu/shared/money';
import {
  Accordion,
  Button,
  Modal,
  FormField,
  InlineCallout,
  SelectInput,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { adminModelGatewayApi, type AdminModelAssetDto } from '../../api/model-gateway-api';
import { AdminMarginSimulatorPanel } from '../../pages/billing/AdminMarginSimulatorPanel';
import { BENEFIT_ALLOCATION_LABELS, CHARGING_STRATEGY_LABELS } from '../../pages/billing/billing-labels';
import {
  computeGrossMarginPercent,
  discountBpsToFoldText,
  formatUnitBasisCostPreview,
  markupBpsToMultiplierText,
  parseFoldToDiscountBps,
  parseMultiplierToMarkupBps,
  parsePriceBasisUnits,
} from './pricing-units';

export interface PricingMeterFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingMeter: PricingMeterEntity | null;
  /** 从 /llm-gateway 原位唤起时锁定当前模型资产（1:1 modelKey === meterKey） */
  readonly lockedModel?: {
    readonly modelKey: string;
    readonly displayName: string;
    readonly modelType?: ModelType;
    readonly protocol?: ModelWireProtocol;
  } | null;
  /** 原位配价开启后新建直接 ACTIVE，编辑非 ACTIVE 时串行保存+启用 */
  readonly activateImmediately?: boolean;
  readonly onSaved: () => void;
}

/** 按模型主类型与协议 Manifest 解析默认计量形态与计价单位 */
export function resolveRecommendedPricingPreset(
  modelType: ModelType,
  protocol?: ModelWireProtocol,
): {
  readonly mode: PricingMeterMode;
  readonly unitName: string;
  readonly typeLabel: string;
} {
  const manifest = MODEL_TYPE_MANIFEST[modelType];
  return {
    mode: resolveRecommendedMeterMode(modelType, protocol),
    unitName: manifest.recommendedUnitName,
    typeLabel: manifest.label,
  };
}

const MODE_OPTIONS = [
  { value: 'LLM_TOKEN', label: '按词元计费（Token）' },
  { value: 'FLAT_UNIT', label: '按量计费' },
];

const STRATEGY_OPTIONS = [
  { value: 'COST_MARKUP', label: CHARGING_STRATEGY_LABELS.COST_MARKUP },
  { value: 'FIXED_POINTS', label: CHARGING_STRATEGY_LABELS.FIXED_POINTS },
  { value: 'PLATFORM_ABSORBED', label: CHARGING_STRATEGY_LABELS.PLATFORM_ABSORBED },
];

const BENEFIT_OPTIONS = [
  { value: 'PASS_THROUGH', label: BENEFIT_ALLOCATION_LABELS.PASS_THROUGH },
  { value: 'PLATFORM_ARBITRAGE', label: BENEFIT_ALLOCATION_LABELS.PLATFORM_ARBITRAGE },
];

const MULTIPLIER_PRESETS = ['1.5', '2', '2.5', '3'] as const;

/** 峰谷窗口草稿（weekday 1=周一..7=周日，对齐 OffPeakWindowSchema） */
interface PeakWindowDraft {
  weekdays: number[];
  startTime: string;
  endTime: string;
}

const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;
const WEEKDAY_VALUES = [1, 2, 3, 4, 5, 6, 7] as const;

const PLAN_DISCOUNT_FIELDS: readonly { readonly code: PlanCode; readonly label: string }[] = [
  { code: 'TRIAL', label: '体验版折数（折）' },
  { code: 'LITE', label: '轻量获客组折数（折）' },
  { code: 'PRO', label: '全能增长小队折数（折）' },
  { code: 'ENTERPRISE', label: '企业定制版折数（折）' },
];

/** 跨页共享计量计价抽屉（/billing 与 /llm-gateway 复用，倍率/折数人话化 + 高级项折叠） */
export function PricingMeterFormDrawer(props: PricingMeterFormDrawerProps) {
  const isEdit = Boolean(props.editingMeter);
  const isLockedModel = Boolean(props.lockedModel);
  const [meterKey, setMeterKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [mode, setMode] = useState<PricingMeterMode>('FLAT_UNIT');
  const [strategy, setStrategy] = useState<ChargingStrategy>('FIXED_POINTS');
  const [freeOnFailure, setFreeOnFailure] = useState(true);
  const [unitName, setUnitName] = useState('次');
  const [unitCostYuan, setUnitCostYuan] = useState('0.05');
  const [priceBasisText, setPriceBasisText] = useState('1');
  const [inputUncachedYuan, setInputUncachedYuan] = useState('2.00');
  const [inputCachedYuan, setInputCachedYuan] = useState('0');
  const [cacheWriteYuan, setCacheWriteYuan] = useState('0');
  const [outputYuan, setOutputYuan] = useState('8.00');
  const [multiplierText, setMultiplierText] = useState('2.5');
  const [pointsPerUnit, setPointsPerUnit] = useState('20');
  const [offPeakBenefitMode, setOffPeakBenefitMode] = useState<BenefitAllocationMode>('PLATFORM_ARBITRAGE');
  const [offPeakEnabled, setOffPeakEnabled] = useState(false);
  const [peakWindows, setPeakWindows] = useState<PeakWindowDraft[]>([]);
  const [offPeakDiscountText, setOffPeakDiscountText] = useState('');
  const [holidayDatesText, setHolidayDatesText] = useState('');
  const [planDiscountTexts, setPlanDiscountTexts] = useState<Record<PlanCode, string>>({
    TRIAL: '',
    LITE: '',
    PRO: '',
    ENTERPRISE: '',
  });
  const [changeNote, setChangeNote] = useState('');
  const [modelAssets, setModelAssets] = useState<readonly AdminModelAssetDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const originalMarkupBps =
    props.editingMeter?.chargeConfig.strategy === 'COST_MARKUP'
      ? props.editingMeter.chargeConfig.markupBps
      : undefined;

  const selectedAsset = modelAssets.find((a) => a.modelKey === meterKey.trim());
  const isModelBound = isLockedModel || Boolean(selectedAsset);
  const resolvedModelType: ModelType =
    props.lockedModel?.modelType ?? selectedAsset?.modelType ?? inferModelTypeFromMeterKey(meterKey);
  const resolvedProtocol: ModelWireProtocol | undefined =
    props.lockedModel?.protocol ?? selectedAsset?.protocol;
  const typeManifest = MODEL_TYPE_MANIFEST[resolvedModelType];
  const allowedMeterModes: readonly PricingMeterMode[] = isModelBound
    ? resolveAllowedMeterModes(resolvedModelType, resolvedProtocol)
    : ['LLM_TOKEN', 'FLAT_UNIT'];
  const isMeterModeLocked = isEdit || allowedMeterModes.length === 1;
  const visibleModeOptions = MODE_OPTIONS.filter((opt) =>
    isEdit ? opt.value === mode : allowedMeterModes.includes(opt.value as PricingMeterMode),
  );
  const hasOutputTokens = typeManifest.hasOutputTokens;
  const supportsPromptCache = typeManifest.supportsPromptCache;
  const isPlatformAbsorbed = strategy === 'PLATFORM_ABSORBED';
  const grossMargin = computeGrossMarginPercent(multiplierText);
  const unitBasisPreview = formatUnitBasisCostPreview(unitCostYuan, priceBasisText, unitName);

  const hasCustomAdvanced = Boolean(
    (supportsPromptCache && (Number(inputCachedYuan || '0') > 0 || Number(cacheWriteYuan || '0') > 0)) ||
      (supportsPromptCache && strategy === 'COST_MARKUP' && offPeakBenefitMode !== 'PLATFORM_ARBITRAGE') ||
      offPeakEnabled ||
      (!isPlatformAbsorbed && PLAN_DISCOUNT_FIELDS.some(({ code }) => planDiscountTexts[code].trim().length > 0)),
  );

  useEffect(() => {
    if (!props.open || isEdit || isLockedModel) return;
    void adminModelGatewayApi
      .listModels()
      .then((list) => setModelAssets(list))
      .catch(() => setModelAssets([]));
  }, [props.open, isEdit, isLockedModel]);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    const m = props.editingMeter;
    if (m) {
      setMeterKey(m.meterKey);
      setDisplayName(m.displayName);
      setMode(m.mode);
      setStrategy(m.chargeConfig.strategy);
      setFreeOnFailure(m.freeOnFailure);
      if (m.costConfig.mode === 'FLAT_UNIT') {
        setUnitName(m.costConfig.unitName);
        setUnitCostYuan(microsToYuanString(m.costConfig.unitCostMicros));
        setPriceBasisText(String(m.costConfig.priceBasisUnits ?? 1));
      } else {
        setPriceBasisText('1');
        setInputUncachedYuan(microsToYuanString(m.costConfig.inputUncachedPricePerMillionMicros));
        setInputCachedYuan(microsToYuanString(m.costConfig.inputCachedPricePerMillionMicros ?? 0));
        setCacheWriteYuan(microsToYuanString(m.costConfig.cacheWritePricePerMillionMicros ?? 0));
        setOutputYuan(microsToYuanString(m.costConfig.outputPricePerMillionMicros));
      }
      if (m.chargeConfig.strategy === 'COST_MARKUP') {
        setMultiplierText(markupBpsToMultiplierText(m.chargeConfig.markupBps));
        setOffPeakBenefitMode(m.chargeConfig.offPeakBenefitMode);
      } else if (m.chargeConfig.strategy === 'FIXED_POINTS') {
        setPointsPerUnit(
          String(
            m.mode === 'LLM_TOKEN'
              ? (m.chargeConfig.inputUncachedPointsPerMillion ?? 200)
              : (m.chargeConfig.pointsPerUnit ?? 20),
          ),
        );
      }
      const offPeak = m.costConfig.mode === 'LLM_TOKEN' ? m.costConfig.offPeakSchedule : undefined;
      if (offPeak?.enabled) {
        setOffPeakEnabled(true);
        setPeakWindows(
          offPeak.peakWindows.map((w) => ({ weekdays: [...w.weekdays], startTime: w.startTime, endTime: w.endTime })),
        );
        setOffPeakDiscountText(String(offPeak.offPeakDiscountBps / 1000));
        setHolidayDatesText((offPeak.holidayDates ?? []).join(', '));
      } else {
        setOffPeakEnabled(false);
        setPeakWindows([]);
        setOffPeakDiscountText('');
        setHolidayDatesText('');
      }
      setPlanDiscountTexts({
        TRIAL: discountBpsToFoldText(m.planDiscountBps.TRIAL),
        LITE: discountBpsToFoldText(m.planDiscountBps.LITE),
        PRO: discountBpsToFoldText(m.planDiscountBps.PRO),
        ENTERPRISE: discountBpsToFoldText(m.planDiscountBps.ENTERPRISE),
      });
      setChangeNote('');
    } else if (props.lockedModel) {
      const preset = resolveRecommendedPricingPreset(
        props.lockedModel.modelType ?? 'llm',
        props.lockedModel.protocol,
      );
      setMeterKey(props.lockedModel.modelKey);
      setDisplayName(props.lockedModel.displayName);
      setMode(preset.mode);
      setStrategy(preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP');
      setFreeOnFailure(true);
      setUnitName(preset.unitName);
      setUnitCostYuan('');
      setPriceBasisText('1');
      setInputUncachedYuan('');
      setInputCachedYuan('0');
      setCacheWriteYuan('0');
      setOutputYuan('');
      setMultiplierText('2.5');
      setPointsPerUnit('1');
      setOffPeakBenefitMode('PLATFORM_ARBITRAGE');
      setOffPeakEnabled(false);
      setPeakWindows([]);
      setOffPeakDiscountText('');
      setHolidayDatesText('');
      setPlanDiscountTexts({ TRIAL: '', LITE: '', PRO: '', ENTERPRISE: '' });
      setChangeNote('模型网关原位配价');
    } else {
      setMeterKey('');
      setDisplayName('');
      setMode('FLAT_UNIT');
      setStrategy('FIXED_POINTS');
      setFreeOnFailure(true);
      setUnitName('次');
      setUnitCostYuan('0.05');
      setPriceBasisText('1');
      setInputUncachedYuan('2.00');
      setInputCachedYuan('0');
      setCacheWriteYuan('0');
      setOutputYuan('8.00');
      setMultiplierText('2.5');
      setPointsPerUnit('20');
      setOffPeakBenefitMode('PLATFORM_ARBITRAGE');
      setOffPeakEnabled(false);
      setPeakWindows([]);
      setOffPeakDiscountText('');
      setHolidayDatesText('');
      setPlanDiscountTexts({ TRIAL: '', LITE: '', PRO: '', ENTERPRISE: '' });
      setChangeNote('');
    }
  }, [props.open, props.editingMeter, props.lockedModel]);

  function parsePlanDiscountBpsStrict(): PlanDiscountBpsMap {
    const map: Partial<Record<PlanCode, number>> = {};
    for (const { code } of PLAN_DISCOUNT_FIELDS) {
      const parsed = parseFoldToDiscountBps(
        planDiscountTexts[code],
        props.editingMeter?.planDiscountBps[code],
      );
      if (!parsed.ok) {
        throw new Error(parsed.error);
      }
      if (parsed.bps !== undefined) {
        map[code] = parsed.bps;
      }
    }
    return map;
  }

  function buildPlanDiscountBpsForPreview(): PlanDiscountBpsMap {
    const map: Partial<Record<PlanCode, number>> = {};
    for (const { code } of PLAN_DISCOUNT_FIELDS) {
      const parsed = parseFoldToDiscountBps(
        planDiscountTexts[code],
        props.editingMeter?.planDiscountBps[code],
      );
      if (parsed.ok && parsed.bps !== undefined) {
        map[code] = parsed.bps;
      }
    }
    return map;
  }

  /** 由表单状态构建峰谷时段规则（启用时校验窗口/折扣/节假日，非法值抛错交由 handleSave 展示） */
  function buildOffPeakSchedule(): OffPeakScheduleRule | undefined {
    if (!offPeakEnabled) return undefined;
    if (peakWindows.length === 0) {
      throw new Error('已启用峰谷计价，请至少添加一个高峰时段');
    }
    const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (const w of peakWindows) {
      if (w.weekdays.length === 0) throw new Error('高峰时段需至少选择一个工作日');
      if (!timeRe.test(w.startTime) || !timeRe.test(w.endTime)) {
        throw new Error('高峰时段起止时间须为合法的 24 小时制 HH:mm（如 09:00）');
      }
      if (w.endTime <= w.startTime) {
        throw new Error('高峰时段结束时间必须晚于开始时间');
      }
    }
    const discount = Number(offPeakDiscountText.trim());
    if (!Number.isFinite(discount) || discount < 0.001 || discount > 10) {
      throw new Error('谷时段折扣须为 0.001 ~ 10 折之间的数值（如 8.5 表示 8.5 折）');
    }
    const offPeakDiscountBps = Math.max(1, Math.round(discount * 1000));
    const holidayDates = holidayDatesText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const d of holidayDates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`节假日日期「${d}」格式须为 YYYY-MM-DD`);
    }
    return {
      enabled: true,
      timezone: 'Asia/Shanghai',
      peakWindows: peakWindows.map((w) => ({
        weekdays: [...w.weekdays],
        startTime: w.startTime,
        endTime: w.endTime,
      })),
      offPeakDiscountBps,
      ...(holidayDates.length > 0 ? { holidayDates } : {}),
    };
  }

  function buildConfigs(): { costConfig: PricingCostConfig; chargeConfig: PricingChargeConfig } {
    const offPeakSchedule = buildOffPeakSchedule();
    const costConfig: PricingCostConfig =
      mode === 'LLM_TOKEN'
        ? {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: yuanStringToMicros(inputUncachedYuan.trim()),
            inputCachedPricePerMillionMicros: supportsPromptCache
              ? yuanStringToMicros(inputCachedYuan.trim() || '0')
              : 0,
            cacheWritePricePerMillionMicros: supportsPromptCache
              ? yuanStringToMicros(cacheWriteYuan.trim() || '0')
              : 0,
            outputPricePerMillionMicros: hasOutputTokens ? yuanStringToMicros(outputYuan.trim()) : 0,
            ...(offPeakSchedule ? { offPeakSchedule } : {}),
          }
        : (() => {
            const parsedBasis = parsePriceBasisUnits(priceBasisText);
            if (!parsedBasis.ok) {
              throw new Error(parsedBasis.error);
            }
            return {
              mode: 'FLAT_UNIT' as const,
              unitName: unitName.trim() || '次',
              unitStep:
                props.editingMeter?.costConfig.mode === 'FLAT_UNIT' ? props.editingMeter.costConfig.unitStep : 1,
              roundingMode:
                props.editingMeter?.costConfig.mode === 'FLAT_UNIT'
                  ? props.editingMeter.costConfig.roundingMode
                  : ('CEIL' as const),
              ...(parsedBasis.basis > 1 ? { priceBasisUnits: parsedBasis.basis } : {}),
              unitCostMicros: yuanStringToMicros(unitCostYuan.trim()),
            };
          })();

    let chargeConfig: PricingChargeConfig;
    if (strategy === 'PLATFORM_ABSORBED') {
      chargeConfig = { strategy: 'PLATFORM_ABSORBED' };
    } else if (strategy === 'COST_MARKUP') {
      const parsedMarkup = parseMultiplierToMarkupBps(multiplierText, originalMarkupBps);
      if (!parsedMarkup.ok) {
        throw new Error(parsedMarkup.error);
      }
      chargeConfig = {
        strategy: 'COST_MARKUP',
        markupBps: parsedMarkup.bps,
        pointFaceValueMicros: 10_000,
        offPeakBenefitMode: supportsPromptCache ? offPeakBenefitMode : 'PLATFORM_ARBITRAGE',
        cacheBenefitMode: supportsPromptCache ? offPeakBenefitMode : 'PLATFORM_ARBITRAGE',
      };
    } else if (mode === 'LLM_TOKEN') {
      chargeConfig = {
        strategy: 'FIXED_POINTS',
        inputUncachedPointsPerMillion: Math.max(0, Number.parseInt(pointsPerUnit, 10) || 200),
        outputPointsPerMillion: hasOutputTokens
          ? Math.max(0, (Number.parseInt(pointsPerUnit, 10) || 200) * 4)
          : 0,
      };
    } else {
      chargeConfig = {
        strategy: 'FIXED_POINTS',
        pointsPerUnit: Math.max(0, Number.parseInt(pointsPerUnit, 10) || 1),
      };
    }

    return { costConfig, chargeConfig };
  }

  async function handleSave() {
    if (submitting) return;
    setError(null);
    if (!isEdit && !allowedMeterModes.includes(mode)) {
      setError('所选模型不支持当前计费模式，请重新选择计费模式');
      return;
    }
    setSubmitting(true);
    try {
      const { costConfig, chargeConfig } = buildConfigs();
      const planDiscountBps = isPlatformAbsorbed ? {} : parsePlanDiscountBpsStrict();
      if (isEdit && props.editingMeter) {
        await adminBillingApi.updateMeter(props.editingMeter.meterKey, {
          displayName: displayName.trim() || props.editingMeter.displayName,
          costConfig,
          chargeConfig,
          freeOnFailure,
          planDiscountBps,
          changeNote: changeNote.trim() || '更新计价规则',
        });
        if (props.activateImmediately && props.editingMeter.status !== 'ACTIVE') {
          await adminBillingApi.updateMeterStatus(props.editingMeter.meterKey, {
            status: 'ACTIVE',
            changeNote: changeNote.trim() || '模型网关原位配价立即生效',
          });
        }
        toast.success(`计量规则「${displayName.trim() || props.editingMeter.displayName}」已保存并生效`);
      } else {
        await adminBillingApi.createMeter({
          meterKey: meterKey.trim(),
          displayName: displayName.trim(),
          mode,
          status: props.activateImmediately ? 'ACTIVE' : 'DRAFT',
          costConfig,
          chargeConfig,
          freeOnFailure,
          planDiscountBps,
          changeNote: changeNote.trim() || '新建计价规则',
        });
        toast.success(
          props.activateImmediately
            ? `已为「${displayName.trim() || meterKey.trim()}」配置单价并立即生效`
            : `已创建计量规则「${displayName.trim() || meterKey.trim()}」`,
        );
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存计量规则失败');
    } finally {
      setSubmitting(false);
    }
  }

  const selectableModelOptions = modelAssets.map((a) => ({
    value: a.modelKey,
    label: a.meterStatus === 'UNPRICED' ? `${a.displayName}（${a.modelKey}）` : `${a.displayName}（已配价）`,
    disabled: a.meterStatus !== 'UNPRICED',
  }));

  const currentModeLabel = mode === 'FLAT_UNIT'
    ? `按量计费（${unitName.trim() || '次'}）`
    : MODE_OPTIONS.find((m) => m.value === mode)?.label ?? mode;

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      appearance="gateway"
      title={
        isLockedModel
          ? `配置模型单价 · ${props.lockedModel?.displayName}`
          : isEdit
            ? `编辑计价规则 · ${props.editingMeter?.displayName}`
            : '新建计量计价规则'
      }
      description="配置采购成本与对外扣分策略，支持倍率/折数直观换算与毛利试算"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSave()}>
            {props.activateImmediately ? '保存并立即生效' : '保存规则'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {isLockedModel && props.lockedModel ? (
          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Text size="body" weight="semibold">
                    {props.lockedModel.displayName}
                  </Text>
                  <Tag tone="wathet">{typeManifest.label}</Tag>
                </div>
                <Text as="div" size="label" tone="muted" mono>
                  {props.lockedModel.modelKey}
                </Text>
                {props.editingMeter?.status === 'ACTIVE' && (
                  <Text as="div" size="label" tone="muted">
                    当前生效 · {props.editingMeter.costConfig.mode === 'FLAT_UNIT'
                      ? `采购 ¥${microsToYuanString(props.editingMeter.costConfig.unitCostMicros)} / ${props.editingMeter.costConfig.priceBasisUnits ?? 1} ${props.editingMeter.costConfig.unitName}`
                      : `每百万词元采购价 · 输入 ¥${microsToYuanString(props.editingMeter.costConfig.inputUncachedPricePerMillionMicros)} / 输出 ¥${microsToYuanString(props.editingMeter.costConfig.outputPricePerMillionMicros)}`}
                  </Text>
                )}
              </div>
              {isMeterModeLocked ? <Tag tone="gray">{currentModeLabel}</Tag> : null}
            </div>
          </Surface>
        ) : null}

        {!isEdit && isLockedModel ? (
          <InlineCallout tone="info">
            {mode === 'LLM_TOKEN'
              ? hasOutputTokens
                ? '请对照厂商最新计费文档填写人民币采购成本（单位：元 / 百万 Token）。'
                : `已按「${typeManifest.label}」适配为仅按输入词元计费，请填写人民币输入采购成本（单位：元 / 百万 Token）。`
              : allowedMeterModes.length > 1
                ? `已按「${typeManifest.label}」推荐按量计价（单位：${unitName || '次'}），如需按词元计费可切换计费模式。`
                : `已按「${typeManifest.label}」锁定为按量计价（单位：${unitName || '次'}），请填写采购总价和对应数量。`}
          </InlineCallout>
        ) : null}

        {!isLockedModel ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!isEdit && selectableModelOptions.length > 0 ? (
              <>
                <FormField label={mode === 'LLM_TOKEN' ? '关联模型资产' : '关联模型资产（可选）'} id="meter-model-select">
                  {(c) => (
                    <SelectInput
                      {...c}
                      value={selectableModelOptions.some((opt) => opt.value === meterKey) ? meterKey : '__manual__'}
                      onValueChange={(val) => {
                        if (val === '__manual__') {
                          setMeterKey('');
                          setMode('FLAT_UNIT');
                          setStrategy('FIXED_POINTS');
                          setUnitName('次');
                          return;
                        }
                        setMeterKey(val);
                        const found = modelAssets.find((a) => a.modelKey === val);
                        if (found) {
                          if (!displayName) setDisplayName(found.displayName);
                          const preset = resolveRecommendedPricingPreset(found.modelType, found.protocol);
                          setMode(preset.mode);
                          setStrategy(preset.mode === 'FLAT_UNIT' ? 'FIXED_POINTS' : 'COST_MARKUP');
                          setUnitName(preset.unitName);
                        }
                      }}
                      options={[
                        { value: '__manual__', label: '手工填写规则标识（非模型类）' },
                        ...selectableModelOptions,
                      ]}
                      placeholder="请选择待配价模型"
                    />
                  )}
                </FormField>
                {mode === 'FLAT_UNIT' && !selectableModelOptions.some((opt) => opt.value === meterKey) ? (
                  <FormField label="规则唯一标识" id="meter-key">
                    {(c) => (
                      <TextInput
                        {...c}
                        name="meterKey"
                        autoComplete="off"
                        spellCheck={false}
                        value={meterKey}
                        onChange={(e) => setMeterKey(e.target.value)}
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
                    value={meterKey}
                    onChange={(e) => setMeterKey(e.target.value)}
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
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              )}
            </FormField>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {!isMeterModeLocked ? (
            <FormField label="计费模式" id="meter-mode">
              {(c) => (
                <SelectInput
                  {...c}
                  value={mode}
                  onValueChange={(v) => setMode(v as PricingMeterMode)}
                  options={visibleModeOptions}
                />
              )}
            </FormField>
          ) : !isLockedModel ? (
            <div className="flex flex-col justify-center gap-1">
              <Text size="label" tone="muted">
                计费模式
              </Text>
              <div>
                <Tag tone="gray">{currentModeLabel}</Tag>
              </div>
            </div>
          ) : null}

          <FormField label="对外扣分策略" id="meter-strategy">
            {(c) => (
              <SelectInput
                {...c}
                value={strategy}
                onValueChange={(v) => setStrategy(v as ChargingStrategy)}
                options={STRATEGY_OPTIONS}
              />
            )}
          </FormField>

          {mode === 'LLM_TOKEN' ? (
            <>
              <FormField label={supportsPromptCache ? '百万未缓存输入成本（元）' : '百万输入成本（元）'} id="meter-in-cost">
                {(c) => (
                  <TextInput
                    {...c}
                    name="inputUncachedYuan"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="如 0.50…"
                    value={inputUncachedYuan}
                    onChange={(e) => setInputUncachedYuan(e.target.value)}
                  />
                )}
              </FormField>
              {hasOutputTokens ? (
                <FormField label="百万输出成本（元）" id="meter-out-cost">
                  {(c) => (
                    <TextInput
                      {...c}
                      name="outputYuan"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="如 8.00…"
                      value={outputYuan}
                      onChange={(e) => setOutputYuan(e.target.value)}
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
                      value={unitName}
                      onChange={(e) => setUnitName(e.target.value)}
                    />
                  )}
                </FormField>
              </div>
              <FormField
                label="采购总价（元）"
                id="meter-unit-cost"
                description={unitBasisPreview ?? undefined}
              >
                {(c) => (
                  <TextInput
                    {...c}
                    name="unitCostYuan"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="如 0.05 或 10.00…"
                    value={unitCostYuan}
                    onChange={(e) => setUnitCostYuan(e.target.value)}
                  />
                )}
              </FormField>
              <FormField
                label={`采购数量（${unitName.trim() || '次'}）`}
                id="meter-price-basis"
                description={`例如 100 ${unitName.trim() || '次'}共 10 元，总价填 10，数量填 100。`}
              >
                {(c) => (
                  <TextInput
                    {...c}
                    name="priceBasisUnits"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="默认 1（如 150000）…"
                    value={priceBasisText}
                    onChange={(e) => setPriceBasisText(e.target.value)}
                  />
                )}
              </FormField>
            </>
          )}
        </div>

        {isPlatformAbsorbed ? (
          <InlineCallout tone="info">
            商家调用不扣能量点，系统仍按真实租户记录采购成本，用于毛利核算与异常用量监控。
          </InlineCallout>
        ) : strategy === 'COST_MARKUP' ? (
          <div className="space-y-2">
            <FormField
              label="对外加价倍率（倍）"
              id="meter-multiplier"
              description={
                grossMargin !== null
                  ? `按当前倍率测算，平台毛利率约 ${grossMargin}%`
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
                      value={multiplierText}
                      onChange={(e) => setMultiplierText(e.target.value)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    {MULTIPLIER_PRESETS.map((preset) => (
                      <Button
                        key={preset}
                        type="button"
                        size="sm"
                        variant={multiplierText.trim() === preset ? 'primary' : 'secondary'}
                        onClick={() => setMultiplierText(preset)}
                      >
                        {preset}×
                      </Button>
                    ))}
                  </div>
                </div>
              )}
            </FormField>
          </div>
        ) : (
          <FormField
            label={mode === 'LLM_TOKEN' ? '百万输入固定扣分（点）' : `每${unitName.trim() || '次'}固定扣分（点）`}
            id="meter-fixed-pts"
          >
            {(c) => (
              <TextInput
                {...c}
                name="pointsPerUnit"
                inputMode="numeric"
                autoComplete="off"
                type="number"
                value={pointsPerUnit}
                onChange={(e) => setPointsPerUnit(e.target.value)}
              />
            )}
          </FormField>
        )}

        {!isPlatformAbsorbed ? (
          <div className="flex items-center justify-between">
            <Text size="label" weight="medium">
              任务失败免扣能量点
            </Text>
            <Switch checked={freeOnFailure} onCheckedChange={setFreeOnFailure} aria-label="任务失败免扣能量点" />
          </div>
        ) : null}

        <Accordion
          showActionLabel
          type="single"
          collapsible
          items={[
            {
              value: 'advanced',
              title: '高级计价设置与毛利试算',
              meta: hasCustomAdvanced ? <Tag tone="wathet">已自定义</Tag> : '可选',
              content: (
                <div className="space-y-4 pt-2">
                  {mode === 'LLM_TOKEN' && supportsPromptCache ? (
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
                            value={inputCachedYuan}
                            onChange={(e) => setInputCachedYuan(e.target.value)}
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
                            value={cacheWriteYuan}
                            onChange={(e) => setCacheWriteYuan(e.target.value)}
                          />
                        )}
                      </FormField>
                    </div>
                  ) : null}

                  {strategy === 'COST_MARKUP' && supportsPromptCache ? (
                    <FormField
                      label="低谷/缓存红利归属"
                      id="meter-benefit"
                      tooltip="厂商缓存命中或低谷降价省下的成本归属：让利商家或归平台毛利。"
                    >
                      {(c) => (
                        <SelectInput
                          {...c}
                          value={offPeakBenefitMode}
                          onValueChange={(v) => setOffPeakBenefitMode(v as BenefitAllocationMode)}
                          options={BENEFIT_OPTIONS}
                        />
                      )}
                    </FormField>
                  ) : null}

                  {mode === 'LLM_TOKEN' && supportsPromptCache ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <Text size="label" weight="medium">
                            峰谷时段计价
                          </Text>
                          <Text size="label" tone="muted">
                            高峰时段按原价，其余时段按谷时段折扣计价
                          </Text>
                        </div>
                        <Switch
                          checked={offPeakEnabled}
                          onCheckedChange={setOffPeakEnabled}
                          aria-label="启用峰谷时段计价"
                        />
                      </div>
                      {offPeakEnabled ? (
                        <div className="space-y-3">
                          {peakWindows.map((w, idx) => (
                            <Surface key={idx} tone="subtle" border="hairline" radius="md" padding="sm">
                              <div className="space-y-2.5">
                                <div className="flex items-center justify-between">
                                  <Text size="label" weight="medium">
                                    高峰时段 {idx + 1}
                                  </Text>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      setPeakWindows((prev) => prev.filter((_, i) => i !== idx))
                                    }
                                  >
                                    删除
                                  </Button>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {WEEKDAY_VALUES.map((d, di) => (
                                    <Button
                                      key={d}
                                      type="button"
                                      size="sm"
                                      variant={w.weekdays.includes(d) ? 'primary' : 'secondary'}
                                      aria-pressed={w.weekdays.includes(d)}
                                      onClick={() =>
                                        setPeakWindows((prev) =>
                                          prev.map((pw, i) =>
                                            i !== idx
                                              ? pw
                                              : {
                                                  ...pw,
                                                  weekdays: pw.weekdays.includes(d)
                                                    ? pw.weekdays.filter((x) => x !== d)
                                                    : [...pw.weekdays, d],
                                                },
                                          ),
                                        )
                                      }
                                    >
                                      周{WEEKDAY_LABELS[di]}
                                    </Button>
                                  ))}
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                  <FormField label="开始时间" id={`peak-start-${idx}`}>
                                    {(c) => (
                                      <TextInput
                                        {...c}
                                        inputMode="text"
                                        autoComplete="off"
                                        placeholder="如 09:00…"
                                        value={w.startTime}
                                        onChange={(e) =>
                                          setPeakWindows((prev) =>
                                            prev.map((pw, i) =>
                                              i === idx ? { ...pw, startTime: e.target.value } : pw,
                                            ),
                                          )
                                        }
                                      />
                                    )}
                                  </FormField>
                                  <FormField label="结束时间" id={`peak-end-${idx}`}>
                                    {(c) => (
                                      <TextInput
                                        {...c}
                                        inputMode="text"
                                        autoComplete="off"
                                        placeholder="如 18:00…"
                                        value={w.endTime}
                                        onChange={(e) =>
                                          setPeakWindows((prev) =>
                                            prev.map((pw, i) =>
                                              i === idx ? { ...pw, endTime: e.target.value } : pw,
                                            ),
                                          )
                                        }
                                      />
                                    )}
                                  </FormField>
                                </div>
                              </div>
                            </Surface>
                          ))}
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              setPeakWindows((prev) => [
                                ...prev,
                                { weekdays: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' },
                              ])
                            }
                          >
                            + 添加高峰时段
                          </Button>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <FormField
                              label="谷时段折扣（折）"
                              id="meter-offpeak-discount"
                              description="如 8.5 表示谷时段按原价 8.5 折计价"
                            >
                              {(c) => (
                                <TextInput
                                  {...c}
                                  name="offPeakDiscount"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  placeholder="如 8.5…"
                                  value={offPeakDiscountText}
                                  onChange={(e) => setOffPeakDiscountText(e.target.value)}
                                />
                              )}
                            </FormField>
                            <FormField
                              label="节假日（可选）"
                              id="meter-holiday-dates"
                              description="逗号分隔，格式 YYYY-MM-DD"
                            >
                              {(c) => (
                                <TextInput
                                  {...c}
                                  name="holidayDates"
                                  autoComplete="off"
                                  placeholder="如 2026-01-01, 2026-02-11…"
                                  value={holidayDatesText}
                                  onChange={(e) => setHolidayDatesText(e.target.value)}
                                />
                              )}
                            </FormField>
                          </div>
                        </div>
                      ) : null}
                    </div>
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
                              value={planDiscountTexts[code]}
                              onChange={(e) =>
                                setPlanDiscountTexts((prev) => ({ ...prev, [code]: e.target.value }))
                              }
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
                        value={changeNote}
                        onChange={(e) => setChangeNote(e.target.value)}
                        placeholder="记录本次成本或扣分调整说明…"
                      />
                    )}
                  </FormField>

                  <AdminMarginSimulatorPanel
                    meterKey={meterKey}
                    mode={mode}
                    hasOutputTokens={hasOutputTokens}
                    freeOnFailure={freeOnFailure}
                    planDiscountBps={buildPlanDiscountBpsForPreview()}
                    buildConfigs={buildConfigs}
                    onError={setError}
                  />
                </div>
              ),
            },
          ]}
        />
      </div>
    </Modal>
  );
}
