import { useEffect, useRef, useState } from 'react';
import {
  getProtocolsByServiceType,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  MODEL_TYPES,
  type ModelConfigJson,
  type ModelProviderPreset,
  type ModelTarget,
  type ModelType,
  type ModelWireProtocol,
  type ProviderServiceType,
} from '@lingshu/shared/model-runtime';
import {
  Button,
  Checkbox,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminModelProviderDto,
  type AdminProviderPresetDto,
  type DiscoveredModelItemDto,
} from '../../api/model-gateway-api';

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

export interface ProviderDetailDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingProvider: AdminModelProviderDto | null;
  readonly mountedModels: readonly AdminModelAssetDto[];
  readonly onSaved: () => void;
  readonly onRequestManualRegister: (providerId: string) => void;
  readonly onEditModel: (asset: AdminModelAssetDto) => void;
  readonly onConfigurePricing: (asset: AdminModelAssetDto) => void;
  readonly onOpenPlayground: (
    target: ModelTarget,
    label: string,
    modelType?: ModelType,
    configJson?: ModelConfigJson,
  ) => void;
}

/** 模型渠道接入/编辑 + 已挂载模型管理 + 一键同步厂商模型抽屉 */
export function ProviderDetailDrawer(props: ProviderDetailDrawerProps) {
  const isEdit = Boolean(props.editingProvider);
  const hasBuiltInServices = props.editingProvider?.protocol === 'moderation_aliyun';
  const assetLabel = hasBuiltInServices ? '审核服务' : '模型';
  const [presets, setPresets] = useState<readonly AdminProviderPresetDto[]>([]);
  const [serviceType, setServiceType] = useState<ProviderServiceType>('llm');
  const [presetId, setPresetId] = useState('llm:deepseek');
  const [preset, setPreset] = useState<ModelProviderPreset>('deepseek');
  const [providerCode, setProviderCode] = useState('deepseek');
  const [displayName, setDisplayName] = useState('');
  const [protocol, setProtocol] = useState<ModelWireProtocol>('openai_chat');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [accessKeySecret, setAccessKeySecret] = useState('');
  const [headerRows, setHeaderRows] = useState<Array<{ id: string; key: string; value: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<readonly DiscoveredModelItemDto[]>([]);
  const [discoveryUnsupportedMsg, setDiscoveryUnsupportedMsg] = useState<string | null>(null);
  const [selectedVendorIds, setSelectedVendorIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const presetsLoadedRef = useRef(false);
  const userTouchedRef = useRef(false);

  useEffect(() => {
    if (!props.open || presetsLoadedRef.current) return;
    let cancelled = false;
    void adminModelGatewayApi
      .listPresets()
      .then((list) => {
        presetsLoadedRef.current = true;
        setPresets(list);
        if (!cancelled && !props.editingProvider && !userTouchedRef.current) {
          const firstLlm = list.find((item) => item.serviceType === 'llm');
          if (firstLlm) applyPresetSpec(firstLlm);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [props.open, props.editingProvider]);

  function applyPresetSpec(spec: AdminProviderPresetDto) {
    setPresetId(spec.id);
    setPreset(spec.preset);
    setProtocol(spec.defaultProtocol);
    setProviderCode(spec.defaultProviderCode);
    setDisplayName(spec.preset === 'custom' && !spec.defaultBaseUrl ? '' : spec.displayName);
    setBaseUrl(spec.defaultBaseUrl);
  }

  useEffect(() => {
    if (!props.open) return;
    userTouchedRef.current = false;
    setError(null);
    setDiscovered([]);
    setDiscoveryUnsupportedMsg(null);
    setSelectedVendorIds([]);
    const p = props.editingProvider;
    if (p) {
      setServiceType(MODEL_PROTOCOL_MANIFEST[p.protocol].serviceType);
      setPreset(p.preset);
      setPresetId(`${MODEL_PROTOCOL_MANIFEST[p.protocol].serviceType}:${p.preset}`);
      setProviderCode(p.providerCode);
      setDisplayName(p.displayName);
      setProtocol(p.protocol);
      setBaseUrl(p.baseUrl);
      setApiKey('');
      setAccessKeyId('');
      setAccessKeySecret('');
      setHeaderRows(Object.entries(p.customHeaders ?? {}).map(([key, value], i) => ({ id: `hdr_${i}_${key}`, key, value })));
    } else {
      setServiceType('llm');
      const firstLlm = presets.find((item) => item.serviceType === 'llm') ?? buildFallbackCustomPreset('llm');
      applyPresetSpec(firstLlm);
      setApiKey('');
      setAccessKeyId('');
      setAccessKeySecret('');
      setHeaderRows([]);
    }
    // 仅在打开抽屉或切换编辑对象时重置表单，避免异步 presets 返回覆盖用户输入（CR-08）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.editingProvider]);

  const protocolSpec = MODEL_PROTOCOL_MANIFEST[protocol];
  const availableProtocols = getProtocolsByServiceType(serviceType);
  const servicePresets = presets.filter((item) => item.serviceType === serviceType);
  const effectivePresets = servicePresets.length > 0 ? servicePresets : [buildFallbackCustomPreset(serviceType)];

  function handleServiceTypeChange(nextType: ProviderServiceType) {
    userTouchedRef.current = true;
    setServiceType(nextType);
    if (isEdit) {
      const nextList = getProtocolsByServiceType(nextType);
      if (!nextList.includes(protocol)) {
        setProtocol(nextList[0] ?? 'openai_chat');
      }
      return;
    }
    const nextPresets = presets.filter((item) => item.serviceType === nextType);
    const first = nextPresets[0] ?? buildFallbackCustomPreset(nextType);
    applyPresetSpec(first);
  }

  function handlePresetSelect(nextId: string) {
    userTouchedRef.current = true;
    const matched = effectivePresets.find((item) => item.id === nextId);
    if (matched) applyPresetSpec(matched);
  }

  async function handleSave() {
    if (submitting) return;
    setError(null);
    const requiresAccessKey = protocolSpec.credentialMode === 'aliyun_ak_sk';
    const previousProtocol = props.editingProvider?.protocol;
    const changesCredentialMode = previousProtocol !== undefined &&
      MODEL_PROTOCOL_MANIFEST[previousProtocol].credentialMode !== protocolSpec.credentialMode;
    let resolvedApiKey = apiKey.trim();
    if (requiresAccessKey) {
      const ak = accessKeyId.trim();
      const sk = accessKeySecret.trim();
      if (ak || sk) {
        if (!ak || !sk) {
          setError('请同时填写 AccessKey ID 与 AccessKey Secret');
          return;
        }
        resolvedApiKey = JSON.stringify({ accessKeyId: ak, accessKeySecret: sk });
      } else if (!isEdit || changesCredentialMode) {
        setError('阿里云内容安全渠道必须填写 AccessKey ID 与 AccessKey Secret');
        return;
      } else {
        resolvedApiKey = '';
      }
    }
    if (changesCredentialMode && !protocolSpec.allowEmptyApiKey && !resolvedApiKey) {
      setError('切换协议后，请填写新协议的访问密钥');
      return;
    }
    setSubmitting(true);
    try {
      const customHeaders: Record<string, string> = {};
      for (const row of headerRows) {
        const k = row.key.trim();
        if (k) customHeaders[k] = row.value.trim();
      }
      if (isEdit && props.editingProvider) {
        await adminModelGatewayApi.updateProvider(props.editingProvider.id, {
          displayName: displayName.trim(),
          protocol,
          baseUrl: baseUrl.trim(),
          customHeaders,
          ...(resolvedApiKey || changesCredentialMode ? { apiKey: resolvedApiKey } : {}),
        });
        toast.success('模型渠道配置已更新');
      } else {
        await adminModelGatewayApi.createProvider({
          providerCode: providerCode.trim(),
          displayName: displayName.trim(),
          preset,
          protocol,
          baseUrl: baseUrl.trim(),
          apiKey: resolvedApiKey,
          customHeaders,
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
        setDiscoveryUnsupportedMsg(res.message ?? '该渠道暂不支持自动拉取模型列表，请在上方点击「新增模型」。');
      } else {
        setDiscovered(res.models);
        const available = res.models.filter((m) => !m.alreadyImported);
        setSelectedVendorIds((hasBuiltInServices ? available : available.slice(0, 5)).map((m) => m.providerModelId));
      }
    } catch (err) {
      setDiscoveryUnsupportedMsg(err instanceof Error ? err.message : '读取可导入清单失败，请重试');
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
          modelType: m.inferredModelType,
          capabilities: m.inferredCapabilities,
          configJson: m.defaultConfigJson as unknown as Record<string, unknown>,
        }));
      const res = await adminModelGatewayApi.importVendorModels(props.editingProvider.id, chosen);
      toast.success(`已导入 ${res.importedCount} 个${assetLabel}（跳过已存在 ${res.skippedCount} 个）`);
      props.onSaved();
      void handleDiscover();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '批量导入失败');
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
      description="渠道协议决定通信接口规范与允许挂载的模型类型；访问密钥采用 AES-256-GCM 加密存储"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSave()}>
            {isEdit ? '保存渠道配置' : '确认接入'}
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        <div aria-live="polite">{error ? <InlineCallout tone="error">{error}</InlineCallout> : null}</div>

        {isEdit && props.editingProvider ? (
          <>
            <Surface tone="subtle" padding="md" radius="lg" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Text size="label" weight="semibold">已挂载{assetLabel}（{props.mountedModels.length}）</Text>
                  <Tag tone="wathet">
                    支持：{protocolSpec.allowedModelTypes.map((t) => MODEL_TYPE_LABELS[t]).join(' / ')}
                  </Tag>
                </div>
                <div className="flex items-center gap-2">
                  {protocolSpec.supportsDiscovery ? (
                    <Button type="button" variant="secondary" size="sm" loading={discovering} onClick={() => void handleDiscover()}>
                      {hasBuiltInServices ? '内置审核服务' : '同步厂商清单'}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      props.onOpenChange(false);
                      props.onRequestManualRegister(props.editingProvider!.id);
                    }}
                  >
                    {hasBuiltInServices ? '手动登记' : '新增模型'}
                  </Button>
                </div>
              </div>

              {props.mountedModels.length === 0 ? (
                <Text size="label" tone="muted">
                  {hasBuiltInServices
                    ? '选择内置审核服务，导入后逐项试跑，确认当前账号和地域可用。'
                    : '当前渠道尚未挂载模型，可通过上方操作添加。'}
                </Text>
              ) : (
                <div className="space-y-2">
                  {props.mountedModels.map((m) => (
                    <Surface
                      key={m.id}
                      tone="plain"
                      border="hairline"
                      padding="sm"
                      radius="md"
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Text size="label" weight="medium">{m.displayName}</Text>
                          <Tag tone="gray">{MODEL_TYPE_LABELS[m.modelType]}</Tag>
                          <StatusBadge tone={m.meterStatus === 'ACTIVE' ? 'green' : 'orange'}>
                            {m.meterStatus === 'ACTIVE' ? '已配价' : '待配价'}
                          </StatusBadge>
                        </div>
                        <Text size="label" tone="muted" mono>{m.modelKey}</Text>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => {
                            props.onOpenChange(false);
                            props.onEditModel(m);
                          }}
                        >
                          编辑
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => {
                            props.onOpenChange(false);
                            props.onConfigurePricing(m);
                          }}
                        >
                          {m.meterStatus === 'ACTIVE' ? '调价' : '配价'}
                        </Button>
                        <Button
                          type="button"
                          variant="text"
                          size="sm"
                          onClick={() => {
                            props.onOpenChange(false);
                            props.onOpenPlayground({ mode: 'model', modelKey: m.modelKey }, m.displayName, m.modelType, m.configJson);
                          }}
                        >
                          试跑
                        </Button>
                      </div>
                    </Surface>
                  ))}
                </div>
              )}

              {discoveryUnsupportedMsg ? (
                <InlineCallout tone="warn">{discoveryUnsupportedMsg}</InlineCallout>
              ) : null}

              {discovered.length > 0 ? (
                <Surface tone="plain" border="hairline" padding="sm" radius="md" className="space-y-3">
                  <div className="max-h-48 space-y-2 overflow-y-auto">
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
                            label={hasBuiltInServices ? `${m.suggestedDisplayName} · ${m.providerModelId}` : m.providerModelId}
                          />
                          <div className="flex items-center gap-1.5">
                            <Tag tone="wathet">{MODEL_TYPE_LABELS[m.inferredModelType]}</Tag>
                            {m.alreadyImported ? <Tag tone="gray">已导入</Tag> : null}
                          </div>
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
                      导入选中{assetLabel}（{selectedVendorIds.length}）
                    </Button>
                  </div>
                </Surface>
              ) : null}
            </Surface>

            <Divider />
          </>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            label="渠道类型"
            id="prv-service-type"
            tooltip="按模型能力域划分渠道类型，与旗下模型类型及积分计费形态 1:1 严格对齐。"
          >
            {(c) => (
              <SelectInput
                {...c}
                disabled={isEdit && props.mountedModels.length > 0}
                value={serviceType}
                onValueChange={(v) => handleServiceTypeChange(v as ProviderServiceType)}
                options={MODEL_TYPES.map((t) => ({ value: t, label: MODEL_TYPE_LABELS[t] }))}
              />
            )}
          </FormField>
          {!isEdit ? (
            <FormField
              label="内置渠道"
              id="prv-preset"
              tooltip="按所选渠道类型自动列出常见官方渠道，选中后自动预填接口协议、地址与推荐名称；私有化或三方服务请选择「自定义接入」。"
            >
              {(c) => (
                <SelectInput
                  {...c}
                  value={effectivePresets.some((item) => item.id === presetId) ? presetId : effectivePresets[0]!.id}
                  onValueChange={handlePresetSelect}
                  options={effectivePresets.map((item) => ({ value: item.id, label: item.displayName }))}
                />
              )}
            </FormField>
          ) : (
            <FormField
              label="接口协议"
              id="prv-protocol"
              tooltip={protocolSpec.description}
            >
              {(c) => (
                <SelectInput
                  {...c}
                  value={protocol}
                  onValueChange={(v) => setProtocol(v as ModelWireProtocol)}
                  options={availableProtocols.map((k) => ({
                    value: k,
                    label: MODEL_PROTOCOL_MANIFEST[k].label,
                  }))}
                />
              )}
            </FormField>
          )}
          {!isEdit ? (
            <FormField
              label="接口协议"
              id="prv-protocol"
              tooltip={protocolSpec.description}
            >
              {(c) => (
                <SelectInput
                  {...c}
                  value={protocol}
                  onValueChange={(v) => setProtocol(v as ModelWireProtocol)}
                  options={availableProtocols.map((k) => ({
                    value: k,
                    label: MODEL_PROTOCOL_MANIFEST[k].label,
                  }))}
                />
              )}
            </FormField>
          ) : null}
          <FormField label="渠道短编码" id="prv-code">
            {(c) => (
              <TextInput
                {...c}
                name="providerCode"
                autoComplete="off"
                spellCheck={false}
                disabled={isEdit}
                value={providerCode}
                onChange={(e) => {
                  userTouchedRef.current = true;
                  setProviderCode(e.target.value);
                }}
                placeholder="如 deepseek / zhipu_ocr…"
              />
            )}
          </FormField>
          {isEdit ? (
            <FormField label="渠道展示名称" id="prv-name">
              {(c) => (
                <TextInput
                  {...c}
                  name="displayName"
                  autoComplete="off"
                  value={displayName}
                  onChange={(e) => {
                  userTouchedRef.current = true;
                  setDisplayName(e.target.value);
                }}
                  placeholder="如 智谱 GLM-OCR…"
                />
              )}
            </FormField>
          ) : null}
        </div>

        {!isEdit ? (
          <FormField label="渠道展示名称" id="prv-name">
            {(c) => (
              <TextInput
                {...c}
                name="displayName"
                autoComplete="off"
                value={displayName}
                onChange={(e) => {
                  userTouchedRef.current = true;
                  setDisplayName(e.target.value);
                }}
                placeholder="如 智谱 GLM-OCR…"
              />
            )}
          </FormField>
        ) : null}

        <FormField label="接口接入地址" id="prv-url">
          {(c) => (
            <TextInput
              {...c}
              name="baseUrl"
              type="url"
              autoComplete="off"
              spellCheck={false}
              value={baseUrl}
              onChange={(e) => {
                userTouchedRef.current = true;
                setBaseUrl(e.target.value);
              }}
              placeholder={protocolSpec.baseUrlPlaceholder}
            />
          )}
        </FormField>

        {protocolSpec.credentialMode === 'aliyun_ak_sk' ? (
          <div className="space-y-3">
            <InlineCallout tone="info">
              填写 RAM 账号的一对访问密钥。保存渠道后可导入文本输入、文本输出、图片输入、图片输出和图文联合审核服务。
            </InlineCallout>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField
                label={isEdit ? `更新 AccessKey ID（当前：${props.editingProvider?.apiKeyMask}）` : 'AccessKey ID'}
                id="prv-ak"
              >
                {(c) => (
                  <TextInput
                    {...c}
                    name="accessKeyId"
                    autoComplete="off"
                    spellCheck={false}
                    value={accessKeyId}
                    onChange={(e) => {
                      userTouchedRef.current = true;
                      setAccessKeyId(e.target.value);
                    }}
                    placeholder={isEdit ? '留空保持原 AK/SK 不变…' : '如 LTAI5t…'}
                  />
                )}
              </FormField>
              <FormField
                label={isEdit ? '更新 AccessKey Secret（留空不修改）' : 'AccessKey Secret'}
                id="prv-sk"
              >
                {(c) => (
                  <TextInput
                    {...c}
                    name="accessKeySecret"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    value={accessKeySecret}
                    onChange={(e) => {
                      userTouchedRef.current = true;
                      setAccessKeySecret(e.target.value);
                    }}
                    placeholder={isEdit ? '留空保持原 AK/SK 不变…' : '请输入 AccessKey Secret…'}
                  />
                )}
              </FormField>
            </div>
          </div>
        ) : (
          <FormField
            label={
              isEdit
                ? `更新访问密钥（当前：${props.editingProvider?.apiKeyMask}，留空不修改）`
                : protocolSpec.allowEmptyApiKey
                  ? '访问密钥（内网免密服务可留空）'
                  : '访问密钥（API Key）'
            }
            id="prv-key"
          >
            {(c) => (
              <TextInput
                {...c}
                name="apiKey"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={apiKey}
                onChange={(e) => {
                  userTouchedRef.current = true;
                  setApiKey(e.target.value);
                }}
                placeholder={
                  isEdit
                    ? '留空保持原凭证不变…'
                    : protocolSpec.allowEmptyApiKey
                      ? '内网免密服务可留空，或输入 Bearer Token…'
                      : '请输入厂商访问密钥…'
                }
              />
            )}
          </FormField>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Text size="label" weight="medium">自定义请求头（可选）</Text>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setHeaderRows((prev) => [...prev, { id: `hdr_${Date.now()}_${prev.length}`, key: '', value: '' }])}
            >
              新增请求头
            </Button>
          </div>
          {headerRows.map((row, idx) => (
            <div key={row.id} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
              <TextInput
                name={`headerKey_${idx}`}
                autoComplete="off"
                spellCheck={false}
                aria-label={`自定义请求头名称 ${idx + 1}`}
                placeholder="Header 名称，如 X-Api-Key…"
                value={row.key}
                onChange={(e) =>
                  setHeaderRows((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                  )
                }
              />
              <TextInput
                name={`headerValue_${idx}`}
                autoComplete="off"
                spellCheck={false}
                aria-label={`自定义请求头值 ${idx + 1}`}
                placeholder="Header 值…"
                value={row.value}
                onChange={(e) =>
                  setHeaderRows((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                  )
                }
              />
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => setHeaderRows((prev) => prev.filter((_, i) => i !== idx))}
              >
                移除
              </Button>
            </div>
          ))}
        </div>
      </div>
    </Drawer>
  );
}
