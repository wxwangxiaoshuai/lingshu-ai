import { useEffect, useState } from 'react';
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
  Drawer,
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
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import { msToSecondsText, parseSecondsToMs } from '../../components/pricing/pricing-units';
import { RoutingChainNodeCard } from './RoutingChainNodeCard';

export interface RoutingProfileFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProfile: AdminRoutingProfileDto | null;
  readonly models: readonly AdminModelAssetDto[];
  readonly canManagePricing?: boolean;
  readonly onConfigurePricing?: (asset: AdminModelAssetDto) => void;
  readonly onSaved: () => void;
  readonly onSavedAndTest?: (profile: AdminRoutingProfileDto) => void;
}

const PRIMARY_TYPES: readonly ModelType[] = MODEL_TYPES.filter((t) => t !== 'realtime_voice');
const LLM_EXTRA_CAPS: readonly ModelCapability[] = ['vision', 'reasoning', 'tool_use', 'structured', 'logprobs'];

function defaultPrimaryCapForType(type: ModelType): ModelCapability {
  if (type === 'llm') return 'chat';
  return type as ModelCapability;
}

/** 720px 路由策略可视化编排抽屉（能力大类置顶防呆 + 可视化节点卡 + 秒级超时折叠 + 保存并试跑） */
export function RoutingProfileFormDrawer(props: RoutingProfileFormDrawerProps) {
  const isEdit = Boolean(props.editingProfile);
  const [profileKey, setProfileKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [primaryType, setPrimaryType] = useState<ModelType>('llm');
  const [routingMode, setRoutingMode] = useState<RoutingMode>('fixed');
  const [requiredCaps, setRequiredCaps] = useState<ModelCapability[]>(['chat']);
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
      setPrimaryType(inferred === 'realtime_voice' ? 'llm' : inferred);
      setRoutingMode(p.routingMode);
      setRequiredCaps([...p.requiredCapabilities]);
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
      setPrimaryType('llm');
      setRoutingMode('fixed');
      setRequiredCaps(['chat']);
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
      setPlanConc({
        TRIAL: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.TRIAL),
        LITE: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.LITE),
        PRO: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.PRO),
        ENTERPRISE: String(DEFAULT_KB_INGEST_PLAN_CONCURRENCY.ENTERPRISE),
      });
    }
  }, [props.open, props.editingProfile]);

  const isEmbeddingProfile = primaryType === 'embedding' || requiredCaps.includes('embedding');
  const isConversational = primaryType === 'llm';
  const isBuiltin = Boolean(
    props.editingProfile &&
      (props.editingProfile.profileType === 'system' ||
        (Object.values(SYSTEM_ROUTING_PROFILE_KEYS) as readonly string[]).includes(props.editingProfile.profileKey)),
  );

  const activeModels = props.models.filter((m) => m.status === 'ACTIVE');
  // P1-1：与后端 saveProfile 对齐，ocr / moderation 允许勾选对应兜底能力的 LLM（VLM）入选，且逐项检查全部非 logprobs 能力
  const compatibleModels = activeModels.filter((model) => {
    const typeMatches =
      primaryType === 'ocr' || primaryType === 'moderation'
        ? model.modelType === primaryType || (model.modelType === 'llm' && model.capabilities.includes(primaryType))
        : model.modelType === primaryType;
    if (!typeMatches) return false;
    for (const cap of requiredCaps) {
      if (cap === 'logprobs') continue;
      if (!model.capabilities.includes(cap)) return false;
    }
    return true;
  });

  const modelMap = new Map(props.models.map((m) => [m.modelKey, m]));
  const capabilitySummary = requiredCaps.map((cap) => MODEL_CAPABILITY_LABELS[cap]).join('、');

  function modelChoiceLabel(model: AdminModelAssetDto, primaryKey?: string): string {
    const fallbackTag =
      (primaryType === 'ocr' || primaryType === 'moderation') && model.modelType === 'llm' ? ' · 视觉兜底' : '';
    if (primaryKey && model.modelKey === primaryKey) return `${model.displayName}（已选为主模型）`;
    return `${model.displayName}（${model.providerName}${fallbackTag} · ${model.meterStatus === 'ACTIVE' ? '已生效' : '待配价'}）`;
  }

  const modelOptions = compatibleModels.map((m) => ({
    value: m.modelKey,
    label: modelChoiceLabel(m),
  }));
  const addableFixedOptions = compatibleModels
    .filter((m) => !fixedChain.includes(m.modelKey))
    .map((m) => ({ value: m.modelKey, label: modelChoiceLabel(m) }));

  const currentChainKeys =
    routingMode === 'fixed'
      ? fixedChain
      : [fastPrimary, fastBackup, proPrimary, proBackup].filter((k) => k && k !== '__none__');
  const incompatibleKeys = currentChainKeys.filter(
    (key) => key && !compatibleModels.some((model) => model.modelKey === key),
  );

  function clearIncompatibleModels() {
    const compatSet = new Set(compatibleModels.map((m) => m.modelKey));
    setFixedChain((prev) => prev.filter((k) => compatSet.has(k)));
    if (fastPrimary && !compatSet.has(fastPrimary)) setFastPrimary('');
    if (fastBackup && !compatSet.has(fastBackup)) setFastBackup('');
    if (proPrimary && !compatSet.has(proPrimary)) setProPrimary('');
    if (proBackup && !compatSet.has(proBackup)) setProBackup('');
  }

  function handleSelectPrimaryType(nextType: ModelType) {
    setPrimaryType(nextType);
    setRequiredCaps([defaultPrimaryCapForType(nextType)]);
    if (nextType !== 'llm') {
      setRoutingMode('fixed');
    }
  }

  function toggleLlmExtraCap(cap: ModelCapability) {
    setRequiredCaps((prev) => {
      const has = prev.includes(cap);
      const next = has ? prev.filter((c) => c !== cap) : [...prev, cap];
      return next.length > 0 ? next : ['chat'];
    });
  }

  function buildBackupOptions(primaryKey: string) {
    return [
      { value: '__none__', label: '不配置备选模型' },
      ...compatibleModels.map((m) => ({
        value: m.modelKey,
        label: modelChoiceLabel(m, primaryKey),
        disabled: m.modelKey === primaryKey,
      })),
    ];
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
    if (!isEmbeddingProfile) return null;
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
      if (baselineFamily === null) {
        baselineFamily = family;
      } else if (family !== baselineFamily && !allowCrossFamilyFallback) {
        return '不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备，避免污染知识库索引。';
      }
    }
    return null;
  }

  const embeddingInlineWarning = routingMode === 'fixed' ? validateEmbeddingDraft(fixedChain) : null;

  async function handleSubmit(openPlaygroundAfterSave: boolean) {
    if (submitting) return;
    setError(null);

    if (incompatibleKeys.length > 0) {
      const names = incompatibleKeys.map((k) => modelMap.get(k)?.displayName ?? k).join('、');
      setError(`当前路由链存在不兼容模型（${names}），请先点击「清空不兼容模型」或移除后再保存。`);
      return;
    }

    if (routingMode === 'fixed') {
      if (fixedChain.length === 0) {
        setError('固定主备链至少需要添加 1 个主模型。');
        return;
      }
      const embErr = validateEmbeddingDraft(fixedChain);
      if (embErr) {
        setError(embErr);
        return;
      }
    } else {
      if (fastPrimary && fastBackup && fastBackup !== '__none__' && fastPrimary === fastBackup) {
        setError('极速省钱档的主模型与备选模型不能相同。');
        return;
      }
      if (proPrimary && proBackup && proBackup !== '__none__' && proPrimary === proBackup) {
        setError('旗舰强推理档的主模型与备选模型不能相同。');
        return;
      }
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
      const fastChain = [fastPrimary, fastBackup].filter((v) => v && v !== '__none__');
      const proChain = [proPrimary, proBackup].filter((v) => v && v !== '__none__');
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

      const isMediaProfile = primaryType === 'image_gen' || primaryType === 'video_gen';
      const isTtsProfile = primaryType === 'tts';

      const payload = {
        profileKey: profileKey.trim(),
        displayName: displayName.trim(),
        description: description.trim(),
        requiredCapabilities: requiredCaps,
        routingMode,
        fixedChainJson: routingMode === 'fixed' ? fixedChain : [],
        fastChainJson: routingMode === 'auto_tier' ? fastChain : [],
        proChainJson: routingMode === 'auto_tier' ? proChain : [],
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
        enableOutputModeration: isMediaProfile ? enableOutputModeration : false,
        allowVoiceFallback: isTtsProfile ? allowVoiceFallback : false,
        planConcurrencyJson,
      };

      const res = isEdit
        ? await adminModelGatewayApi.updateProfile(props.editingProfile!.profileKey, payload)
        : await adminModelGatewayApi.createProfile(payload);

      if (res.warnings.length > 0) {
        toast.warning(res.warnings[0]);
      } else {
        toast.success(isEdit ? '路由策略已更新并热生效' : '自定义路由策略已创建');
      }
      props.onOpenChange(false);
      props.onSaved();
      if (openPlaygroundAfterSave && props.onSavedAndTest) {
        props.onSavedAndTest(res.profile);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存路由策略失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title={isEdit ? `配置路由策略 · ${props.editingProfile?.displayName}` : '新建自定义路由策略'}
      description="先定能力大类再可视化编排主备/双档模型，保存后 5 秒内全节点热生效"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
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
      <div className="space-y-5">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="策略展示名称" id="prf-name">
            {(c) => (
              <TextInput
                {...c}
                name="displayName"
                autoComplete="off"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 营销文案专员策略…"
              />
            )}
          </FormField>
          <FormField label="策略唯一标识" id="prf-key">
            {(c) => (
              <TextInput
                {...c}
                name="profileKey"
                autoComplete="off"
                spellCheck={false}
                disabled={isEdit}
                value={profileKey}
                onChange={(e) => setProfileKey(e.target.value)}
                placeholder="如 marketing.copywriter…"
              />
            )}
          </FormField>
        </div>

        <FormField label="业务用途说明" id="prf-desc">
          {(c) => (
            <TextInput
              {...c}
              name="description"
              autoComplete="off"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简述该策略适用场景，便于团队理解…"
            />
          )}
        </FormField>

        {/* 1. 能力大类置顶单选防呆 */}
        <Surface tone="subtle" border="hairline" radius="md" padding="sm">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label" weight="semibold">
                策略能力大类
              </Text>
              <Text size="label" tone="muted">
                当前有{' '}
                <Text as="span" size="label" weight="semibold" mono>
                  {compatibleModels.length}
                </Text>{' '}
                个已启用模型匹配
              </Text>
            </div>

            {isBuiltin ? (
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone="blue">{MODEL_TYPE_LABELS[primaryType]}</Tag>
                {requiredCaps.map((cap) => (
                  <Tag key={cap} tone="wathet">
                    {MODEL_CAPABILITY_LABELS[cap]}
                  </Tag>
                ))}
                <Text size="label" tone="muted">
                  内置策略能力已固定，候选列表仅保留兼容模型
                </Text>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-2">
                  {PRIMARY_TYPES.map((t) => (
                    <Button
                      key={t}
                      type="button"
                      size="sm"
                      variant={primaryType === t ? 'primary' : 'secondary'}
                      onClick={() => handleSelectPrimaryType(t)}
                    >
                      {MODEL_TYPE_LABELS[t]}
                    </Button>
                  ))}
                </div>

                {primaryType === 'llm' ? (
                  <div className="space-y-1.5 pt-1">
                    <Text size="label" tone="muted">
                      可选附加能力要求（留空则仅要求基础对话）：
                    </Text>
                    <div className="flex flex-wrap gap-3">
                      {LLM_EXTRA_CAPS.map((cap) => (
                        <Checkbox
                          key={cap}
                          checked={requiredCaps.includes(cap)}
                          onCheckedChange={() => toggleLlmExtraCap(cap)}
                          label={MODEL_CAPABILITY_LABELS[cap]}
                        />
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}

            {compatibleModels.length === 0 ? (
              <InlineCallout tone="warn">
                还没有具备「{capabilitySummary}」的已启用模型，请先在「渠道与模型」中接入并启用对应模型。
              </InlineCallout>
            ) : null}
          </div>
        </Surface>

        {incompatibleKeys.length > 0 ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="label">
                当前路由链中有 {incompatibleKeys.length} 个模型与「{capabilitySummary}」不兼容。
              </Text>
              <Button type="button" variant="secondary" size="sm" onClick={clearIncompatibleModels}>
                一键清空不兼容模型
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {/* 2. 路由模式（仅对话大类开放 2 档智能分级） */}
        {isConversational ? (
          <FormField
            label="路由模式"
            id="prf-mode"
            tooltip="固定主备：按顺序调用主备链；2 档智能分级：日常短文本走极速省钱档，复杂任务自动升档至旗舰强推理档。"
          >
            {(c) => (
              <SelectInput
                {...c}
                value={routingMode}
                onValueChange={(v) => setRoutingMode(v as RoutingMode)}
                options={[
                  { value: 'fixed', label: '固定主备链（主模型故障自动切备）' },
                  { value: 'auto_tier', label: '2 档智能分级（极速省钱档 ↔ 旗舰强推理档）' },
                ]}
              />
            )}
          </FormField>
        ) : (
          <div className="flex items-center gap-2">
            <Text size="label" tone="muted">
              路由模式：
            </Text>
            <Tag tone="gray">固定主备链（非对话能力默认锁定）</Tag>
          </div>
        )}

        {/* 3. 可视化模型链编排 */}
        {routingMode === 'fixed' ? (
          <div className="space-y-3">
            <Text size="label" weight="semibold">
              主备模型链（按序号优先调用，故障自动切备）
            </Text>
            {embeddingInlineWarning ? <InlineCallout tone="warn">{embeddingInlineWarning}</InlineCallout> : null}
            {fixedChain.length > 0 ? (
              <div className="space-y-2">
                {fixedChain.map((mk, idx) => {
                  const asset = modelMap.get(mk);
                  const isVisionFallback =
                    Boolean(asset) &&
                    (primaryType === 'ocr' || primaryType === 'moderation') &&
                    asset!.modelType === 'llm';
                  return (
                    <RoutingChainNodeCard
                      key={mk}
                      modelKey={mk}
                      index={idx}
                      total={fixedChain.length}
                      asset={asset}
                      circuitState={props.editingProfile?.circuitStates[mk]}
                      isVisionFallback={isVisionFallback}
                      canManagePricing={Boolean(props.canManagePricing)}
                      onConfigurePricing={props.onConfigurePricing}
                      onMoveUp={() => moveFixedItem(idx, -1)}
                      onMoveDown={() => moveFixedItem(idx, 1)}
                      onRemove={() => setFixedChain((prev) => prev.filter((k) => k !== mk))}
                    />
                  );
                })}
              </div>
            ) : null}

            <div className="grid grid-cols-[1fr_auto] items-end gap-2">
              <FormField label="添加模型至主备链" id="prf-add-fixed">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={addModelKey}
                    onValueChange={setAddModelKey}
                    options={addableFixedOptions}
                    placeholder="选择要加入主备链的兼容模型"
                  />
                )}
              </FormField>
              <Button
                type="button"
                variant="secondary"
                disabled={!addModelKey}
                onClick={() => {
                  if (!addModelKey || fixedChain.includes(addModelKey)) return;
                  setFixedChain((prev) => [...prev, addModelKey]);
                  setAddModelKey('');
                }}
              >
                添加模型
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Surface tone="subtle" border="hairline" radius="md" padding="sm">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Text size="label" weight="semibold">
                      极速省钱档（日常短文本）
                    </Text>
                    <Tag tone="wathet">Fast</Tag>
                  </div>
                  <FormField label="主模型" id="prf-fast-1">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={fastPrimary}
                        onValueChange={(nextPrimary) => {
                          setFastPrimary(nextPrimary);
                          if (fastBackup === nextPrimary) setFastBackup('');
                        }}
                        options={modelOptions}
                        placeholder="选择极速省钱档主模型"
                      />
                    )}
                  </FormField>
                  <FormField label="备选模型" id="prf-fast-2">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={fastBackup && fastBackup !== fastPrimary ? fastBackup : '__none__'}
                        onValueChange={setFastBackup}
                        options={buildBackupOptions(fastPrimary)}
                      />
                    )}
                  </FormField>
                </div>
              </Surface>

              <Surface tone="subtle" border="hairline" radius="md" padding="sm">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Text size="label" weight="semibold">
                      旗舰强推理档（复杂长任务）
                    </Text>
                    <Tag tone="blue">Pro</Tag>
                  </div>
                  <FormField label="主模型" id="prf-pro-1">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={proPrimary}
                        onValueChange={(nextPrimary) => {
                          setProPrimary(nextPrimary);
                          if (proBackup === nextPrimary) setProBackup('');
                        }}
                        options={modelOptions}
                        placeholder="选择旗舰强推理档主模型"
                      />
                    )}
                  </FormField>
                  <FormField label="备选模型" id="prf-pro-2">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={proBackup && proBackup !== proPrimary ? proBackup : '__none__'}
                        onValueChange={setProBackup}
                        options={buildBackupOptions(proPrimary)}
                      />
                    )}
                  </FormField>
                </div>
              </Surface>
            </div>

            <FormField
              label="自动升档条件（输入字数阈值）"
              id="prf-threshold"
              description={`当输入超过 ${inputCharThreshold || '4000'} 字，或请求包含图片、多工具调用、深度思考时，自动升档至「旗舰强推理档」。`}
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="inputCharThreshold"
                  autoComplete="off"
                  type="number"
                  value={inputCharThreshold}
                  onChange={(e) => setInputCharThreshold(e.target.value)}
                />
              )}
            </FormField>
          </div>
        )}

        {/* 4. 超时（秒级）、并发与安全治理折叠区 */}
        <Accordion
          type="single"
          collapsible
          items={[
            {
              value: 'governance',
              title: '超时、并发与安全治理（已启用推荐默认值）',
              meta: (
                <Text size="label" tone="muted" mono>
                  {attemptTimeoutSec}s / {totalTimeoutSec}s
                </Text>
              ),
              content: (
                <div className="space-y-4 pt-2">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <FormField label="单次调用超时（秒）" id="prf-attempt-sec" description="范围 3 ~ 120 秒">
                      {(c) => (
                        <TextInput
                          {...c}
                          name="attemptTimeoutSec"
                          type="number"
                          autoComplete="off"
                          value={attemptTimeoutSec}
                          onChange={(e) => setAttemptTimeoutSec(e.target.value)}
                        />
                      )}
                    </FormField>
                    <FormField label="总预算超时（秒）" id="prf-total-sec" description="含主备切换，5 ~ 3600 秒">
                      {(c) => (
                        <TextInput
                          {...c}
                          name="totalTimeoutSec"
                          type="number"
                          autoComplete="off"
                          value={totalTimeoutSec}
                          onChange={(e) => setTotalTimeoutSec(e.target.value)}
                        />
                      )}
                    </FormField>
                    {isConversational ? (
                      <FormField label="默认最大输出 Token" id="prf-max-out">
                        {(c) => (
                          <TextInput
                            {...c}
                            name="defaultMaxOutputTokens"
                            type="number"
                            autoComplete="off"
                            value={defaultMaxOut}
                            onChange={(e) => setDefaultMaxOut(e.target.value)}
                          />
                        )}
                      </FormField>
                    ) : null}
                  </div>

                  {isEmbeddingProfile ? (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <FormField label="向量固定输出维度" id="prf-emb-dim">
                        {(c) => (
                          <TextInput
                            {...c}
                            name="embeddingDimensions"
                            type="number"
                            autoComplete="off"
                            value={embeddingDimensions}
                            onChange={(e) => setEmbeddingDimensions(e.target.value)}
                          />
                        )}
                      </FormField>
                      <div className="flex items-end pb-1">
                        <Switch
                          checked={allowCrossFamilyFallback}
                          onCheckedChange={setAllowCrossFamilyFallback}
                          label="允许跨向量家族切换（不推荐）"
                        />
                      </div>
                    </div>
                  ) : null}

                  <FormField label="资源隔离通道" id="prf-pool">
                    {(c) => (
                      <SelectInput
                        {...c}
                        value={poolOverride}
                        onValueChange={(v) => setPoolOverride(v as '__default__' | ModelResourcePool)}
                        options={[
                          { value: '__default__', label: '默认（按租户套餐自动分流在线池）' },
                          { value: 'media_async', label: MODEL_RESOURCE_POOL_LABELS.media_async },
                          { value: 'kb_ingest', label: MODEL_RESOURCE_POOL_LABELS.kb_ingest },
                          { value: 'standard', label: MODEL_RESOURCE_POOL_LABELS.standard },
                          { value: 'priority', label: MODEL_RESOURCE_POOL_LABELS.priority },
                          { value: 'platform', label: MODEL_RESOURCE_POOL_LABELS.platform },
                        ]}
                      />
                    )}
                  </FormField>

                  {poolOverride === 'kb_ingest' || poolOverride === 'media_async' ? (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      {(['TRIAL', 'LITE', 'PRO', 'ENTERPRISE'] as const).map((tier) => (
                        <FormField
                          key={tier}
                          label={
                            tier === 'TRIAL'
                              ? '体验版并发'
                              : tier === 'LITE'
                                ? '轻量版并发'
                                : tier === 'PRO'
                                  ? '专业版并发'
                                  : '企业版并发'
                          }
                          id={`prf-conc-${tier}`}
                        >
                          {(c) => (
                            <TextInput
                              {...c}
                              name={`planConc_${tier}`}
                              type="number"
                              autoComplete="off"
                              value={planConc[tier]}
                              onChange={(e) =>
                                setPlanConc((prev) => ({ ...prev, [tier]: e.target.value }))
                              }
                            />
                          )}
                        </FormField>
                      ))}
                    </div>
                  ) : null}

                  {primaryType === 'image_gen' || primaryType === 'video_gen' ? (
                    <Switch
                      checked={enableOutputModeration}
                      onCheckedChange={setEnableOutputModeration}
                      label="生成成品自动安全复检"
                    />
                  ) : null}

                  {primaryType === 'tts' ? (
                    <Switch
                      checked={allowVoiceFallback}
                      onCheckedChange={setAllowVoiceFallback}
                      label="允许跨渠道回退默认音色"
                    />
                  ) : null}
                </div>
              ),
            },
          ]}
        />
      </div>
    </Drawer>
  );
}
