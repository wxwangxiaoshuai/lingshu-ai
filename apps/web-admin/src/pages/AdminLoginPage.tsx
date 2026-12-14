import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { AuthLayout, Button, FormField, InlineCallout, PasswordInput, PhoneInput, Text, linkClassName } from '@lingshu/ui';
import { adminAuthApi, ApiHttpError } from '../api-client';
import { useAdminSession } from '../session/admin-session';

const MOBILE_RE = /^1\d{10}$/;

function resolveSafeRedirect(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return '/overview';
  }
  return raw;
}

/** 管理端独立登录页（BR-02 / UI-05：仅支持平台管理员手机号+密码登录，严禁出现注册或自助找回入口） */
export function AdminLoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { applyAdminPayload } = useAdminSession();

  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [mobileError, setMobileError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();
  const [accountLocked, setAccountLocked] = useState(false);
  /** 服务端凭证失败时字段标红（banner 已有文案，不重复字段错误） */
  const [fieldsInvalid, setFieldsInvalid] = useState(false);
  const [fieldSummary, setFieldSummary] = useState<readonly { id: string; message: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const focusTarget = useRef<string | null>(null);

  useEffect(() => {
    const id = focusTarget.current;
    if (!id) return;
    focusTarget.current = null;
    document.getElementById(id)?.focus();
  });

  const redirectTo = resolveSafeRedirect(searchParams.get('redirect'));
  const sessionExpired = searchParams.get('reason') === 'expired';
  const fieldsDisabled = submitting || accountLocked;

  const clearFieldMarks = () => {
    setMobileError(undefined);
    setPasswordError(undefined);
    setFieldsInvalid(false);
    setFieldSummary([]);
    if (accountLocked) setAccountLocked(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (accountLocked) return;
    setFormError(undefined);
    setFieldsInvalid(false);

    const mobileOk = MOBILE_RE.test(mobile.trim());
    const pwdOk = password.length > 0;
    const summary = [
      mobileOk ? null : { id: 'admin-login-mobile', message: '请输入 11 位手机号' },
      pwdOk ? null : { id: 'admin-login-password', message: '请输入管理员密码' },
    ].filter((item): item is { id: string; message: string } => item !== null);
    setMobileError(mobileOk ? undefined : '请输入 11 位手机号');
    setPasswordError(pwdOk ? undefined : '请输入管理员密码');
    setFieldSummary(summary.length > 1 ? summary : []);
    if (summary.length > 0) {
      focusTarget.current = summary.length > 1 ? 'admin-login-errors' : summary[0]!.id;
      return;
    }

    setSubmitting(true);
    try {
      const payload = await adminAuthApi.login({
        mobile: mobile.trim(),
        password,
      });
      applyAdminPayload(payload);
      void navigate(redirectTo, { replace: true });
    } catch (err) {
      if (
        err instanceof ApiHttpError &&
        (err.status === 429 || err.code === 'AUTH_ACCOUNT_LOCKED' || err.code === 'AUTH_ACCOUNT_DISABLED')
      ) {
        setAccountLocked(true);
        setFieldsInvalid(true);
      } else {
        setFieldsInvalid(true);
      }
      setFormError(err instanceof ApiHttpError ? err.message : '登录失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="登录管理控制台"
      subtitle="平台运营与计费治理"
      variant="admin"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {sessionExpired && !formError ? (
          <InlineCallout tone="warn">当前管理员会话已失效或已在其他设备登录，请重新验证身份。</InlineCallout>
        ) : null}
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}
        {fieldSummary.length > 0 ? (
          <div id="admin-login-errors" tabIndex={-1} role="alert" className="space-y-1">
            <Text as="p" weight="semibold">请先修正以下问题</Text>
            <ul className="space-y-1">
              {fieldSummary.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`} className={linkClassName({ size: 'label' })}>{item.message}</a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <FormField id="admin-login-mobile" label="管理员手机号" error={mobileError}>
          {(control) => (
            <PhoneInput
              {...control}
              name="mobile"
              spellCheck={false}
              className="h-control-auth"
              autoComplete="tel"
              disabled={fieldsDisabled}
              aria-invalid={mobileError || fieldsInvalid ? true : undefined}
              placeholder="请输入 11 位手机号…"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value);
                clearFieldMarks();
              }}
            />
          )}
        </FormField>

        <FormField id="admin-login-password" label="登录密码" error={passwordError}>
          {(control) => (
            <PasswordInput
              {...control}
              name="password"
              className="h-control-auth"
              autoComplete="current-password"
              disabled={fieldsDisabled}
              aria-invalid={passwordError || fieldsInvalid ? true : undefined}
              placeholder="请输入管理员密码…"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                clearFieldMarks();
              }}
            />
          )}
        </FormField>

        <div className="pt-2">
          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={submitting}
            disabled={accountLocked}
            className="h-control-auth w-full"
          >
            {submitting
              ? '正在验证身份…'
              : accountLocked
                ? '账号已临时锁定'
                : sessionExpired
                  ? '重新登录'
                  : '登录管理控制台'}
          </Button>
        </div>
      </form>

      <Text as="p" size="label" tone="subtle" className="mt-4 text-pretty">
        仅授权平台运维与审计人员登录。如需重置密码，请联系超级管理员。
      </Text>
    </AuthLayout>
  );
}
