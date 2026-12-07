import { useEffect, useState } from 'react';
import {
  MODEL_CAPABILITY_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  MODEL_TYPE_MANIFEST,
  MODEL_TYPES,
  type ModelCapability,
  type ModelConfigFieldManifest,
  type ModelType,
  type TtsVoiceEntry,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Drawer,
  FormField,
  InlineCallout,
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
  type AdminModelProviderDto,
  type ModelPresetSpecDto,
} from '../../api/model-gateway-api';
import { BpsMultiplierEditor } from './BpsMultiplierEditor';
import { VoiceCatalogEditor } from './VoiceCatalogEditor';

export interface ModelAssetFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly providers: readonly AdminModelProviderDto[];
  readonly defaultProviderId?: string;
  readonly lockProvider?: boolean;
  readonly editingModel: AdminModelAssetDto | null;
  readonly onSaved: () => void;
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
};

const MODEL_NAME_PLACEHOLDERS: Record<ModelType, string> = {
  llm: '如 DeepSeek 对话旗舰 / 智谱视觉模型…',
  embedding: '如 智谱向量检索 v3…',
  rerank: '如 百炼文档重排模型…',
  ocr: '如 智谱 GLM-OCR 版面解析…',
  moderation: '如 阿里云图文内容安全…',
  image_gen: '如 阿里云百炼万相生图 / 方舟 Seedream…',
  video_gen: '如 万相 2.7 视频生成 / 火山 Seedance…',
  asr: '如 百炼 Paraformer 语音转写…',
  tts: '如 百炼 Qwen-TTS 语音合成…',
  realtime_voice: '如 实时语音对话（预留）…',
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

/** 978 模型资产注册 / 编辑抽屉：渠道协议自动限定可选模型类型，MODEL_TYPE_MANIFEST 动态渲染专属参数 */
export function ModelAssetFormDrawer(props: ModelAssetFormDrawerProps) {
  const isEdit = Boolean(props.editingModel);
  const [providerId, setProviderId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [modelType, setModelType] = useState<ModelType>('llm');
  const [caps, setCaps] = useState<ModelCapability[]>(['chat', 'structured']);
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
    const m = props.editingModel;
    if (m) {
      setProviderId(m.providerId);
      setVendorId(m.providerModelId);
      setDisplayName(m.displayName);
      setModelType(m.modelType);
      setCaps([...m.capabilities]);
      const rawCfg = m.configJson as unknown as Record<string, unknown>;
      setFieldTexts(buildInitialFieldTexts(m.modelType, rawCfg));
      hydrateStructuredFields(m.modelType, rawCfg);
    } else {
      const initProvId = props.defaultProviderId || props.providers[0]?.id || '';
      const initProv = props.providers.find((p) => p.id === initProvId);
      const allowedTypes = initProv
        ? MODEL_PROTOCOL_MANIFEST[initProv.protocol].allowedModelTypes
        : MODEL_TYPES;
      const firstType = allowedTypes[0] ?? 'llm';
      setProviderId(initProvId);
      setVendorId('');
      setDisplayName('');
      setModelType(firstType);
      setCaps([...MODEL_TYPE_MANIFEST[firstType].defaultCapabilities]);
      setFieldTexts(buildInitialFieldTexts(firstType));
      hydrateStructuredFields(firstType);
    }
  }, [props.open, props.editingModel, props.defaultProviderId, props.providers]);

  const selectedProvider = props.providers.find((p) => p.id === providerId);
  const protocolSpec = selectedProvider ? MODEL_PROTOCOL_MANIFEST[selectedProvider.protocol] : null;
  const allowedModelTypes = protocolSpec ? protocolSpec.allowedModelTypes : MODEL_TYPES;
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
        (!s.protocols || !selectedProvider || s.protocols.includes(selectedProvider.protocol)) &&
        s.modelIdPrefixes.some((p) => normalized.startsWith(p)),
    );
    if (matched) {
      setFieldTexts(buildInitialFieldTexts(modelType, matched.config));
      hydrateStructuredFields(modelType, matched.config);
      setMatchedPresetLabel(`已自动匹配 ${matched.vendorLabel} 预设规格`);
    } else {
      setMatchedPresetLabel(null);
    }
  }

  function handleProviderChange(nextProviderId: string) {
    setProviderId(nextProviderId);
    const nextProv = props.providers.find((p) => p.id === nextProviderId);
    if (!nextProv) return;
    const allowed = MODEL_PROTOCOL_MANIFEST[nextProv.protocol].allowedModelTypes;
    if (!allowed.includes(modelType)) {
      applyModelType(allowed[0] ?? 'llm');
    }
  }

  const manifest = MODEL_TYPE_MANIFEST[modelType];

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
      if (isEdit && props.editingModel) {
        await adminModelGatewayApi.updateModel(props.editingModel.id, {
          displayName: displayName.trim(),
          capabilities: caps,
          configJson,
        });
        toast.success('模型配置已更新');
      } else {
        await adminModelGatewayApi.createModel({
          providerId,
          providerModelId: vendorId.trim(),
          displayName: displayName.trim(),
          modelType,
          capabilities: caps,
          configJson,
        });
        toast.success('模型资产已注册，请继续原位配置单价');
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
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

        {!isEdit ? (
          <FormField
            label="所属渠道"
            id="mod-prv"
            tooltip="渠道决定接口通信协议；选择渠道后，下方会自动过滤该渠道支持的模型类型。"
          >
            {(c) => (
              <SelectInput
                {...c}
                disabled={Boolean(props.lockProvider)}
                value={providerId}
                onValueChange={handleProviderChange}
                options={props.providers.map((p) => ({
                  value: p.id,
                  label: `${p.displayName}（${MODEL_PROTOCOL_MANIFEST[p.protocol].groupLabel}）`,
                }))}
              />
            )}
          </FormField>
        ) : null}

        {protocolSpec && !isEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone="wathet">{protocolSpec.label}</Tag>
            <Text size="label" tone="muted">
              支持类型：{allowedModelTypes.map((t) => MODEL_TYPE_LABELS[t]).join(' / ')}
            </Text>
          </div>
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
          {manifest.fields.map((field) => {
            const fullWidth = field.widget === 'bps_map' || field.widget === 'voice_catalog';
            return (
              <div key={field.key} className={fullWidth ? 'sm:col-span-2' : undefined}>
                <FormField
                  label={field.label}
                  id={`mod-cfg-${field.key}`}
                  tooltip={field.helpText}
                >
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
          })}
        </div>

        <div className="space-y-2">
          <Text size="label" weight="medium">
            {manifest.allowedCapabilities.length > 1
              ? '模型具备能力（可多选，如视觉大模型可兼勾「文档解析 / 内容审核」作兜底）'
              : '模型主能力'}
          </Text>
          <div className="flex flex-wrap gap-3">
            {manifest.allowedCapabilities.map((cap) => (
              <Checkbox
                key={cap}
                disabled={manifest.allowedCapabilities.length === 1}
                checked={caps.includes(cap)}
                onCheckedChange={(checked) =>
                  setCaps((prev) =>
                    checked ? [...prev, cap] : prev.length > 1 ? prev.filter((x) => x !== cap) : prev,
                  )
                }
                label={MODEL_CAPABILITY_LABELS[cap]}
              />
            ))}
          </div>
        </div>
      </div>
    </Drawer>
  );
}
