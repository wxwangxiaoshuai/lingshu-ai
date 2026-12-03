import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Lock } from 'lucide-react';
import {
  AuthLayout,
  Button,
  FormField,
  InlineCallout,
  PasswordInput,
  PhoneInput,
} from '@lingshu/ui';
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
  const [submitting, setSubmitting] = useState(false);

  const redirectTo = resolveSafeRedirect(searchParams.get('redirect'));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);

    const mobileOk = MOBILE_RE.test(mobile.trim());
    setMobileError(mobileOk ? undefined : '请输入正确的 11 位手机号');

    const pwdOk = password.length > 0;
    setPasswordError(pwdOk ? undefined : '请输入管理员密码');

    if (!mobileOk || !pwdOk) return;

    setSubmitting(true);
    try {
      const payload = await adminAuthApi.login({
        mobile: mobile.trim(),
        password,
      });
      applyAdminPayload(payload);
      void navigate(redirectTo, { replace: true });
    } catch (err) {
      setFormError(err instanceof ApiHttpError ? err.message : '登录失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="登录管理控制台"
      subtitle="灵枢 AI 平台运营与风控中心"
      variant="admin"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

        <FormField label="管理员手机号" error={mobileError}>
          {(control) => (
            <PhoneInput
              {...control}
              name="mobile"
              spellCheck={false}
              className="h-control-auth"
              autoComplete="tel"
              disabled={submitting}
              placeholder="请输入 11 位手机号"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value);
                if (mobileError) setMobileError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField label="登录密码" error={passwordError}>
          {(control) => (
            <PasswordInput
              {...control}
              name="password"
              className="h-control-auth"
              autoComplete="current-password"
              disabled={submitting}
              prefixIcon={<Lock className="h-4 w-4" strokeWidth={1.75} />}
              placeholder="请输入管理员密码"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError(undefined);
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
            className="h-control-auth w-full"
          >
            登录管理控制台
          </Button>
        </div>

        <p className="pt-1 text-center text-label text-content-subtle">
          平台管理员账号由运维初始化，如需重置密码请联系系统管理员
        </p>
      </form>
    </AuthLayout>
  );
}
