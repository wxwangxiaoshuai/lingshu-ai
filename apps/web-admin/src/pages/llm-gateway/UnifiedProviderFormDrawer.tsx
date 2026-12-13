import { useEffect, useMemo, useState } from 'react';
import {
  getProtocolsByServiceType,
  MODEL_PROTOCOL_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_PROVIDER_PRESETS,
  MODEL_PROVIDER_PRESET_LABELS,
  MODEL_TYPE_LABELS,
  MODEL_WIRE_PROTOCOLS,
  type ModelProviderPreset,
  type ModelType,
  type ModelWireProtocol,
} from '@lingshu/shared/model-runtime';
import {
  Accordion,
  Button,
  Checkbox,
  Drawer,
  FormField,
  InlineCallout,
  PasswordInput,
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
  type ProviderDomainOverrideInputDto,
  type UnifiedVendorCatalogDto,
} from '../../api/model-gateway-api';
import { extractAssetImpactError, type AssetImpactGuardState } from './AssetImpactGuardModal';

interface DomainOverrideDraft {
  protocol?: ModelWireProtocol;
  baseUrl: string;
  apiKey: string;
  ak: string;
  sk: string;
  clearCredential: boolean;
}

const PRESET_OPTIONS = MODEL_PROVIDER_PRESETS.map((p) => ({
  value: p,
  label: MODEL_PROVIDER_PRESET_LABELS[p],
}));

const ALL_PROTOCOL_OPTIONS = MODEL_WIRE_PROTOCOLS.map((p) => ({
  value: p,
  label: MODEL_PROTOCOL_LABELS[p],
}));

const JEV_PROTOCOL_OPTIONS = getProtocolsByServiceType('jev').map((p) => ({
  value: p,
  label: MODEL_PROTOCOL_LABELS[p],
}));

export interface UnifiedProviderFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly catalog: UnifiedVendorCatalogDto | null;
  readonly editingProvider: AdminModelProviderDto | null;
  readonly onSaved: (saved: AdminModelProviderDto, isCreate: boolean) => void;
  readonly onImpactGuard: (guard: AssetImpactGuardState) => void;
}

/** UI-01：统一厂商渠道接入与编辑抽屉（640px，内置厂商一账号收纳 + Accordion 能力域独立覆写） */
export function UnifiedProviderFormDrawer({
  open,
  onOpenChange,
  catalog,
  editingProvider,
  onSaved,
  onImpactGuard,
}: UnifiedProviderFormDrawerProps) {
  const isEdit = Boolean(editingProvider);
  const [preset, setPreset] = useState<ModelProviderPreset>('aliyun_bailian');
  const [providerCode, setProviderCode] = useState('qianwen');
  const [displayName, setDisplayName] = useState('千问');
  const [apiKey, setApiKey] = useState('');
  const [customProtocol, setCustomProtocol] = useState<ModelWireProtocol>('openai_chat');
  const [customBaseUrl, setCustomBaseUrl] = useState('');
  const [overrides, setOverrides] = useState<Partial<Record<ModelType, DomainOverrideDraft>>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (editingProvider) {
      setPreset(editingProvider.preset);
      setProviderCode(editingProvider.providerCode);
      setDisplayName(editingProvider.displayName);
      setApiKey('');
      setCustomProtocol(editingProvider.customProtocol ?? 'openai_chat');
      setCustomBaseUrl(editingProvider.customBaseUrl ?? '');
      const nextOv: Partial<Record<ModelType, DomainOverrideDraft>> = {};
      for (const [k, v] of Object.entries(editingProvider.capabilityOverrides ?? {})) {
        if (!v) continue;
        nextOv[k as ModelType] = {
          protocol: v.protocol,
          baseUrl: v.baseUrl ?? '',
          apiKey: '',
          ak: '',
          sk: '',
          clearCredential: false,
        };
      }
      setOverrides(nextOv);
    } else {
      const defaultSpec = catalog?.aliyun_bailian;
      setPreset('aliyun_bailian');
      setProviderCode(defaultSpec?.defaultProviderCode ?? 'qianwen');
      setDisplayName(defaultSpec?.displayName ?? '千问');
      setApiKey('');
      setCustomProtocol('openai_chat');
      setCustomBaseUrl('');
      setOverrides({});
    }
  }, [open, editingProvider, catalog]);

  const currentVendorSpec = useMemo(() => (catalog ? catalog[preset] : null), [catalog, preset]);
  const vendorDomains = useMemo(
    () => (currentVendorSpec ? (Object.keys(currentVendorSpec.domains) as ModelType[]) : []),
    [currentVendorSpec],
  );
  // 内置厂商能力域覆写区追加可选「轻量裁决」域（FR-07）
  const overrideDomains = useMemo<ModelType[]>(
    () => (vendorDomains.includes('jev') ? vendorDomains : [...vendorDomains, 'jev']),
    [vendorDomains],
  );
  const customProtocolSpec = MODEL_PROTOCOL_MANIFEST[customProtocol];

  function handlePresetChange(next: ModelProviderPreset) {
    setPreset(next);
    setOverrides({});
    if (!isEdit && catalog) {
      const spec = catalog[next];
      setProviderCode(spec.defaultProviderCode || '');
      setDisplayName(spec.displayName === '自定义接入' ? '' : spec.displayName);
    }
  }

  function patchOverride(domain: ModelType, patch: Partial<DomainOverrideDraft>) {
    setOverrides((prev) => ({
      ...prev,
      [domain]: {
        baseUrl: '',
        apiKey: '',
        ak: '',
        sk: '',
        clearCredential: false,
        ...(prev[domain] ?? {}),
        ...patch,
      },
    }));
  }

  function buildOverridesPayload(): Partial<Record<ModelType, ProviderDomainOverrideInputDto>> | undefined {
    if (preset === 'custom') return undefined;
    const out: Partial<Record<ModelType, ProviderDomainOverrideInputDto>> = {};
    for (const domain of overrideDomains) {
      const draft = overrides[domain];
      if (!draft) continue;
      const spec = currentVendorSpec?.domains[domain];
      const credVal =
        spec?.credentialMode === 'aliyun_ak_sk'
          ? draft.ak.trim() && draft.sk.trim()
            ? `${draft.ak.trim()}:${draft.sk.trim()}`
            : ''
          : draft.apiKey.trim();
      const entry: ProviderDomainOverrideInputDto = {
        ...(draft.protocol ? { protocol: draft.protocol } : {}),
        ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {}),
        ...(credVal ? { apiKey: credVal } : {}),
        ...(draft.clearCredential ? { clearCredential: true } : {}),
      };
      if (Object.keys(entry).length > 0) out[domain] = entry;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  async function executeSave(removeFromBackupChains = false) {
    setErrorMsg(null);
    const code = providerCode.trim();
    const name = displayName.trim();
    if (!name) {
      setErrorMsg('请填写账号展示名称');
      return;
    }
    if (!isEdit && !code) {
      setErrorMsg('请填写渠道编码');
      return;
    }
    if (preset === 'custom' && !customBaseUrl.trim()) {
      setErrorMsg('自定义接入必须填写基础接口地址');
      return;
    }

    const capabilityOverrides = buildOverridesPayload();
    setSaving(true);
    try {
      if (isEdit && editingProvider) {
        const updated = await adminModelGatewayApi.updateProvider(editingProvider.id, {
          displayName: name,
          ...(preset === 'custom'
            ? { customProtocol, customBaseUrl: customBaseUrl.trim() }
            : { capabilityOverrides }),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(removeFromBackupChains ? { removeFromBackupChains: true } : {}),
        });
        toast.success(`已更新厂商账号「${updated.displayName}」`);
        onSaved(updated, false);
        onOpenChange(false);
      } else {
        let verifiedProbeLatencyMs: number | undefined;
        try {
          const probeRes = await adminModelGatewayApi.probeProviderDraft({
            preset,
            ...(preset === 'custom'
              ? { customProtocol, customBaseUrl: customBaseUrl.trim() }
              : { capabilityOverrides }),
            apiKey: apiKey.trim() || undefined,
          });
          if (probeRes.ok) {
            verifiedProbeLatencyMs = probeRes.latencyMs;
            toast.success(`探活连通成功（${probeRes.latencyMs} ms）`);
          } else {
            toast.warning(`探活未通过：${probeRes.errorReason ?? '请保存后检查网络与密钥'}`);
          }
        } catch {
          // 探活异常不阻断建档，允许后续手动探活
        }

        const created = await adminModelGatewayApi.createProvider({
          providerCode: code,
          displayName: name,
          preset,
          ...(preset === 'custom'
            ? { customProtocol, customBaseUrl: customBaseUrl.trim() }
            : { capabilityOverrides }),
          apiKey: apiKey.trim() || undefined,
          ...(verifiedProbeLatencyMs !== undefined ? { verifiedProbeLatencyMs } : {}),
        });
        toast.success(`已接入厂商账号「${created.displayName}」`);
        onSaved(created, true);
        onOpenChange(false);
      }
    } catch (err) {
      const impactGuard = extractAssetImpactError(err, '无法清空能力域独立凭证', async () => {
        await executeSave(true);
      });
      if (impactGuard) {
        onImpactGuard(impactGuard);
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : '保存厂商账号失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(v) => {
        if (!saving) onOpenChange(v);
      }}
      mode="form"
      size="md"
      title={isEdit ? `编辑厂商账号 · ${editingProvider?.displayName}` : '接入模型厂商账号'}
      description="内置厂商只需录入一次主 API Key，即可自动收纳对话、向量、重排、解析、生图与语音等全部能力域。"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void executeSave(false)}>
            {isEdit ? '保存配置' : '保存并探活'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <FormField label="模型厂商" id="upf-preset">
          {(c) => (
            <SelectInput
              {...c}
              disabled={isEdit}
              value={preset}
              onValueChange={(v) => handlePresetChange(v as ModelProviderPreset)}
              options={PRESET_OPTIONS}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="账号展示名称" id="upf-name">
            {(c) => (
              <TextInput
                {...c}
                autoComplete="off"
                placeholder="如 千问主账号…"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            )}
          </FormField>
          <FormField
            label="渠道编码"
            id="upf-code"
            description="用于生成不可变 modelKey，创建后不可修改"
          >
            {(c) => (
              <TextInput
                {...c}
                disabled={isEdit}
                autoComplete="off"
                placeholder="如 qianwen…"
                value={providerCode}
                onChange={(e) => setProviderCode(e.target.value)}
              />
            )}
          </FormField>
        </div>

        <FormField
          label={
            isEdit
              ? '更新主 API Key（留空保持不变）'
              : preset === 'custom' && customProtocolSpec.allowEmptyApiKey
                ? '主 API Key（选填，内网免密）'
                : '主 API Key'
          }
          id="upf-apikey"
          description={
            isEdit
              ? `当前密钥：${editingProvider?.apiKeyMask}`
              : preset === 'custom' && customProtocolSpec.allowEmptyApiKey
                ? '私有化内网部署可留空；如需鉴权则采用 AES-256-GCM 加密存储'
                : '采用 AES-256-GCM 加密存储，保存后不再展示明文'
          }
        >
          {(c) => (
            <PasswordInput
              {...c}
              autoComplete="new-password"
              placeholder={
                isEdit
                  ? '如需轮换密钥请在此输入…'
                  : preset === 'custom' && customProtocolSpec.allowEmptyApiKey
                    ? '内网免密部署可留空…'
                    : '请输入厂商主 API Key…'
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          )}
        </FormField>

        {preset === 'custom' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label="通信协议"
              id="upf-custom-proto"
              tooltip={customProtocolSpec.description}
            >
              {(c) => (
                <SelectInput
                  {...c}
                  value={customProtocol}
                  onValueChange={(v) => setCustomProtocol(v as ModelWireProtocol)}
                  options={ALL_PROTOCOL_OPTIONS}
                />
              )}
            </FormField>
            <FormField label="基础接口地址" id="upf-custom-url">
              {(c) => (
                <TextInput
                  {...c}
                  autoComplete="off"
                  placeholder={customProtocolSpec.baseUrlPlaceholder}
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                />
              )}
            </FormField>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label" tone="muted">
                已自动内置能力域：
              </Text>
              {vendorDomains.map((d) => (
                <Tag key={d} tone="wathet">
                  {MODEL_TYPE_LABELS[d]}
                </Tag>
              ))}
            </div>

            <Accordion
              type="single"
              collapsible
              items={[
                {
                  value: 'overrides',
                  title: '能力域独立覆写（选填）',
                  meta: (
                    <Text size="label" tone="muted">
                      私有代理地址或独立 AK/SK 凭证
                    </Text>
                  ),
                  content: (
                    <div className="space-y-3 py-2">
                      {overrideDomains.map((domain) => {
                        const spec = currentVendorSpec?.domains[domain];
                        const isExtraJevDomain = domain === 'jev' && !spec;
                        const draft = overrides[domain] ?? {
                          baseUrl: '',
                          apiKey: '',
                          ak: '',
                          sk: '',
                          clearCredential: false,
                        };
                        const existingOv = editingProvider?.capabilityOverrides?.[domain];
                        const selectedJevProtoSpec =
                          isExtraJevDomain && draft.protocol ? MODEL_PROTOCOL_MANIFEST[draft.protocol] : null;
                        return (
                          <Surface key={domain} tone="subtle" border="hairline" radius="md" padding="sm">
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <Text size="body" weight="semibold">
                                  {MODEL_TYPE_LABELS[domain]}
                                </Text>
                                <Tag tone={spec?.credentialMode === 'aliyun_ak_sk' ? 'orange' : 'gray'}>
                                  {isExtraJevDomain
                                    ? '可选扩展域'
                                    : spec?.credentialMode === 'aliyun_ak_sk'
                                      ? '需独立 AK/SK'
                                      : '默认复用主密钥'}
                                </Tag>
                              </div>
                              {isExtraJevDomain ? (
                                <FormField label="专用裁决协议" id="upf-ov-proto-jev">
                                  {(c) => (
                                    <SelectInput
                                      {...c}
                                      value={draft.protocol ?? '__none__'}
                                      onValueChange={(v) =>
                                        patchOverride(domain, {
                                          protocol: v === '__none__' ? undefined : (v as ModelWireProtocol),
                                        })
                                      }
                                      options={[
                                        { value: '__none__', label: '未启用' },
                                        ...JEV_PROTOCOL_OPTIONS,
                                      ]}
                                    />
                                  )}
                                </FormField>
                              ) : null}
                              <FormField
                                label={isExtraJevDomain ? '裁决服务接口地址' : '覆写接口地址（留空用默认）'}
                                id={`upf-ov-url-${domain}`}
                                description={spec ? `默认：${spec.defaultBaseUrl}` : undefined}
                              >
                                {(c) => (
                                  <TextInput
                                    {...c}
                                    autoComplete="off"
                                    placeholder={
                                      selectedJevProtoSpec?.baseUrlPlaceholder ??
                                      spec?.defaultBaseUrl ??
                                      'http://127.0.0.1:8000/v1…'
                                    }
                                    value={draft.baseUrl}
                                    onChange={(e) => patchOverride(domain, { baseUrl: e.target.value })}
                                  />
                                )}
                              </FormField>
                              {isExtraJevDomain ? (
                                <FormField
                                  label={
                                    selectedJevProtoSpec?.allowEmptyApiKey
                                      ? '独立 API Key（选填，内网免密）'
                                      : '独立 API Key（留空复用主密钥）'
                                  }
                                  id="upf-ov-key-jev"
                                >
                                  {(c) => (
                                    <PasswordInput
                                      {...c}
                                      autoComplete="new-password"
                                      placeholder={
                                        existingOv?.hasIndependentCredential
                                          ? '留空保持原密钥…'
                                          : '内网免密或复用主密钥可留空…'
                                      }
                                      value={draft.apiKey}
                                      onChange={(e) => patchOverride(domain, { apiKey: e.target.value })}
                                    />
                                  )}
                                </FormField>
                              ) : null}
                              {spec?.credentialMode === 'aliyun_ak_sk' ? (
                                <div className="space-y-2">
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    <FormField label="AccessKey ID" id={`upf-ov-ak-${domain}`}>
                                      {(c) => (
                                        <TextInput
                                          {...c}
                                          autoComplete="off"
                                          placeholder={existingOv?.apiKeyMask || 'LTAI…'}
                                          value={draft.ak}
                                          onChange={(e) => patchOverride(domain, { ak: e.target.value })}
                                        />
                                      )}
                                    </FormField>
                                    <FormField label="AccessKey Secret" id={`upf-ov-sk-${domain}`}>
                                      {(c) => (
                                        <PasswordInput
                                          {...c}
                                          autoComplete="new-password"
                                          placeholder={existingOv?.hasIndependentCredential ? '留空保持原密钥…' : '请输入 Secret…'}
                                          value={draft.sk}
                                          onChange={(e) => patchOverride(domain, { sk: e.target.value })}
                                        />
                                      )}
                                    </FormField>
                                  </div>
                                  {existingOv?.hasIndependentCredential ? (
                                    <Checkbox
                                      checked={draft.clearCredential}
                                      onCheckedChange={(v) => patchOverride(domain, { clearCredential: Boolean(v) })}
                                      label="清空该能力域独立凭证（若正被生效审核策略引用将被拦截）"
                                    />
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </Surface>
                        );
                      })}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        )}
      </div>
    </Drawer>
  );
}
