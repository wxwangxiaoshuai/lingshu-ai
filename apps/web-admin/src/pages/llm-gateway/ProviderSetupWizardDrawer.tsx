import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getProtocolsByServiceType,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_MANIFEST,
  type ModelConfigJson,
  type ModelTarget,
  type ModelType,
  type ProviderServiceType,
} from '@lingshu/shared/model-runtime';
import { yuanStringToMicros } from '@lingshu/shared/money';
import { Button, Drawer, StepRail, toast, type StepRailItem } from '@lingshu/ui';
import { adminBillingApi } from '../../api/billing-api';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminModelProviderDto,
  type AdminProviderPresetDto,
  type DiscoveredModelItemDto,
} from '../../api/model-gateway-api';
import { resolveRecommendedPricingPreset } from '../../components/pricing/PricingMeterFormDrawer';
import { parseMultiplierToMarkupBps, parsePriceBasisUnits } from '../../components/pricing/pricing-units';
import { deriveUniqueProviderCode } from './wizard/provider-code-helper';
import { WizardStepConnect, type WizardConnectState } from './wizard/WizardStepConnect';
import { WizardStepModels, type ManualModelDraft } from './wizard/WizardStepModels';
import { WizardStepPricing, type WizardPricingRowDraft } from './wizard/WizardStepPricing';
import { WizardStepVerify } from './wizard/WizardStepVerify';

export interface ProviderSetupWizardDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly existingProviders: readonly AdminModelProviderDto[];
  readonly canManagePricing: boolean;
  readonly onGatewayMutated: () => void;
  readonly onOpenPlayground: (
    target: ModelTarget,
    label: string,
    modelType?: ModelType,
    configJson?: ModelConfigJson,
  ) => void;
  readonly onGoToProfiles: () => void;
}

type WizardStepIndex = 0 | 1 | 2 | 3;

function buildFallbackCustomPreset(serviceType: ProviderServiceType): AdminProviderPresetDto {
  const defaultProtocol = getProtocolsByServiceType(serviceType)[0] ?? 'openai_chat';
  return {
    id: `${serviceType}:custom`,
    serviceType,
    preset: 'custom',
    displayName: '自定义接入',
    defaultProtocol,
    defaultBaseUrl: '',
    defaultProviderCode: '',
  };
}

/** 4 步渐进式「接入新渠道」向导抽屉（FR-02 / FR-03 / BR-02 / BR-03） */
export function ProviderSetupWizardDrawer({
  open,
  onOpenChange,
  existingProviders,
  canManagePricing,
  onGatewayMutated,
  onOpenPlayground,
  onGoToProfiles,
}: ProviderSetupWizardDrawerProps) {
  const [step, setStep] = useState<WizardStepIndex>(0);
  const [presets, setPresets] = useState<readonly AdminProviderPresetDto[]>([]);
  const presetsLoadedRef = useRef(false);

  const existingCodes = useMemo(
    () => new Set(existingProviders.map((p) => p.providerCode.toLowerCase())),
    [existingProviders],
  );

  // Step 1 状态
  const [connectState, setConnectState] = useState<WizardConnectState>({
    serviceType: 'llm',
    presetId: 'llm:deepseek',
    preset: 'deepseek',
    protocol: 'openai_chat',
    providerCode: '',
    displayName: '',
    baseUrl: '',
    reuseCredential: false,
    reuseSourceProviderId: '',
    apiKey: '',
    accessKeyId: '',
    accessKeySecret: '',
    headerRows: [],
  });
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [connectAction, setConnectAction] = useState<'probe' | 'skip' | null>(null);

  // Step 2 状态
  const [createdProvider, setCreatedProvider] = useState<AdminModelProviderDto | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<readonly DiscoveredModelItemDto[]>([]);
  const [discoveryUnsupportedMsg, setDiscoveryUnsupportedMsg] = useState<string | null>(null);
  const [searchKeyword, setSearchKeyword] = useState('');
  const [selectedVendorIds, setSelectedVendorIds] = useState<string[]>([]);
  const [manualMode, setManualMode] = useState(false);
  const [manualDraft, setManualDraft] = useState<ManualModelDraft>({ providerModelId: '', displayName: '' });
  const [step2Error, setStep2Error] = useState<string | null>(null);
  const [importingModels, setImportingModels] = useState(false);

  // Step 3 & 4 状态
  const [mountedModels, setMountedModels] = useState<readonly AdminModelAssetDto[]>([]);
  const [pricingRows, setPricingRows] = useState<WizardPricingRowDraft[]>([]);
  const [savingPricing, setSavingPricing] = useState(false);

  function applyPreset(spec: AdminProviderPresetDto, codes: ReadonlySet<string>) {
    const derivedCode = spec.defaultProviderCode
      ? deriveUniqueProviderCode(spec.defaultProviderCode, spec.serviceType, codes)
      : '';
    const targetCredMode = MODEL_PROTOCOL_MANIFEST[spec.defaultProtocol].credentialMode ?? 'api_key';
    const matchingSource =
      spec.preset === 'custom'
        ? undefined
        : existingProviders.find(
            (p) =>
              p.status === 'ACTIVE' &&
              p.preset === spec.preset &&
              (MODEL_PROTOCOL_MANIFEST[p.protocol].credentialMode ?? 'api_key') === targetCredMode,
          );

    setConnectState((prev) => ({
      ...prev,
      serviceType: spec.serviceType,
      presetId: spec.id,
      preset: spec.preset,
      protocol: spec.defaultProtocol,
      providerCode: derivedCode,
      displayName: spec.preset === 'custom' && !spec.defaultBaseUrl ? '' : spec.displayName,
      baseUrl: spec.defaultBaseUrl,
      reuseCredential: Boolean(matchingSource),
      reuseSourceProviderId: matchingSource?.id ?? '',
      apiKey: '',
      accessKeyId: '',
      accessKeySecret: '',
    }));
    setAdvancedOpen(spec.preset === 'custom');
    setStep1Error(null);
  }

  useEffect(() => {
    if (!open) return;
    setStep(0);
    setStep1Error(null);
    setStep2Error(null);
    setCreatedProvider(null);
    setDiscovered([]);
    setSelectedVendorIds([]);
    setSearchKeyword('');
    setManualDraft({ providerModelId: '', displayName: '' });
    setMountedModels([]);
    setPricingRows([]);

    const initWithPresets = (list: readonly AdminProviderPresetDto[]) => {
      const firstLlm = list.find((p) => p.serviceType === 'llm') ?? buildFallbackCustomPreset('llm');
      applyPreset(firstLlm, existingCodes);
    };

    if (presetsLoadedRef.current && presets.length > 0) {
      initWithPresets(presets);
      return;
    }
    void adminModelGatewayApi
      .listPresets()
      .then((list) => {
        presetsLoadedRef.current = true;
        setPresets(list);
        initWithPresets(list);
      })
      .catch(() => {
        initWithPresets([]);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function handleSelectServiceType(serviceType: ProviderServiceType) {
    const list = presets.filter((p) => p.serviceType === serviceType);
    const first = list[0] ?? buildFallbackCustomPreset(serviceType);
    applyPreset(first, existingCodes);
  }

  function buildCredentialPayload(): { apiKey?: string; reuseCredentialFromProviderId?: string } {
    if (connectState.reuseCredential && connectState.reuseSourceProviderId) {
      return { reuseCredentialFromProviderId: connectState.reuseSourceProviderId };
    }
    const spec = MODEL_PROTOCOL_MANIFEST[connectState.protocol];
    if (spec.credentialMode === 'aliyun_ak_sk') {
      return {
        apiKey: JSON.stringify({
          accessKeyId: connectState.accessKeyId.trim(),
          accessKeySecret: connectState.accessKeySecret.trim(),
        }),
      };
    }
    return { apiKey: connectState.apiKey.trim() };
  }

  function buildHeadersMap(): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const row of connectState.headerRows) {
      const k = row.key.trim();
      const v = row.value.trim();
      if (k && v) headers[k] = v;
    }
    return headers;
  }

  async function triggerDiscover(provider: AdminModelProviderDto) {
    const spec = MODEL_PROTOCOL_MANIFEST[provider.protocol];
    if (!spec.supportsDiscovery) {
      setManualMode(true);
      setDiscovered([]);
      setDiscoveryUnsupportedMsg(null);
      return;
    }
    setManualMode(false);
    setDiscovering(true);
    setDiscoveryUnsupportedMsg(null);
    try {
      const res = await adminModelGatewayApi.discoverVendorModels(provider.id);
      if (!res.supported) {
        setDiscoveryUnsupportedMsg(res.message ?? '该渠道暂不支持自动发现模型');
        setManualMode(true);
        setDiscovered([]);
      } else {
        setDiscovered(res.models);
        setSelectedVendorIds([]);
      }
    } catch (err) {
      setDiscoveryUnsupportedMsg(err instanceof Error ? err.message : '自动拉取模型列表失败');
      setManualMode(true);
    } finally {
      setDiscovering(false);
    }
  }

  async function handleStep1Submit(skipProbe: boolean) {
    if (connectAction !== null) return;
    setStep1Error(null);
    const code = connectState.providerCode.trim();
    const name = connectState.displayName.trim();
    const url = connectState.baseUrl.trim();
    if (!name) {
      setStep1Error('请填写渠道展示名称');
      return;
    }
    if (!code || !url) {
      setAdvancedOpen(true);
      setStep1Error('请在高级连接设置中补全渠道短编码与接口地址');
      return;
    }
    const cred = buildCredentialPayload();
    const customHeaders = buildHeadersMap();

    setConnectAction(skipProbe ? 'skip' : 'probe');
    try {
      let verifiedProbeLatencyMs: number | undefined;
      if (!skipProbe) {
        const probeRes = await adminModelGatewayApi.probeProviderDraft({
          preset: connectState.preset,
          protocol: connectState.protocol,
          baseUrl: url,
          ...cred,
          customHeaders,
        });
        if (!probeRes.ok) {
          setStep1Error(probeRes.errorReason ?? '渠道连接探活失败，请检查地址与密钥后重试');
          return;
        }
        verifiedProbeLatencyMs = probeRes.latencyMs;
        toast.success(`探活连通成功（${probeRes.latencyMs} ms）`);
      }

      const created = await adminModelGatewayApi.createProvider({
        providerCode: code,
        displayName: name,
        preset: connectState.preset,
        protocol: connectState.protocol,
        baseUrl: url,
        ...cred,
        ...(verifiedProbeLatencyMs !== undefined ? { verifiedProbeLatencyMs } : {}),
        customHeaders,
      });
      setCreatedProvider(created);
      onGatewayMutated();
      setStep(1);
      void triggerDiscover(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '创建渠道失败';
      if (msg.includes('已存在') || msg.includes('编码')) {
        setAdvancedOpen(true);
      }
      setStep1Error(msg);
    } finally {
      setConnectAction(null);
    }
  }

  async function loadProviderModelsAndGoStep3(provider: AdminModelProviderDto) {
    const assets = await adminModelGatewayApi.listModels({ providerId: provider.id });
    setMountedModels(assets);
    const unpriced = assets.filter((a) => a.meterStatus !== 'ACTIVE' && a.modelType !== 'realtime_voice');
    setPricingRows(
      unpriced.map((model) => {
        const preset = resolveRecommendedPricingPreset(model.modelType, model.protocol);
        return {
          model,
          mode: preset.mode,
          unitName: preset.unitName,
          inputUncachedYuan: '',
          outputYuan: '',
          unitCostYuan: '',
          priceBasisText: '1',
          flatChargeMode: 'FIXED_POINTS',
          multiplierText: '2.5',
          pointsPerUnit: '10',
          status: 'idle',
        };
      }),
    );
    setStep(2);
  }

  async function handleStep2Import() {
    if (!createdProvider || importingModels) return;
    setStep2Error(null);
    setImportingModels(true);
    try {
      const spec = MODEL_PROTOCOL_MANIFEST[createdProvider.protocol];
      const allowedType = spec.allowedModelTypes[0] ?? 'llm';
      if (manualMode) {
        const vid = manualDraft.providerModelId.trim();
        const dname = manualDraft.displayName.trim();
        if (!vid || !dname) {
          setStep2Error('请填写厂商原生模型 ID 与展示名称');
          return;
        }
        await adminModelGatewayApi.createModel({
          providerId: createdProvider.id,
          providerModelId: vid,
          displayName: dname,
          modelType: allowedType,
          capabilities: [...MODEL_TYPE_MANIFEST[allowedType].defaultCapabilities],
        });
        toast.success(`已登记模型「${dname}」`);
      } else {
        if (selectedVendorIds.length === 0) {
          setStep2Error('请至少勾选 1 个模型，或点击「暂跳过」');
          return;
        }
        const toImport = discovered
          .filter((d) => selectedVendorIds.includes(d.providerModelId) && !d.alreadyImported)
          .map((d) => ({
            providerModelId: d.providerModelId,
            modelSlug: d.suggestedSlug,
            displayName: d.suggestedDisplayName,
            modelType: allowedType,
            capabilities:
              allowedType === 'llm'
                ? d.inferredCapabilities.filter((c) => MODEL_TYPE_MANIFEST.llm.allowedCapabilities.includes(c))
                : [...MODEL_TYPE_MANIFEST[allowedType].defaultCapabilities],
          }));
        if (toImport.length > 0) {
          const res = await adminModelGatewayApi.importVendorModels(createdProvider.id, toImport);
          toast.success(`已成功导入 ${res.importedCount} 个模型`);
        }
      }
      onGatewayMutated();
      await loadProviderModelsAndGoStep3(createdProvider);
    } catch (err) {
      setStep2Error(err instanceof Error ? err.message : '挂载模型失败');
    } finally {
      setImportingModels(false);
    }
  }

  async function handleStep3SavePricing() {
    if (savingPricing) return;
    if (!canManagePricing || pricingRows.length === 0) {
      setStep(3);
      return;
    }
    setSavingPricing(true);
    let hasError = false;
    const nextRows = [...pricingRows];

    for (let i = 0; i < nextRows.length; i += 1) {
      const row = nextRows[i]!;
      if (row.status === 'saved') continue;
      nextRows[i] = { ...row, status: 'saving', errorMsg: undefined };
      setPricingRows([...nextRows]);

      try {
        const manifest = MODEL_TYPE_MANIFEST[row.model.modelType];
        if (row.mode === 'LLM_TOKEN') {
          const inMicros = yuanStringToMicros(row.inputUncachedYuan.trim());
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
              inputCachedPricePerMillionMicros: 0,
              cacheWritePricePerMillionMicros: 0,
              outputPricePerMillionMicros: outMicros,
            },
            chargeConfig: {
              strategy: 'COST_MARKUP',
              markupBps: parsedMul.bps,
              pointFaceValueMicros: 10_000,
              offPeakBenefitMode: 'PLATFORM_ARBITRAGE',
              cacheBenefitMode: 'PLATFORM_ARBITRAGE',
            },
            freeOnFailure: true,
            planDiscountBps: {},
            changeNote: '接入向导快捷配价',
          });
        } else {
          const unitCostMicros = yuanStringToMicros(row.unitCostYuan.trim());
          const parsedBasis = parsePriceBasisUnits(row.priceBasisText ?? '1');
          if (!parsedBasis.ok) throw new Error(parsedBasis.error);
          const isAbsorbed = row.flatChargeMode === 'PLATFORM_ABSORBED';
          const pts = isAbsorbed ? 0 : Number.parseInt(row.pointsPerUnit.trim(), 10);
          if (!isAbsorbed && (Number.isNaN(pts) || pts < 0)) throw new Error('固定扣分须为非负整数');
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
              ...(parsedBasis.basis > 1 ? { priceBasisUnits: parsedBasis.basis } : {}),
              unitCostMicros,
            },
            chargeConfig: isAbsorbed
              ? { strategy: 'PLATFORM_ABSORBED' }
              : {
                  strategy: 'FIXED_POINTS',
                  pointsPerUnit: pts,
                },
            freeOnFailure: true,
            planDiscountBps: {},
            changeNote: '接入向导快捷配价',
          });
        }
        nextRows[i] = { ...row, status: 'saved', errorMsg: undefined };
      } catch (err) {
        hasError = true;
        nextRows[i] = {
          ...row,
          status: 'error',
          errorMsg: err instanceof Error ? err.message : '保存单价失败',
        };
      }
      setPricingRows([...nextRows]);
    }

    setSavingPricing(false);
    onGatewayMutated();
    if (!hasError) {
      toast.success('快捷配价已全部生效');
      setStep(3);
    }
  }

  const railSteps: StepRailItem[] = [
    { id: 'connect', label: '连接渠道', status: step > 0 ? 'complete' : 'current' },
    { id: 'models', label: '挂载模型', status: step > 1 ? 'complete' : step === 1 ? 'current' : 'pending' },
    { id: 'pricing', label: '快捷配价', status: step > 2 ? 'complete' : step === 2 ? 'current' : 'pending' },
    { id: 'verify', label: '验证启用', status: step === 3 ? 'current' : 'pending' },
  ];

  const pricedKeySet = useMemo(
    () => new Set(pricingRows.filter((r) => r.status === 'saved').map((r) => r.model.modelKey)),
    [pricingRows],
  );

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="接入新渠道"
      description="按步骤完成渠道探活、模型挂载、快捷配价与原位试跑"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <div>
            {step === 0 ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                loading={connectAction === 'skip'}
                disabled={connectAction === 'probe'}
                onClick={() => void handleStep1Submit(true)}
              >
                {connectAction === 'skip' ? '正在保存…' : '跳过探活直接保存'}
              </Button>
            ) : step === 1 && createdProvider ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => void loadProviderModelsAndGoStep3(createdProvider)}
              >
                暂跳过挂载
              </Button>
            ) : step === 2 ? (
              <Button type="button" variant="text" size="sm" onClick={() => setStep(3)}>
                暂跳过，稍后配价
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            {step === 0 ? (
              <>
                <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  loading={connectAction === 'probe'}
                  disabled={connectAction === 'skip'}
                  onClick={() => void handleStep1Submit(false)}
                >
                  {connectAction === 'probe' ? '正在测试连通…' : '测试连通并下一步'}
                </Button>
              </>
            ) : step === 1 ? (
              <Button
                type="button"
                variant="primary"
                loading={importingModels}
                onClick={() => void handleStep2Import()}
              >
                {manualMode ? '登记模型并下一步' : `导入所选模型 (${selectedVendorIds.length}) 并下一步`}
              </Button>
            ) : step === 2 ? (
              <Button
                type="button"
                variant="primary"
                loading={savingPricing}
                onClick={() => void handleStep3SavePricing()}
              >
                {canManagePricing && pricingRows.length > 0 ? '保存单价并下一步' : '下一步'}
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    onOpenChange(false);
                    onGoToProfiles();
                  }}
                >
                  前往绑定路由策略
                </Button>
                <Button type="button" variant="primary" onClick={() => onOpenChange(false)}>
                  完成
                </Button>
              </>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <StepRail orientation="horizontal" steps={railSteps} label="渠道接入步骤" />

        {step === 0 ? (
          <WizardStepConnect
            state={connectState}
            presets={presets}
            existingProviders={existingProviders}
            advancedOpen={advancedOpen}
            onAdvancedOpenChange={setAdvancedOpen}
            error={step1Error}
            onSelectServiceType={handleSelectServiceType}
            onSelectPreset={(spec) => applyPreset(spec, existingCodes)}
            onPatchState={(patch) => setConnectState((prev) => ({ ...prev, ...patch }))}
          />
        ) : step === 1 && createdProvider ? (
          <WizardStepModels
            provider={createdProvider}
            discovering={discovering}
            discoveryUnsupportedMsg={discoveryUnsupportedMsg}
            discovered={discovered}
            searchKeyword={searchKeyword}
            onSearchKeywordChange={setSearchKeyword}
            selectedVendorIds={selectedVendorIds}
            onToggleVendorId={(id, checked) =>
              setSelectedVendorIds((prev) =>
                checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id),
              )
            }
            manualMode={manualMode}
            onToggleManualMode={setManualMode}
            manualDraft={manualDraft}
            onPatchManualDraft={(patch) => setManualDraft((prev) => ({ ...prev, ...patch }))}
            onRetryDiscover={() => void triggerDiscover(createdProvider)}
            error={step2Error}
          />
        ) : step === 2 ? (
          <WizardStepPricing
            canManagePricing={canManagePricing}
            rows={pricingRows}
            onPatchRow={(modelKey, patch) =>
              setPricingRows((prev) =>
                prev.map((r) => (r.model.modelKey === modelKey ? { ...r, ...patch } : r)),
              )
            }
          />
        ) : createdProvider ? (
          <WizardStepVerify
            provider={createdProvider}
            mountedModels={mountedModels}
            pricedKeys={pricedKeySet}
            onOpenPlayground={onOpenPlayground}
          />
        ) : null}
      </div>
    </Drawer>
  );
}
