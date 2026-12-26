import {useEffect, useMemo, useState} from 'react';
import {
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_KEYS,
  filterCandidateModelsForChain,
  type ModalityPolicyJson,
  type ModelEntityStatus,
  type PolicyContractProfileRef,
  type ThinkingPolicy,
} from '@lingshu/shared';
import {
  DEFAULT_AUTO_TIER_RULES,
  DEFAULT_KB_INGEST_PLAN_CONCURRENCY,
  MODEL_CAPABILITY_LABELS,
  MODEL_RESOURCE_POOL_LABELS,
  MODEL_TYPE_LABELS,
  SYSTEM_ROUTING_PROFILE_KEYS,
  inferModelTypeFromCapabilities,
  validateCanaryBusinessRules,
  type CanaryConfig,
  type EmbeddingModelConfig,
  type ModelCapability,
  type ModelResourcePool,
  type ModelType,
  type PlanConcurrencyMap,
  type RoutingMode,
} from '@lingshu/shared/model-runtime';
import {
  Accordion,
  Button,
  Combobox,
  Modal,
  FormField,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Surface,
  Switch,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
  type AdminTenantOptionDto,
} from '../../api/model-gateway-api';
import {msToSecondsText, parseSecondsToMs} from '../../components/pricing/pricing-units';
import {extractAssetImpactError, type AssetImpactGuardState} from './AssetImpactGuardModal';
import {RoutingChainNodeCard} from './RoutingChainNodeCard';
import {formatRoutingCapabilityPreview, RoutingProfileContractSection, } from './RoutingProfileContractSection';
import {
  buildSelectedModelContractHint,
  formatContractMismatch,
  markIneligibleChoiceLabel,
} from './routing-profile-chain-hints';

export interface RoutingProfileFormModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProfile: AdminRoutingProfileDto | null;
  /** 955 UI-01：从大盘原地打开时允许在弹窗顶部切换目标策略 */
  readonly allowProfileSwitch?: boolean;
  readonly onSwitchProfile?: (profile: AdminRoutingProfileDto) => void;
  readonly allProfiles: readonly AdminRoutingProfileDto[];
  readonly models: readonly AdminModelAssetDto[];
  readonly canManagePricing?: boolean;
  readonly onConfigurePricing?: (asset: AdminModelAssetDto) => void;
  readonly onSaved: () => void;
  readonly onSavedAndTest?: (profile: AdminRoutingProfileDto) => void;
  readonly onImpactGuard?: (guard: AssetImpactGuardState) => void;
}

/** UI-02：居中大弹窗配置内置路由策略（四态契约唯一真源 + 零重复勾选框 + 桥接未绑定引导） */
export function RoutingProfileFormModal(props: RoutingProfileFormModalProps) {
  const [profileKey, setProfileKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<ModelEntityStatus>('ACTIVE');
  const [primaryType, setPrimaryType] = useState<ModelType>('llm');
  const [routingMode, setRoutingMode] = useState<RoutingMode>('fixed');
  const [requiredCaps, setRequiredCaps] = useState<ModelCapability[]>(['chat', 'tool_use']);
  const [modalityPolicy, setModalityPolicy] = useState<ModalityPolicyJson>(DEFAULT_MODALITY_POLICY_JSON);
  const [thinkingPolicy, setThinkingPolicy] = useState<ThinkingPolicy>('off');
  const [fixedChain, setFixedChain] = useState<string[]>([]);
  const [addModelKey, setAddModelKey] = useState('');
  const [fastPrimary, setFastPrimary] = useState('');
  const [fastBackup, setFastBackup] = useState('');
  const [proPrimary, setProPrimary] = useState('');
  const [proBackup, setProBackup] = useState('');
  const [inputCharThreshold, setInputCharThreshold] = useState('1500');
  const [enableJevRouter, setEnableJevRouter] = useState(false);
  const [jevTimeoutMs, setJevTimeoutMs] = useState('800');
  const [stickyEnabled, setStickyEnabled] = useState(true);
  const [stickyMinutes, setStickyMinutes] = useState('15');
  const [canaryEnabled, setCanaryEnabled] = useState(false);
  const [canaryPercent, setCanaryPercent] = useState('10');
  const [canaryWhitelistIds, setCanaryWhitelistIds] = useState<string[]>([]);
  const [canaryFixedModelKey, setCanaryFixedModelKey] = useState('');
  const [canaryFastModelKey, setCanaryFastModelKey] = useState('');
  const [canaryProModelKey, setCanaryProModelKey] = useState('');
  const [tenantOptions, setTenantOptions] = useState<readonly AdminTenantOptionDto[]>([]);
  const [whitelistTenantNames, setWhitelistTenantNames] = useState<Record<string, string>>({});
  const [defaultMaxOut, setDefaultMaxOut] = useState('4096');
  const [attemptTimeoutSec, setAttemptTimeoutSec] = useState('45');
  const [totalTimeoutSec, setTotalTimeoutSec] = useState('90');
  const [poolOverride, setPoolOverride] = useState<'__default__' | ModelResourcePool>('__default__');
  const [embeddingDimensions, setEmbeddingDimensions] = useState('1024');
  const [allowCrossFamilyFallback, setAllowCrossFamilyFallback] = useState(false);
  const [enableOutputModeration, setEnableOutputModeration] = useState(false);
  const [allowVoiceFallback, setAllowVoiceFallback] = useState(false);
  const [planConc, setPlanConc] = useState({
    TRIAL: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.TRIAL),
    LITE: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.LITE),
    PRO: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.PRO),
    ENTERPRISE: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.ENTERPRISE),
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    const p = props.editingProfile;
    if (p) {
      const inferred = inferModelTypeFromCapabilities(p.requiredCapabilities);
      setProfileKey(p.profileKey);
      setDisplayName(p.displayName);
      setDescription(p.description);
      setStatus(p.status);
      setPrimaryType(inferred === 'realtime_voice' ? 'llm' : inferred);
      setRoutingMode(p.profileGroup === 'chat' ? p.routingMode : 'fixed');
      setRequiredCaps([...p.requiredCapabilities]);
      setModalityPolicy(p.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON);
      setThinkingPolicy(p.thinkingPolicy ?? 'off');
      setFixedChain([...p.fixedChainJson]);
      setAddModelKey('');
      setFastPrimary(p.fastChainJson[0] ?? '');
      setFastBackup(p.fastChainJson[1] ?? '');
      setProPrimary(p.proChainJson[0] ?? '');
      setProBackup(p.proChainJson[1] ?? '');
      setInputCharThreshold(String(p.autoTierRulesJson?.inputCharThreshold ?? 1500));
      setEnableJevRouter(Boolean(p.autoTierRulesJson?.enableJevRouter));
      setJevTimeoutMs(String(p.autoTierRulesJson?.jevTimeoutMs ?? 800));
      const ttlSec = p.stickyTtlSeconds ?? 900;
      setStickyEnabled(ttlSec > 0);
      setStickyMinutes(String(ttlSec > 0 ? Math.max(1, Math.round(ttlSec / 60)) : 15));
      const c = p.canaryConfigJson;
      setCanaryEnabled(Boolean(c?.enabled));
      setCanaryPercent(String(c?.percent ?? 10));
      setCanaryWhitelistIds([...(c?.whitelistTenantIds ?? [])]);
      setCanaryFixedModelKey(c?.fixedModelKey ?? '');
      setCanaryFastModelKey(c?.fastModelKey ?? '');
      setCanaryProModelKey(c?.proModelKey ?? '');
      setDefaultMaxOut(String(p.defaultMaxOutputTokens));
      setAttemptTimeoutSec(msToSecondsText(p.attemptTimeoutMs));
      setTotalTimeoutSec(msToSecondsText(p.totalTimeoutMs));
      setPoolOverride(p.poolOverride ?? '__default__');
      setEmbeddingDimensions(String(p.embeddingDimensions ?? 1024));
      setAllowCrossFamilyFallback(Boolean(p.allowCrossFamilyFallback));
      setEnableOutputModeration(Boolean(p.enableOutputModeration));
      setAllowVoiceFallback(Boolean(p.allowVoiceFallback));
      setPlanConc({
        TRIAL: String(p.planConcurrencyJson?.TRIAL ?? DEFAULT_KB_INGEST_PLAN_CONCURRENCY.TRIAL),
        LITE: String(p.planConcurrencyJson?.LITE ?? DEFAULT_KB_INGEST_PLAN_CONCURRENCY.LITE),
        PRO: String(p.planConcurrencyJson?.PRO ?? DEFAULT_KB_INGEST_PLAN_CONCURRENCY.PRO),
        ENTERPRISE: String(p.planConcurrencyJson?.ENTERPRISE ?? DEFAULT_KB_INGEST_PLAN_CONCURRENCY.ENTERPRISE),
      });
    }
  }, [props.open, props.editingProfile]);

  const isEmbeddingProfile = primaryType === 'embedding' || requiredCaps.includes('embedding');
  // 严格按 profileGroup === 'chat' 区分对话策略与系统专用策略（防止 compliance.rewrite / agent.utility 被误判）
  const isChatProfile = props.editingProfile?.profileGroup === 'chat';
  const isJevDefaultBound = useMemo(() => {
    const jevProfile = props.allProfiles.find((p) => p.profileKey === SYSTEM_ROUTING_PROFILE_KEYS.JEV_DEFAULT);
    return Boolean(
      jevProfile &&
        jevProfile.status === 'ACTIVE' &&
        (jevProfile.fixedChainJson.length > 0 || jevProfile.fastChainJson.length > 0),
    );
  }, [props.allProfiles]);

  // 955 UI-02：白名单租户初始候选加载与已选租户名称回显
  useEffect(() => {
    if (!props.open) return;
    void adminModelGatewayApi
      .searchTenantOptions({})
      .then((list) => setTenantOptions(list))
      .catch(() => setTenantOptions([]));
  }, [props.open]);

  useEffect(() => {
    if (!props.open || canaryWhitelistIds.length === 0) return;
    const missing = canaryWhitelistIds.filter((id) => !whitelistTenantNames[id]);
    if (missing.length === 0) return;
    void adminModelGatewayApi
      .searchTenantOptions({ ids: missing })
      .then((list) => {
        setWhitelistTenantNames((prev) => {
          const next = { ...prev };
          for (const t of list) next[t.tenantId] = t.tenantName;
          return next;
        });
      })
      .catch(() => undefined);
  }, [props.open, canaryWhitelistIds, whitelistTenantNames]);

  function handleSearchTenants(query: string) {
    void adminModelGatewayApi
      .searchTenantOptions({ q: query })
      .then((list) => setTenantOptions(list))
      .catch(() => undefined);
  }
  const modelMap = useMemo(() => new Map(props.models.map((m) => [m.modelKey, m])), [props.models]);

  const draftProfileRef: PolicyContractProfileRef = useMemo(
    () => ({
      profileKey: profileKey.trim() || '__draft__',
      displayName: displayName.trim() || '内置策略',
      requiredCapabilities: requiredCaps,
      modalityPolicyJson: isChatProfile ? modalityPolicy : null,
      thinkingPolicy: isChatProfile ? thinkingPolicy : 'off',
      routingMode: isChatProfile ? routingMode : 'fixed',
      fixedChainJson: routingMode === 'fixed' ? fixedChain : [],
      fastChainJson: routingMode === 'auto_tier' ? [fastPrimary, fastBackup].filter((v) => v && v !== '__none__') : [],
      proChainJson: routingMode === 'auto_tier' ? [proPrimary, proBackup].filter((v) => v && v !== '__none__') : [],
      status,
    }),
    [
      profileKey,
      displayName,
      requiredCaps,
      isChatProfile,
      modalityPolicy,
      thinkingPolicy,
      routingMode,
      fixedChain,
      fastPrimary,
      fastBackup,
      proPrimary,
      proBackup,
      status,
    ],
  );

  const fixedCandidates = useMemo(
    () => filterCandidateModelsForChain({ profile: draftProfileRef, chain: 'fixed', assets: props.models }),
    [draftProfileRef, props.models],
  );
  const fastCandidates = useMemo(
    () => filterCandidateModelsForChain({ profile: draftProfileRef, chain: 'fast', assets: props.models }),
    [draftProfileRef, props.models],
  );
  const proCandidates = useMemo(
    () => filterCandidateModelsForChain({ profile: draftProfileRef, chain: 'pro', assets: props.models }),
    [draftProfileRef, props.models],
  );

  const fixedIneligibleMap = useMemo(
    () => new Map(fixedCandidates.ineligible.map((x) => [x.model.modelKey, x.reasons])),
    [fixedCandidates],
  );
  const fastIneligibleMap = useMemo(
    () => new Map(fastCandidates.ineligible.map((x) => [x.model.modelKey, x.reasons])),
    [fastCandidates],
  );
  const proIneligibleMap = useMemo(
    () => new Map(proCandidates.ineligible.map((x) => [x.model.modelKey, x.reasons])),
    [proCandidates],
  );

  // 仅列出满足当前策略对应能力的活跃模型；若已选中模型因策略能力变更而不再匹配，则保留该已选中项以便原位提示
  function buildSelectableModels(
    candidates: typeof fixedCandidates,
    selectedKeys: readonly string[],
  ): AdminModelAssetDto[] {
    const seen = new Set<string>();
    const list: AdminModelAssetDto[] = [];
    for (const m of candidates.eligible) {
      seen.add(m.modelKey);
      list.push(m);
    }
    for (const { model } of candidates.ineligible) {
      if (seen.has(model.modelKey)) continue;
      if (selectedKeys.includes(model.modelKey)) {
        seen.add(model.modelKey);
        list.push(model);
      }
    }
    return list;
  }

  const fixedSelectable = useMemo(
    () => buildSelectableModels(fixedCandidates, fixedChain),
    [fixedCandidates, fixedChain],
  );
  const fastSelectable = useMemo(
    () => buildSelectableModels(fastCandidates, [fastPrimary, fastBackup].filter(Boolean)),
    [fastCandidates, fastPrimary, fastBackup],
  );
  const proSelectable = useMemo(
    () => buildSelectableModels(proCandidates, [proPrimary, proBackup].filter(Boolean)),
    [proCandidates, proPrimary, proBackup],
  );

  // 计算当前草稿（含主备链与桥接辅助策略）中的待配价模型列表（COPY-10 非阻塞预警）
  const unpricedModelsInDraft = useMemo(() => {
    const keySet = new Set<string>([
      ...draftProfileRef.fixedChainJson,
      ...draftProfileRef.fastChainJson,
      ...draftProfileRef.proChainJson,
    ]);
    if (isChatProfile) {
      for (const mod of ['image', 'audio', 'document'] as const) {
        const entry = modalityPolicy[mod];
        if (entry.mode === 'BRIDGE' && entry.bridgeProfileKey) {
          const bridge = props.allProfiles.find((p) => p.profileKey === entry.bridgeProfileKey);
          if (bridge) {
            for (const k of [...bridge.fixedChainJson, ...bridge.fastChainJson, ...bridge.proChainJson]) {
              keySet.add(k);
            }
          }
        }
      }
    }
    return [...keySet]
      .map((k) => modelMap.get(k))
      .filter((m): m is AdminModelAssetDto => Boolean(m && m.meterStatus !== 'ACTIVE' && m.modelType !== 'realtime_voice'));
  }, [draftProfileRef, isChatProfile, modalityPolicy, props.allProfiles, modelMap]);

  function modelChoiceLabel(model: AdminModelAssetDto, primaryKey?: string): string {
    if (primaryKey && model.modelKey === primaryKey) return `${model.displayName}（已选为主模型）`;
    const jevPrefix =
      primaryType === 'jev' ? (model.modelType === 'jev' ? '[专用模型] ' : '[大模型兜底] ') : '';
    return `${jevPrefix}${model.displayName}（${model.providerName} · ${model.meterStatus === 'ACTIVE' ? '已生效' : '待配价'}）`;
  }

  function modelChoiceLabelWithContract(
    model: AdminModelAssetDto,
    mismatchMap: ReadonlyMap<string, string[]>,
    primaryKey?: string,
  ): string {
    return markIneligibleChoiceLabel(
      modelChoiceLabel(model, primaryKey),
      Boolean(formatContractMismatch(mismatchMap, model.modelKey)),
    );
  }

  function handleRoutingModeChange(nextMode: RoutingMode) {
    setRoutingMode(nextMode);
    if (nextMode === 'fixed') {
      let downgraded = false;
      const nextPolicy: ModalityPolicyJson = { ...modalityPolicy };
      for (const mod of MODALITY_KEYS) {
        if (nextPolicy[mod].mode === 'PRO_NATIVE') {
          nextPolicy[mod] = { mode: 'NATIVE' };
          downgraded = true;
        }
      }
      if (downgraded) {
        setModalityPolicy(nextPolicy);
        toast.info('已将「仅强链原生」模态自动切换为「全链原生」');
      }
    }
  }

  function moveFixedItem(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= fixedChain.length) return;
    setFixedChain((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item!);
      return copy;
    });
  }

  function validateEmbeddingDraft(chain: readonly string[]): string | null {
    if (!isEmbeddingProfile || status !== 'ACTIVE') return null;
    const dim = Number.parseInt(embeddingDimensions, 10);
    if (Number.isNaN(dim) || dim < 64 || dim > 8192) {
      return '向量检索策略必须设置 64~8192 之间的固定输出维度';
    }
    let baselineFamily: string | null = null;
    for (const mk of chain) {
      const asset = modelMap.get(mk);
      if (!asset) continue;
      const cfg = asset.configJson as Partial<EmbeddingModelConfig> | undefined;
      const supported = cfg?.supportedDimensions ?? (cfg?.defaultDimensions ? [cfg.defaultDimensions] : []);
      if (supported.length > 0 && !supported.includes(dim)) {
        return `模型「${asset.displayName}」不支持 ${dim} 维输出，请更换模型或调整策略固定维度。`;
      }
      const family = (cfg?.embeddingFamily?.trim() || asset.providerModelId).toLowerCase();
      if (baselineFamily === null) baselineFamily = family;
      else if (family !== baselineFamily && !allowCrossFamilyFallback) {
        return '不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备。';
      }
    }
    return null;
  }

  async function handleSubmit(openPlaygroundAfterSave: boolean) {
    if (submitting) return;
    setError(null);

    if (routingMode === 'fixed') {
      const embErr = validateEmbeddingDraft(fixedChain);
      if (embErr) {
        setError(embErr);
        return;
      }
    } else if (
      (fastPrimary && fastBackup && fastBackup !== '__none__' && fastPrimary === fastBackup) ||
      (proPrimary && proBackup && proBackup !== '__none__' && proPrimary === proBackup)
    ) {
      setError('同一档位的主模型与备选模型不能相同。');
      return;
    }

    let attemptMs: number;
    let totalMs: number;
    try {
      attemptMs = parseSecondsToMs(attemptTimeoutSec, 3, 120, '单次调用超时');
      totalMs = parseSecondsToMs(totalTimeoutSec, 5, 3600, '总预算超时');
    } catch (err) {
      setError(err instanceof Error ? err.message : '超时参数无效');
      return;
    }

    setSubmitting(true);
    try {
      const parsedMaxOut = Number.parseInt(defaultMaxOut, 10);
      const effectiveMaxOut = isChatProfile || requiredCaps.includes('chat')
        ? Math.max(64, Number.isNaN(parsedMaxOut) ? 4096 : parsedMaxOut)
        : Math.max(0, Number.isNaN(parsedMaxOut) ? 0 : parsedMaxOut);

      const planConcurrencyJson: PlanConcurrencyMap | null =
        poolOverride === 'kb_ingest' || poolOverride === 'media_async'
          ? {
              TRIAL: Math.max(1, Number.parseInt(planConc.TRIAL, 10) || 1),
              LITE: Math.max(1, Number.parseInt(planConc.LITE, 10) || 2),
              PRO: Math.max(1, Number.parseInt(planConc.PRO, 10) || 5),
              ENTERPRISE: Math.max(1, Number.parseInt(planConc.ENTERPRISE, 10) || 10),
            }
          : null;

      const parsedStickyMins = Number.parseInt(stickyMinutes, 10);
      const stickyTtlSeconds = stickyEnabled
        ? Math.min(7200, Math.max(60, (Number.isNaN(parsedStickyMins) ? 15 : parsedStickyMins) * 60))
        : 0;

      const parsedCanaryPercent = Number.parseInt(canaryPercent, 10);
      const canaryConfigJson: CanaryConfig | null = canaryEnabled
        ? {
            enabled: true,
            percent: Number.isNaN(parsedCanaryPercent) ? 0 : Math.min(50, Math.max(0, parsedCanaryPercent)),
            whitelistTenantIds: canaryWhitelistIds,
            fixedModelKey: routingMode === 'fixed' ? canaryFixedModelKey || null : null,
            fastModelKey: routingMode === 'auto_tier' ? canaryFastModelKey || null : null,
            proModelKey: routingMode === 'auto_tier' ? canaryProModelKey || null : null,
          }
        : props.editingProfile?.canaryConfigJson
          ? { ...props.editingProfile.canaryConfigJson, enabled: false, startedAt: null }
          : null;

      if (canaryConfigJson?.enabled) {
        const pricedSet = new Set(props.models.filter((m) => m.meterStatus === 'ACTIVE').map((m) => m.modelKey));
        const canaryErr = validateCanaryBusinessRules({
          routingMode,
          fixedChain: draftProfileRef.fixedChainJson,
          fastChain: draftProfileRef.fastChainJson,
          proChain: draftProfileRef.proChainJson,
          canaryConfig: canaryConfigJson,
          pricedModelKeys: pricedSet,
        });
        if (canaryErr) {
          setError(canaryErr);
          setSubmitting(false);
          return;
        }
      }

      const parsedJevTimeout = Number.parseInt(jevTimeoutMs, 10);
      const effectiveRoutingMode: RoutingMode = isChatProfile ? routingMode : 'fixed';

      const payload = {
        displayName: displayName.trim(),
        description: description.trim(),
        modalityPolicyJson: isChatProfile ? modalityPolicy : null,
        thinkingPolicy: isChatProfile ? thinkingPolicy : 'off',
        routingMode: effectiveRoutingMode,
        fixedChainJson: draftProfileRef.fixedChainJson,
        fastChainJson: draftProfileRef.fastChainJson,
        proChainJson: draftProfileRef.proChainJson,
        autoTierRulesJson:
          isChatProfile && effectiveRoutingMode === 'auto_tier'
            ? {
                ...DEFAULT_AUTO_TIER_RULES,
                inputCharThreshold: Math.min(50_000, Math.max(200, Number.parseInt(inputCharThreshold, 10) || 1500)),
                enableJevRouter: isJevDefaultBound && enableJevRouter,
                jevTimeoutMs: Number.isNaN(parsedJevTimeout)
                  ? 800
                  : Math.min(2000, Math.max(300, parsedJevTimeout)),
              }
            : null,
        stickyTtlSeconds,
        canaryConfigJson,
        defaultMaxOutputTokens: effectiveMaxOut,
        attemptTimeoutMs: attemptMs,
        totalTimeoutMs: totalMs,
        poolOverride: poolOverride === '__default__' ? null : poolOverride,
        embeddingDimensions: isEmbeddingProfile ? Number.parseInt(embeddingDimensions, 10) || 1024 : null,
        allowCrossFamilyFallback: isEmbeddingProfile ? allowCrossFamilyFallback : false,
        enableOutputModeration: primaryType === 'image_gen' || primaryType === 'video_gen' ? enableOutputModeration : false,
        allowVoiceFallback: primaryType === 'tts' ? allowVoiceFallback : false,
        planConcurrencyJson,
        status,
      };

      if (!props.editingProfile) return;
      const res = await adminModelGatewayApi.updateProfile(props.editingProfile.profileKey, payload);

      toast.success('路由策略已更新并热生效');
      props.onOpenChange(false);
      props.onSaved();
      if (openPlaygroundAfterSave && props.onSavedAndTest) {
        props.onSavedAndTest(res.profile);
      }
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法停用或修改该辅助策略');
      if (guard && props.onImpactGuard) {
        props.onImpactGuard(guard);
        return;
      }
      setError(err instanceof Error ? err.message : '保存路由策略失败');
    } finally {
      setSubmitting(false);
    }
  }

  const capabilityPreview = isChatProfile
    ? formatRoutingCapabilityPreview(draftProfileRef, props.allProfiles, '数字员工对话')
    : isEmbeddingProfile
      ? '向量检索 · 需固定输出维度'
      : `生效能力预览　${MODEL_TYPE_LABELS[primaryType]}`;

  const selectedAddHint = buildSelectedModelContractHint({
    selectedKey: addModelKey,
    selectedDisplayName: modelMap.get(addModelKey)?.displayName,
    mismatch: formatContractMismatch(fixedIneligibleMap, addModelKey),
  });

  const canaryCostHigherWarning = useMemo(() => {
    if (!canaryEnabled) return false;
    const comparePair = (primaryKey: string | undefined, canaryKey: string | undefined) => {
      if (!primaryKey || !canaryKey) return false;
      const p = modelMap.get(primaryKey);
      const c = modelMap.get(canaryKey);
      if (!p || !c) return false;
      const pPrice = p.inputUncachedPricePerMillionMicros ?? p.unitCostMicros ?? 0;
      const cPrice = c.inputUncachedPricePerMillionMicros ?? c.unitCostMicros ?? 0;
      return pPrice > 0 && cPrice > pPrice;
    };
    if (routingMode === 'fixed') return comparePair(fixedChain[0], canaryFixedModelKey);
    return comparePair(fastPrimary, canaryFastModelKey) || comparePair(proPrimary, canaryProModelKey);
  }, [canaryEnabled, routingMode, fixedChain, fastPrimary, proPrimary, canaryFixedModelKey, canaryFastModelKey, canaryProModelKey, modelMap]);

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="xl"
      appearance="gateway"
      title={`配置路由策略 · ${props.editingProfile?.displayName ?? ''}`}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" disabled={submitting} onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="secondary" loading={submitting} onClick={() => void handleSubmit(false)}>
            保存策略
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit(true)}>
            保存并试跑
          </Button>
        </div>
      }
    >
      <div className="gw-modal-form">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {props.allowProfileSwitch && props.onSwitchProfile && props.allProfiles.length > 0 ? (
          <Surface tone="plain" radius="md" border="hairline" padding="sm">
            <FormField label="目标路由策略（可原地切换）" id="prf-switch-select">
              {(c) => (
                <SelectInput
                  {...c}
                  value={props.editingProfile?.profileKey ?? ''}
                  onValueChange={(nextKey) => {
                    const found = props.allProfiles.find((p) => p.profileKey === nextKey);
                    if (found) props.onSwitchProfile!(found);
                  }}
                  options={props.allProfiles.map((p) => ({
                    value: p.profileKey,
                    label: `${p.displayName}（${p.profileKey}）`,
                  }))}
                />
              )}
            </FormField>
          </Surface>
        ) : null}

        <div className="gw-sticky-preview">
          <InlineCallout tone="info">{capabilityPreview}</InlineCallout>
        </div>

        {unpricedModelsInDraft.length > 0 ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label">
                当前策略含 {unpricedModelsInDraft.length} 个待配价模型，可先保存，上线计费前需完成配价。
              </Text>
              {props.canManagePricing && props.onConfigurePricing ? (
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => props.onConfigurePricing!(unpricedModelsInDraft[0]!)}
                >
                  去配价
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : null}

        <div className="gw-fields">
          <FormField label="策略名称" id="prf-name">
            {(c) => (
              <TextInput
                {...c}
                autoComplete="off"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 标准经营对话…"
              />
            )}
          </FormField>
          <FormField label="策略标识（系统内置只读）" id="prf-key">
            {(c) => (
              <TextInput
                {...c}
                disabled
                autoComplete="off"
                value={profileKey}
              />
            )}
          </FormField>
          <FormField label="系统锁定基础能力" id="prf-locked-caps">
            {() => (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {requiredCaps.map((cap) => (
                  <Tag key={cap} tone="gray" size="sm">
                    {MODEL_CAPABILITY_LABELS[cap] ?? cap}
                  </Tag>
                ))}
              </div>
            )}
          </FormField>
          <FormField label="生效状态" id="prf-status">
            {(c) => (
              <SegmentedControl
                {...c}
                aria-label="策略状态"
                value={status}
                onValueChange={(v: string) => setStatus(v as ModelEntityStatus)}
                options={[
                  { value: 'ACTIVE', label: '启用' },
                  { value: 'DISABLED', label: '草稿/停用' },
                ]}
              />
            )}
          </FormField>
        </div>

        {isEmbeddingProfile ? (
          <div className="gw-fields">
            <FormField label="固定输出维度" id="prf-emb-dim">
              {(c) => (
                <TextInput
                  {...c}
                  type="number"
                  value={embeddingDimensions}
                  onChange={(e) => setEmbeddingDimensions(e.target.value)}
                />
              )}
            </FormField>
            <div className="flex items-end pb-1">
              <Switch
                checked={allowCrossFamilyFallback}
                onCheckedChange={setAllowCrossFamilyFallback}
                label="允许跨向量家族容灾（谨慎开启）"
              />
            </div>
          </div>
        ) : null}

        {isChatProfile ? (
          <Accordion
            showActionLabel
            type="single"
            collapsible
            defaultValue={['contract']}
            items={[
              {
                value: 'contract',
                title: '多模态履行契约与深度思考',
                content: (
                  <div className="space-y-3 py-1">
                    <RoutingProfileContractSection
                      profileRef={draftProfileRef}
                      allProfiles={props.allProfiles}
                      routingMode={routingMode}
                      modalityPolicy={modalityPolicy}
                      thinkingPolicy={thinkingPolicy}
                      onModalityChange={setModalityPolicy}
                      onThinkingPolicyChange={setThinkingPolicy}
                      onJumpToProfile={props.onSwitchProfile}
                      hidePreview
                    />
                  </div>
                ),
              },
            ]}
          />
        ) : null}

        <h3 className="gw-section-title">模型链编排</h3>
        {isChatProfile ? (
          <div className="gw-tools" style={{ marginTop: 0 }}>
            <SegmentedControl
              aria-label="路由模式"
              value={routingMode}
              onValueChange={(v) => handleRoutingModeChange(v as RoutingMode)}
              options={[
                { value: 'fixed', label: '固定主备链' },
                { value: 'auto_tier', label: '双档智能分级' },
              ]}
            />
          </div>
        ) : null}

        {routingMode === 'fixed' ? (
          <>
            {primaryType === 'jev' ? (
              <InlineCallout tone="info">
                建议将专用轻量裁决模型置顶，将支持置信度校准的兜底大模型排在普通大模型之前。
              </InlineCallout>
            ) : null}
            <div className="gw-well">
              {fixedChain.length === 0 ? (
                <Text size="label" tone="muted">
                  尚未绑定模型，可先存为草稿。
                </Text>
              ) : (
                <div className="gw-chain-list">
                  {fixedChain.map((mk, idx) => {
                    const mismatch = formatContractMismatch(fixedIneligibleMap, mk);
                    return (
                      <div key={mk}>
                        {idx > 0 ? (
                          <span className="gw-chain-switch-hint">↓　上一个模型调用失败时切换</span>
                        ) : null}
                        <RoutingChainNodeCard
                          index={idx}
                          total={fixedChain.length}
                          modelKey={mk}
                          asset={modelMap.get(mk)}
                          isJevProfile={primaryType === 'jev'}
                          canManagePricing={Boolean(props.canManagePricing)}
                          onConfigurePricing={props.onConfigurePricing}
                          onMoveUp={() => moveFixedItem(idx, -1)}
                          onMoveDown={() => moveFixedItem(idx, 1)}
                          onRemove={() => setFixedChain((prev) => prev.filter((k) => k !== mk))}
                        />
                        {mismatch ? (
                          <Text as="div" size="label" tone="danger">
                            不满足当前策略契约：{mismatch}
                          </Text>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="gw-tools" style={{ marginTop: 10 }}>
                <div className="min-w-0 flex-1">
                  <SelectInput
                    aria-label="选择要加入链路的模型"
                    value={addModelKey}
                    onValueChange={setAddModelKey}
                    placeholder={fixedSelectable.length === 0 ? '暂无可用模型' : '选择要加入的模型…'}
                    options={fixedSelectable
                      .filter((m) => !fixedChain.includes(m.modelKey))
                      .map((m) => ({
                        value: m.modelKey,
                        label: modelChoiceLabelWithContract(m, fixedIneligibleMap),
                      }))}
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!addModelKey}
                  onClick={() => {
                    if (!addModelKey || fixedChain.includes(addModelKey)) return;
                    setFixedChain((prev) => [...prev, addModelKey]);
                    setAddModelKey('');
                  }}
                >
                  加入链路
                </Button>
              </div>
              {selectedAddHint ? (
                <Text
                  as="div"
                  size="label"
                  tone={selectedAddHint.tone === 'danger' ? 'danger' : 'muted'}
                  role="status"
                >
                  {selectedAddHint.text}
                </Text>
              ) : null}
            </div>
          </>
        ) : (
          <div className="gw-parallel">
            <div className="gw-well">
              <Text as="div" size="body" weight="semibold">
                极速省钱档
              </Text>
              <div className="gw-fields" style={{ marginTop: 8 }}>
                <FormField
                  label="主模型"
                  id="prf-fast-1"
                  error={formatContractMismatch(fastIneligibleMap, fastPrimary)}
                >
                  {(c) => (
                    <SelectInput
                      {...c}
                      value={fastPrimary}
                      onValueChange={setFastPrimary}
                      placeholder="选择快链主模型…"
                      options={fastSelectable.map((m) => ({
                        value: m.modelKey,
                        label: modelChoiceLabelWithContract(m, fastIneligibleMap),
                      }))}
                    />
                  )}
                </FormField>
                <FormField
                  label="备选模型"
                  id="prf-fast-2"
                  error={formatContractMismatch(fastIneligibleMap, fastBackup)}
                >
                  {(c) => (
                    <SelectInput
                      {...c}
                      value={fastBackup || '__none__'}
                      onValueChange={(v) => setFastBackup(v === '__none__' ? '' : v)}
                      options={[
                        { value: '__none__', label: '不配置' },
                        ...fastSelectable.map((m) => ({
                          value: m.modelKey,
                          label: modelChoiceLabelWithContract(m, fastIneligibleMap, fastPrimary),
                          disabled: m.modelKey === fastPrimary,
                        })),
                      ]}
                    />
                  )}
                </FormField>
              </div>
              <Text as="div" size="label" tone="muted">
                日常轻量请求优先命中
              </Text>
            </div>
            <div className="gw-well">
              <Text as="div" size="body" weight="semibold">
                旗舰强推理档
              </Text>
              <div className="gw-fields" style={{ marginTop: 8 }}>
                <FormField
                  label="主模型"
                  id="prf-pro-1"
                  error={formatContractMismatch(proIneligibleMap, proPrimary)}
                >
                  {(c) => (
                    <SelectInput
                      {...c}
                      value={proPrimary}
                      onValueChange={setProPrimary}
                      placeholder="选择强链主模型…"
                      options={proSelectable.map((m) => ({
                        value: m.modelKey,
                        label: modelChoiceLabelWithContract(m, proIneligibleMap),
                      }))}
                    />
                  )}
                </FormField>
                <FormField
                  label="备选模型"
                  id="prf-pro-2"
                  error={formatContractMismatch(proIneligibleMap, proBackup)}
                >
                  {(c) => (
                    <SelectInput
                      {...c}
                      value={proBackup || '__none__'}
                      onValueChange={(v) => setProBackup(v === '__none__' ? '' : v)}
                      options={[
                        { value: '__none__', label: '不配置' },
                        ...proSelectable.map((m) => ({
                          value: m.modelKey,
                          label: modelChoiceLabelWithContract(m, proIneligibleMap, proPrimary),
                          disabled: m.modelKey === proPrimary,
                        })),
                      ]}
                    />
                  )}
                </FormField>
              </div>
              <Text as="div" size="label" tone="muted">
                命中后不降回极速档
              </Text>
            </div>
          </div>
        )}

        {/* 955 UI-02：会话粘滞路由 + 智能分级 JEV 规则 + 轻量灰度分流 */}
        {isChatProfile ? (
          <div className="space-y-3">
            {/* 1. 会话粘滞 */}
            <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <Text as="div" size="body" weight="semibold">
                    会话粘滞路由
                  </Text>
                  <Text as="div" size="label" tone="muted">
                    同会话在热窗内优先命中原健康模型，提升提示词缓存命中率
                  </Text>
                </div>
                <Switch
                  checked={stickyEnabled}
                  onCheckedChange={setStickyEnabled}
                  label="启用会话粘滞"
                />
              </div>
              {stickyEnabled ? (
                <div className="max-w-xs">
                  <FormField label="粘滞热窗（分钟，范围 1～120）" id="prf-sticky-mins">
                    {(c) => (
                      <TextInput
                        {...c}
                        name="stickyMinutes"
                        autoComplete="off"
                        type="number"
                        min={1}
                        max={120}
                        value={stickyMinutes}
                        onChange={(e) => setStickyMinutes(e.target.value)}
                      />
                    )}
                  </FormField>
                </div>
              ) : null}
            </Surface>

            {/* 2. 智能分级规则（方案 A：仅统计本轮用户正文 + 可选 JEV 语义分流） */}
            {routingMode === 'auto_tier' ? (
              <Surface tone="plain" radius="md" border="hairline" padding="md" className="space-y-3">
                <Text as="div" size="body" weight="semibold">
                  智能分级与语义分流规则
                </Text>
                <div className="max-w-sm">
                  <FormField
                    label="用户正文长度升档阈值（字）"
                    description="仅统计本轮用户消息正文，不含系统提示词与工具定义"
                    id="prf-tier-chars-main"
                  >
                    {(c) => (
                      <TextInput
                        {...c}
                        name="inputCharThreshold"
                        autoComplete="off"
                        type="number"
                        min={200}
                        max={50000}
                        value={inputCharThreshold}
                        onChange={(e) => setInputCharThreshold(e.target.value)}
                      />
                    )}
                  </FormField>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <Switch
                      checked={enableJevRouter}
                      disabled={!isJevDefaultBound}
                      onCheckedChange={setEnableJevRouter}
                      label="启用轻量语义复杂度分流（复用通用轻量裁决）"
                    />
                    {!isJevDefaultBound ? (
                      <Text as="div" size="label" tone="warning">
                        通用轻量裁决策略尚未绑定模型，暂不可开启
                      </Text>
                    ) : (
                      <Text as="div" size="label" tone="muted">
                        平台内部成本核算（不扣商家积分），超时自动静默降级至极速档
                      </Text>
                    )}
                  </div>
                  {enableJevRouter ? (
                    <div className="w-44">
                      <FormField label="裁决超时上限（毫秒）" id="prf-jev-timeout">
                        {(c) => (
                          <TextInput
                            {...c}
                            name="jevTimeoutMs"
                            autoComplete="off"
                            type="number"
                            min={300}
                            max={2000}
                            value={jevTimeoutMs}
                            onChange={(e) => setJevTimeoutMs(e.target.value)}
                          />
                        )}
                      </FormField>
                    </div>
                  ) : null}
                </div>
              </Surface>
            ) : null}

            {/* 3. 轻量灰度分流（Canary） */}
            <Surface tone="selected" radius="md" border="hairline" padding="md" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <Text as="div" size="body" weight="semibold">
                    轻量灰度分流（Canary）
                  </Text>
                  <Text as="div" size="label" tone="muted">
                    测试商家白名单优先 + 0%～50% 会话级稳定分桶；灰度异常自动无缝回退主链
                  </Text>
                </div>
                <Switch
                  checked={canaryEnabled}
                  onCheckedChange={setCanaryEnabled}
                  label="启用灰度分流"
                />
              </div>

              {canaryEnabled ? (
                <div className="space-y-3">
                  {canaryCostHigherWarning ? (
                    <InlineCallout tone="warn">
                      灰度模型单价高于主模型，命中商家将按实际执行模型计费，建议先用测试商家白名单验证
                    </InlineCallout>
                  ) : null}

                  <div className="gw-fields">
                    <FormField label="灰度流量占比（0%～50%，0 仅白名单）" id="prf-canary-pct">
                      {(c) => (
                        <TextInput
                          {...c}
                          name="canaryPercent"
                          autoComplete="off"
                          type="number"
                          min={0}
                          max={50}
                          value={canaryPercent}
                          onChange={(e) => setCanaryPercent(e.target.value)}
                        />
                      )}
                    </FormField>

                    {routingMode === 'fixed' ? (
                      <FormField label="灰度目标模型（固定主备）" id="prf-canary-fixed">
                        {(c) => (
                          <SelectInput
                            {...c}
                            value={canaryFixedModelKey || '__none__'}
                            onValueChange={(v) => setCanaryFixedModelKey(v === '__none__' ? '' : v)}
                            options={[
                              { value: '__none__', label: '请选择灰度模型…' },
                              ...fixedSelectable.map((m) => ({
                                value: m.modelKey,
                                label: modelChoiceLabelWithContract(m, fixedIneligibleMap, fixedChain[0]),
                                disabled: m.modelKey === fixedChain[0],
                              })),
                            ]}
                          />
                        )}
                      </FormField>
                    ) : (
                      <>
                        <FormField label="极速档灰度模型（可选）" id="prf-canary-fast">
                          {(c) => (
                            <SelectInput
                              {...c}
                              value={canaryFastModelKey || '__none__'}
                              onValueChange={(v) => setCanaryFastModelKey(v === '__none__' ? '' : v)}
                              options={[
                                { value: '__none__', label: '不配置极速档灰度' },
                                ...fastSelectable.map((m) => ({
                                  value: m.modelKey,
                                  label: modelChoiceLabelWithContract(m, fastIneligibleMap, fastPrimary),
                                  disabled: m.modelKey === fastPrimary,
                                })),
                              ]}
                            />
                          )}
                        </FormField>
                        <FormField label="旗舰档灰度模型（可选）" id="prf-canary-pro">
                          {(c) => (
                            <SelectInput
                              {...c}
                              value={canaryProModelKey || '__none__'}
                              onValueChange={(v) => setCanaryProModelKey(v === '__none__' ? '' : v)}
                              options={[
                                { value: '__none__', label: '不配置旗舰档灰度' },
                                ...proSelectable.map((m) => ({
                                  value: m.modelKey,
                                  label: modelChoiceLabelWithContract(m, proIneligibleMap, proPrimary),
                                  disabled: m.modelKey === proPrimary,
                                })),
                              ]}
                            />
                          )}
                        </FormField>
                      </>
                    )}
                  </div>

                  {/* 测试商家白名单：Combobox 远程搜索 + 已选 Tag 列表 */}
                  <div className="space-y-2">
                    <FormField
                      label={`测试商家白名单（最多 20 家，已选 ${canaryWhitelistIds.length} 家）`}
                      id="prf-canary-whitelist"
                    >
                      {(c) => (
                        <Combobox
                          id={c.id}
                          aria-label="搜索并添加测试商家白名单"
                          placeholder="搜索商家名称或租户 ID 添加…"
                          searchPlaceholder="输入商家名称搜索…"
                          emptyText="未找到匹配商家"
                          shouldFilter={false}
                          onSearchChange={handleSearchTenants}
                          options={tenantOptions
                            .filter((t) => !canaryWhitelistIds.includes(t.tenantId))
                            .map((t) => ({
                              value: t.tenantId,
                              label: t.tenantName,
                              description: t.tenantId,
                            }))}
                          onValueChange={(tid) => {
                            if (!tid || canaryWhitelistIds.includes(tid)) return;
                            if (canaryWhitelistIds.length >= 20) {
                              toast.error('测试商家白名单最多 20 家');
                              return;
                            }
                            const opt = tenantOptions.find((t) => t.tenantId === tid);
                            if (opt) {
                              setWhitelistTenantNames((prev) => ({ ...prev, [tid]: opt.tenantName }));
                            }
                            setCanaryWhitelistIds((prev) => [...prev, tid]);
                          }}
                        />
                      )}
                    </FormField>

                    {canaryWhitelistIds.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {canaryWhitelistIds.map((tid) => (
                          <Tag key={tid} tone="blue" size="sm">
                            <span>{whitelistTenantNames[tid] ?? tid}</span>
                            <Button
                              type="button"
                              variant="text"
                              size="sm"
                              aria-label={`移除白名单商家 ${whitelistTenantNames[tid] ?? tid}`}
                              onClick={() =>
                                setCanaryWhitelistIds((prev) => prev.filter((id) => id !== tid))
                              }
                            >
                              ×
                            </Button>
                          </Tag>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </Surface>
          </div>
        ) : null}

        <Accordion
          showActionLabel
          type="single"
          collapsible
          items={[
            {
              value: 'advanced',
              title: '高级超时、资源池与限流参数',
              content: (
                <div className="gw-fields py-1">
                  <FormField label="单次尝试超时（秒）" id="prf-t-attempt">
                    {(c) => (
                      <TextInput
                        {...c}
                        type="number"
                        value={attemptTimeoutSec}
                        onChange={(e) => setAttemptTimeoutSec(e.target.value)}
                      />
                    )}
                  </FormField>
                  <FormField label="总预算超时（秒）" id="prf-t-total">
                    {(c) => (
                      <TextInput
                        {...c}
                        type="number"
                        value={totalTimeoutSec}
                        onChange={(e) => setTotalTimeoutSec(e.target.value)}
                      />
                    )}
                  </FormField>
                  {isChatProfile || requiredCaps.includes('chat') ? (
                    <FormField label="最大输出" id="prf-max-out">
                      {(c) => (
                        <TextInput
                          {...c}
                          type="number"
                          value={defaultMaxOut}
                          onChange={(e) => setDefaultMaxOut(e.target.value)}
                        />
                      )}
                    </FormField>
                  ) : null}
                  <FormField label="资源隔离池" id="prf-pool">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={poolOverride}
                        onValueChange={(v) => setPoolOverride(v as '__default__' | ModelResourcePool)}
                        options={[
                          { value: '__default__', label: '按套餐自动分配' },
                          ...(Object.keys(MODEL_RESOURCE_POOL_LABELS) as ModelResourcePool[]).map((k) => ({
                            value: k,
                            label: MODEL_RESOURCE_POOL_LABELS[k],
                          })),
                        ]}
                      />
                    )}
                  </FormField>
                  <FormField label="策略说明" id="prf-desc">
                    {(c) => (
                      <TextInput
                        {...c}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="简述适用场景…"
                      />
                    )}
                  </FormField>
                </div>
              ),
            },
          ]}
        />
      </div>
    </Modal>
  );
}
