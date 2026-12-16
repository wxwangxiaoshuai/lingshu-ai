import type { ConnectorDto } from '@lingshu/shared';
import { Button, FormField, PasswordInput, Text, TextInput } from '@lingshu/ui';

interface ConnectorCredentialSectionProps {
  readonly detail: ConnectorDto;
  readonly canEditCredential: boolean;
  readonly basicUsername: string;
  readonly secretInput: string;
  readonly savingSecret: boolean;
  readonly onBasicUsernameChange: (value: string) => void;
  readonly onSecretInputChange: (value: string) => void;
  readonly onSaveCredential: () => void;
  readonly onOAuthConnect: () => void;
  readonly onRequestRevoke: () => void;
}

/** 连接器详情弹窗内的「凭证与授权」区块（支持 OAuth / 接口密钥 / 账号密码） */
export function ConnectorCredentialSection({
  detail,
  canEditCredential,
  basicUsername,
  secretInput,
  savingSecret,
  onBasicUsernameChange,
  onSecretInputChange,
  onSaveCredential,
  onOAuthConnect,
  onRequestRevoke,
}: ConnectorCredentialSectionProps) {
  if (detail.authScope === 'NONE' || detail.authScope === 'PLATFORM_SHARED') {
    return null;
  }

  const isBasicAuth = detail.authType === 'BASIC';
  const canSubmitSecret = isBasicAuth
    ? Boolean(basicUsername.trim() && secretInput.trim())
    : Boolean(secretInput.trim());

  return (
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
            <Button type="button" variant="primary" size="sm" onClick={onOAuthConnect}>
              {detail.credentialStatus === 'CONFIGURED' ? '重新授权' : '一键授权'}
            </Button>
            {detail.credentialStatus === 'CONFIGURED' ? (
              <Button type="button" variant="danger-outline" size="sm" onClick={onRequestRevoke}>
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
          {isBasicAuth ? (
            <FormField id="detail-basic-username" label="接口账号">
              {(control) => (
                <TextInput
                  {...control}
                  name="username"
                  spellCheck={false}
                  autoComplete="off"
                  value={basicUsername}
                  onChange={(e) => onBasicUsernameChange(e.target.value)}
                  placeholder="请输入外部系统接口账号…"
                />
              )}
            </FormField>
          ) : null}
          <FormField id="detail-secret-input" label={isBasicAuth ? '接口密码' : '更新接口密钥'}>
            {(control) => (
              <PasswordInput
                {...control}
                name={isBasicAuth ? 'password' : 'apiKey'}
                value={secretInput}
                onChange={(e) => onSecretInputChange(e.target.value)}
                placeholder={
                  isBasicAuth
                    ? '请输入外部系统接口密码（仅单向加密保存）…'
                    : '请输入新的接口密钥（仅单向加密保存）…'
                }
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
              disabled={!canSubmitSecret}
              onClick={onSaveCredential}
            >
              保存凭证
            </Button>
            {detail.credentialStatus === 'CONFIGURED' ? (
              <Button type="button" variant="danger-outline" size="sm" onClick={onRequestRevoke}>
                断开凭证
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
