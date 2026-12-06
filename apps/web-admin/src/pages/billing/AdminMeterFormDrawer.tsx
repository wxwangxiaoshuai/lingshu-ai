import { useEffect, useState } from 'react';
import type {
  BenefitAllocationMode,
  ChargingStrategy,
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
  PricingMeterEntity,
  PricingMeterMode,
} from '@lingshu/shared';
import { microsToYuanString, yuanStringToMicros } from '@lingshu/shared/money';
import {
  Button,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
  Switch,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { AdminMarginSimulatorPanel } from './AdminMarginSimulatorPanel';
import { BENEFIT_ALLOCATION_LABELS, CHARGING_STRATEGY_LABELS } from './billing-labels';

export interface AdminMeterFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingMeter: PricingMeterEntity | null;
  readonly onSaved: () => void;
}

const MODE_OPTIONS = [
  { value: 'LLM_TOKEN', label: '大模型 Token' },
  { value: 'FLAT_UNIT', label: '通用按量工具' },
];

const STRATEGY_OPTIONS = [
  { value: 'COST_MARKUP', label: CHARGING_STRATEGY_LABELS.COST_MARKUP },
  { value: 'FIXED_POINTS', label: CHARGING_STRATEGY_LABELS.FIXED_POINTS },
];

const BENEFIT_OPTIONS = [
  { value: 'PASS_THROUGH', label: BENEFIT_ALLOCATION_LABELS.PASS_THROUGH },
  { value: 'PLATFORM_ARBITRAGE', label: BENEFIT_ALLOCATION_LABELS.PLATFORM_ARBITRAGE },
];

const PLAN_DISCOUNT_FIELDS: readonly { readonly code: PlanCode; readonly label: string }[] = [
  { code: 'TRIAL', label: '体验版折扣（bps）' },
  { code: 'LITE', label: '轻量获客组折扣（bps）' },
  { code: 'PRO', label: '全能增长小队折扣（bps）' },
  { code: 'ENTERPRISE', label: '企业定制版折扣（bps）' },
];

/** 管理端计量计价规则编辑与改价前实时毛利试算抽屉（FR-10 / FR-11） */
export function AdminMeterFormDrawer(props: AdminMeterFormDrawerProps) {
  const isEdit = Boolean(props.editingMeter);
  const [meterKey, setMeterKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [mode, setMode] = useState<PricingMeterMode>('FLAT_UNIT');
  const [strategy, setStrategy] = useState<ChargingStrategy>('FIXED_POINTS');
  const [freeOnFailure, setFreeOnFailure] = useState(true);
  const [unitName, setUnitName] = useState('次');
  const [unitCostYuan, setUnitCostYuan] = useState('0.05');
  const [inputUncachedYuan, setInputUncachedYuan] = useState('2.00');
  const [outputYuan, setOutputYuan] = useState('8.00');
  const [markupBps, setMarkupBps] = useState('30000');
  const [pointsPerUnit, setPointsPerUnit] = useState('20');
  const [offPeakBenefitMode, setOffPeakBenefitMode] = useState<BenefitAllocationMode>('PLATFORM_ARBITRAGE');
  const [planDiscountTexts, setPlanDiscountTexts] = useState<Record<PlanCode, string>>({
    TRIAL: '',
    LITE: '',
    PRO: '',
    ENTERPRISE: '',
  });
  const [changeNote, setChangeNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
      } else {
        setInputUncachedYuan(microsToYuanString(m.costConfig.inputUncachedPricePerMillionMicros));
        setOutputYuan(microsToYuanString(m.costConfig.outputPricePerMillionMicros));
      }
      if (m.chargeConfig.strategy === 'COST_MARKUP') {
        setMarkupBps(String(m.chargeConfig.markupBps));
        setOffPeakBenefitMode(m.chargeConfig.offPeakBenefitMode);
      } else {
        setPointsPerUnit(String(m.chargeConfig.pointsPerUnit ?? 20));
      }
      setPlanDiscountTexts({
        TRIAL: m.planDiscountBps.TRIAL ? String(m.planDiscountBps.TRIAL) : '',
        LITE: m.planDiscountBps.LITE ? String(m.planDiscountBps.LITE) : '',
        PRO: m.planDiscountBps.PRO ? String(m.planDiscountBps.PRO) : '',
        ENTERPRISE: m.planDiscountBps.ENTERPRISE ? String(m.planDiscountBps.ENTERPRISE) : '',
      });
      setChangeNote('');
    } else {
      setMeterKey('');
      setDisplayName('');
      setMode('FLAT_UNIT');
      setStrategy('FIXED_POINTS');
      setFreeOnFailure(true);
      setUnitName('次');
      setUnitCostYuan('0.05');
      setInputUncachedYuan('2.00');
      setOutputYuan('8.00');
      setMarkupBps('30000');
      setPointsPerUnit('20');
      setOffPeakBenefitMode('PLATFORM_ARBITRAGE');
      setPlanDiscountTexts({ TRIAL: '', LITE: '', PRO: '', ENTERPRISE: '' });
      setChangeNote('');
    }
  }, [props.open, props.editingMeter]);

  function buildPlanDiscountBps(): PlanDiscountBpsMap {
    const map: Partial<Record<PlanCode, number>> = {};
    for (const { code } of PLAN_DISCOUNT_FIELDS) {
      const n = Number.parseInt(planDiscountTexts[code].trim(), 10);
      if (!Number.isNaN(n) && n >= 1) map[code] = n;
    }
    return map;
  }

  function buildConfigs(): { costConfig: PricingCostConfig; chargeConfig: PricingChargeConfig } {
    const costConfig: PricingCostConfig =
      mode === 'LLM_TOKEN'
        ? {
            mode: 'LLM_TOKEN',
            inputUncachedPricePerMillionMicros: yuanStringToMicros(inputUncachedYuan.trim()),
            inputCachedPricePerMillionMicros:
              props.editingMeter?.costConfig.mode === 'LLM_TOKEN'
                ? props.editingMeter.costConfig.inputCachedPricePerMillionMicros
                : 0,
            cacheWritePricePerMillionMicros:
              props.editingMeter?.costConfig.mode === 'LLM_TOKEN'
                ? props.editingMeter.costConfig.cacheWritePricePerMillionMicros
                : 0,
            outputPricePerMillionMicros: yuanStringToMicros(outputYuan.trim()),
            ...(props.editingMeter?.costConfig.mode === 'LLM_TOKEN' &&
            props.editingMeter.costConfig.offPeakSchedule
              ? { offPeakSchedule: props.editingMeter.costConfig.offPeakSchedule }
              : {}),
          }
        : {
            mode: 'FLAT_UNIT',
            unitName: unitName.trim() || '次',
            unitStep:
              props.editingMeter?.costConfig.mode === 'FLAT_UNIT' ? props.editingMeter.costConfig.unitStep : 1,
            roundingMode:
              props.editingMeter?.costConfig.mode === 'FLAT_UNIT'
                ? props.editingMeter.costConfig.roundingMode
                : 'CEIL',
            unitCostMicros: yuanStringToMicros(unitCostYuan.trim()),
          };

    const chargeConfig: PricingChargeConfig =
      strategy === 'COST_MARKUP'
        ? {
            strategy: 'COST_MARKUP',
            markupBps: Math.max(10000, Number.parseInt(markupBps, 10) || 20000),
            pointFaceValueMicros: 10000,
            offPeakBenefitMode,
            cacheBenefitMode: offPeakBenefitMode,
          }
        : mode === 'LLM_TOKEN'
          ? {
              strategy: 'FIXED_POINTS',
              inputUncachedPointsPerMillion: Math.max(0, Number.parseInt(pointsPerUnit, 10) || 200),
              outputPointsPerMillion: Math.max(0, (Number.parseInt(pointsPerUnit, 10) || 200) * 4),
            }
          : {
              strategy: 'FIXED_POINTS',
              pointsPerUnit: Math.max(0, Number.parseInt(pointsPerUnit, 10) || 1),
            };

    return { costConfig, chargeConfig };
  }

  async function handleSave() {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      const { costConfig, chargeConfig } = buildConfigs();
      const planDiscountBps = buildPlanDiscountBps();
      if (isEdit && props.editingMeter) {
        await adminBillingApi.updateMeter(props.editingMeter.meterKey, {
          displayName: displayName.trim(),
          costConfig,
          chargeConfig,
          freeOnFailure,
          planDiscountBps,
          changeNote: changeNote.trim() || '更新计价规则',
        });
        toast.success(`计量规则 ${props.editingMeter.meterKey} 已保存并生成新版本`);
      } else {
        await adminBillingApi.createMeter({
          meterKey: meterKey.trim(),
          displayName: displayName.trim(),
          mode,
          status: 'DRAFT',
          costConfig,
          chargeConfig,
          freeOnFailure,
          planDiscountBps,
          changeNote: changeNote.trim() || '新建计价规则',
        });
        toast.success(`已创建计量规则 ${meterKey.trim()}`);
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存计量规则失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={isEdit ? `编辑计价规则 · ${props.editingMeter?.meterKey}` : '新建计量计价规则'}
      description="支持改价前实时毛利试算，防止低谷或高成本倒挂"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSave()}>
            保存并生效
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="规则标识（meterKey）" id="meter-key">
            {(c) => (
              <TextInput {...c} name="meterKey" autoComplete="off" spellCheck={false} disabled={isEdit} value={meterKey} onChange={(e) => setMeterKey(e.target.value)} placeholder="如 kb.ingest…" />
            )}
          </FormField>
          <FormField label="规则名称" id="meter-name">
            {(c) => <TextInput {...c} name="displayName" autoComplete="off" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />}
          </FormField>
          <FormField label="计费模式" id="meter-mode">
            {(c) => <SelectInput {...c} disabled={isEdit} value={mode} onValueChange={(v) => setMode(v as PricingMeterMode)} options={MODE_OPTIONS} />}
          </FormField>
          <FormField label="对外扣分策略" id="meter-strategy">
            {(c) => <SelectInput {...c} value={strategy} onValueChange={(v) => setStrategy(v as ChargingStrategy)} options={STRATEGY_OPTIONS} />}
          </FormField>
          {mode === 'LLM_TOKEN' ? (
            <>
              <FormField label="百万输入成本（元）" id="meter-in-cost">
                {(c) => <TextInput {...c} name="inputUncachedYuan" autoComplete="off" value={inputUncachedYuan} onChange={(e) => setInputUncachedYuan(e.target.value)} />}
              </FormField>
              <FormField label="百万输出成本（元）" id="meter-out-cost">
                {(c) => <TextInput {...c} name="outputYuan" autoComplete="off" value={outputYuan} onChange={(e) => setOutputYuan(e.target.value)} />}
              </FormField>
            </>
          ) : (
            <>
              <FormField label="计费单位名称" id="meter-unit-name">
                {(c) => <TextInput {...c} name="unitName" autoComplete="off" value={unitName} onChange={(e) => setUnitName(e.target.value)} />}
              </FormField>
              <FormField label="单次进价成本（元）" id="meter-unit-cost">
                {(c) => <TextInput {...c} name="unitCostYuan" autoComplete="off" value={unitCostYuan} onChange={(e) => setUnitCostYuan(e.target.value)} />}
              </FormField>
            </>
          )}
          {strategy === 'COST_MARKUP' ? (
            <>
              <FormField label="成本加价倍率（bps，30000=3倍）" id="meter-markup">
                {(c) => <TextInput {...c} name="markupBps" autoComplete="off" type="number" value={markupBps} onChange={(e) => setMarkupBps(e.target.value)} />}
              </FormField>
              <FormField label="低谷/缓存红利归属" id="meter-benefit">
                {(c) => <SelectInput {...c} value={offPeakBenefitMode} onValueChange={(v) => setOffPeakBenefitMode(v as BenefitAllocationMode)} options={BENEFIT_OPTIONS} />}
              </FormField>
            </>
          ) : (
            <FormField label={mode === 'LLM_TOKEN' ? '百万输入固定扣分（点）' : '单次固定扣分（点）'} id="meter-fixed-pts">
              {(c) => <TextInput {...c} name="pointsPerUnit" autoComplete="off" type="number" value={pointsPerUnit} onChange={(e) => setPointsPerUnit(e.target.value)} />}
            </FormField>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          {PLAN_DISCOUNT_FIELDS.map(({ code, label }) => (
            <FormField key={code} label={label} id={`meter-disc-${code}`}>
              {(c) => (
                <TextInput
                  {...c}
                  name={`discount_${code}`}
                  autoComplete="off"
                  type="number"
                  placeholder="留空按 10000 原价"
                  value={planDiscountTexts[code]}
                  onChange={(e) => setPlanDiscountTexts((prev) => ({ ...prev, [code]: e.target.value }))}
                />
              )}
            </FormField>
          ))}
        </div>

        <div className="flex items-center justify-between">
          <Text size="label" weight="medium">任务失败免扣能量点</Text>
          <Switch checked={freeOnFailure} onCheckedChange={setFreeOnFailure} aria-label="任务失败免扣能量点" />
        </div>

        <FormField label="变更备注" id="meter-note">
          {(c) => <TextInput {...c} name="changeNote" autoComplete="off" value={changeNote} onChange={(e) => setChangeNote(e.target.value)} placeholder="记录本次成本或扣分调整说明…" />}
        </FormField>

        <Divider />

        <AdminMarginSimulatorPanel
          meterKey={meterKey}
          mode={mode}
          freeOnFailure={freeOnFailure}
          planDiscountBps={buildPlanDiscountBps()}
          buildConfigs={buildConfigs}
          onError={setError}
        />
      </div>
    </Drawer>
  );
}
