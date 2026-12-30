import {
  CONNECTOR_AUTH_SCOPE_LABELS,
  CONNECTOR_CAPABILITY_CATEGORIES,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  CONNECTOR_TRANSPORT_LABELS,
  type ConnectorAuthScope,
  type ConnectorAuthType,
  type ConnectorCapabilityCategory,
  type ConnectorDto,
  type ConnectorToolSnapshot,
  type ConnectorTransportType,
  type HitlLevel,
  type PricingMeterEntity,
} from '@lingshu/shared';
import {
  AssetIconPicker,
  Divider,
  FormField,
  InlineCallout,
  Modal,
  ModalFormFooter,
  SelectInput,
  Surface,
  Tag,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { PricingMeterFormModal } from '../../components/pricing/PricingMeterFormModal';
import type { LockedPricingConnectorTool } from '../../components/pricing/pricing-meter-form.model';
import { useAdminSession } from '../../session/admin-session';
import { ConnectorToolsConfigSection } from './ConnectorToolsConfigSection';
import { HttpBridgeToolsSection } from './HttpBridgeToolsSection';
import { PlatformCredentialSection } from './PlatformCredentialSection';

interface ConnectorFormModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingConnector: ConnectorDto | null;
  readonly onSaved: () => void;
}

const TRANSPORT_OPTIONS = [
  { value: 'MCP_STREAMABLE_HTTP', label: '标准 MCP（Streamable HTTP）' },
  { value: 'HTTP_BRIDGE', label: 'HTTP 接口桥接' },
] as const;

const AUTH_SCOPE_OPTIONS = [
  { value: 'NONE', label: '无需授权' },
  { value: 'PLATFORM_SHARED', label: '平台托管授权' },
  { value: 'TENANT_SHARED', label: '全店共享授权' },
  { value: 'USER_PERSONAL', label: '个人账号授权' },
] as const;

const AUTH_TYPE_OPTIONS = [
  { value: 'NONE', label: '无' },
  { value: 'OAUTH_2_1', label: 'OAuth 2.1' },
  { value: 'API_KEY', label: 'API Key' },
  { value: 'BEARER', label: 'Bearer Token' },
] as const;

/** 管理端官方连接器新建/编辑弹窗（支持内部底座瘦身与 1:1 唯一计价原位配价） */
export function ConnectorFormModal({
  open,
  onOpenChange,
  editingConnector,
  onSaved,
}: ConnectorFormModalProps) {
  const { permissions } = useAdminSession();
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ConnectorCapabilityCategory>('office_general');
  const [icon, setIcon] = useState('plug');
  const [iconBusy, setIconBusy] = useState(false);
  const [description, setDescription] = useState('');
  const [transportType, setTransportType] = useState<ConnectorTransportType>('MCP_STREAMABLE_HTTP');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [authScope, setAuthScope] = useState<ConnectorAuthScope>('USER_PERSONAL');
  const [authType, setAuthType] = useState<ConnectorAuthType>('OAUTH_2_1');
  const [toolsDraft, setToolsDraft] = useState<readonly ConnectorToolSnapshot[]>([]);
  const [meters, setMeters] = useState<readonly PricingMeterEntity[]>([]);
  const [meterReadForbidden, setMeterReadForbidden] = useState(false);
  const [pricingTarget, setPricingTarget] = useState<{
    readonly lockedTool: LockedPricingConnectorTool;
    readonly existingMeter: PricingMeterEntity | null;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFlatMeters = useCallback(async () => {
    setMeterReadForbidden(false);
    try {
      const res = await adminBillingApi.listMeters({ page: 1, pageSize: 200, mode: 'FLAT_UNIT' });
      setMeters(res.items);
    } catch (err: unknown) {
      const status =
        (err as { httpStatus?: number; status?: number })?.httpStatus ??
        (err as { status?: number })?.status;
      if (status === 403) setMeterReadForbidden(true);
      setMeters([]);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setIcon(editingConnector?.icon ?? 'plug');
    setIconBusy(false);
    setErrorMsg(null);
    setPricingTarget(null);
    if (editingConnector) {
      setSlug(editingConnector.slug);
      setName(editingConnector.name);
      setCategory(editingConnector.category ?? 'office_general');
      setDescription(editingConnector.description ?? '');
      setTransportType(editingConnector.transportType);
      setEndpointUrl(
        typeof editingConnector.endpointConfig?.url === 'string'
          ? editingConnector.endpointConfig.url
          : '',
      );
      setAuthScope(editingConnector.authScope);
      setAuthType(editingConnector.authType);
      setToolsDraft(editingConnector.toolsSnapshot);
    } else {
      setSlug('');
      setName('');
      setCategory('office_general');
      setDescription('');
      setTransportType('MCP_STREAMABLE_HTTP');
      setEndpointUrl('');
      setAuthScope('USER_PERSONAL');
      setAuthType('OAUTH_2_1');
      setToolsDraft([]);
    }
    void loadFlatMeters();
  }, [open, editingConnector, loadFlatMeters]);

  const metersByKey = useMemo(
    () => new Map(meters.map((m) => [m.meterKey, m])),
    [meters],
  );
  const canManagePricing =
    !meterReadForbidden && permissions.includes('admin.pricing.manage');
  const isSystemInternal = editingConnector?.visibility === 'SYSTEM_INTERNAL';

  const updateToolItem = (
    rawToolName: string,
    patch: { readonly displayName?: string; readonly hitlLevel?: HitlLevel },
  ) => {
    setToolsDraft((prev) =>
      prev.map((t) => (t.rawToolName === rawToolName ? { ...t, ...patch } : t)),
    );
  };

  const mergeParsedHttpTools = (incoming: readonly ConnectorToolSnapshot[]) => {
    setToolsDraft((prev) => {
      const next = [...prev];
      for (const tool of incoming) {
        const idx = next.findIndex((item) => item.rawToolName === tool.rawToolName);
        if (idx >= 0) {
          next[idx] = { ...tool, meterKey: next[idx]!.meterKey, hitlLevel: next[idx]!.hitlLevel };
        } else {
          next.push(tool);
        }
      }
      return next;
    });
  };

  const removeToolItem = (rawToolName: string) => {
    setToolsDraft((prev) => prev.filter((t) => t.rawToolName !== rawToolName));
  };

  const handleOpenToolPricing = (
    tool: ConnectorToolSnapshot,
    canonicalMeterKey: string,
    existingMeter: PricingMeterEntity | null,
  ) => {
    if (!editingConnector) return;
    setPricingTarget({
      lockedTool: {
        connectorId: editingConnector.id,
        connectorSlug: editingConnector.slug,
        connectorName: name.trim() || editingConnector.name,
        rawToolName: tool.rawToolName,
        toolDisplayName: tool.displayName || tool.rawToolName,
        meterKey: canonicalMeterKey,
      },
      existingMeter,
    });
  };

  const handleInlinePricingSaved = async (savedMeterKey?: string) => {
    await loadFlatMeters();
    if (!editingConnector || !pricingTarget || !savedMeterKey) return;
    const targetRawName = pricingTarget.lockedTool.rawToolName;
    const currentTool = toolsDraft.find((t) => t.rawToolName === targetRawName);
    if (!currentTool || currentTool.meterKey === savedMeterKey) {
      onSaved();
      return;
    }
    const nextTools = toolsDraft.map((t) =>
      t.rawToolName === targetRawName ? { ...t, meterKey: savedMeterKey } : t,
    );
    setToolsDraft(nextTools);
    try {
      await adminCapabilityApi.updateConnector(editingConnector.id, { toolsSnapshot: nextTools });
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步工具计费绑定失败，请点击保存配置重试');
    }
  };

  const handleSave = async () => {
    if (!name.trim() || (!editingConnector && !slug.trim())) {
      setErrorMsg('请填写官方连接器中文名称与唯一标识（slug）。');
      return;
    }
    if (transportType === 'MCP_STREAMABLE_HTTP' && !endpointUrl.trim()) {
      setErrorMsg('请填写标准 MCP 服务端点地址。');
      return;
    }
    if (transportType === 'HTTP_BRIDGE' && toolsDraft.length === 0) {
      setErrorMsg('请先通过 cURL 或 OpenAPI 解析并导入至少一个 HTTP 接口。');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const endpointConfig =
        transportType === 'MCP_STREAMABLE_HTTP' && endpointUrl.trim()
          ? { url: endpointUrl.trim() }
          : {};
      if (editingConnector) {
        await adminCapabilityApi.updateConnector(editingConnector.id, {
          name: name.trim(),
          category,
          icon,
          description: description.trim(),
          endpointConfig,
          authScope,
          authType,
          toolsSnapshot: toolsDraft,
        });
        toast.success('官方连接器已更新');
      } else {
        await adminCapabilityApi.createConnector({
          slug: slug.trim(),
          name: name.trim(),
          category,
          icon,
          description: description.trim(),
          transportType,
          endpointConfig,
          authScope,
          authType,
          httpTools: transportType === 'HTTP_BRIDGE' ? toolsDraft.map((t) => ({ ...t })) : undefined,
          skipDiscovery: true,
        });
        toast.success('官方连接器已创建');
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存官方连接器失败');
    } finally {
      setSaving(false);
    }
  };

  const isHttpBridge = transportType === 'HTTP_BRIDGE';
  const isLegacyTransport =
    Boolean(editingConnector) &&
    transportType !== 'MCP_STREAMABLE_HTTP' &&
    transportType !== 'HTTP_BRIDGE';
  const transportOptions = isLegacyTransport
    ? [...TRANSPORT_OPTIONS, { value: transportType, label: '已废弃协议（建议删除重建）' }]
    : [...TRANSPORT_OPTIONS];
  const authTypeLabel =
    AUTH_TYPE_OPTIONS.find((opt) => opt.value === authType)?.label ?? authType;

  return (
    <>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        size="lg"
        title={editingConnector ? `编辑官方连接器 · ${editingConnector.name}` : '新建官方连接器'}
        description={
          isSystemInternal
            ? '配置平台内部底座服务端点、全租户共享凭证与单工具计价。'
            : '配置官方连接器传输协议、认证方式与单工具计价。'
        }
        footer={
          <ModalFormFooter
            onCancel={() => onOpenChange(false)}
            onSubmit={() => void handleSave()}
            submitLabel="保存配置"
            loading={saving || iconBusy}
          />
        }
      >
        <div className="space-y-4">
          {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
          {isLegacyTransport ? (
            <InlineCallout tone="warn">
              该连接器使用已废弃的传输协议，建议删除后按标准 MCP 或 HTTP 接口桥接重建。
            </InlineCallout>
          ) : null}

          {isSystemInternal ? (
            <Surface tone="subtle" border="hairline" radius="md" padding="sm">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone="wathet">平台内部底座</Tag>
                <Tag tone="gray">{CONNECTOR_TRANSPORT_LABELS[transportType] ?? transportType}</Tag>
                <Tag tone="gray">
                  {CONNECTOR_AUTH_SCOPE_LABELS[authScope]} · {authTypeLabel}
                </Tag>
                <Text size="label" tone="muted" mono className="ml-auto">
                  {slug}
                </Text>
              </div>
            </Surface>
          ) : null}

          <AssetIconPicker value={icon} fallback="plug" onChange={setIcon} onBusy={setIconBusy} />
          <FormField id="admin-conn-name" label="连接器中文名">
            {(control) => (
              <TextInput
                {...control}
                autoComplete="off"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：工商企查官方连接器"
              />
            )}
          </FormField>

          {!editingConnector ? (
            <FormField
              id="admin-conn-slug"
              label="连接器标识（slug）"
              description="2-24 位小写字母、数字或下划线，创建后不可修改。"
            >
              {(control) => (
                <TextInput
                  {...control}
                  spellCheck={false}
                  autoComplete="off"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="例如：biz_lookup"
                />
              )}
            </FormField>
          ) : null}

          <FormField id="admin-conn-desc" label="能力简介">
            {(control) => (
              <TextInput
                {...control}
                autoComplete="off"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="面向商家展示的一句话能力介绍"
              />
            )}
          </FormField>

          {!isSystemInternal ? (
            <>
              <FormField id="admin-conn-category" label="能力分类">
                {(control) => (
                  <SelectInput
                    id={control.id}
                    value={category}
                    options={CONNECTOR_CAPABILITY_CATEGORIES.map((code) => ({
                      value: code,
                      label: CONNECTOR_CAPABILITY_CATEGORY_LABELS[code],
                    }))}
                    onValueChange={(v) => setCategory(v as ConnectorCapabilityCategory)}
                  />
                )}
              </FormField>

              <FormField label="传输协议">
                {(control) => (
                  <SelectInput
                    id={control.id}
                    disabled={Boolean(editingConnector)}
                    value={transportType}
                    onValueChange={(v) => {
                      setTransportType(v as ConnectorTransportType);
                      if (!editingConnector) setToolsDraft([]);
                    }}
                    options={transportOptions}
                  />
                )}
              </FormField>
            </>
          ) : null}

          {transportType === 'MCP_STREAMABLE_HTTP' ? (
            <FormField id="admin-conn-url" label="服务端点地址">
              {(control) => (
                <TextInput
                  {...control}
                  type="url"
                  spellCheck={false}
                  autoComplete="off"
                  value={endpointUrl}
                  onChange={(e) => setEndpointUrl(e.target.value)}
                  placeholder="https://mcp.example.com/v1"
                />
              )}
            </FormField>
          ) : null}

          {!isSystemInternal ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField label="认证归属">
                {(control) => (
                  <SelectInput
                    id={control.id}
                    value={authScope}
                    onValueChange={(v) => {
                      const next = v as ConnectorAuthScope;
                      setAuthScope(next);
                      if (next === 'NONE') setAuthType('NONE');
                    }}
                    options={[...AUTH_SCOPE_OPTIONS]}
                  />
                )}
              </FormField>
              <FormField label="认证协议">
                {(control) => (
                  <SelectInput
                    id={control.id}
                    disabled={authScope === 'NONE'}
                    value={authType}
                    onValueChange={(v) => setAuthType(v as ConnectorAuthType)}
                    options={[...AUTH_TYPE_OPTIONS]}
                  />
                )}
              </FormField>
            </div>
          ) : null}

          {editingConnector &&
          editingConnector.authScope === 'PLATFORM_SHARED' &&
          editingConnector.authType !== 'NONE' ? (
            <>
              <Divider />
              <PlatformCredentialSection connector={editingConnector} onChanged={onSaved} />
            </>
          ) : null}

          {isHttpBridge && !isSystemInternal ? (
            <>
              <Divider />
              <HttpBridgeToolsSection onToolsParsed={mergeParsedHttpTools} />
            </>
          ) : null}

          {toolsDraft.length > 0 ? (
            <>
              <Divider />
              <ConnectorToolsConfigSection
                connectorSlug={slug}
                isSystemInternal={isSystemInternal}
                isSavedConnector={Boolean(editingConnector)}
                canManagePricing={canManagePricing}
                tools={toolsDraft}
                metersByKey={metersByKey}
                editableHttpTools={isHttpBridge && !isSystemInternal}
                onUpdateTool={updateToolItem}
                onRemoveTool={isHttpBridge && !isSystemInternal ? removeToolItem : undefined}
                onConfigurePricing={handleOpenToolPricing}
              />
            </>
          ) : null}
        </div>
      </Modal>

      <PricingMeterFormModal
        open={Boolean(pricingTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPricingTarget(null);
        }}
        editingMeter={pricingTarget?.existingMeter ?? null}
        lockedConnectorTool={pricingTarget?.lockedTool ?? null}
        activateImmediately
        onSaved={(savedKey) => void handleInlinePricingSaved(savedKey)}
      />
    </>
  );
}
