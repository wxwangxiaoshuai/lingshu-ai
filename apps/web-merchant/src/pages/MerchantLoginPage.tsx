import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Lock, Sparkles } from 'lucide-react';
import { AuthLayout, Button, Checkbox, EmptyState, FormField, InlineCallout, PasswordInput, PhoneInput, SmsCodeInput, UnderlineTabs, toast, Text, linkClassName, Icon } from '@lingshu/ui';
import { MerchantApiError, merchantAuthApi } from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

type LoginTab = 'password' | 'sms' | 'qr';

const MOBILE_RE = /^1\d{10}$/;
const CODE_RE = /^\d{6}$/;

const LOGIN_TABS = [
  { value: 'password' as const, label: '密码登录' },
  { value: 'sms' as const, label: '验证码登录' },
  { value: 'qr' as const, label: '扫码登录' },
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
  const [submitting, setSubmitting] = useState(false);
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
    if (tab === 'password') {
      const pwdOk = password.length > 0;
      setPasswordError(pwdOk ? undefined : '请输入登录密码');
      if (!mobileOk || !pwdOk) return;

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

    const codeOk = validateCode(code);
    if (!mobileOk || !codeOk) return;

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

  return (
    <AuthLayout
      title="登录灵枢 AI"
      subtitle="商家经营工作台"
      variant="merchant"
      headerRight={
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => toast.info('帮助中心与接入文档即将上线')}
          className="hover:no-underline"
        >
          帮助中心
        </Button>
      }
      promoBanner={
        <Text as="div" size="label" className="flex items-center gap-2">
          <Icon tone="brand"><Sparkles className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} /></Icon>
          <Text tone="muted">
            <Text as="strong" weight="medium" tone="default">新用户专享：</Text>
            9.9 元完成企业认证，立返 50 元算力积分
          </Text>
        </Text>
      }
    >
      <div className="space-y-5">
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

        <UnderlineTabs
          ariaLabel="商家登录方式"
          items={LOGIN_TABS}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setFormError(undefined);
          }}
        />

        {tab === 'qr' ? (
          <EmptyState title="扫码登录即将上线" description="请先使用密码或验证码登录。" actionLabel="改用验证码登录" onAction={() => setTab('sms')} />
        ) : (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <FormField label="手机号" error={mobileError}>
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
                onBlur={() => {
                  if (mobile.trim().length > 0) validateMobile(mobile);
                }}
              />
            )}
          </FormField>

          {tab === 'password' ? (
            <div className="space-y-2">
              <FormField label="登录密码" error={passwordError}>
                {(control) => (
                  <PasswordInput
                    {...control}
                    name="password"
                    className="h-control-auth"
                    autoComplete="current-password"
                    disabled={submitting}
                    prefixIcon={<Lock className="h-4 w-4" strokeWidth={1.75} />}
                    placeholder="请输入登录密码"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (passwordError) setPasswordError(undefined);
                    }}
                  />
                )}
              </FormField>
              <div className="flex justify-end">
                <Link
                  to="/forgot-password"
                  className={linkClassName({ size: 'label' })}
                >
                  忘记密码？
                </Link>
              </div>
            </div>
          ) : (
            <FormField label="短信验证码" error={codeError}>
              {(control) => (
                <SmsCodeInput
                  {...control}
                  name="smsCode"
                  spellCheck={false}
                  className="h-control-auth"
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

          <Checkbox
            name="autoLogin"
            label="7 天内自动登录"
            defaultChecked
            disabled
            aria-label="7 天内自动登录（会话有效期固定，暂不支持关闭）"
          />

          <div className="pt-2">
            <Button
              type="submit"
              variant="primary"
              size="lg"
              loading={submitting}
              className="h-control-auth w-full"
            >
              登录
            </Button>
          </div>
        </form>
        )}

        <Text as="div" size="body" tone="muted" className="flex items-center justify-center gap-1 pt-1">
          <span>还没有商家账号？</span>
          <Link to="/register" className={linkClassName()}>
            免费注册
          </Link>
        </Text>
      </div>
    </AuthLayout>
  );
}
