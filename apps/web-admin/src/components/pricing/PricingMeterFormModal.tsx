import { useEffect, useState } from 'react';
import type {
  ModelType,
  ModelWireProtocol,
  PlanCode,
  PricingMeterEntity,
  PricingMeterMode,
} from '@lingshu/shared';
import {
  inferModelTypeFromMeterKey,
  MODEL_TYPE_MANIFEST,
  resolveAllowedMeterModes,
} from '@lingshu/shared/model-runtime';
import { Button, InlineCallout, Modal, toast } from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { adminModelGatewayApi, type AdminModelAssetDto } from '../../api/model-gateway-api';
import { computeGrossMarginPercent, formatUnitBasisCostPreview } from './pricing-units';
import {
  buildConnectorToolPricingOptions,
  MODE_OPTIONS,
  PLAN_DISCOUNT_FIELDS,
  createInitialPricingMeterFormState,
  resolveRecommendedPricingPreset,
  type ConnectorToolPricingOption,
  type LockedPricingConnectorTool,
  type LockedPricingModel,
  type PeakWindowDraft,
  type PricingMeterFormState,
} from './pricing-meter-form.model';
import {
  buildPlanDiscountBpsForPreview,
  buildPricingMeterConfigs,
  parsePlanDiscountBpsStrict,
} from './pricing-meter-form.builders';
import { PricingMeterIdentityFields } from './PricingMeterIdentityFields';
import { PricingMeterBasicFields } from './PricingMeterBasicFields';
import { PricingMeterAdvancedSection } from './PricingMeterAdvancedSection';

export { resolveRecommendedPricingPreset };

export interface PricingMeterFormModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingMeter: PricingMeterEntity | null;
  /** 从 /llm-gateway 原位唤起时锁定当前模型资产（1:1 modelKey === meterKey） */
  readonly lockedModel?: LockedPricingModel | null;
  /** 从 /connectors 原位唤起时锁定当前官方连接器工具（1:1 唯一 meterKey） */
  readonly lockedConnectorTool?: LockedPricingConnectorTool | null;
  /** 原位配价开启后新建直接 ACTIVE，编辑非 ACTIVE 时串行保存+启用 */
  readonly activateImmediately?: boolean;
  readonly onSaved: (savedMeterKey?: string) => void;
}

/** 跨页共享计量计价弹窗（/billing、/llm-gateway 与 /connectors 复用，倍率/折数人话化 + 高级项折叠） */
export function PricingMeterFormModal(props: PricingMeterFormModalProps) {
  const isEdit = Boolean(props.editingMeter);
  const isLockedModel = Boolean(props.lockedModel);
  const isLockedConnectorTool = Boolean(props.lockedConnectorTool);
  const isLockedResource = isLockedModel || isLockedConnectorTool;
  const [form, setForm] = useState<PricingMeterFormState>(() =>
    createInitialPricingMeterFormState(props.editingMeter, props.lockedModel, props.lockedConnectorTool),
  );
  const [modelAssets, setModelAssets] = useState<readonly AdminModelAssetDto[]>([]);
  const [connectorToolOptions, setConnectorToolOptions] = useState<readonly ConnectorToolPricingOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const originalMarkupBps =
    props.editingMeter?.chargeConfig.strategy === 'COST_MARKUP'
      ? props.editingMeter.chargeConfig.markupBps
      : undefined;

  const selectedAsset = modelAssets.find((a) => a.modelKey === form.meterKey.trim());
  const selectedConnectorTool = connectorToolOptions.find((t) => t.meterKey === form.meterKey.trim());
  const isConnectorToolBound = isLockedConnectorTool || Boolean(selectedConnectorTool);
  const isModelBound = isLockedModel || Boolean(selectedAsset);
  const resolvedModelType: ModelType =
    props.lockedModel?.modelType ?? selectedAsset?.modelType ?? inferModelTypeFromMeterKey(form.meterKey);
  const resolvedProtocol: ModelWireProtocol | undefined =
    props.lockedModel?.protocol ?? selectedAsset?.protocol;
  const typeManifest = MODEL_TYPE_MANIFEST[resolvedModelType];
  const allowedMeterModes: readonly PricingMeterMode[] = isConnectorToolBound
    ? ['FLAT_UNIT']
    : isModelBound
      ? resolveAllowedMeterModes(resolvedModelType, resolvedProtocol)
      : ['LLM_TOKEN', 'FLAT_UNIT'];
  const isMeterModeLocked = isEdit || allowedMeterModes.length === 1;
  const visibleModeOptions = MODE_OPTIONS.filter((opt) =>
    isEdit ? opt.value === form.mode : allowedMeterModes.includes(opt.value as PricingMeterMode),
  );
  const hasOutputTokens = typeManifest.hasOutputTokens;
  const supportsPromptCache = typeManifest.supportsPromptCache;
  const isPlatformAbsorbed = form.strategy === 'PLATFORM_ABSORBED';
  const grossMargin = computeGrossMarginPercent(form.multiplierText);
  const unitBasisPreview = formatUnitBasisCostPreview(form.unitCostYuan, form.priceBasisText, form.unitName);

  const hasCustomAdvanced = Boolean(
    (supportsPromptCache && Number(form.inputCachedYuan || '0') > 0) ||
      (supportsPromptCache && form.strategy === 'FIXED_POINTS' && Number(form.inputCachedPointsPerMillion || '0') > 0) ||
      (supportsPromptCache &&
        !isPlatformAbsorbed &&
        (form.offPeakBenefitMode !== 'PLATFORM_ARBITRAGE' || form.cacheBenefitMode !== 'PASS_THROUGH')) ||
      (form.mode === 'FLAT_UNIT' && (form.unitStepText.trim() !== '1' || form.roundingMode !== 'CEIL')) ||
      form.offPeakEnabled ||
      (!isPlatformAbsorbed &&
        PLAN_DISCOUNT_FIELDS.some(({ code }) => form.planDiscountTexts[code].trim().length > 0)),
  );

  useEffect(() => {
    if (!props.open || isEdit || isLockedResource) return;
    void Promise.all([
      adminModelGatewayApi.listModels().catch(() => []),
      adminCapabilityApi.listConnectors({ page: 1, pageSize: 100 }).then((r) => r.items).catch(() => []),
      adminBillingApi.listMeters({ page: 1, pageSize: 200 }).then((r) => r.items).catch(() => []),
    ]).then(([models, connectors, existingMeters]) => {
      setModelAssets(models);
      const existingKeys = new Set(existingMeters.map((m) => m.meterKey));
      setConnectorToolOptions(buildConnectorToolPricingOptions(connectors, existingKeys));
    });
  }, [props.open, isEdit, isLockedResource]);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setForm(
      createInitialPricingMeterFormState(props.editingMeter, props.lockedModel, props.lockedConnectorTool),
    );
  }, [props.open, props.editingMeter, props.lockedModel, props.lockedConnectorTool]);

  function patchForm(patch: Partial<PricingMeterFormState>) {
    setForm((prev) => ({ ...prev, ...patch }));
  }

  function updatePeakWindows(updater: (prev: readonly PeakWindowDraft[]) => readonly PeakWindowDraft[]) {
    setForm((prev) => ({ ...prev, peakWindows: updater(prev.peakWindows) }));
  }

  function updatePlanDiscount(code: PlanCode, value: string) {
    setForm((prev) => ({
      ...prev,
      planDiscountTexts: { ...prev.planDiscountTexts, [code]: value },
    }));
  }

  function buildConfigs() {
    return buildPricingMeterConfigs(form, {
      editingMeter: props.editingMeter,
      supportsPromptCache,
      hasOutputTokens,
      originalMarkupBps,
    });
  }

  async function handleSave() {
    if (submitting) return;
    setError(null);
    if (!isEdit && !allowedMeterModes.includes(form.mode)) {
      setError('所选模型不支持当前计费模式，请重新选择计费模式');
      return;
    }
    setSubmitting(true);
    try {
      const { costConfig, chargeConfig } = buildConfigs();
      const planDiscountBps = isPlatformAbsorbed
        ? {}
        : parsePlanDiscountBpsStrict(form.planDiscountTexts, props.editingMeter?.planDiscountBps);
      const effectiveFreeOnFailure = isConnectorToolBound ? true : form.freeOnFailure;
      const savedKey = isEdit && props.editingMeter ? props.editingMeter.meterKey : form.meterKey.trim();
      if (isEdit && props.editingMeter) {
        await adminBillingApi.updateMeter(props.editingMeter.meterKey, {
          displayName: form.displayName.trim() || props.editingMeter.displayName,
          costConfig,
          chargeConfig,
          freeOnFailure: effectiveFreeOnFailure,
          planDiscountBps,
          changeNote: form.changeNote.trim() || '更新计价规则',
        });
        if (props.activateImmediately && props.editingMeter.status !== 'ACTIVE') {
          await adminBillingApi.updateMeterStatus(props.editingMeter.meterKey, {
            status: 'ACTIVE',
            changeNote: form.changeNote.trim() || '原位配价立即生效',
          });
        }
        toast.success(`计量规则「${form.displayName.trim() || props.editingMeter.displayName}」已保存并生效`);
      } else {
        await adminBillingApi.createMeter({
          meterKey: savedKey,
          displayName: form.displayName.trim(),
          mode: form.mode,
          status: props.activateImmediately ? 'ACTIVE' : 'DRAFT',
          costConfig,
          chargeConfig,
          freeOnFailure: effectiveFreeOnFailure,
          planDiscountBps,
          changeNote: form.changeNote.trim() || '新建计价规则',
        });
        toast.success(
          props.activateImmediately
            ? `已为「${form.displayName.trim() || savedKey}」配置单价并立即生效`
            : `已创建计量规则「${form.displayName.trim() || savedKey}」`,
        );
      }
      props.onOpenChange(false);
      props.onSaved(savedKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存计量规则失败');
    } finally {
      setSubmitting(false);
    }
  }

  const currentModeLabel =
    form.mode === 'FLAT_UNIT'
      ? `按量计费（${form.unitName.trim() || '次'}）`
      : (MODE_OPTIONS.find((m) => m.value === form.mode)?.label ?? form.mode);

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      appearance="gateway"
      title={
        isLockedModel
          ? `配置模型单价 · ${props.lockedModel?.displayName}`
          : isLockedConnectorTool
            ? `配置工具单价 · ${props.lockedConnectorTool?.toolDisplayName}`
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

        <PricingMeterIdentityFields
          form={form}
          isEdit={isEdit}
          isLockedModel={isLockedModel}
          lockedModel={props.lockedModel}
          lockedConnectorTool={props.lockedConnectorTool}
          editingMeter={props.editingMeter}
          modelAssets={modelAssets}
          connectorToolOptions={connectorToolOptions}
          typeLabel={typeManifest.label}
          currentModeLabel={currentModeLabel}
          allowedMeterModes={allowedMeterModes}
          isMeterModeLocked={isMeterModeLocked}
          hasOutputTokens={hasOutputTokens}
          onPatch={patchForm}
        />

        <PricingMeterBasicFields
          form={form}
          isLockedModel={isLockedResource}
          lockFreeOnFailure={isConnectorToolBound}
          currentModeLabel={currentModeLabel}
          visibleModeOptions={visibleModeOptions}
          isMeterModeLocked={isMeterModeLocked}
          hasOutputTokens={hasOutputTokens}
          supportsPromptCache={supportsPromptCache}
          isPlatformAbsorbed={isPlatformAbsorbed}
          grossMargin={grossMargin}
          unitBasisPreview={unitBasisPreview}
          onPatch={patchForm}
        />

        <PricingMeterAdvancedSection
          form={form}
          supportsPromptCache={supportsPromptCache}
          hasOutputTokens={hasOutputTokens}
          isPlatformAbsorbed={isPlatformAbsorbed}
          hasCustomAdvanced={hasCustomAdvanced}
          planDiscountBpsPreview={buildPlanDiscountBpsForPreview(
            form.planDiscountTexts,
            props.editingMeter?.planDiscountBps,
          )}
          buildConfigs={buildConfigs}
          onError={setError}
          onPatch={patchForm}
          onPeakWindowsChange={updatePeakWindows}
          onPlanDiscountChange={updatePlanDiscount}
        />
      </div>
    </Modal>
  );
}
