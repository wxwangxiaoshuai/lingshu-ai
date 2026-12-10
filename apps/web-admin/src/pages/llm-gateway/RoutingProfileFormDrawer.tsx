import { useEffect, useState } from 'react';
import {
  DEFAULT_AUTO_TIER_RULES,
  DEFAULT_KB_INGEST_PLAN_CONCURRENCY,
  MODEL_CAPABILITIES,
  MODEL_CAPABILITY_LABELS,
  SYSTEM_ROUTING_PROFILE_KEYS,
  inferModelTypeFromCapabilities,
  MODEL_RESOURCE_POOL_LABELS,
  type EmbeddingModelConfig,
  type ModelCapability,
  type ModelResourcePool,
  type PlanConcurrencyMap,
  type RoutingMode,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Divider,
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

export interface RoutingProfileFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProfile: AdminRoutingProfileDto | null;
  readonly models: readonly AdminModelAssetDto[];
  readonly onSaved: () => void;
}

/** 560px 路由策略编排抽屉：支持固定主备与 fast/pro 2 档智能分级 */
export function RoutingProfileFormDrawer(props: RoutingProfileFormDrawerProps) {
  const isEdit = Boolean(props.editingProfile);
  const [profileKey, setProfileKey] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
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
  const [attemptTimeoutMs, setAttemptTimeoutMs] = useState('45000');
  const [totalTimeoutMs, setTotalTimeoutMs] = useState('90000');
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
      setProfileKey(p.profileKey);
      setDisplayName(p.displayName);
      setDescription(p.description);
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
      setAttemptTimeoutMs(String(p.attemptTimeoutMs));
      setTotalTimeoutMs(String(p.totalTimeoutMs));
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
      setAttemptTimeoutMs('45000');
      setTotalTimeoutMs('90000');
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

  const isEmbeddingProfile = requiredCaps.includes('embedding');
  const isConversational = requiredCaps.some((c) => c === 'chat' || c === 'vision' || c === 'reasoning');
  const isBuiltin = Boolean(
    props.editingProfile &&
      (props.editingProfile.profileType === 'system' ||
        (Object.values(SYSTEM_ROUTING_PROFILE_KEYS) as readonly string[]).includes(props.editingProfile.profileKey)),
  );
  const activeModels = props.models.filter((m) => m.status === 'ACTIVE');
  const expectedType = inferModelTypeFromCapabilities(requiredCaps);
  const compatibleModels = activeModels.filter((model) => {
    if (model.modelType !== expectedType) return false;
    if (requiredCaps.includes('vision') && !model.capabilities.includes('vision')) return false;
    return true;
  });
  const modelMap = new Map(props.models.map((m) => [m.modelKey, m]));
  const capabilitySummary = requiredCaps.map((cap) => MODEL_CAPABILITY_LABELS[cap]).join('、');
  function modelChoiceLabel(model: AdminModelAssetDto, primaryKey?: string): string {
    if (primaryKey && model.modelKey === primaryKey) return `${model.displayName}（已选为主模型）`;
    return `${model.displayName}（${model.meterStatus === 'ACTIVE' ? '已生效' : '未配价'}）`;
  }
  const modelOptions = compatibleModels.map((m) => ({
    value: m.modelKey,
    label: modelChoiceLabel(m),
  }));
  const addableFixedOptions = compatibleModels
    .filter((m) => !fixedChain.includes(m.modelKey))
    .map((m) => ({ value: m.modelKey, label: modelChoiceLabel(m) }));
  function incompatibleChainMessage(keys: readonly string[]): string | null {
    const bad = keys.filter((key) => key && !compatibleModels.some((model) => model.modelKey === key));
    if (bad.length === 0) return null;
    const names = bad.map((key) => modelMap.get(key)?.displayName ?? key);
    return `这些模型不具备「${capabilitySummary}」，或尚未启用：${names.join('、')}`;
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
  const fastBackupOptions = buildBackupOptions(fastPrimary);
  const proBackupOptions = buildBackupOptions(proPrimary);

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

  function toggleCap(cap: ModelCapability) {
    setRequiredCaps((prev) =>
      prev.includes(cap) ? (prev.length > 1 ? prev.filter((c) => c !== cap) : prev) : [...prev, cap],
    );
  }

  async function handleSubmit() {
    if (submitting) return;
    setError(null);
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
      const chainErr = incompatibleChainMessage(fixedChain);
      if (chainErr) {
        setError(chainErr);
        return;
      }
    }
    if (routingMode === 'auto_tier') {
      if (fastPrimary && fastBackup && fastBackup !== '__none__' && fastPrimary === fastBackup) {
        setError('极速省钱档的主模型与备选模型不能相同。');
        return;
      }
      if (proPrimary && proBackup && proBackup !== '__none__' && proPrimary === proBackup) {
        setError('旗舰强推理档的主模型与备选模型不能相同。');
        return;
      }
      const tierErr = incompatibleChainMessage(
        [fastPrimary, fastBackup, proPrimary, proBackup].filter((key) => key && key !== '__none__'),
      );
      if (tierErr) {
        setError(tierErr);
        return;
      }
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

      const isMediaProfile = requiredCaps.includes('image_gen') || requiredCaps.includes('video_gen');
      const isTtsProfile = requiredCaps.includes('tts');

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
        attemptTimeoutMs: Math.max(3000, Number.parseInt(attemptTimeoutMs, 10) || 45000),
        totalTimeoutMs: Math.max(5000, Number.parseInt(totalTimeoutMs, 10) || 90000),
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
      size="sm"
      title={isEdit ? `配置路由策略 · ${props.editingProfile?.displayName}` : '新建自定义路由策略'}
      description="保存时强制校验候选模型能力与已生效计价规则，变更在 5 秒内全节点生效"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            保存策略
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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

        <FormField
          label="路由模式"
          id="prf-mode"
          tooltip="固定主备：所有请求按顺序走主备链；2 档智能分级：简单任务走极速省钱档，复杂任务自动升档至旗舰强推理档（极速档全熔断可自动升档兜底，旗舰档故障绝不静默降档）。"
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

        {routingMode === 'fixed' ? (
          <div className="space-y-3">
            <Text size="label" weight="medium">主备模型链（按顺序优先调用，故障自动切备）</Text>
            {embeddingInlineWarning ? <InlineCallout tone="warn">{embeddingInlineWarning}</InlineCallout> : null}
            {fixedChain.length > 0 ? (
              <div className="space-y-2">
                {fixedChain.map((mk, idx) => {
                  const asset = modelMap.get(mk);
                  return (
                    <Surface
                      key={mk}
                      tone="subtle"
                      padding="sm"
                      radius="md"
                      className="flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <Text size="label" weight="medium">
                          {idx === 0 ? '主模型' : `备选 ${idx}`} · {asset?.displayName ?? mk}
                        </Text>
                        <div>
                          <Text size="label" tone="muted" mono>{mk}</Text>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          disabled={idx === 0}
                          onClick={() => moveFixedItem(idx, -1)}
                        >
                          上移
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          disabled={idx === fixedChain.length - 1}
                          onClick={() => moveFixedItem(idx, 1)}
                        >
                          下移
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => setFixedChain((prev) => prev.filter((k) => k !== mk))}
                        >
                          移出
                        </Button>
                      </div>
                    </Surface>
                  );
                })}
              </div>
            ) : null}
            <div className="grid grid-cols-[1fr_auto] items-end gap-2">
              <FormField label="添加模型至路由链" id="prf-add-fixed">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={addModelKey}
                    onValueChange={setAddModelKey}
                    options={addableFixedOptions}
                    placeholder="选择要加入主备链的模型"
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
              <FormField label="极速省钱档 · 主模型" id="prf-fast-1">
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
              <FormField label="极速省钱档 · 备选模型" id="prf-fast-2">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={fastBackup && fastBackup !== fastPrimary ? fastBackup : '__none__'}
                    onValueChange={setFastBackup}
                    options={fastBackupOptions}
                  />
                )}
              </FormField>
              <FormField label="旗舰强推理档 · 主模型" id="prf-pro-1">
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
              <FormField label="旗舰强推理档 · 备选模型" id="prf-pro-2">
                {(c) => (
                  <SelectInput
                    {...c}
                    value={proBackup && proBackup !== proPrimary ? proBackup : '__none__'}
                    onValueChange={setProBackup}
                    options={proBackupOptions}
                  />
                )}
              </FormField>
            </div>
            <FormField
              label="自动升档输入字符阈值"
              id="prf-threshold"
              tooltip="当智能分级未显式指定档位时，日常短文本默认走「极速省钱档」；若单次输入总字数超过此阈值（或包含图片、多工具、深度思考），系统将自动升档路由到「旗舰强推理档」保障效果。"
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

        <div className="space-y-2">
          <Text size="label" weight="medium">这条策略需要的模型能力</Text>
          {isBuiltin ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {requiredCaps.map((cap) => (
                  <Tag key={cap} tone="blue">{MODEL_CAPABILITY_LABELS[cap]}</Tag>
                ))}
              </div>
              <Text as="p" size="label" tone="muted">
                内置策略的能力已固定。候选模型只保留具备这些能力的已启用模型。
              </Text>
            </div>
          ) : (
            <div className="flex flex-wrap gap-3">
              {MODEL_CAPABILITIES.map((cap) => (
                <Checkbox
                  key={cap}
                  checked={requiredCaps.includes(cap)}
                  onCheckedChange={() => toggleCap(cap)}
                  label={MODEL_CAPABILITY_LABELS[cap]}
                />
              ))}
            </div>
          )}
          {compatibleModels.length === 0 ? (
            <InlineCallout tone="warn">
              还没有具备「{capabilitySummary}」的已启用模型。请先到模型渠道启用一个，再加入这条策略。
            </InlineCallout>
          ) : (
            <Text as="p" size="label" tone="muted">
              当前可选 {compatibleModels.length} 个模型。
            </Text>
          )}
        </div>

        {isEmbeddingProfile ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label="向量固定输出维度"
              id="prf-emb-dim"
              tooltip="所有主备向量模型必须支持此维度，运行时逐条强校验防止向量空间损坏。"
            >
              {(c) => (
                <TextInput
                  {...c}
                  name="embeddingDimensions"
                  type="number"
                  autoComplete="off"
                  value={embeddingDimensions}
                  onChange={(e) => setEmbeddingDimensions(e.target.value)}
                  placeholder="如 1024 或 1536…"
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

        <FormField
          label="资源隔离通道"
          id="prf-pool"
          tooltip="知识库入库专用通道与在线实时对话彻底隔离，并按商家订阅套餐分档控制单租户并发上限。"
        >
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

        {requiredCaps.includes('image_gen') || requiredCaps.includes('video_gen') ? (
          <div className="space-y-1">
            <Switch
              checked={enableOutputModeration}
              onCheckedChange={setEnableOutputModeration}
              label="生成成品自动安全复检"
            />
            <Text size="label" tone="muted">
              开启后，生成的图片与视频封面在交付前自动经过内容安全复检，命中高风险自动拦截。
            </Text>
          </div>
        ) : null}

        {requiredCaps.includes('tts') ? (
          <div className="space-y-1">
            <Switch
              checked={allowVoiceFallback}
              onCheckedChange={setAllowVoiceFallback}
              label="允许跨渠道回退默认音色"
            />
            <Text size="label" tone="muted">
              关闭时，指定音色在主渠道失败后不会静默切换为其他渠道默认音色，避免声音突变。
            </Text>
          </div>
        ) : null}

        {poolOverride === 'kb_ingest' || poolOverride === 'media_async' ? (
          <div className="space-y-2">
            <Text size="label" weight="medium">
              {poolOverride === 'media_async'
                ? '按订阅套餐分档并发上限（单租户同时在途媒资异步任务数）'
                : '按订阅套餐分档并发上限（单租户同时入库任务数）'}
            </Text>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(['TRIAL', 'LITE', 'PRO', 'ENTERPRISE'] as const).map((tier) => (
                <FormField
                  key={tier}
                  label={
                    tier === 'TRIAL'
                      ? '体验版'
                      : tier === 'LITE'
                        ? '轻量版'
                        : tier === 'PRO'
                          ? '专业版'
                          : '企业版'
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
                      onChange={(e) => setPlanConc((prev) => ({ ...prev, [tier]: e.target.value }))}
                    />
                  )}
                </FormField>
              ))}
            </div>
          </div>
        ) : null}

        <Divider />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FormField
            label="默认最大输出长度"
            id="prf-max-out"
            tooltip="单次回复允许生成的最大 Token 数；运行时取策略默认、调用方覆写与模型自身上限的最小值。"
          >
            {(c) => <TextInput {...c} name="defaultMaxOutputTokens" autoComplete="off" type="number" value={defaultMaxOut} onChange={(e) => setDefaultMaxOut(e.target.value)} />}
          </FormField>
          <FormField
            label="单次超时（ms）"
            id="prf-attempt-to"
            tooltip="单次模型调用或流式首字等待的最长超时时间（毫秒）。流式开始输出后按 45 秒分片空闲计时，不会误杀正在持续生成的长回复。"
          >
            {(c) => <TextInput {...c} name="attemptTimeoutMs" autoComplete="off" type="number" value={attemptTimeoutMs} onChange={(e) => setAttemptTimeoutMs(e.target.value)} />}
          </FormField>
          <FormField
            label="总预算超时（ms）"
            id="prf-total-to"
            tooltip="包含主备故障切换在内的整次请求最大总等待预算（毫秒），防止多备模型串联导致响应时间失控。"
          >
            {(c) => <TextInput {...c} name="totalTimeoutMs" autoComplete="off" type="number" value={totalTimeoutMs} onChange={(e) => setTotalTimeoutMs(e.target.value)} />}
          </FormField>
        </div>
      </div>
    </Drawer>
  );
}
