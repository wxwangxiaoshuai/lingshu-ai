import {
  CONNECTOR_AUTH_SCOPE_LABELS,
  CONNECTOR_HITL_LABELS,
  CONNECTOR_OWNER_SCOPE_LABELS,
  type ConnectorAuditDto,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  Button,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  PasswordInput,
  SelectInput,
  StatusBadge,
  Switch,
  Text,
  toast,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';
import { startOAuthPopupSession } from './oauth-popup';

interface ConnectorDetailDrawerProps {
  readonly connector: ConnectorDto | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canManageTeam: boolean;
  readonly onUpdated: () => void;
}

/** 商家端连接器详情治理抽屉（560px，严格遵循 P1-1 审计权限门控与展开懒加载） */
export function ConnectorDetailDrawer({
  connector,
  open,
  onOpenChange,
  canManageTeam,
  onUpdated,
}: ConnectorDetailDrawerProps) {
  const [detail, setDetail] = useState<ConnectorDto | null>(connector);
  const [secretInput, setSecretInput] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [audits, setAudits] = useState<readonly ConnectorAuditDto[] | null>(null);
  const [loadingAudits, setLoadingAudits] = useState(false);

  useEffect(() => {
    setDetail(connector);
    setSecretInput('');
    setTestFeedback(null);
    setAudits(null);
  }, [connector, open]);

  if (!detail) return null;

  const isUserPrivate = detail.ownerScope === 'USER';
  const canEditGovernance = isUserPrivate || canManageTeam;
  const canEditCredential =
    detail.authScope === 'USER_PERSONAL' || (detail.authScope === 'TENANT_SHARED' && canManageTeam);
  // 规则 P1-1：仅 USER 私有或具备 connector.manage 时渲染并懒加载审计，杜绝执行专员触发 403
  const canViewAudits = isUserPrivate || canManageTeam;

  const handleSaveCredential = async () => {
    if (!secretInput.trim()) return;
    setSavingSecret(true);
    try {
      const payload =
        detail.authType === 'BEARER'
          ? { bearerToken: secretInput.trim() }
          : { apiKey: secretInput.trim() };
      await merchantCapabilityApi.upsertCredential(detail.id, payload);
      setSecretInput('');
      toast.success('凭证已加密保存');
      const latest = await merchantCapabilityApi.getConnectorDetail(detail.id);
      setDetail(latest);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存凭证失败');
    } finally {
      setSavingSecret(false);
    }
  };

  const handleOAuthConnect = async () => {
    try {
      const session = await startOAuthPopupSession({
        authorize: () => merchantCapabilityApi.authorizeOAuth(detail.id),
      });
      if (session.popupBlocked) {
        toast.info('授权弹窗被浏览器拦截，请允许弹窗后重试');
      }
      const res = await session.completion;
      if (res.status === 'AUTHORIZED') {
        toast.success(`已完成「${detail.name}」授权`);
        const latest = await merchantCapabilityApi.getConnectorDetail(detail.id);
        setDetail(latest);
        onUpdated();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起 OAuth 授权失败');
    }
  };

  const handleRevokeCredential = async () => {
    try {
      await merchantCapabilityApi.revokeCredential(detail.id);
      toast.success('已断开连接器凭证');
      setRevokeConfirmOpen(false);
      const latest = await merchantCapabilityApi.getConnectorDetail(detail.id);
      setDetail(latest);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '断开凭证失败');
    }
  };

  const handleSyncTools = async () => {
    setSyncing(true);
    try {
      const updated = await merchantCapabilityApi.syncTools(detail.id);
      setDetail(updated);
      toast.success(`已同步 ${updated.toolCount} 个工具`);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步工具目录失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleSandboxTest = async () => {
    const firstTool = detail.toolsSnapshot[0];
    if (!firstTool) {
      toast.info('当前连接器暂无可测试的工具，请先同步工具目录');
      return;
    }
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await merchantCapabilityApi.sandboxRun(detail.id, {
        rawToolName: firstTool.rawToolName,
        args: {},
        dryRun: true,
      });
      setTestFeedback({
        ok: res.ok,
        text: res.ok
          ? `连通正常 · 耗时 ${res.durationMs}ms`
          : `连通异常：${res.responsePreview || '目标地址不可达'}`,
      });
    } catch (err) {
      setTestFeedback({
        ok: false,
        text: err instanceof Error ? err.message : '连通测试失败',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleToolOverride = async (
    rawToolName: string,
    patch: { readonly enabled?: boolean; readonly hitlLevel?: 'L1_AUTO' | 'L2_INLINE_CONFIRM' },
  ) => {
    const prev = detail.toolOverrides[rawToolName];
    try {
      const updated = await merchantCapabilityApi.updateInstallation(detail.id, {
        toolOverrides: {
          [rawToolName]: {
            enabled: patch.enabled ?? prev?.enabled ?? true,
            hitlLevel: patch.hitlLevel ?? prev?.hitlLevel,
          },
        },
      });
      setDetail(updated);
      toast.success('工具策略已更新');
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新工具策略失败');
    }
  };

  const loadAuditsLazy = async () => {
    if (!canViewAudits || audits !== null || loadingAudits) return;
    setLoadingAudits(true);
    try {
      const res = await merchantCapabilityApi.listAudits(detail.id, { page: 1, pageSize: 10 });
      setAudits(res.items);
    } catch {
      setAudits([]);
    } finally {
      setLoadingAudits(false);
    }
  };

  return (
    <>
      <Drawer
        open={open}
        onOpenChange={onOpenChange}
        size="sm"
        title={detail.name}
        description={detail.description || '外部能力连接器详情与工具治理'}
      >
        <div className="space-y-5">
          {!canEditGovernance ? (
            <InlineCallout tone="info">
              由老板或店长统一管理，你可查看能力清单或管理个人账号授权。
            </InlineCallout>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="gray">{CONNECTOR_OWNER_SCOPE_LABELS[detail.ownerScope]}</StatusBadge>
              <StatusBadge tone={detail.credentialStatus === 'CONFIGURED' || detail.authScope === 'NONE' ? 'green' : 'orange'}>
                {CONNECTOR_AUTH_SCOPE_LABELS[detail.authScope]}
              </StatusBadge>
            </div>
            <div className="flex items-center gap-2">
              {canEditGovernance ? (
                <Button type="button" variant="secondary" size="sm" loading={syncing} onClick={() => void handleSyncTools()}>
                  同步工具
                </Button>
              ) : null}
              <Button type="button" variant="secondary" size="sm" loading={testing} onClick={() => void handleSandboxTest()}>
                测试连通
              </Button>
            </div>
          </div>

          {testFeedback ? (
            <InlineCallout tone={testFeedback.ok ? 'success' : 'error'}>{testFeedback.text}</InlineCallout>
          ) : null}

          {detail.authScope !== 'NONE' && detail.authScope !== 'PLATFORM_SHARED' ? (
            <div className="space-y-3">
              <Text as="h3" size="label" weight="semibold">
                凭证与授权
              </Text>
              {detail.credentialMaskedHint ? (
                <Text as="p" size="label" tone="muted">
                  当前已配置：<Text as="span" mono>{detail.credentialMaskedHint}</Text>
                </Text>
              ) : null}
              {detail.authType === 'OAUTH_2_1' ? (
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={!canEditCredential}
                    onClick={() => void handleOAuthConnect()}
                  >
                    {detail.credentialStatus === 'CONFIGURED' ? '重新授权' : '一键授权'}
                  </Button>
                  {detail.credentialStatus === 'CONFIGURED' && canEditCredential ? (
                    <Button type="button" variant="danger-outline" size="sm" onClick={() => setRevokeConfirmOpen(true)}>
                      断开授权
                    </Button>
                  ) : null}
                </div>
              ) : canEditCredential ? (
                <div className="space-y-2">
                  <FormField id="detail-secret-input" label="更新接口密钥">
                    {(control) => (
                      <PasswordInput
                        {...control}
                        value={secretInput}
                        onChange={(e) => setSecretInput(e.target.value)}
                        placeholder="输入新的密钥（仅单向加密保存）"
                        autoComplete="off"
                      />
                    )}
                  </FormField>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      loading={savingSecret}
                      disabled={!secretInput.trim()}
                      onClick={() => void handleSaveCredential()}
                    >
                      保存凭证
                    </Button>
                    {detail.credentialStatus === 'CONFIGURED' ? (
                      <Button type="button" variant="danger-outline" size="sm" onClick={() => setRevokeConfirmOpen(true)}>
                        断开凭证
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <Divider />

          <div className="space-y-3">
            <Text as="h3" size="label" weight="semibold">
              可用工具（<Text as="span" mono>{detail.toolsSnapshot.length}</Text>）
            </Text>
            {detail.toolsSnapshot.length === 0 ? (
              <Text as="p" size="label" tone="muted">
                尚未同步到可用工具，点击上方「同步工具」拉取最新能力清单。
              </Text>
            ) : (
              <div className="space-y-2.5">
                {detail.toolsSnapshot.map((tool) => {
                  const override = detail.toolOverrides[tool.rawToolName];
                  const enabled = override?.enabled ?? true;
                  const effectiveHitl = override?.hitlLevel ?? tool.hitlLevel;
                  const isL3 = tool.hitlLevel === 'L3_STRONG_APPROVAL';
                  return (
                    <div key={tool.rawToolName} className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <Text as="p" size="body" weight="medium" className="truncate">
                          {tool.displayName || tool.rawToolName}
                        </Text>
                        <Text as="p" size="label" tone="muted" className="truncate">
                          {tool.isWriteExternal ? '写操作' : '只读查询'} · {CONNECTOR_HITL_LABELS[effectiveHitl]}
                        </Text>
                      </div>
                      <div className="flex items-center gap-2">
                        {!isL3 && canEditGovernance ? (
                          <div className="w-36">
                            <SelectInput
                              aria-label={`${tool.displayName}确认级别`}
                              value={effectiveHitl}
                              onValueChange={(val) =>
                                void handleToolOverride(tool.rawToolName, {
                                  hitlLevel: val as 'L1_AUTO' | 'L2_INLINE_CONFIRM',
                                })
                              }
                              options={[
                                { value: 'L1_AUTO', label: '自动执行' },
                                { value: 'L2_INLINE_CONFIRM', label: '执行前需确认' },
                              ]}
                            />
                          </div>
                        ) : null}
                        <Switch
                          checked={enabled}
                          disabled={!canEditGovernance}
                          aria-label={`启用${tool.displayName}`}
                          onCheckedChange={(checked) =>
                            void handleToolOverride(tool.rawToolName, { enabled: checked })
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {canViewAudits ? (
            <>
              <Divider />
              <Accordion
                type="single"
                collapsible
                onValueChange={(vals) => {
                  if (vals.includes('audits')) void loadAuditsLazy();
                }}
                items={[
                  {
                    value: 'audits',
                    title: '最近调用审计记录',
                    content: loadingAudits ? (
                      <Text as="p" size="label" tone="muted">
                        正在加载审计记录…
                      </Text>
                    ) : audits && audits.length > 0 ? (
                      <div className="space-y-2">
                        {audits.map((a) => (
                          <div key={a.id} className="flex items-center justify-between gap-2">
                            <Text as="span" size="label" className="truncate">
                              {a.rawToolName}
                            </Text>
                            <Text as="span" size="label" tone="muted" mono>
                              {a.status} · {a.durationMs}ms
                            </Text>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <Text as="p" size="label" tone="muted">
                        暂无调用记录。
                      </Text>
                    ),
                  },
                ]}
              />
            </>
          ) : null}
        </div>
      </Drawer>

      <AlertDialog
        open={revokeConfirmOpen}
        onOpenChange={setRevokeConfirmOpen}
        title="确认断开连接器凭证"
        description={`断开后，数字员工将暂时无法调用「${detail.name}」的受保护能力，后续可随时重新授权。`}
        confirmLabel="确认断开"
        tone="danger"
        onConfirm={() => void handleRevokeCredential()}
      />
    </>
  );
}
