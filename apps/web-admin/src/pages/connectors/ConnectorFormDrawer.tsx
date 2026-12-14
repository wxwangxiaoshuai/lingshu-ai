import { AssetIconPicker } from '@lingshu/ui';
import type {
  ConnectorAuthScope,
  ConnectorAuthType,
  ConnectorDto,
  ConnectorToolSnapshot,
  ConnectorTransportType,
  HitlLevel,
  PricingMeterEntity,
} from '@lingshu/shared';
import {
  Button,
  Divider,
  Drawer,
  DrawerFormFooter,
  FormField,
  InlineCallout,
  SelectInput,
  Text,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { adminBillingApi } from '../../api/billing-api';
import { adminCapabilityApi } from '../../api/capability-api';
import { PlatformCredentialSection } from './PlatformCredentialSection';

interface ConnectorFormDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingConnector: ConnectorDto | null;
  readonly onSaved: () => void;
}

/** 管理端官方连接器新建/编辑抽屉（560px，支持 985 meterKey 绑定及无 pricing 权限 403 降级手动输入 R-03） */
export function ConnectorFormDrawer({
  open,
  onOpenChange,
  editingConnector,
  onSaved,
}: ConnectorFormDrawerProps) {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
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
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setIcon(editingConnector?.icon ?? 'plug');
    setIconBusy(false);
    setErrorMsg(null);
    if (editingConnector) {
      setSlug(editingConnector.slug);
      setName(editingConnector.name);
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
      setDescription('');
      setTransportType('MCP_STREAMABLE_HTTP');
      setEndpointUrl('');
      setAuthScope('USER_PERSONAL');
      setAuthType('OAUTH_2_1');
      setToolsDraft([]);
    }

    // 拉取 985 ACTIVE FLAT_UNIT 计费目录；遇 403 优雅降级为手动输入（风险 R-03）
    setMeterReadForbidden(false);
    void adminBillingApi
      .listMeters({ page: 1, pageSize: 100, mode: 'FLAT_UNIT', status: 'ACTIVE' })
      .then((res) => setMeters(res.items))
      .catch((err: unknown) => {
        const status = (err as { httpStatus?: number; status?: number })?.httpStatus ??
          (err as { status?: number })?.status;
        if (status === 403) {
          setMeterReadForbidden(true);
        }
        setMeters([]);
      });
  }, [open, editingConnector]);

  const updateToolItem = (
    rawToolName: string,
    patch: { readonly hitlLevel?: HitlLevel; readonly meterKey?: string | null },
  ) => {
    setToolsDraft((prev) =>
      prev.map((t) => (t.rawToolName === rawToolName ? { ...t, ...patch } : t)),
    );
  };

  const handleSave = async () => {
    if (!name.trim() || (!editingConnector && !slug.trim())) {
      setErrorMsg('请填写官方连接器中文名称与唯一标识（slug）。');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const endpointConfig = endpointUrl.trim() ? { url: endpointUrl.trim() } : {};
      if (editingConnector) {
        await adminCapabilityApi.updateConnector(editingConnector.id, {
          name: name.trim(),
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
          icon,
          description: description.trim(),
          transportType,
          endpointConfig,
          authScope,
          authType,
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

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={editingConnector ? `编辑官方连接器 · ${editingConnector.name}` : '新建官方连接器'}
      description="配置官方连接器传输协议、认证方式与单工具计费项。"
      footer={
        <DrawerFormFooter
          onCancel={() => onOpenChange(false)}
          onSubmit={() => void handleSave()}
          submitLabel="保存配置"
          loading={saving || iconBusy}
        />
      }
    >
      <div className="space-y-4">
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}

        <AssetIconPicker value={icon} fallback="plug" onChange={setIcon} onBusy={setIconBusy} />
        <FormField id="admin-conn-name" label="连接器中文名">
          {(control) => (
            <TextInput
              {...control}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：工商企查官方连接器"
            />
          )}
        </FormField>

        {!editingConnector ? (
          <FormField id="admin-conn-slug" label="连接器标识（slug）" description="2-24 位小写字母、数字或下划线，创建后不可修改。">
            {(control) => (
              <TextInput
                {...control}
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
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="面向商家展示的一句话能力介绍"
            />
          )}
        </FormField>

        <FormField label="传输协议">
          {() => (
            <SelectInput
              disabled={Boolean(editingConnector)}
              value={transportType}
              onValueChange={(v) => setTransportType(v as ConnectorTransportType)}
              options={[
                { value: 'NATIVE', label: '内置能力' },
                { value: 'MCP_STREAMABLE_HTTP', label: '标准 MCP（Streamable HTTP）' },
                { value: 'MCP_SSE', label: '标准 MCP（SSE）' },
                { value: 'HTTP_BRIDGE', label: 'HTTP 接口桥接' },
              ]}
            />
          )}
        </FormField>

        {transportType !== 'NATIVE' ? (
          <FormField id="admin-conn-url" label="服务端点地址">
            {(control) => (
              <TextInput
                {...control}
                value={endpointUrl}
                onChange={(e) => setEndpointUrl(e.target.value)}
                placeholder="https://mcp.example.com/v1"
              />
            )}
          </FormField>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="认证归属">
            {() => (
              <SelectInput
                value={authScope}
                onValueChange={(v) => {
                  const next = v as ConnectorAuthScope;
                  setAuthScope(next);
                  if (next === 'NONE') setAuthType('NONE');
                }}
                options={[
                  { value: 'NONE', label: '无需授权' },
                  { value: 'PLATFORM_SHARED', label: '平台托管授权' },
                  { value: 'TENANT_SHARED', label: '全店共享授权' },
                  { value: 'USER_PERSONAL', label: '个人账号授权' },
                ]}
              />
            )}
          </FormField>
          <FormField label="认证协议">
            {() => (
              <SelectInput
                disabled={authScope === 'NONE'}
                value={authType}
                onValueChange={(v) => setAuthType(v as ConnectorAuthType)}
                options={[
                  { value: 'NONE', label: '无' },
                  { value: 'OAUTH_2_1', label: 'OAuth 2.1' },
                  { value: 'API_KEY', label: 'API Key' },
                  { value: 'BEARER', label: 'Bearer Token' },
                ]}
              />
            )}
          </FormField>
        </div>

        {editingConnector &&
        editingConnector.authScope === 'PLATFORM_SHARED' &&
        editingConnector.authType !== 'NONE' ? (
          <>
            <Divider />
            <PlatformCredentialSection connector={editingConnector} onChanged={onSaved} />
          </>
        ) : null}

        {editingConnector && toolsDraft.length > 0 ? (
          <>
            <Divider />
            <div className="space-y-3">
              <Text as="h3" size="label" weight="semibold">
                单工具默认确认级别与计费项绑定
              </Text>
              {meterReadForbidden ? (
                <InlineCallout tone="warn">
                  当前账号无计费目录读取权限，如需绑定工具收费项请手动输入已知计费项标识（meterKey）。
                </InlineCallout>
              ) : null}
              {toolsDraft.map((tool) => (
                <div key={tool.rawToolName} className="space-y-2">
                  <Text as="p" size="label" weight="medium">
                    {tool.displayName || tool.rawToolName}
                  </Text>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <SelectInput
                      aria-label={`${tool.rawToolName}默认确认级别`}
                      value={tool.hitlLevel}
                      onValueChange={(v) =>
                        updateToolItem(tool.rawToolName, { hitlLevel: v as HitlLevel })
                      }
                      options={[
                        { value: 'L1_AUTO', label: '自动执行' },
                        { value: 'L2_INLINE_CONFIRM', label: '执行前需确认' },
                        { value: 'L3_STRONG_APPROVAL', label: '强审批（不可降级）' },
                      ]}
                    />
                    {meterReadForbidden ? (
                      <TextInput
                        aria-label={`${tool.rawToolName}计费项标识`}
                        value={tool.meterKey ?? ''}
                        onChange={(e) =>
                          updateToolItem(tool.rawToolName, {
                            meterKey: e.target.value.trim() || null,
                          })
                        }
                        placeholder="留空表示免费调用"
                      />
                    ) : (
                      <SelectInput
                        aria-label={`${tool.rawToolName}计费项`}
                        value={tool.meterKey ?? '__FREE__'}
                        onValueChange={(v) =>
                          updateToolItem(tool.rawToolName, {
                            meterKey: v === '__FREE__' ? null : v,
                          })
                        }
                        options={[
                          { value: '__FREE__', label: '免费调用（不扣点）' },
                          ...meters.map((m) => ({
                            value: m.meterKey,
                            label: `${m.displayName}（${m.meterKey}）`,
                          })),
                        ]}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}
