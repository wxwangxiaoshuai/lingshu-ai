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
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminModelProviderDto,
} from '../../api/model-gateway-api';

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
};

const MODEL_NAME_PLACEHOLDERS: Record<ModelType, string> = {
  llm: '如 DeepSeek 对话旗舰 / 智谱视觉模型…',
  embedding: '如 智谱向量检索 v3…',
  rerank: '如 百炼文档重排模型…',
  ocr: '如 智谱 GLM-OCR 版面解析…',
  moderation: '如 阿里云图文内容安全…',
};

function buildInitialFieldTexts(
  modelType: ModelType,
  rawConfig?: Record<string, unknown>,
): Record<string, string> {
  const manifest = MODEL_TYPE_MANIFEST[modelType];
  const result: Record<string, string> = {};
  for (const field of manifest.fields) {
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
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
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
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    const m = props.editingModel;
    if (m) {
      setProviderId(m.providerId);
      setVendorId(m.providerModelId);
      setDisplayName(m.displayName);
      setModelType(m.modelType);
      setCaps([...m.capabilities]);
      setFieldTexts(buildInitialFieldTexts(m.modelType, m.configJson as unknown as Record<string, unknown>));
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
      configJson = parseFieldTextsToConfig(manifest.fields, fieldTexts);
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
          <FormField label="厂商原生模型 ID" id="mod-vid">
            {(c) => (
              <TextInput
                {...c}
                name="providerModelId"
                autoComplete="off"
                spellCheck={false}
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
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
          {manifest.fields.map((field) => (
            <FormField
              key={field.key}
              label={field.label}
              id={`mod-cfg-${field.key}`}
              tooltip={field.helpText}
            >
              {(c) =>
                field.widget === 'select' && field.options ? (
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
          ))}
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
