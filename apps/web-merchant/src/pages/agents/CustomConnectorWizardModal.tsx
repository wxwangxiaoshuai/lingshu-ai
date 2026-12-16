import { AssetIconPicker } from '@lingshu/ui';
import {
  CONNECTOR_CAPABILITY_CATEGORIES,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  type ConnectorAuthType,
  type ConnectorCapabilityCategory,
  type ConnectorId,
  type ConnectorTransportType,
} from '@lingshu/shared';
import {
  Button,
  Checkbox,
  FormField,
  InlineCallout,
  Modal,
  PasswordInput,
  ScrollArea,
  RadioGroup,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { merchantCapabilityApi, type ParsedHttpToolDto } from '../../api/capability-api';

interface CustomConnectorWizardModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canManageTeam: boolean;
  readonly onCreated: () => void;
}

type ImportMode = 'curl' | 'openapi' | 'mcp';

interface EditableToolItem {
  readonly tool: ParsedHttpToolDto;
  readonly selected: boolean;
  readonly customDisplayName: string;
}

/** 商家端全档位 3 步自定义连接器向导（居中 Modal size="lg"，自动生成合规 slug，支持启用或暂存草稿） */
export function CustomConnectorWizardModal({
  open,
  onOpenChange,
  canManageTeam,
  onCreated,
}: CustomConnectorWizardModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [importMode, setImportMode] = useState<ImportMode>('curl');
  const [rawSource, setRawSource] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parsedTools, setParsedTools] = useState<readonly EditableToolItem[]>([]);

  const [name, setName] = useState('');
  const [category, setCategory] = useState<ConnectorCapabilityCategory>('office_general');
  const [icon, setIcon] = useState('plug');
  const [iconBusy, setIconBusy] = useState(false);
  const [description, setDescription] = useState('');
  const [ownerScope, setOwnerScope] = useState<'USER' | 'TENANT'>('USER');
  const [authType, setAuthType] = useState<ConnectorAuthType>('NONE');
  const [secretValue, setSecretValue] = useState('');

  const [testing, setTesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const draftRef = useRef<{ id: ConnectorId; hasSecret: boolean } | null>(null);
  const busy = testing || submitting;
  const discardDraft = useCallback(async () => {
    const draft = draftRef.current;
    if (!draft) return;
    if (draft.hasSecret) await merchantCapabilityApi.revokeCredential(draft.id);
    await merchantCapabilityApi.deleteConnector(draft.id);
    draftRef.current = null;
  }, []);

  useEffect(() => {
    if (!open) return;
    setIcon('plug');
    setIconBusy(false);
    setStep(1);
    setImportMode('curl');
    setRawSource('');
    setMcpUrl('');
    setParsedTools([]);
    setName('');
    setCategory('office_general');
    setDescription('');
    setOwnerScope(canManageTeam ? 'TENANT' : 'USER');
    setAuthType('NONE');
    setSecretValue('');
    setErrorMsg(null);
    setTestResult(null);
  }, [open, canManageTeam]);

  const handleParse = async () => {
    setErrorMsg(null);
    if (importMode === 'mcp') {
      if (!mcpUrl.trim().startsWith('http')) {
        setErrorMsg('请输入合法的 HTTP/HTTPS MCP 服务地址。');
        return;
      }
      setStep(2);
      return;
    }
    if (!rawSource.trim()) {
      setErrorMsg(importMode === 'curl' ? '请先粘贴 cURL 命令。' : '请先粘贴 OpenAPI JSON 内容。');
      return;
    }
    setParsing(true);
    try {
      const payload =
        importMode === 'curl'
          ? { mode: 'curl' as const, curl: rawSource.trim() }
          : { mode: 'openapi' as const, openApiSpec: JSON.parse(rawSource.trim()) as unknown };
      const res = await merchantCapabilityApi.parseHttp(payload);
      setParsedTools(
        res.tools.map((tool) => ({
          tool,
          selected: true,
          customDisplayName: tool.displayName || tool.rawToolName,
        })),
      );
      if (res.tools.length === 0) {
        setErrorMsg('未解析出可用接口，请检查输入格式。');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '解析失败，请检查 cURL 或 OpenAPI 格式');
    } finally {
      setParsing(false);
    }
  };

  const buildCreateBody = () => {
    const slug = `custom_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const transportType: ConnectorTransportType =
      importMode === 'mcp' ? 'MCP_STREAMABLE_HTTP' : 'HTTP_BRIDGE';
    const authScope =
      authType === 'NONE'
        ? ('NONE' as const)
        : ownerScope === 'TENANT'
          ? ('TENANT_SHARED' as const)
          : ('USER_PERSONAL' as const);
    const httpTools =
      importMode === 'mcp'
        ? undefined
        : parsedTools
            .filter((item) => item.selected)
            .map((item) => ({
              ...item.tool,
              displayName: item.customDisplayName.trim() || item.tool.displayName,
            }));
    return {
      ownerScope,
      slug,
      name: name.trim(),
      category,
      icon,
      description: description.trim() || undefined,
      transportType,
      endpointConfig: importMode === 'mcp' ? { url: mcpUrl.trim() } : {},
      authScope,
      authType,
      authConfig: {},
      httpTools,
      skipDiscovery: true,
      initialStatus: 'DISABLED' as const,
    };
  };

  const prepareDraft = async () => {
    const existing = draftRef.current;
    if (existing) return existing.id;
    const connector = await merchantCapabilityApi.createConnector(buildCreateBody());
    const hasSecret = authType !== 'NONE' && Boolean(secretValue.trim());
    draftRef.current = { id: connector.id, hasSecret };
    if (hasSecret) {
      const secret = authType === 'BEARER'
        ? { bearerToken: secretValue.trim() }
        : { apiKey: secretValue.trim() };
      await merchantCapabilityApi.upsertCredential(connector.id, secret);
    }
    return connector.id;
  };

  const handleTestConnectivity = async () => {
    if (busy) return;
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      // 上次探测失败且清理未完成时，先重试清理旧草稿。
      if (!testResult?.ok) await discardDraft();
      const id = await prepareDraft();
      await merchantCapabilityApi.probeConnector(id);
      setTestResult({ ok: true, text: '连通测试通过，可以启用连接器。' });
    } catch (err) {
      const message = err instanceof Error ? err.message : '连通测试失败，请返回上一步检查配置';
      const cleaned = await discardDraft().then(() => true, () => false);
      setErrorMsg(cleaned ? message : `${message}。草稿清理失败，请重试。`);
    } finally {
      setTesting(false);
    }
  };

  const handleFinalize = async (asDraft: boolean) => {
    if (busy || (!asDraft && (!testResult?.ok || !draftRef.current))) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (asDraft && !testResult?.ok) await discardDraft();
      const id = await prepareDraft();
      if (!asDraft) await merchantCapabilityApi.updateConnector(id, { status: 'ACTIVE' });
      draftRef.current = null;
      toast.success(asDraft ? '已暂存为草稿' : '自定义连接器已创建并启用');
      onOpenChange(false);
      onCreated();
    } catch (err) {
      if (asDraft) await discardDraft().catch(() => undefined);
      setErrorMsg(err instanceof Error ? err.message : '保存连接器失败');
    } finally {
      setSubmitting(false);
    }
  };

  const leaveStep = async (next: 1 | 2 | 3 | null) => {
    if (busy) return;
    setSubmitting(true);
    try {
      await discardDraft();
      setTestResult(null);
      if (next === null) onOpenChange(false);
      else setStep(next);
    } catch {
      setErrorMsg('未能清理连接器草稿，请重试。');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedCount = parsedTools.filter((t) => t.selected).length;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!next) void leaveStep(null); }}
      size="lg"
      viewport="stable"
      scroll="pane"
      title="接入自定义系统"
      description="3 步完成自有接口或 MCP 接入，全套餐档位免费使用。"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-5">
        <div className="shrink-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { num: 1 as const, label: '1. 导入能力' },
            { num: 2 as const, label: '2. 范围与认证' },
            { num: 3 as const, label: '3. 测试并启用' },
          ].map((s) => (
            <Button
              key={s.num}
              type="button"
              variant={step === s.num ? 'primary' : 'secondary'}
              size="sm"
              disabled={busy || s.num >= step}
              onClick={() => void leaveStep(s.num)}
            >
              {s.label}
            </Button>
          ))}
        </div>

        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
        </div>
        <ScrollArea ariaLabel="当前步骤" className="min-h-0 flex-1">
        <div className="space-y-5">
        {step === 1 ? (
          <div className="space-y-4">
            <SegmentedControl
              aria-label="选择导入方式"
              value={importMode}
              onValueChange={(v) => {
                setImportMode(v as ImportMode);
                setErrorMsg(null);
              }}
              options={[
                { value: 'curl', label: '粘贴 cURL' },
                { value: 'openapi', label: '导入 OpenAPI' },
                { value: 'mcp', label: '填写 MCP 地址' },
              ]}
            />

            {importMode === 'mcp' ? (
              <FormField id="wizard-mcp-url" label="MCP 服务地址（Streamable HTTP）">
                {(control) => (
                  <TextInput
                    {...control}
                    type="url"
                    name="mcpUrl"
                    autoComplete="off"
                    value={mcpUrl}
                    onChange={(e) => setMcpUrl(e.target.value)}
                    placeholder="https://mcp.example.com/v1"
                  />
                )}
              </FormField>
            ) : (
              <FormField
                id="wizard-raw-source"
                label={importMode === 'curl' ? 'cURL 命令示例' : 'OpenAPI 3.0 JSON'}
              >
                {(control) => (
                  <Textarea
                    {...control}
                    rows={5}
                    value={rawSource}
                    onChange={(e) => setRawSource(e.target.value)}
                    placeholder={
                      importMode === 'curl'
                        ? 'curl -X GET "https://api.example.com/orders?status=open"'
                        : '{"openapi":"3.0.0","paths":{...}}'
                    }
                  />
                )}
              </FormField>
            )}

            {importMode !== 'mcp' ? (
              <div className="flex items-center justify-between gap-2">
                <Button type="button" variant="secondary" loading={parsing} onClick={() => void handleParse()}>
                  解析能力
                </Button>
                {parsedTools.length > 0 ? (
                  <StatusBadge tone="green">已解析 {selectedCount} 项能力</StatusBadge>
                ) : null}
              </div>
            ) : null}

            {parsedTools.length > 0 ? (
              <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="space-y-2">
                {parsedTools.map((item, idx) => (
                  <div key={item.tool.rawToolName} className="flex items-center gap-3">
                    <Checkbox
                      checked={item.selected}
                      onCheckedChange={(checked) =>
                        setParsedTools((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, selected: Boolean(checked) } : row,
                          ),
                        )
                      }
                      aria-label={`选择工具 ${item.customDisplayName}`}
                    />
                    <div className="flex-1">
                      <TextInput
                        value={item.customDisplayName}
                        onChange={(e) =>
                          setParsedTools((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, customDisplayName: e.target.value } : row,
                            ),
                          )
                        }
                        aria-label="工具中文名称"
                      />
                    </div>
                    <Text as="span" size="label" tone="muted" mono>
                      {item.tool.httpSpec.method}
                    </Text>
                  </div>
                ))}
              </Surface>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={importMode === 'mcp' ? !mcpUrl.trim() : selectedCount === 0}
                onClick={() => setStep(2)}
              >
                下一步：范围与认证
              </Button>
            </div>
          </div>
        ) : step === 2 ? (
          <div className="space-y-4">
            <AssetIconPicker value={icon} fallback="plug" onChange={setIcon} onBusy={setIconBusy} />
            <FormField id="wizard-conn-name" label="连接器名称">
              {(control) => (
                <TextInput
                  {...control}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：门店自有 ERP 系统"
                />
              )}
            </FormField>

            <FormField id="wizard-conn-desc" label="能力简介">
              {(control) => (
                <TextInput
                  {...control}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="一句话告诉数字员工它能做什么"
                />
              )}
            </FormField>

            <FormField id="wizard-conn-category" label="能力分类">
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

            <FormField
              label="归属范围"
              description={canManageTeam ? undefined : '仅老板或店长可创建「团队共享」连接器，当前默认归属「仅我可用」。'}
            >
              {() => (
                <RadioGroup
                  aria-label="归属范围"
                  value={ownerScope}
                  onValueChange={(v) => setOwnerScope(v as 'USER' | 'TENANT')}
                  options={[
                    { value: 'USER', label: '仅我可用（个人私有）' },
                    { value: 'TENANT', label: '团队共享（全店可用）', disabled: !canManageTeam },
                  ]}
                />
              )}
            </FormField>

            <FormField label="认证方式">
              {(control) => (
                <SelectInput
                  id={control.id}
                  aria-label="认证方式"
                  value={authType}
                  onValueChange={(v) => setAuthType(v as ConnectorAuthType)}
                  options={[
                    { value: 'NONE', label: '无需认证' },
                    { value: 'API_KEY', label: 'API Key 接口密钥' },
                    { value: 'BEARER', label: 'Bearer Token' },
                  ]}
                />
              )}
            </FormField>

            {authType !== 'NONE' ? (
              <FormField id="wizard-secret" label="认证密钥">
                {(control) => (
                  <PasswordInput
                    {...control}
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="请输入接口密钥或 Token"
                    autoComplete="off"
                  />
                )}
              </FormField>
            ) : null}

            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="secondary" onClick={() => setStep(1)}>
                上一步
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={iconBusy || !name.trim() || (authType !== 'NONE' && !secretValue.trim())}
                onClick={() => setStep(3)}
              >
                下一步：连通测试
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <Surface tone="subtle" radius="md" border="hairline" padding="md" className="space-y-2">
              <Text as="p" size="body" weight="medium">
                {name}
              </Text>
              <Text as="p" size="label" tone="muted">
                归属：{ownerScope === 'TENANT' ? '团队共享' : '仅我可用'} · 免费调用（不扣工具点）
              </Text>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={testing}
                disabled={submitting}
                onClick={() => void handleTestConnectivity()}
              >
                执行连通性测试
              </Button>
            </Surface>

            {testResult ? (
              <InlineCallout tone={testResult.ok ? 'success' : 'error'}>{testResult.text}</InlineCallout>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => void leaveStep(2)}>
                上一步
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  loading={submitting}
                  disabled={testing}
                  onClick={() => void handleFinalize(true)}
                >
                  暂存为草稿
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  loading={submitting}
                  disabled={testing || !testResult?.ok}
                  onClick={() => void handleFinalize(false)}
                >
                  完成并启用
                </Button>
              </div>
            </div>
          </div>
        )}
        </div>
        </ScrollArea>
      </div>
    </Modal>
  );
}
