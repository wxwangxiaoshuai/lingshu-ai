import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Lock } from 'lucide-react';
import { AuthLayout, Button, FormField, InlineCallout, PasswordInput, PhoneInput, SmsCodeInput, UnderlineTabs, toast, Text, linkClassName } from '@lingshu/ui';
import { MerchantApiError, merchantAuthApi } from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

type LoginTab = 'password' | 'sms';

const MOBILE_RE = /^1\d{10}$/;
const CODE_RE = /^\d{6}$/;

const LOGIN_TABS = [
  { value: 'password' as const, label: '密码登录' },
  { value: 'sms' as const, label: '验证码登录' },
] as const;

function resolveSafeRedirect(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return '/workbench';
  }
  return raw;
}

export function MerchantLoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { applyAuthPayload } = useMerchantSession();

  const [tab, setTab] = useState<LoginTab>('password');
  const [mobile, setMobile] = useState(() => searchParams.get('mobile') ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mobileError, setMobileError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();
  const [fieldSummary, setFieldSummary] = useState<readonly { id: string; message: string }[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const focusTarget = useRef<string | null>(null);

  useEffect(() => {
    const id = focusTarget.current;
    if (!id) return;
    focusTarget.current = null;
    document.getElementById(id)?.focus();
  });
  const [sendingSms, setSendingSms] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const redirectTo = resolveSafeRedirect(searchParams.get('redirect'));

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const validateMobile = (val: string): boolean => {
    if (!MOBILE_RE.test(val.trim())) {
      setMobileError('请输入 11 位手机号');
      return false;
    }
    setMobileError(undefined);
    return true;
  };

  const validateCode = (val: string): boolean => {
    if (!CODE_RE.test(val.trim())) {
      setCodeError('请输入 6 位数字验证码');
      return false;
    }
    setCodeError(undefined);
    return true;
  };

  const handleSendSms = async () => {
    setFormError(undefined);
    if (!validateMobile(mobile)) return;

    setSendingSms(true);
    try {
      const res = await merchantAuthApi.sendSms({ mobile: mobile.trim(), scene: 'login' });
      setCooldown(res.cooldownSeconds);
      toast.success('验证码已发送，请注意查收');
    } catch (err) {
      const msg = err instanceof MerchantApiError ? err.message : '发送验证码失败，请稍后重试';
      setFormError(msg);
    } finally {
      setSendingSms(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);

    const mobileOk = validateMobile(mobile);
    const secondOk = tab === 'password' ? password.length > 0 : validateCode(code);
    if (tab === 'password') setPasswordError(secondOk ? undefined : '请输入登录密码');
    const summary = [
      mobileOk ? null : { id: 'merchant-login-mobile', message: '请输入 11 位手机号' },
      tab === 'password' && !secondOk ? { id: 'merchant-login-password', message: '请输入登录密码' } : null,
      tab === 'sms' && !secondOk ? { id: 'merchant-login-code', message: '请输入 6 位数字验证码' } : null,
    ].filter((item): item is { id: string; message: string } => item !== null);
    setFieldSummary(summary.length > 1 ? summary : []);
    if (summary.length > 0) {
      focusTarget.current = summary.length > 1 ? 'merchant-login-errors' : summary[0]!.id;
      return;
    }

    if (tab === 'password') {

      setSubmitting(true);
      try {
        const payload = await merchantAuthApi.loginByPassword({
          mobile: mobile.trim(),
          password,
        });
        applyAuthPayload(payload);
        void navigate(redirectTo, { replace: true });
      } catch (err) {
        setFormError(err instanceof MerchantApiError ? err.message : '登录失败，请稍后重试');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      const payload = await merchantAuthApi.loginBySms({
        mobile: mobile.trim(),
        code: code.trim(),
      });
      applyAuthPayload(payload);
      void navigate(redirectTo, { replace: true });
    } catch (err) {
      setFormError(err instanceof MerchantApiError ? err.message : '登录失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const form = (
    <form onSubmit={handleSubmit} className="space-y-3.5 pt-4" noValidate>
      {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}
      {fieldSummary.length > 0 ? (
        <div id="merchant-login-errors" tabIndex={-1} role="alert" className="space-y-1">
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

      <FormField id="merchant-login-mobile" label="手机号" error={mobileError}>
        {(control) => (
          <PhoneInput
            {...control}
            name="mobile"
            spellCheck={false}
            autoComplete="tel"
            disabled={submitting}
            placeholder="请输入 11 位手机号"
            value={mobile}
            onChange={(e) => {
              setMobile(e.target.value);
              if (mobileError) setMobileError(undefined);
            }}
            onBlur={() => {
              if (mobile.trim().length > 0) validateMobile(mobile);
            }}
          />
        )}
      </FormField>

      {tab === 'password' ? (
        <FormField id="merchant-login-password" label="登录密码" error={passwordError}>
          {(control) => (
            <PasswordInput
              {...control}
              name="password"
              autoComplete="current-password"
              disabled={submitting}
              prefixIcon={<Lock className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
              placeholder="请输入密码"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError(undefined);
              }}
            />
          )}
        </FormField>
      ) : (
        <FormField id="merchant-login-code" label="短信验证码" error={codeError}>
          {(control) => (
            <SmsCodeInput
              {...control}
              name="smsCode"
              spellCheck={false}
              disabled={submitting}
              placeholder="请输入 6 位验证码"
              value={code}
              cooldownSeconds={cooldown}
              sending={sendingSms}
              onSendCode={() => void handleSendSms()}
              onChange={(e) => {
                setCode(e.target.value);
                if (codeError) setCodeError(undefined);
              }}
              onBlur={() => {
                if (code.trim().length > 0) validateCode(code);
              }}
            />
          )}
        </FormField>
      )}

      {tab === 'password' ? (
        <div className="flex items-center justify-end">
          <Link to="/forgot-password" className={linkClassName({ size: 'label' })}>
            忘记密码？
          </Link>
        </div>
      ) : null}

      <div className="pt-1">
        <Button type="submit" variant="primary" size="lg" loading={submitting} className="w-full">
          登录
        </Button>
      </div>
    </form>
  );

  return (
    <AuthLayout
      variant="merchant"
      title="登录商家工作台"
      subtitle="欢迎回来，继续今天的经营任务。"
    >
      <UnderlineTabs
        ariaLabel="商家登录方式"
        items={LOGIN_TABS.map((item) => ({ ...item, content: item.value === tab ? form : null }))}
        value={tab}
        onChange={(next) => {
          setTab(next);
          setFormError(undefined);
          setFieldSummary([]);
          setMobileError(undefined);
          setPasswordError(undefined);
          setCodeError(undefined);
        }}
      />

      <Text as="div" size="label" tone="muted" className="mt-4 flex items-center justify-center gap-1.5">
        <span>还没有账号？</span>
        <Link to="/register" className={linkClassName({ size: 'label' })}>免费注册</Link>
      </Text>

      <details className="mt-4 text-center">
        <summary className="cursor-pointer list-none">
          <Text size="label" tone="subtle">其他登录方式</Text>
        </summary>
        <Text as="p" size="label" tone="subtle" className="mt-1.5">
          微信、抖音、邮箱、QQ 暂未开放
        </Text>
      </details>
    </AuthLayout>
  );
}
