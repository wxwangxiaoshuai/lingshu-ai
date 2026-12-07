import { useEffect, useState } from 'react';
import {
  MODEL_CAPABILITIES,
  MODEL_CAPABILITY_LABELS,
  type ModelCapability,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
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
  readonly editingModel: AdminModelAssetDto | null;
  readonly onSaved: () => void;
}

/** 模型资产注册 / 编辑抽屉：维护展示名称、能力标签、上下文窗口长度与最大输出上限 */
export function ModelAssetFormDrawer(props: ModelAssetFormDrawerProps) {
  const isEdit = Boolean(props.editingModel);
  const [providerId, setProviderId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [caps, setCaps] = useState<ModelCapability[]>(['chat', 'structured']);
  const [contextWindow, setContextWindow] = useState('128000');
  const [maxOutput, setMaxOutput] = useState('8192');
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
      setCaps([...m.capabilities]);
      setContextWindow(String(m.contextWindowTokens));
      setMaxOutput(String(m.maxOutputTokens));
    } else {
      setProviderId(props.defaultProviderId || props.providers[0]?.id || '');
      setVendorId('');
      setDisplayName('');
      setCaps(['chat', 'structured']);
      setContextWindow('128000');
      setMaxOutput('8192');
    }
  }, [props.open, props.editingModel, props.defaultProviderId, props.providers]);

  async function handleSubmit() {
    if (submitting) return;
    setError(null);
    const ctxNum = Number.parseInt(contextWindow, 10);
    const outNum = Number.parseInt(maxOutput, 10);
    if (Number.isNaN(ctxNum) || ctxNum < 1024 || ctxNum > 10_000_000) {
      setError('上下文窗口长度需在 1,024 ~ 10,000,000 Token 之间');
      return;
    }
    if (Number.isNaN(outNum) || outNum < 64 || outNum > 1_000_000) {
      setError('最大输出上限需在 64 ~ 1,000,000 Token 之间');
      return;
    }
    if (outNum > ctxNum) {
      setError('最大输出上限不能超过上下文窗口长度');
      return;
    }

    setSubmitting(true);
    try {
      if (isEdit && props.editingModel) {
        await adminModelGatewayApi.updateModel(props.editingModel.id, {
          displayName: displayName.trim(),
          capabilities: caps,
          contextWindowTokens: ctxNum,
          maxOutputTokens: outNum,
        });
        toast.success('模型配置已更新');
      } else {
        await adminModelGatewayApi.createModel({
          providerId,
          providerModelId: vendorId.trim(),
          displayName: displayName.trim(),
          capabilities: caps,
          contextWindowTokens: ctxNum,
          maxOutputTokens: outNum,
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
      title={isEdit ? `编辑模型 · ${props.editingModel?.displayName}` : '手动注册模型资产'}
      description={
        isEdit
          ? `模型标识 ${props.editingModel?.modelKey} 已只读锁定，可随时维护上下文参数与能力标签`
          : '注册后将自动生成全局唯一且不可修改的模型标识，供原位配价与路由编排引用'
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
          <>
            <FormField label="所属渠道" id="mod-prv">
              {(c) => (
                <SelectInput
                  {...c}
                  value={providerId}
                  onValueChange={setProviderId}
                  options={props.providers.map((p) => ({ value: p.id, label: `${p.displayName} (${p.providerCode})` }))}
                />
              )}
            </FormField>
            <FormField label="厂商原生模型 ID" id="mod-vid">
              {(c) => (
                <TextInput
                  {...c}
                  name="providerModelId"
                  autoComplete="off"
                  spellCheck={false}
                  value={vendorId}
                  onChange={(e) => setVendorId(e.target.value)}
                  placeholder="如 deepseek-chat / qwen-max…"
                />
              )}
            </FormField>
          </>
        ) : null}

        <FormField label="模型展示名称" id="mod-dname">
          {(c) => (
            <TextInput
              {...c}
              name="displayName"
              autoComplete="off"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="如 DeepSeek 主力对话模型…"
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            label="上下文窗口（Token）"
            id="mod-ctx-win"
            tooltip="模型单次请求可承载的输入提示词 + 历史对话 + 输出回复的总 Token 容量上限（如 1M 模型填 1000000）。"
          >
            {(c) => (
              <TextInput
                {...c}
                name="contextWindowTokens"
                type="number"
                autoComplete="off"
                value={contextWindow}
                onChange={(e) => setContextWindow(e.target.value)}
                placeholder="如 128000…"
              />
            )}
          </FormField>
          <FormField
            label="最大输出上限（Token）"
            id="mod-max-out"
            tooltip="模型单次回复最多可生成的 Token 数（深度思考模型通常包含思考过程与最终正文）。"
          >
            {(c) => (
              <TextInput
                {...c}
                name="maxOutputTokens"
                type="number"
                autoComplete="off"
                value={maxOutput}
                onChange={(e) => setMaxOutput(e.target.value)}
                placeholder="如 8192…"
              />
            )}
          </FormField>
        </div>

        <div className="space-y-2">
          <Text size="label" weight="medium">模型具备能力</Text>
          <div className="flex flex-wrap gap-3">
            {MODEL_CAPABILITIES.map((cap) => (
              <Checkbox
                key={cap}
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
