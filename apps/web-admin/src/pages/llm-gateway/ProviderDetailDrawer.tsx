import { useEffect, useState } from 'react';
import {
  MODEL_PROTOCOL_LABELS,
  MODEL_PROVIDER_PRESET_LABELS,
  MODEL_PROVIDER_PRESETS,
  MODEL_WIRE_PROTOCOLS,
  type ModelProviderPreset,
  type ModelWireProtocol,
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
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelProviderDto,
  type AdminProviderPresetDto,
  type DiscoveredModelItemDto,
} from '../../api/model-gateway-api';

const FALLBACK_PRESET_DEFAULTS: Record<ModelProviderPreset, { code: string; protocol: ModelWireProtocol; baseUrl: string }> = {
  deepseek: { code: 'deepseek', protocol: 'openai_chat', baseUrl: '' },
  aliyun_bailian: { code: 'aliyun_bailian', protocol: 'openai_chat', baseUrl: '' },
  volcengine_ark: { code: 'volcengine_ark', protocol: 'openai_chat', baseUrl: '' },
  moonshot_kimi: { code: 'moonshot_kimi', protocol: 'openai_chat', baseUrl: '' },
  zhipu_glm: { code: 'zhipu_glm', protocol: 'openai_chat', baseUrl: '' },
  custom: { code: '', protocol: 'openai_chat', baseUrl: '' },
};

export interface ProviderDetailDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProvider: AdminModelProviderDto | null;
  readonly onSaved: () => void;
  readonly onRequestManualRegister: (providerId: string) => void;
}

/** 模型渠道接入/编辑 + 探活 + 一键同步厂商模型抽屉（支持 COPY-09 降级引导） */
export function ProviderDetailDrawer(props: ProviderDetailDrawerProps) {
  const isEdit = Boolean(props.editingProvider);
  const [presets, setPresets] = useState<readonly AdminProviderPresetDto[]>([]);
  const [preset, setPreset] = useState<ModelProviderPreset>('deepseek');
  const [providerCode, setProviderCode] = useState('deepseek');
  const [displayName, setDisplayName] = useState('');
  const [protocol, setProtocol] = useState<ModelWireProtocol>('openai_chat');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<readonly DiscoveredModelItemDto[]>([]);
  const [discoveryUnsupportedMsg, setDiscoveryUnsupportedMsg] = useState<string | null>(null);
  const [selectedVendorIds, setSelectedVendorIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    void adminModelGatewayApi
      .listPresets()
      .then((list) => {
        setPresets(list);
        if (!props.editingProvider) {
          const def = list.find((item) => item.preset === 'deepseek');
          if (def) {
            setBaseUrl((prev) => prev || def.defaultBaseUrl);
            setProtocol(def.defaultProtocol);
          }
        }
      })
      .catch(() => {});
  }, [props.open, props.editingProvider]);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setDiscovered([]);
    setDiscoveryUnsupportedMsg(null);
    setSelectedVendorIds([]);
    const p = props.editingProvider;
    if (p) {
      setPreset(p.preset);
      setProviderCode(p.providerCode);
      setDisplayName(p.displayName);
      setProtocol(p.protocol);
      setBaseUrl(p.baseUrl);
      setApiKey('');
    } else {
      const def = presets.find((item) => item.preset === 'deepseek');
      setPreset('deepseek');
      setProviderCode(def?.defaultProviderCode ?? 'deepseek');
      setDisplayName(def?.displayName ?? 'DeepSeek 官方');
      setProtocol(def?.defaultProtocol ?? 'openai_chat');
      setBaseUrl(def?.defaultBaseUrl ?? '');
      setApiKey('');
    }
  }, [props.open, props.editingProvider, presets]);

  function handlePresetChange(next: ModelProviderPreset) {
    setPreset(next);
    const matched = presets.find((item) => item.preset === next);
    const fallback = FALLBACK_PRESET_DEFAULTS[next];
    if (!isEdit) {
      setProviderCode(matched ? (next === 'custom' ? '' : matched.defaultProviderCode) : fallback.code);
      setDisplayName(next === 'custom' ? '' : (matched?.displayName ?? MODEL_PROVIDER_PRESET_LABELS[next]));
      setBaseUrl(matched?.defaultBaseUrl ?? fallback.baseUrl);
    }
    setProtocol(matched?.defaultProtocol ?? fallback.protocol);
  }

  async function handleSave() {
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      if (isEdit && props.editingProvider) {
        await adminModelGatewayApi.updateProvider(props.editingProvider.id, {
          displayName: displayName.trim(),
          protocol,
          baseUrl: baseUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        });
        toast.success('模型渠道配置已更新');
      } else {
        await adminModelGatewayApi.createProvider({
          providerCode: providerCode.trim(),
          displayName: displayName.trim(),
          preset,
          protocol,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
        });
        toast.success('已接入新模型渠道');
      }
      props.onOpenChange(false);
      props.onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存渠道失败');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDiscover() {
    if (!props.editingProvider || discovering) return;
    setDiscovering(true);
    setDiscoveryUnsupportedMsg(null);
    setDiscovered([]);
    try {
      const res = await adminModelGatewayApi.discoverVendorModels(props.editingProvider.id);
      if (!res.supported) {
        setDiscoveryUnsupportedMsg(res.message ?? '该渠道暂不支持自动拉取模型列表，请改为手动注册模型。');
      } else {
        setDiscovered(res.models);
        setSelectedVendorIds(res.models.filter((m) => !m.alreadyImported).slice(0, 5).map((m) => m.providerModelId));
      }
    } catch (err) {
      setDiscoveryUnsupportedMsg(err instanceof Error ? err.message : '拉取厂商模型失败，请手动注册');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleImportSelected() {
    if (!props.editingProvider || selectedVendorIds.length === 0 || importing) return;
    setImporting(true);
    try {
      const chosen = discovered
        .filter((m) => selectedVendorIds.includes(m.providerModelId))
        .map((m) => ({
          providerModelId: m.providerModelId,
          modelSlug: m.suggestedSlug,
          displayName: m.suggestedDisplayName,
          capabilities: m.inferredCapabilities,
        }));
      const res = await adminModelGatewayApi.importVendorModels(props.editingProvider.id, chosen);
      toast.success(`已导入 ${res.importedCount} 个模型（跳过已存在 ${res.skippedCount} 个）`);
      props.onSaved();
      void handleDiscover();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量导入模型失败');
    } finally {
      setImporting(false);
    }
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="md"
      title={isEdit ? `管理渠道 · ${props.editingProvider?.displayName}` : '接入上游模型渠道'}
      description="API Key 采用 AES-256-GCM 加密存储，列表与详情永不回显明文"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSave()}>
            {isEdit ? '保存更改' : '确认接入'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="供应商预设" id="prv-preset">
            {(c) => (
              <SelectInput
                {...c}
                disabled={isEdit}
                value={preset}
                onValueChange={(v) => handlePresetChange(v as ModelProviderPreset)}
                options={MODEL_PROVIDER_PRESETS.map((k) => ({ value: k, label: MODEL_PROVIDER_PRESET_LABELS[k] }))}
              />
            )}
          </FormField>
          <FormField label="底层协议" id="prv-protocol">
            {(c) => (
              <SelectInput
                {...c}
                value={protocol}
                onValueChange={(v) => setProtocol(v as ModelWireProtocol)}
                options={MODEL_WIRE_PROTOCOLS.map((k) => ({ value: k, label: MODEL_PROTOCOL_LABELS[k] }))}
              />
            )}
          </FormField>
          <FormField label="渠道短编码" id="prv-code">
            {(c) => (
              <TextInput
                {...c}
                name="providerCode"
                autoComplete="off"
                spellCheck={false}
                disabled={isEdit}
                value={providerCode}
                onChange={(e) => setProviderCode(e.target.value)}
                placeholder="如 deepseek / aliyun_bailian…"
              />
            )}
          </FormField>
          <FormField label="渠道展示名称" id="prv-name">
            {(c) => (
              <TextInput
                {...c}
                name="displayName"
                autoComplete="off"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="如 DeepSeek 官方渠道…"
              />
            )}
          </FormField>
        </div>

        <FormField label="接口接入地址" id="prv-url">
          {(c) => (
            <TextInput
              {...c}
              name="baseUrl"
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.example.com/v1…"
            />
          )}
        </FormField>

        <FormField label={isEdit ? `更新访问密钥（当前：${props.editingProvider?.apiKeyMask}，留空不修改）` : '访问密钥（API Key）'} id="prv-key">
          {(c) => (
            <TextInput
              {...c}
              name="apiKey"
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={isEdit ? '留空保持原凭证不变…' : '请输入厂商访问密钥…'}
            />
          )}
        </FormField>

        {isEdit && props.editingProvider ? (
          <>
            <Divider />
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <Text size="label" weight="semibold">一键同步厂商可用模型</Text>
                <Button type="button" variant="secondary" size="sm" loading={discovering} onClick={() => void handleDiscover()}>
                  拉取厂商模型清单
                </Button>
              </div>

              {discoveryUnsupportedMsg ? (
                <div className="space-y-2">
                  <InlineCallout tone="warn">{discoveryUnsupportedMsg}</InlineCallout>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      props.onOpenChange(false);
                      props.onRequestManualRegister(props.editingProvider!.id);
                    }}
                  >
                    手动注册模型
                  </Button>
                </div>
              ) : null}

              {discovered.length > 0 ? (
                <Surface tone="subtle" padding="md" radius="lg" className="space-y-3">
                  <div className="max-h-56 space-y-2 overflow-y-auto">
                    {discovered.map((m) => {
                      const checked = selectedVendorIds.includes(m.providerModelId);
                      return (
                        <div key={m.providerModelId} className="flex items-center justify-between gap-2">
                          <Checkbox
                            disabled={m.alreadyImported}
                            checked={m.alreadyImported || checked}
                            onCheckedChange={(v) => {
                              setSelectedVendorIds((prev) =>
                                v ? [...prev, m.providerModelId] : prev.filter((id) => id !== m.providerModelId),
                              );
                            }}
                            label={m.providerModelId}
                          />
                          {m.alreadyImported ? <Tag tone="gray">已导入</Tag> : null}
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={selectedVendorIds.length === 0}
                      loading={importing}
                      onClick={() => void handleImportSelected()}
                    >
                      批量导入选中模型（{selectedVendorIds.length}）
                    </Button>
                  </div>
                </Surface>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
