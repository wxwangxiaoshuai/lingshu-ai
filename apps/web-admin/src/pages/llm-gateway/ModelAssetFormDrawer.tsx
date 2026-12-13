import { useEffect, useState } from 'react';
import {
  CAPABILITY_SOURCE_LABELS,
  MODEL_CAPABILITY_LABELS,
  MODEL_LOCKED_FIELD_LABELS,
  MODEL_PROTOCOL_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_PROVIDER_PRESET_LABELS,
  MODEL_TYPE_LABELS,
  MODEL_TYPE_MANIFEST,
  MODEL_TYPES,
  THINKING_MODE_LABELS,
  type ModelCapability,
  type ModelConfigFieldManifest,
  type ModelLockedField,
  type ModelType,
  type ModelWireProtocol,
  type ThinkingMode,
  type TtsVoiceEntry,
} from '@lingshu/shared/model-runtime';
import { normalizeLlmCapabilitiesWithThinking } from '@lingshu/shared';
import {
  Accordion,
  Button,
  Checkbox,
  Drawer,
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
  type AdminModelProviderDto,
  type ModelPresetSpecDto,
  type UnifiedVendorCatalogDto,
} from '../../api/model-gateway-api';
import { extractAssetImpactError, type AssetImpactGuardState } from './AssetImpactGuardModal';
import { BpsMultiplierEditor } from './BpsMultiplierEditor';
import { VoiceCatalogEditor } from './VoiceCatalogEditor';

export interface ModelAssetFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly providers: readonly AdminModelProviderDto[];
  readonly catalog?: UnifiedVendorCatalogDto | null;
  readonly defaultProviderId?: string;
  readonly lockProvider?: boolean;
  readonly editingModel: AdminModelAssetDto | null;
  readonly onSaved: () => void;
  readonly onImpactGuard?: (guard: AssetImpactGuardState) => void;
}

const MODEL_ID_PLACEHOLDERS: Record<ModelType, string> = {
  llm: '如 deepseek-chat / glm-4.5-air…',
  embedding: '如 embedding-3 / text-embedding-v3…',
  rerank: '如 gte-rerank / bge-reranker-v2-m3…',
  ocr: '如 glm-ocr / paddle-ocr-v3…',
  moderation: '如 omni-moderation-latest / aliyun-green…',
  image_gen: '如 wan2.1-t2i / doubao-seedream-3.0 / gpt-image-1…',
  video_gen: '如 wan2.7-i2v / doubao-seedance-1.0 / cogvideox-3…',
  asr: '如 paraformer-v2 / whisper-1 / faster-whisper-large-v3…',
  tts: '如 cosyvoice-v3-flash / qwen3-tts-flash / tts-1…',
  realtime_voice: '如 qwen-omni-realtime / gpt-4o-realtime…',
  jev: '如 bge-reranker-v2-m3 / jina-embeddings-v3…',
};

const MODEL_NAME_PLACEHOLDERS: Record<ModelType, string> = {
  llm: '如 DeepSeek 对话旗舰 / 智谱视觉模型…',
  embedding: '如 智谱向量检索 v3…',
  rerank: '如 千问文档重排模型…',
  ocr: '如 智谱 GLM-OCR 版面解析…',
  moderation: '如 阿里云图文内容安全…',
  image_gen: '如 千问万相生图 / 方舟 Seedream…',
  video_gen: '如 万相 2.7 视频生成 / 火山 Seedance…',
  asr: '如 千问 Paraformer 语音转写…',
  tts: '如 千问 Qwen-TTS 语音合成…',
  realtime_voice: '如 实时语音对话（预留）…',
  jev: '如 BGE 轻量裁决小模型 / Jina 分类模型…',
};

const BPS_KEYS_BY_FIELD: Record<string, ReadonlyArray<{ readonly key: string; readonly label: string }>> = {
  qualityMultipliers: [
    { key: 'standard', label: '标准画质' },
    { key: 'hd', label: '高清画质' },
    { key: 'ultra', label: '超清画质' },
  ],
  resolutionMultipliers: [
    { key: '480p', label: '480P' },
    { key: '720p', label: '720P' },
    { key: '1080p', label: '1080P' },
  ],
};

function buildInitialFieldTexts(
  modelType: ModelType,
  rawConfig?: Record<string, unknown>,
): Record<string, string> {
  const manifest = MODEL_TYPE_MANIFEST[modelType];
  const result: Record<string, string> = {};
  for (const field of manifest.fields) {
    if (field.widget === 'boolean' || field.widget === 'bps_map' || field.widget === 'voice_catalog') continue;
    const val = rawConfig && rawConfig[field.key] !== undefined ? rawConfig[field.key] : field.defaultValue;
    if (Array.isArray(val)) {
      result[field.key] = val.join(', ');
    } else if (val !== undefined && val !== null) {
      result[field.key] = String(val);
    } else {
      result[field.key] = '';
    }
  }
  return result;
}

function parseFieldTextsToConfig(
  fields: readonly ModelConfigFieldManifest[],
  fieldTexts: Record<string, string>,
  boolFields: Record<string, boolean>,
  bpsFields: Record<string, Record<string, number>>,
  voiceCatalog: readonly TtsVoiceEntry[],
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.widget === 'boolean') {
      config[field.key] = Boolean(boolFields[field.key] ?? field.defaultValue ?? false);
      continue;
    }
    if (field.widget === 'bps_map') {
      config[field.key] = bpsFields[field.key] ?? field.defaultValue ?? {};
      continue;
    }
    if (field.widget === 'voice_catalog') {
      config[field.key] = [...voiceCatalog];
      continue;
    }
    const raw = (fieldTexts[field.key] ?? '').trim();
    if (!raw && !field.required) continue;
    if (field.widget === 'number') {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isNaN(parsed)) {
        throw new Error(`「${field.label}」必须为有效整数`);
      }
      config[field.key] = parsed;
    } else if (field.widget === 'number_list') {
      const nums = raw
        .split(/[,，\s]+/)
        .map((s) => Number.parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n));
      if (nums.length === 0) {
        throw new Error(`「${field.label}」至少填写一个有效数值`);
      }
      config[field.key] = nums;
    } else if (field.widget === 'string_list') {
      const items = raw
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (items.length === 0) {
        throw new Error(`「${field.label}」至少填写一项`);
      }
      config[field.key] = items;
    } else {
      config[field.key] = raw;
    }
  }
  return config;
}

const LLM_COMMON_CAPS: readonly { readonly cap: ModelCapability; readonly desc: string }[] = [
  { cap: 'chat', desc: '基础对话与文本生成' },
  { cap: 'vision', desc: '识图、截图与图文理解' },
  { cap: 'audio_in', desc: '原生音频输入理解' },
  { cap: 'video_in', desc: '原生视频输入理解' },
  { cap: 'file_in', desc: '原生文档输入理解' },
  { cap: 'tool_use', desc: 'Agent 工具调用与函数编排' },
];

const LLM_ADVANCED_CAPS: readonly { readonly cap: ModelCapability; readonly desc: string }[] = [
  { cap: 'structured', desc: '稳定输出严格 JSON 结构' },
  { cap: 'logprobs', desc: '置信度打分与校准（JEV）' },
  { cap: 'ocr', desc: '视觉大模型兜底文档解析' },
  { cap: 'moderation', desc: '视觉大模型兜底内容安全复检' },
  { cap: 'jev', desc: '作为轻量裁决路由的兜底大模型' },
];

const THINKING_MODE_OPTIONS: readonly { readonly value: ThinkingMode; readonly label: string }[] = [
  { value: 'none', label: THINKING_MODE_LABELS.none },
  { value: 'toggleable', label: THINKING_MODE_LABELS.toggleable },
  { value: 'always_on', label: THINKING_MODE_LABELS.always_on },
];

function resolveAllowedModelTypesForProvider(
  provider: AdminModelProviderDto | undefined,
  catalog: UnifiedVendorCatalogDto | null | undefined,
): readonly ModelType[] {
  if (!provider) return MODEL_TYPES;
  if (provider.preset === 'custom') {
    const p = provider.customProtocol;
    return p ? MODEL_PROTOCOL_MANIFEST[p].allowedModelTypes : MODEL_TYPES;
  }
  const domains = catalog?.[provider.preset]?.domains;
  const overrideDomains = Object.entries(provider.capabilityOverrides ?? {})
    .filter(([, cfg]) => Boolean(cfg?.protocol))
    .map(([d]) => d as ModelType);
  if (!domains) return MODEL_TYPES;
  const list = Array.from(new Set<ModelType>([...(Object.keys(domains) as ModelType[]), ...overrideDomains]));
  return list.length > 0 ? list : MODEL_TYPES;
}

function resolveAllowedProtocolsForDomain(
  provider: AdminModelProviderDto | undefined,
  catalog: UnifiedVendorCatalogDto | null | undefined,
  modelType: ModelType,
): readonly ModelWireProtocol[] {
  if (!provider || provider.preset === 'custom') return [];
  return catalog?.[provider.preset]?.domains[modelType]?.allowedProtocols ?? [];
}

/** 按常见厂商模型 ID 前缀自动推断推荐 LLM 能力 */
function inferLlmCapabilitiesFromVendorId(raw: string): ModelCapability[] {
  const id = raw.trim().toLowerCase();
  const inferred = new Set<ModelCapability>(['chat', 'structured']);
  if (id.includes('reasoner') || id.includes('r1') || id.includes('qwq') || id.includes('thinking') || id.includes('o1') || id.includes('o3')) {
    inferred.add('reasoning');
  }
  if (id.includes('vl') || id.includes('vision') || id.includes('4v') || id.includes('4o') || id.includes('omni') || id.includes('gemini')) {
    inferred.add('vision');
    inferred.add('ocr');
  }
  if (id.includes('deepseek-chat') || id.includes('qwen') || id.includes('glm-4') || id.includes('kimi') || id.includes('gpt') || id.includes('claude')) {
    inferred.add('tool_use');
  }
  return [...inferred];
}

/** 978/967 模型资产注册 / 编辑抽屉：核心/高级规格分级披露 + 能力勾选收敛 */
export function ModelAssetFormDrawer(props: ModelAssetFormDrawerProps) {
  const isEdit = Boolean(props.editingModel);
  const [providerId, setProviderId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [modelType, setModelType] = useState<ModelType>('llm');
  const [thinkingMode, setThinkingMode] = useState<ThinkingMode>('none');
  const [protocolOverride, setProtocolOverride] = useState<string>('');
  const [unlockingField, setUnlockingField] = useState<ModelLockedField | null>(null);
  const [caps, setCaps] = useState<ModelCapability[]>(['chat', 'structured']);
  const [capsManuallyTouched, setCapsManuallyTouched] = useState(false);
  const [fieldTexts, setFieldTexts] = useState<Record<string, string>>(() => buildInitialFieldTexts('llm'));
  const [boolFields, setBoolFields] = useState<Record<string, boolean>>({});
  const [bpsFields, setBpsFields] = useState<Record<string, Record<string, number>>>({});
  const [voiceCatalog, setVoiceCatalog] = useState<TtsVoiceEntry[]>([]);
  const [presetSpecs, setPresetSpecs] = useState<readonly ModelPresetSpecDto[]>([]);
  const [matchedPresetLabel, setMatchedPresetLabel] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function hydrateStructuredFields(type: ModelType, raw?: Record<string, unknown>) {
    const nextBools: Record<string, boolean> = {};
    const nextBps: Record<string, Record<string, number>> = {};
    let nextVoices: TtsVoiceEntry[] = [];
    for (const f of MODEL_TYPE_MANIFEST[type].fields) {
      const val = raw && raw[f.key] !== undefined ? raw[f.key] : f.defaultValue;
      if (f.widget === 'boolean') nextBools[f.key] = Boolean(val);
      if (f.widget === 'bps_map' && val && typeof val === 'object') {
        nextBps[f.key] = { ...(val as Record<string, number>) };
      }
      if (f.widget === 'voice_catalog' && Array.isArray(val)) {
        nextVoices = [...(val as TtsVoiceEntry[])];
      }
    }
    setBoolFields(nextBools);
    setBpsFields(nextBps);
    setVoiceCatalog(nextVoices);
  }

  useEffect(() => {
    if (!props.open || presetSpecs.length > 0) return;
    void adminModelGatewayApi.getMeta().then((m) => setPresetSpecs(m.modelPresetSpecs)).catch(() => undefined);
  }, [props.open, presetSpecs.length]);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setMatchedPresetLabel(null);
    setCapsManuallyTouched(false);
    const m = props.editingModel;
    if (m) {
      setProviderId(m.providerId);
      setVendorId(m.providerModelId);
      setDisplayName(m.displayName);
      setModelType(m.modelType);
      setThinkingMode(m.thinkingMode);
      setProtocolOverride(m.protocolOverride ?? '');
      setCaps([...m.capabilities]);
      const rawCfg = m.configJson as unknown as Record<string, unknown>;
      setFieldTexts(buildInitialFieldTexts(m.modelType, rawCfg));
      hydrateStructuredFields(m.modelType, rawCfg);
    } else {
      const initProvId = props.defaultProviderId || props.providers[0]?.id || '';
      const initProv = props.providers.find((p) => p.id === initProvId);
      const allowedTypes = resolveAllowedModelTypesForProvider(initProv, props.catalog);
      const firstType = allowedTypes[0] ?? 'llm';
      setProviderId(initProvId);
      setVendorId('');
      setDisplayName('');
      setModelType(firstType);
      setThinkingMode('none');
      setProtocolOverride('');
      setCaps([...MODEL_TYPE_MANIFEST[firstType].defaultCapabilities]);
      setFieldTexts(buildInitialFieldTexts(firstType));
      hydrateStructuredFields(firstType);
    }
  }, [props.open, props.editingModel, props.defaultProviderId, props.providers, props.catalog]);

  const selectedProvider = props.providers.find((p) => p.id === providerId);
  const allowedModelTypes = resolveAllowedModelTypesForProvider(selectedProvider, props.catalog);
  const allowedProtocols = resolveAllowedProtocolsForDomain(selectedProvider, props.catalog, modelType);
  const isSingleTypeLocked = allowedModelTypes.length === 1;

  function applyModelType(nextType: ModelType) {
    setModelType(nextType);
    setCaps([...MODEL_TYPE_MANIFEST[nextType].defaultCapabilities]);
    setFieldTexts(buildInitialFieldTexts(nextType));
    hydrateStructuredFields(nextType);
    setMatchedPresetLabel(null);
  }

  function handleVendorIdChange(nextVal: string) {
    setVendorId(nextVal);
    if (isEdit) return;
    const normalized = nextVal.trim().toLowerCase();
    if (!normalized) {
      setMatchedPresetLabel(null);
      return;
    }
    const matched = presetSpecs.find(
      (s) =>
        s.modelType === modelType &&
        s.modelIdPrefixes.some((p) => normalized.startsWith(p)),
    );
    if (matched) {
      setFieldTexts(buildInitialFieldTexts(modelType, matched.config));
      hydrateStructuredFields(modelType, matched.config);
      setMatchedPresetLabel(`已自动匹配 ${matched.vendorLabel} 预设规格`);
    } else {
      setMatchedPresetLabel(null);
    }
    if (modelType === 'llm' && !capsManuallyTouched) {
      setCaps(inferLlmCapabilitiesFromVendorId(normalized));
    }
  }

  function handleProviderChange(nextProviderId: string) {
    setProviderId(nextProviderId);
    setProtocolOverride('');
    const nextProv = props.providers.find((p) => p.id === nextProviderId);
    if (!nextProv) return;
    const allowed = resolveAllowedModelTypesForProvider(nextProv, props.catalog);
    if (!allowed.includes(modelType)) {
      applyModelType(allowed[0] ?? 'llm');
    }
  }

  function handleThinkingModeChange(next: ThinkingMode) {
    setThinkingMode(next);
    if (modelType === 'llm') {
      setCaps((prev) => {
        const normalized = normalizeLlmCapabilitiesWithThinking(prev, next);
        // BR-03：切换为始终思考时自动剔除轻量裁决能力
        return next === 'always_on' ? normalized.filter((c) => c !== 'jev') : normalized;
      });
    }
  }

  async function handleUnlockField(field: ModelLockedField) {
    if (!props.editingModel || unlockingField) return;
    setUnlockingField(field);
    try {
      await adminModelGatewayApi.updateModel(props.editingModel.id, { unlockFields: [field] });
      toast.success(`已解除「${MODEL_LOCKED_FIELD_LABELS[field]}」人工锁定`);
      props.onSaved();
      props.onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '解除人工锁定失败');
    } finally {
      setUnlockingField(null);
    }
  }

  const manifest = MODEL_TYPE_MANIFEST[modelType];
  const basicFields = manifest.fields.filter((f) => f.fieldGroup !== 'advanced');
  const advancedFields = manifest.fields.filter((f) => f.fieldGroup === 'advanced');
  const hasCustomAdvanced =
    isEdit &&
    advancedFields.some((f) => {
      const raw = (props.editingModel?.configJson as unknown as Record<string, unknown>)?.[f.key];
      return raw !== undefined && JSON.stringify(raw) !== JSON.stringify(f.defaultValue);
    });

  function renderConfigField(field: ModelConfigFieldManifest) {
    const fullWidth = field.widget === 'bps_map' || field.widget === 'voice_catalog';
    return (
      <div key={field.key} className={fullWidth ? 'sm:col-span-2' : undefined}>
        <FormField label={field.label} id={`mod-cfg-${field.key}`} tooltip={field.helpText}>
          {(c) =>
            field.widget === 'boolean' ? (
              <div className="pt-1">
                <Switch
                  checked={Boolean(boolFields[field.key] ?? field.defaultValue ?? false)}
                  onCheckedChange={(checked) =>
                    setBoolFields((prev) => ({ ...prev, [field.key]: checked }))
                  }
                  label={boolFields[field.key] ? '已开启' : '未开启'}
                />
              </div>
            ) : field.widget === 'bps_map' ? (
              <BpsMultiplierEditor
                value={bpsFields[field.key] ?? {}}
                keys={BPS_KEYS_BY_FIELD[field.key] ?? [{ key: 'standard', label: '标准' }]}
                onChange={(next) => setBpsFields((prev) => ({ ...prev, [field.key]: next }))}
              />
            ) : field.widget === 'voice_catalog' ? (
              <VoiceCatalogEditor value={voiceCatalog} onChange={setVoiceCatalog} />
            ) : field.widget === 'select' && field.options ? (
              <SelectInput
                {...c}
                value={fieldTexts[field.key] ?? ''}
                onValueChange={(val) => setFieldTexts((prev) => ({ ...prev, [field.key]: val }))}
                options={[...field.options]}
              />
            ) : (
              <TextInput
                {...c}
                name={`cfg_${field.key}`}
                type={field.widget === 'number' ? 'number' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={fieldTexts[field.key] ?? ''}
                onChange={(e) => setFieldTexts((prev) => ({ ...prev, [field.key]: e.target.value }))}
                placeholder={field.placeholder ?? ''}
              />
            )
          }
        </FormField>
      </div>
    );
  }

  function toggleCap(cap: ModelCapability, checked: boolean) {
    setCapsManuallyTouched(true);
    setCaps((prev) =>
      checked ? (prev.includes(cap) ? prev : [...prev, cap]) : prev.length > 1 ? prev.filter((x) => x !== cap) : prev,
    );
  }

  async function handleSubmit() {
    if (submitting) return;
    setError(null);

    let configJson: Record<string, unknown>;
    try {
      configJson = parseFieldTextsToConfig(manifest.fields, fieldTexts, boolFields, bpsFields, voiceCatalog);
    } catch (err) {
      setError(err instanceof Error ? err.message : '参数格式不正确');
      return;
    }

    setSubmitting(true);
    try {
      const normalizedCaps =
        modelType === 'llm' ? normalizeLlmCapabilitiesWithThinking(caps, thinkingMode) : caps;
      const protoOverridePayload = protocolOverride ? (protocolOverride as ModelWireProtocol) : null;
      if (isEdit && props.editingModel) {
        await adminModelGatewayApi.updateModel(props.editingModel.id, {
          displayName: displayName.trim(),
          protocolOverride: protoOverridePayload,
          capabilities: normalizedCaps,
          ...(modelType === 'llm' ? { thinkingMode } : {}),
          configJson,
        });
        toast.success('模型配置已更新');
      } else {
        await adminModelGatewayApi.createModel({
          providerId,
          providerModelId: vendorId.trim(),
          displayName: displayName.trim(),
          modelType,
          protocolOverride: protoOverridePayload,
          capabilities: normalizedCaps,
          ...(modelType === 'llm' ? { thinkingMode } : {}),
          configJson,
        });
        toast.success('模型资产已注册，请继续原位配置单价');
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      const guard = extractAssetImpactError(err, '无法移除能力标签或修改思考模式');
      if (guard && props.onImpactGuard) {
        props.onImpactGuard(guard);
        return;
      }
      setError(err instanceof Error ? err.message : isEdit ? '更新模型配置失败' : '手动注册模型失败');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="sm"
      title={isEdit ? `编辑模型 · ${props.editingModel?.displayName}` : '注册模型资产'}
      description={
        isEdit
          ? `模型标识 ${props.editingModel?.modelKey} 与模型类型已只读锁定，可维护专属配置与能力标签`
          : '先选择所属渠道，系统将按渠道协议自动限定可选模型类型并展开对应参数'
      }
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存更改' : '确认注册'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        {isEdit && props.editingModel ? (
          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Text size="label" tone="muted">
                    元数据来源：
                  </Text>
                  <Tag tone={props.editingModel.capabilitySource === 'probed' ? 'green' : 'blue'}>
                    {CAPABILITY_SOURCE_LABELS[props.editingModel.capabilitySource]}
                  </Tag>
                </div>
                {props.editingModel.lastProbedAt ? (
                  <Text size="label" tone="muted">
                    最近实测：{new Date(props.editingModel.lastProbedAt).toLocaleString('zh-CN')}
                  </Text>
                ) : null}
              </div>
              {props.editingModel.lockedFields.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Text size="label" tone="muted">
                    人工锁定（不被发现与探针覆盖）：
                  </Text>
                  {props.editingModel.lockedFields.map((f) => (
                    <Button
                      key={f}
                      variant="text"
                      size="sm"
                      loading={unlockingField === f}
                      onClick={() => void handleUnlockField(f)}
                    >
                      解锁{MODEL_LOCKED_FIELD_LABELS[f]}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          </Surface>
        ) : null}

        {!isEdit ? (
          <FormField
            label="所属厂商账号"
            id="mod-prv"
            tooltip="选择统一厂商账号后，下方会自动展示该厂商支持的能力域。"
          >
            {(c) => (
              <SelectInput
                {...c}
                disabled={Boolean(props.lockProvider)}
                value={providerId}
                onValueChange={handleProviderChange}
                options={props.providers.map((p) => ({
                  value: p.id,
                  label: `${p.displayName}（${MODEL_PROVIDER_PRESET_LABELS[p.preset]}）`,
                }))}
              />
            )}
          </FormField>
        ) : null}

        {allowedProtocols.length > 1 ? (
          <FormField
            label="单模型协议覆写（可选）"
            id="mod-proto-ov"
            description="留空时继承厂商能力域默认协议"
          >
            {(c) => (
              <SelectInput
                {...c}
                value={protocolOverride || '__default__'}
                onValueChange={(v) => setProtocolOverride(v === '__default__' ? '' : v)}
                options={[
                  { value: '__default__', label: '继承厂商默认协议' },
                  ...allowedProtocols.map((p) => ({
                    value: p,
                    label: `${MODEL_PROTOCOL_LABELS[p]} (${p})`,
                  })),
                ]}
              />
            )}
          </FormField>
        ) : null}

        <FormField
          label="模型主类型"
          id="mod-type"
          tooltip={
            isSingleTypeLocked
              ? `当前渠道协议专用于「${MODEL_TYPE_LABELS[allowedModelTypes[0]!]}」模型，已自动锁定。`
              : '决定模型唯一前缀与计费/参数形态；创建后只读锁定。'
          }
        >
          {(c) => (
            <SelectInput
              {...c}
              disabled={isEdit || isSingleTypeLocked}
              value={modelType}
              onValueChange={(v) => applyModelType(v as ModelType)}
              options={allowedModelTypes.map((t) => ({ value: t, label: MODEL_TYPE_LABELS[t] }))}
            />
          )}
        </FormField>

        {!isEdit ? (
          <FormField label="厂商原生模型 ID" id="mod-vid" description={matchedPresetLabel ?? undefined}>
            {(c) => (
              <TextInput
                {...c}
                name="providerModelId"
                autoComplete="off"
                spellCheck={false}
                value={vendorId}
                onChange={(e) => handleVendorIdChange(e.target.value)}
                placeholder={MODEL_ID_PLACEHOLDERS[modelType]}
              />
            )}
          </FormField>
        ) : null}

        <FormField label="模型展示名称" id="mod-dname">
          {(c) => (
            <TextInput
              {...c}
              name="displayName"
              autoComplete="off"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={MODEL_NAME_PLACEHOLDERS[modelType]}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {basicFields.map((field) => renderConfigField(field))}
        </div>

        {advancedFields.length > 0 ? (
          <Accordion
            type="single"
            collapsible
            items={[
              {
                value: 'advanced-specs',
                title: '高级规格参数',
                meta: hasCustomAdvanced ? <Tag tone="wathet">已自定义</Tag> : '可选',
                content: (
                  <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                    {advancedFields.map((field) => renderConfigField(field))}
                  </div>
                ),
              },
            ]}
          />
        ) : null}

        <div className="space-y-3">
          {manifest.allowedCapabilities.length === 1 ? (
            <div className="flex items-center gap-2">
              <Text size="label" weight="medium">
                模型主能力
              </Text>
              <Tag tone="wathet">{MODEL_CAPABILITY_LABELS[manifest.allowedCapabilities[0]!]}</Tag>
            </div>
          ) : modelType === 'llm' ? (
            <>
              <div className="space-y-1.5">
                <Text size="label" weight="medium">
                  深度思考模式
                </Text>
                <SegmentedControl
                  aria-label="模型深度思考模式"
                  value={thinkingMode}
                  onValueChange={(v: string) => handleThinkingModeChange(v as ThinkingMode)}
                  options={[...THINKING_MODE_OPTIONS]}
                />
                <Text as="div" size="label" tone="muted">
                  可开关 / 始终开启将自动携带「深度思考」能力标签，不支持思考将自动移除该标签。
                </Text>
              </div>
              <div className="space-y-2">
                <Text size="label" weight="medium">
                  对话与多模态输入能力
                </Text>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {LLM_COMMON_CAPS.map(({ cap, desc }) => (
                    <div key={cap} className="space-y-0.5">
                      <Checkbox
                        checked={caps.includes(cap)}
                        onCheckedChange={(checked) => toggleCap(cap, Boolean(checked))}
                        label={MODEL_CAPABILITY_LABELS[cap]}
                      />
                      <div className="pl-6">
                        <Text size="label" tone="muted">
                          {desc}
                        </Text>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="space-y-2">
                <Text size="label" weight="medium">
                  进阶与兜底能力
                </Text>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {LLM_ADVANCED_CAPS.map(({ cap, desc }) => {
                    const isJevBlocked = cap === 'jev' && thinkingMode === 'always_on';
                    return (
                      <div key={cap} className="space-y-0.5">
                        <Checkbox
                          checked={isJevBlocked ? false : caps.includes(cap)}
                          disabled={isJevBlocked}
                          onCheckedChange={(checked) => toggleCap(cap, Boolean(checked))}
                          label={MODEL_CAPABILITY_LABELS[cap]}
                        />
                        <div className="pl-6">
                          <Text size="label" tone="muted">
                            {isJevBlocked ? '始终开启深度思考的模型不可勾选轻量裁决' : desc}
                          </Text>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <Text size="label" weight="medium">
                模型具备能力
              </Text>
              <div className="flex flex-wrap gap-3">
                {manifest.allowedCapabilities.map((cap) => (
                  <Checkbox
                    key={cap}
                    checked={caps.includes(cap)}
                    onCheckedChange={(checked) => toggleCap(cap, Boolean(checked))}
                    label={MODEL_CAPABILITY_LABELS[cap]}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Drawer>
  );
}
