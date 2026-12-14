import type { ConnectorDto } from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  FormField,
  InlineCallout,
  PasswordInput,
  StatusBadge,
  Text,
  toast,
} from '@lingshu/ui';
import { useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';
import { startAdminOAuthPopupSession } from './admin-oauth-popup';

interface PlatformCredentialSectionProps {
  readonly connector: ConnectorDto;
  readonly onChanged: () => void;
}

/** 管理端 PLATFORM_SHARED 连接器托管凭证配置与 OAuth 2.1 授权区块 */
export function PlatformCredentialSection({
  connector,
  onChanged,
}: PlatformCredentialSectionProps) {
  const [secretInput, setSecretInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);

  if (connector.authScope !== 'PLATFORM_SHARED' || connector.authType === 'NONE') {
    return null;
  }

  const configured = connector.credentialStatus === 'CONFIGURED';

  const handleOAuthAuthorize = async () => {
    setAuthorizing(true);
    try {
      const session = await startAdminOAuthPopupSession({
        authorize: () => adminCapabilityApi.authorizeOAuth(connector.id),
      });
      if (session.popupBlocked) {
        toast.info('授权弹窗被浏览器拦截，请允许弹窗后重试');
      }
      const res = await session.completion;
      if (res.status === 'AUTHORIZED') {
        toast.success(`已完成「${connector.name}」平台托管授权`);
        onChanged();
      } else if (res.status === 'DENIED') {
        toast.error('平台 OAuth 授权已被拒绝');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发起平台托管 OAuth 授权失败');
    } finally {
      setAuthorizing(false);
    }
  };

  const handleSaveStatic = async () => {
    if (!secretInput.trim()) return;
    setSaving(true);
    try {
      const payload =
        connector.authType === 'BEARER'
          ? { bearerToken: secretInput.trim() }
          : { apiKey: secretInput.trim() };
      await adminCapabilityApi.upsertCredential(connector.id, payload);
      setSecretInput('');
      toast.success('平台托管凭证已加密保存');
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存平台托管凭证失败');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    setRevoking(true);
    try {
      await adminCapabilityApi.revokeCredential(connector.id);
      toast.success('已吊销平台托管凭证');
      setRevokeOpen(false);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '吊销平台托管凭证失败');
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Text as="h3" size="label" weight="semibold">
          平台托管凭证（全租户共享）
        </Text>
        <StatusBadge tone={configured ? 'green' : 'orange'}>
          {configured ? '已配置就绪' : '待平台配置'}
        </StatusBadge>
      </div>

      {!configured ? (
        <InlineCallout tone="warn">
          该连接器采用平台托管授权，完成下方凭证配置前，商家端将显示为「平台配置中」且不可调用。
        </InlineCallout>
      ) : connector.credentialMaskedHint ? (
        <Text as="p" size="label" tone="muted">
          当前托管凭证：<Text as="span" mono>{connector.credentialMaskedHint}</Text>
        </Text>
      ) : null}

      {connector.authType === 'OAUTH_2_1' ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="primary"
            size="sm"
            loading={authorizing}
            onClick={() => void handleOAuthAuthorize()}
          >
            {configured ? '重新 OAuth 授权' : '发起平台 OAuth 授权'}
          </Button>
          {configured ? (
            <Button
              type="button"
              variant="danger-outline"
              size="sm"
              onClick={() => setRevokeOpen(true)}
            >
              吊销凭证
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-2">
          <FormField
            id="admin-platform-secret"
            label={connector.authType === 'BEARER' ? '平台共享 Bearer Token' : '平台共享 API Key'}
          >
            {(control) => (
              <PasswordInput
                {...control}
                value={secretInput}
                onChange={(e) => setSecretInput(e.target.value)}
                placeholder="输入新凭证（单向加密保存，不回显原文）"
                autoComplete="off"
              />
            )}
          </FormField>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={saving}
              disabled={!secretInput.trim()}
              onClick={() => void handleSaveStatic()}
            >
              保存平台凭证
            </Button>
            {configured ? (
              <Button
                type="button"
                variant="danger-outline"
                size="sm"
                onClick={() => setRevokeOpen(true)}
              >
                吊销凭证
              </Button>
            ) : null}
          </div>
        </div>
      )}

      <AlertDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title="确认吊销平台托管凭证"
        description={`吊销后，所有租户将立即暂停使用「${connector.name}」的受保护能力，直至管理端重新配置凭证。`}
        confirmLabel="确认吊销"
        tone="danger"
        loading={revoking}
        onConfirm={() => void handleConfirmRevoke()}
      />
    </div>
  );
}
