import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_MODALITY_POLICY_JSON,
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
  MODEL_TYPES,
  SYSTEM_ROUTING_PROFILE_KEYS,
  inferModelTypeFromCapabilities,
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
  Checkbox,
  Modal,
  FormField,
  InlineCallout,
  SegmentedControl,
  SelectInput,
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
} from '../../api/model-gateway-api';
import { msToSecondsText, parseSecondsToMs } from '../../components/pricing/pricing-units';
import { extractAssetImpactError, type AssetImpactGuardState } from './AssetImpactGuardModal';
import { RoutingChainNodeCard } from './RoutingChainNodeCard';
import {
  formatRoutingCapabilityPreview,
  RoutingProfileContractSection,
} from './RoutingProfileContractSection';

export interface RoutingProfileFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProfile: AdminRoutingProfileDto | null;
  readonly allProfiles: readonly AdminRoutingProfileDto[];
  readonly models: readonly AdminModelAssetDto[];
  readonly canManagePricing?: boolean;
  readonly onConfigurePricing?: (asset: AdminModelAssetDto) => void;
  readonly onSaved: () => void;
  readonly onSavedAndTest?: (profile: AdminRoutingProfileDto) => void;
  readonly onImpactGuard?: (guard: AssetImpactGuardState) => void;
}

const PRIMARY_TYPES: readonly ModelType[] = MODEL_TYPES.filter((t) => t !== 'realtime_voice');
const LLM_BASE_EXTRA_CAPS: readonly ModelCapability[] = ['tool_use', 'structured', 'logprobs'];
const LLM_PRO_EXTRA_CAPS: readonly ModelCapability[] = ['structured', 'tool_use', 'vision', 'audio_in', 'video_in', 'file_in', 'reasoning'];

function defaultPrimaryCapForType(type: ModelType): ModelCapability {
  return type === 'llm' ? 'chat' : (type as ModelCapability);
}

/** UI-03：720px 路由策略契约先行编排抽屉（有效能力预览 + 4 模态矩阵 + 3 档思考 + 契约过滤 + 原位配价） */
export function RoutingProfileFormDrawer(props: RoutingProfileFormDrawerProps) {
  const isEdit = Boolean(props.editingProfile);
  const [profileKey, setProfileKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<ModelEntityStatus>('ACTIVE');
  const [primaryType, setPrimaryType] = useState<ModelType>('llm');
  const [routingMode, setRoutingMode] = useState<RoutingMode>('fixed');
  const [requiredCaps, setRequiredCaps] = useState<ModelCapability[]>(['chat']);
  const [proRequiredCaps, setProRequiredCaps] = useState<ModelCapability[]>([]);
  const [modalityPolicy, setModalityPolicy] = useState<ModalityPolicyJson>(DEFAULT_MODALITY_POLICY_JSON);
  const [thinkingPolicy, setThinkingPolicy] = useState<ThinkingPolicy>('off');
  const [fixedChain, setFixedChain] = useState<string[]>([]);
  const [addModelKey, setAddModelKey] = useState('');
  const [fastPrimary, setFastPrimary] = useState('');
  const [fastBackup, setFastBackup] = useState('');
  const [proPrimary, setProPrimary] = useState('');
  const [proBackup, setProBackup] = useState('');
  const [inputCharThreshold, setInputCharThreshold] = useState('4000');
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
      setRoutingMode(p.routingMode);
      setRequiredCaps([...p.requiredCapabilities]);
      setProRequiredCaps([...(p.proRequiredCapabilities ?? [])]);
      setModalityPolicy(p.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON);
      setThinkingPolicy(p.thinkingPolicy ?? 'off');
      setFixedChain([...p.fixedChainJson]);
      setAddModelKey('');
      setFastPrimary(p.fastChainJson[0] ?? '');
      setFastBackup(p.fastChainJson[1] ?? '');
      setProPrimary(p.proChainJson[0] ?? '');
      setProBackup(p.proChainJson[1] ?? '');
      setInputCharThreshold(String(p.autoTierRulesJson?.inputCharThreshold ?? 4000));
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
    } else {
      setProfileKey('');
      setDisplayName('');
      setDescription('');
      setStatus('ACTIVE');
      setPrimaryType('llm');
      setRoutingMode('fixed');
      setRequiredCaps(['chat']);
      setProRequiredCaps([]);
      setModalityPolicy(DEFAULT_MODALITY_POLICY_JSON);
      setThinkingPolicy('off');
      setFixedChain([]);
      setAddModelKey('');
      setFastPrimary('');
      setFastBackup('');
      setProPrimary('');
      setProBackup('');
      setInputCharThreshold('4000');
      setDefaultMaxOut('4096');
      setAttemptTimeoutSec('45');
      setTotalTimeoutSec('90');
      setPoolOverride('__default__');
      setEmbeddingDimensions('1024');
      setAllowCrossFamilyFallback(false);
      setEnableOutputModeration(false);
      setAllowVoiceFallback(false);
    }
  }, [props.open, props.editingProfile]);

  const isEmbeddingProfile = primaryType === 'embedding' || requiredCaps.includes('embedding');
  const isConversational = primaryType === 'llm';
  const isBuiltin = Boolean(
    props.editingProfile &&
      (props.editingProfile.profileType === 'system' ||
        (Object.values(SYSTEM_ROUTING_PROFILE_KEYS) as readonly string[]).includes(props.editingProfile.profileKey)),
  );

  const modelMap = useMemo(() => new Map(props.models.map((m) => [m.modelKey, m])), [props.models]);

  const draftProfileRef: PolicyContractProfileRef = useMemo(
    () => ({
      profileKey: profileKey.trim() || '__draft__',
      displayName: displayName.trim() || '新策略',
      profileType: isBuiltin ? 'system' : 'custom',
      requiredCapabilities: requiredCaps,
      proRequiredCapabilities: routingMode === 'auto_tier' ? proRequiredCaps : [],
      modalityPolicyJson: isConversational ? modalityPolicy : null,
      thinkingPolicy: isConversational ? thinkingPolicy : 'off',
      routingMode,
      fixedChainJson: routingMode === 'fixed' ? fixedChain : [],
      fastChainJson: routingMode === 'auto_tier' ? [fastPrimary, fastBackup].filter((v) => v && v !== '__none__') : [],
      proChainJson: routingMode === 'auto_tier' ? [proPrimary, proBackup].filter((v) => v && v !== '__none__') : [],
      status,
    }),
    [
      profileKey,
      displayName,
      isBuiltin,
      requiredCaps,
      proRequiredCaps,
      isConversational,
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

  // 按当前策略主类型列出所有可选活跃模型（达标排前，不达标排后；不因开启原生模态而隐藏模型导致无法选择）
  function buildSelectableModels(
    candidates: typeof fixedCandidates,
    selectedKeys: readonly string[],
  ): AdminModelAssetDto[] {
    const isSameDomain = (m: AdminModelAssetDto) => {
      if (m.modelType === primaryType) return true;
      if ((primaryType === 'ocr' || primaryType === 'moderation' || primaryType === 'jev') && m.modelType === 'llm') {
        return m.capabilities.includes(primaryType);
      }
      return false;
    };
    const seen = new Set<string>();
    const list: AdminModelAssetDto[] = [];
    for (const m of candidates.eligible) {
      seen.add(m.modelKey);
      list.push(m);
    }
    for (const { model } of candidates.ineligible) {
      if (seen.has(model.modelKey)) continue;
      if ((model.status === 'ACTIVE' && isSameDomain(model)) || selectedKeys.includes(model.modelKey)) {
        seen.add(model.modelKey);
        list.push(model);
      }
    }
    return list;
  }

  const fixedSelectable = useMemo(
    () => buildSelectableModels(fixedCandidates, fixedChain),
    [fixedCandidates, fixedChain, primaryType],
  );
  const fastSelectable = useMemo(
    () => buildSelectableModels(fastCandidates, [fastPrimary, fastBackup].filter(Boolean)),
    [fastCandidates, fastPrimary, fastBackup, primaryType],
  );
  const proSelectable = useMemo(
    () => buildSelectableModels(proCandidates, [proPrimary, proBackup].filter(Boolean)),
    [proCandidates, proPrimary, proBackup, primaryType],
  );

  function formatContractMismatch(map: ReadonlyMap<string, string[]>, modelKey: string): string | undefined {
    if (!modelKey || modelKey === '__none__') return undefined;
    const reasons = map.get(modelKey);
    return reasons && reasons.length > 0 ? reasons.join('；') : undefined;
  }

  // 计算当前草稿（含主备链与桥接辅助策略）中的待配价模型列表（COPY-10 非阻塞预警）
  const unpricedModelsInDraft = useMemo(() => {
    const keySet = new Set<string>([
      ...draftProfileRef.fixedChainJson,
      ...draftProfileRef.fastChainJson,
      ...draftProfileRef.proChainJson,
    ]);
    if (isConversational) {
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
  }, [draftProfileRef, isConversational, modalityPolicy, props.allProfiles, modelMap]);

  function modelChoiceLabel(model: AdminModelAssetDto, primaryKey?: string): string {
    if (primaryKey && model.modelKey === primaryKey) return `${model.displayName}（已选为主模型）`;
    const jevPrefix =
      primaryType === 'jev' ? (model.modelType === 'jev' ? '[专用模型] ' : '[大模型兜底] ') : '';
    return `${jevPrefix}${model.displayName}（${model.providerName} · ${model.meterStatus === 'ACTIVE' ? '已生效' : '待配价'}）`;
  }

  function handleSelectPrimaryType(nextType: ModelType) {
    setPrimaryType(nextType);
    setRequiredCaps([defaultPrimaryCapForType(nextType)]);
    setProRequiredCaps([]);
    if (nextType !== 'llm') setRoutingMode('fixed');
  }

  function toggleCapInList(list: readonly ModelCapability[], cap: ModelCapability, setter: (next: ModelCapability[]) => void, minOne = false) {
    const has = list.includes(cap);
    const next = has ? list.filter((c) => c !== cap) : [...list, cap];
    if (minOne && next.length === 0) return;
    setter(next);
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
      const effectiveMaxOut = isConversational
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

      const payload = {
        profileKey: profileKey.trim(),
        displayName: displayName.trim(),
        description: description.trim(),
        requiredCapabilities: requiredCaps,
        proRequiredCapabilities: routingMode === 'auto_tier' ? proRequiredCaps : [],
        modalityPolicyJson: isConversational ? modalityPolicy : null,
        thinkingPolicy: isConversational ? thinkingPolicy : 'off',
        routingMode,
        fixedChainJson: draftProfileRef.fixedChainJson,
        fastChainJson: draftProfileRef.fastChainJson,
        proChainJson: draftProfileRef.proChainJson,
        autoTierRulesJson:
          routingMode === 'auto_tier'
            ? {
                ...DEFAULT_AUTO_TIER_RULES,
                inputCharThreshold: Math.max(200, Number.parseInt(inputCharThreshold, 10) || 4000),
              }
            : null,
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

      const res = isEdit
        ? await adminModelGatewayApi.updateProfile(props.editingProfile!.profileKey, payload)
        : await adminModelGatewayApi.createProfile(payload);

      toast.success(isEdit ? '路由策略已更新并热生效' : '自定义路由策略已创建');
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

  const capabilityPreview = isConversational
    ? formatRoutingCapabilityPreview(draftProfileRef, props.allProfiles, MODEL_TYPE_LABELS[primaryType])
    : isEmbeddingProfile
      ? '向量检索 · 需固定输出维度'
      : `生效能力预览　${MODEL_TYPE_LABELS[primaryType]}`;

  const ineligibleModels = props.models.filter((m) => {
    if (m.status !== 'ACTIVE') return false;
    if (m.modelType !== primaryType && !(primaryType === 'jev' && m.modelType === 'llm')) return false;
    const map =
      routingMode === 'auto_tier' ? fastIneligibleMap : fixedIneligibleMap;
    return Boolean(formatContractMismatch(map, m.modelKey));
  });

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      appearance="gateway"
      title={isEdit ? `配置路由策略 · ${props.editingProfile?.displayName}` : '新建自定义路由策略'}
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
                placeholder="如 经营对话默认策略…"
              />
            )}
          </FormField>
          <FormField label="策略标识" id="prf-key">
            {(c) => (
              <TextInput
                {...c}
                disabled={isEdit}
                autoComplete="off"
                value={profileKey}
                onChange={(e) => setProfileKey(e.target.value)}
                placeholder="如 chat.custom_sales…"
              />
            )}
          </FormField>
          <FormField label="能力大类" id="prf-type">
            {(c) => (
              <SelectInput
                {...c}
                disabled={isBuiltin}
                value={primaryType}
                onValueChange={(v) => handleSelectPrimaryType(v as ModelType)}
                options={PRIMARY_TYPES.map((t) => ({ value: t, label: MODEL_TYPE_LABELS[t] }))}
              />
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

        {isConversational ? (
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
                      hidePreview
                    />
                    <div className="gw-cap-checks">
                      {LLM_BASE_EXTRA_CAPS.map((cap) => (
                        <Checkbox
                          key={cap}
                          checked={requiredCaps.includes(cap)}
                          onCheckedChange={() => toggleCapInList(requiredCaps, cap, setRequiredCaps, true)}
                          label={MODEL_CAPABILITY_LABELS[cap]}
                        />
                      ))}
                    </div>
                    {routingMode === 'auto_tier' ? (
                      <div className="space-y-1.5">
                        <Text size="label" tone="muted">
                          强链专属附加能力
                        </Text>
                        <div className="gw-cap-checks">
                          {LLM_PRO_EXTRA_CAPS.map((cap) => (
                            <Checkbox
                              key={cap}
                              checked={proRequiredCaps.includes(cap)}
                              onCheckedChange={() =>
                                toggleCapInList(proRequiredCaps, cap, setProRequiredCaps, false)
                              }
                              label={MODEL_CAPABILITY_LABELS[cap]}
                            />
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ),
              },
            ]}
          />
        ) : null}

        <h3 className="gw-section-title">模型链编排</h3>
        {isConversational ? (
          <div className="gw-tools" style={{ marginTop: 0 }}>
            <SegmentedControl
              aria-label="路由模式"
              value={routingMode}
              onValueChange={(v) => setRoutingMode(v as RoutingMode)}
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
                    aria-label="选择达标模型"
                    value={addModelKey}
                    onValueChange={setAddModelKey}
                    placeholder={fixedSelectable.length === 0 ? '暂无可用模型' : '选择达标模型'}
                    options={fixedSelectable
                      .filter((m) => !fixedChain.includes(m.modelKey))
                      .map((m) => ({ value: m.modelKey, label: modelChoiceLabel(m) }))}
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
                        label: modelChoiceLabel(m),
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
                          label: modelChoiceLabel(m, fastPrimary),
                          disabled: m.modelKey === fastPrimary,
                        })),
                      ]}
                    />
                  )}
                </FormField>
              </div>
              <Text as="div" size="label" tone="muted">
                关闭思考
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
                        label: modelChoiceLabel(m),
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
                          label: modelChoiceLabel(m, proPrimary),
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

        {ineligibleModels.length > 0 ? (
          <Accordion
            showActionLabel
            type="single"
            collapsible
            items={[
              {
                value: 'ineligible',
                title: '未达标模型 · 查看原因',
                content: (
                  <div className="space-y-1 py-1">
                    {ineligibleModels.slice(0, 8).map((m) => (
                      <Text as="div" key={m.modelKey} size="label" tone="muted">
                        {m.displayName}　
                        {formatContractMismatch(
                          routingMode === 'auto_tier' ? fastIneligibleMap : fixedIneligibleMap,
                          m.modelKey,
                        ) ?? '缺少当前策略要求的能力'}
                      </Text>
                    ))}
                  </div>
                ),
              },
            ]}
          />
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
                  {isConversational ? (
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
                  {routingMode === 'auto_tier' ? (
                    <FormField label="升档字符阈值" id="prf-tier-chars">
                      {(c) => (
                        <TextInput
                          {...c}
                          type="number"
                          value={inputCharThreshold}
                          onChange={(e) => setInputCharThreshold(e.target.value)}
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
