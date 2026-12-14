import {
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  type ConnectorAuditDto,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  Button,
  ConnectorAccessHero,
  Divider,
  Drawer,
  FormField,
  InlineCallout,
  PasswordInput,
  Text,
  toast,
  type ConnectorStampHue,
} from '@lingshu/ui';
import { AssetIcon } from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorToolsSection } from './ConnectorToolsSection';
import { startOAuthPopupSession } from './oauth-popup';

function accessHue(detail: ConnectorDto): ConnectorStampHue {
  if (detail.status === 'SUSPENDED_BY_PLATFORM') return 'orange';
  if (detail.ownerScope === 'USER' || detail.authScope === 'USER_PERSONAL') return 'wathet';
  if (detail.ownerScope === 'TENANT') return 'turquoise';
  return 'blue';
}

function accessState(detail: ConnectorDto): string {
  if (detail.status === 'SUSPENDED_BY_PLATFORM') return CONNECTOR_STATUS_LABELS.SUSPENDED_BY_PLATFORM;
  if (detail.status === 'DISABLED') return CONNECTOR_STATUS_LABELS.DISABLED;
  if (detail.authScope === 'NONE' || detail.credentialStatus === 'CONFIGURED') return '已连接';
  return '未连接';
}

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

  const isPlatformOfficial = detail.ownerScope === 'PLATFORM';
  const isUserPrivate = detail.ownerScope === 'USER';
  const canEditGovernance = isUserPrivate || canManageTeam;
  // 官方连接器工具定义由平台维护，商家端不可触发同步，防止 403
  const canSyncTools = !isPlatformOfficial && canEditGovernance;
  const canProbe =
    detail.status === 'ACTIVE' &&
    (detail.authScope === 'NONE' || detail.credentialStatus === 'CONFIGURED');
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

  const handleProbeConnection = async () => {
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await merchantCapabilityApi.probeConnector(detail.id);
      setTestFeedback({
        ok: true,
        text: `连通正常 · 耗时 ${res.durationMs}ms`,
      });
    } catch (err) {
      setTestFeedback({
        ok: false,
        text: `连通异常：${err instanceof Error ? err.message : '目标地址不可达'}`,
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
      >
        <div className="space-y-5">
          <ConnectorAccessHero
            hue={accessHue(detail)}
            icon={<AssetIcon value={detail.icon} fallback="plug" />}
            title={`${CONNECTOR_OWNER_SCOPE_LABELS[detail.ownerScope]} · ${accessState(detail)}`}
            description={detail.description || '外部能力连接器详情与工具治理'}
          />

          {!canEditGovernance ? (
            <InlineCallout tone="info">
              由老板或店长统一管理，你可查看能力清单或管理个人账号授权。
            </InlineCallout>
          ) : (
            <Text as="p" size="label" tone="muted">
              {isUserPrivate
                ? '个人账号授权仅你本人可用。'
                : '团队共享授权，数字员工可在权限范围内调用。'}
            </Text>
          )}

          {testFeedback ? (
            <InlineCallout tone={testFeedback.ok ? 'success' : 'error'}>{testFeedback.text}</InlineCallout>
          ) : null}

          {detail.authScope === 'PLATFORM_SHARED' ? (
            <InlineCallout tone="info">
              {detail.credentialStatus === 'CONFIGURED'
                ? '该连接器由平台统一托管凭证，当前已就绪，数字员工可直接调用。'
                : '该连接器为平台托管共享能力，当前尚未完成平台侧凭证配置，请等待平台开通。'}
            </InlineCallout>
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
                canEditCredential ? (
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={() => void handleOAuthConnect()}
                    >
                      {detail.credentialStatus === 'CONFIGURED' ? '重新授权' : '一键授权'}
                    </Button>
                    {detail.credentialStatus === 'CONFIGURED' ? (
                      <Button type="button" variant="danger-outline" size="sm" onClick={() => setRevokeConfirmOpen(true)}>
                        断开授权
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <Text as="p" size="label" tone="muted">
                    由老板或店长统一完成团队授权。
                  </Text>
                )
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

          <ConnectorToolsSection
            detail={detail}
            canEditGovernance={canEditGovernance}
            canSyncTools={canSyncTools}
            actions={
              canSyncTools || canProbe ? (
                <>
                  {canSyncTools ? (
                    <Button type="button" variant="secondary" size="sm" loading={syncing} onClick={() => void handleSyncTools()}>
                      同步工具
                    </Button>
                  ) : null}
                  {canProbe ? (
                    <Button type="button" variant="secondary" size="sm" loading={testing} onClick={() => void handleProbeConnection()}>
                      测试连通
                    </Button>
                  ) : null}
                </>
              ) : undefined
            }
            onToolOverride={(rawToolName, patch) => void handleToolOverride(rawToolName, patch)}
          />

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
