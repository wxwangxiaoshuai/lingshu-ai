import {
  CONNECTOR_OWNER_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  type ConnectorAuditDto,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  Accordion,
  AlertDialog,
  AssetIcon,
  Button,
  ConnectorAccessHero,
  Divider,
  InlineCallout,
  Modal,
  Switch,
  Text,
  toast,
  type ConnectorStampHue,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantCapabilityApi } from '../../api/capability-api';
import { ConnectorCredentialSection } from './ConnectorCredentialSection';
import {
  canUserEditConnectorCredential,
  canUserEditConnectorDefinition,
  canUserEditConnectorGovernance,
  isConnectorCredentialConfigured,
} from './connector-permissions';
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
  if (!detail.installedEnabled) return '已停用';
  if (isConnectorCredentialConfigured(detail)) return '已连接';
  return '未连接';
}

interface ConnectorDetailModalProps {
  readonly connector: ConnectorDto | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly canManageTeam: boolean;
  readonly onUpdated: () => void;
}

/** 商家端连接器详情治理弹窗（Modal md，严格遵循权限门控与审计懒加载） */
export function ConnectorDetailModal({
  connector,
  open,
  onOpenChange,
  canManageTeam,
  onUpdated,
}: ConnectorDetailModalProps) {
  const [detail, setDetail] = useState<ConnectorDto | null>(connector);
  const [secretInput, setSecretInput] = useState('');
  const [basicUsername, setBasicUsername] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [revokeConfirmOpen, setRevokeConfirmOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [audits, setAudits] = useState<readonly ConnectorAuditDto[] | null>(null);
  const [loadingAudits, setLoadingAudits] = useState(false);

  useEffect(() => {
    setDetail(connector);
    setSecretInput('');
    setBasicUsername('');
    setAudits(null);
  }, [connector, open]);

  if (!detail) return null;

  const isPlatformOfficial = detail.ownerScope === 'PLATFORM';
  const isUserPrivate = detail.ownerScope === 'USER';
  const canEditDefinition = canUserEditConnectorDefinition(detail, canManageTeam);
  const canEditGovernance = canUserEditConnectorGovernance(detail, canManageTeam);
  const isMcpTransport =
    detail.transportType === 'MCP_STREAMABLE_HTTP' || detail.transportType === 'MCP_SSE';
  const hasCredential = isConnectorCredentialConfigured(detail);
  // 仅自定义 MCP 且非平台暂停、凭证已就绪时展示「同步工具」，杜绝点击后触发 401/403
  const canSyncTools =
    canEditDefinition && isMcpTransport && detail.status !== 'SUSPENDED_BY_PLATFORM' && hasCredential;
  const canProbe =
    detail.status !== 'SUSPENDED_BY_PLATFORM' &&
    (detail.status === 'ACTIVE' || canEditDefinition) &&
    hasCredential;
  const canEditCredential = canUserEditConnectorCredential(detail, canManageTeam);
  const canViewAudits = canEditGovernance;

  const refreshDetail = async () => {
    const latest = await merchantCapabilityApi.getConnectorDetail(detail.id);
    setDetail(latest);
    onUpdated();
    return latest;
  };

  const handleSaveCredential = async () => {
    const isBasic = detail.authType === 'BASIC';
    if (isBasic ? !basicUsername.trim() || !secretInput.trim() : !secretInput.trim()) return;
    setSavingSecret(true);
    try {
      const payload = isBasic
        ? { username: basicUsername.trim(), password: secretInput.trim() }
        : detail.authType === 'BEARER'
          ? { bearerToken: secretInput.trim() }
          : { apiKey: secretInput.trim() };
      await merchantCapabilityApi.upsertCredential(detail.id, payload);
      setSecretInput('');
      setBasicUsername('');
      toast.success('凭证已加密保存');
      await refreshDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存凭证失败');
    } finally {
      setSavingSecret(false);
    }
  };

  const handleToggleDefinitionStatus = async () => {
    if (!canEditDefinition || detail.status === 'SUSPENDED_BY_PLATFORM' || togglingStatus) return;
    const nextStatus = detail.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    setTogglingStatus(true);
    try {
      await merchantCapabilityApi.updateConnector(detail.id, { status: nextStatus });
      await refreshDetail();
      toast.success(nextStatus === 'ACTIVE' ? '连接器已启用' : '连接器已停用');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新连接器状态失败');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleToggleInstalledEnabled = async (nextEnabled: boolean) => {
    if (!canEditGovernance || togglingStatus) return;
    setTogglingStatus(true);
    try {
      const updated = await merchantCapabilityApi.updateInstallation(detail.id, { enabled: nextEnabled });
      setDetail(updated);
      toast.success(nextEnabled ? '已在本企业启用该连接器' : '已在本企业停用该连接器');
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新连接器启停状态失败');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleDeleteConnector = async () => {
    if (!canEditDefinition || deleting) return;
    setDeleting(true);
    try {
      await merchantCapabilityApi.deleteConnector(detail.id);
      toast.success(`已删除连接器「${detail.name}」`);
      setDeleteConfirmOpen(false);
      onOpenChange(false);
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除连接器失败');
    } finally {
      setDeleting(false);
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
        await refreshDetail();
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
      await refreshDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '断开凭证失败');
    }
  };

  const handleSyncTools = async () => {
    setSyncing(true);
    try {
      await merchantCapabilityApi.syncTools(detail.id);
      // 同步接口不回读 install/credential，此处回读完整详情避免弹窗内凭证态丢失
      const latest = await refreshDetail();
      toast.success(`已同步 ${latest.toolCount} 个工具`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步工具目录失败');
    } finally {
      setSyncing(false);
    }
  };

  const handleProbeConnection = async () => {
    setTesting(true);
    try {
      const res = await merchantCapabilityApi.probeConnector(detail.id);
      toast.success(`连通正常 · 耗时 ${res.durationMs}ms`);
    } catch (err) {
      toast.error(`连通异常：${err instanceof Error ? err.message : '目标地址不可达'}`);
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
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        size="md"
        title={detail.name}
        description="外部能力连接器详情与工具治理"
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text as="p" size="label" tone="muted">
                {isUserPrivate
                  ? '个人账号授权仅你本人可用。'
                  : '团队共享授权，数字员工可在权限范围内调用。'}
              </Text>
              {isPlatformOfficial && detail.status === 'ACTIVE' ? (
                <div className="flex items-center gap-2">
                  <Text as="span" size="label" tone="muted">
                    企业内启用
                  </Text>
                  <Switch
                    checked={detail.installedEnabled}
                    disabled={togglingStatus}
                    aria-label={`在本企业启用${detail.name}`}
                    onCheckedChange={(checked) => void handleToggleInstalledEnabled(checked)}
                  />
                </div>
              ) : canEditDefinition ? (
                <div className="flex items-center gap-2">
                  {detail.status !== 'SUSPENDED_BY_PLATFORM' ? (
                    <Button
                      type="button"
                      variant={detail.status === 'ACTIVE' ? 'secondary' : 'primary'}
                      size="sm"
                      loading={togglingStatus}
                      onClick={() => void handleToggleDefinitionStatus()}
                    >
                      {detail.status === 'ACTIVE' ? '停用' : '启用'}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="danger-outline"
                    size="sm"
                    disabled={deleting}
                    onClick={() => setDeleteConfirmOpen(true)}
                  >
                    删除
                  </Button>
                </div>
              ) : null}
            </div>
          )}

          {detail.authScope === 'PLATFORM_SHARED' ? (
            <InlineCallout tone="info">
              {detail.credentialStatus === 'CONFIGURED'
                ? '该连接器由平台统一托管凭证，当前已就绪，数字员工可直接调用。'
                : '该连接器为平台托管共享能力，当前尚未完成平台侧凭证配置，请等待平台开通。'}
            </InlineCallout>
          ) : null}

          <ConnectorCredentialSection
            detail={detail}
            canEditCredential={canEditCredential}
            basicUsername={basicUsername}
            secretInput={secretInput}
            savingSecret={savingSecret}
            onBasicUsernameChange={setBasicUsername}
            onSecretInputChange={setSecretInput}
            onSaveCredential={() => void handleSaveCredential()}
            onOAuthConnect={() => void handleOAuthConnect()}
            onRequestRevoke={() => setRevokeConfirmOpen(true)}
          />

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
      </Modal>

      <AlertDialog
        open={revokeConfirmOpen}
        onOpenChange={setRevokeConfirmOpen}
        title="确认断开连接器凭证"
        description={`断开后，数字员工将暂时无法调用「${detail.name}」的受保护能力，后续可随时重新授权。`}
        confirmLabel="确认断开"
        tone="danger"
        onConfirm={() => void handleRevokeCredential()}
      />

      <AlertDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title="确认删除连接器"
        description={`删除「${detail.name}」后，数字员工将无法再调用该连接器，此操作不可恢复。`}
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={() => void handleDeleteConnector()}
      />
    </>
  );
}
