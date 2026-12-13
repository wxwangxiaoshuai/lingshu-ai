import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { AuthLayout, AuthResultMark, Button, FormField, InlineCallout, PasswordInput, PhoneInput, SmsCodeInput, toast, Text, linkClassName } from '@lingshu/ui';
import { MerchantApiError, merchantAuthApi } from '../api-client';

const MOBILE_RE = /^1\d{10}$/;
const CODE_RE = /^\d{6}$/;

function isStrongPassword(val: string): boolean {
  return val.length >= 8 && val.length <= 32 && /[A-Za-z]/.test(val) && /\d/.test(val);
}

export function MerchantForgotPasswordPage() {
  const navigate = useNavigate();

  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [mobileError, setMobileError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [confirmError, setConfirmError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();

  const [sendingSms, setSendingSms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [resetDone, setResetDone] = useState(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const handleSendSms = async () => {
    setFormError(undefined);
    if (!MOBILE_RE.test(mobile.trim())) {
      setMobileError('请输入 11 位手机号');
      return;
    }
    setMobileError(undefined);

    setSendingSms(true);
    try {
      const res = await merchantAuthApi.sendSms({ mobile: mobile.trim(), scene: 'reset_password' });
      setCooldown(res.cooldownSeconds);
      toast.success('验证码已发送，请注意查收');
    } catch (err) {
      setFormError(err instanceof MerchantApiError ? err.message : '发送验证码失败，请稍后重试');
    } finally {
      setSendingSms(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(undefined);

    const mobileOk = MOBILE_RE.test(mobile.trim());
    setMobileError(mobileOk ? undefined : '请输入 11 位手机号');

    const codeOk = CODE_RE.test(code.trim());
    setCodeError(codeOk ? undefined : '请输入 6 位数字验证码');

    const pwdOk = isStrongPassword(newPassword);
    setPasswordError(pwdOk ? undefined : '密码需为 8~32 位，且同时包含字母和数字');

    const confirmOk = confirmPassword === newPassword && confirmPassword.length > 0;
    setConfirmError(confirmOk ? undefined : '两次输入的密码不一致，请重新输入');

    if (!mobileOk || !codeOk || !pwdOk || !confirmOk) return;

    setSubmitting(true);
    try {
      await merchantAuthApi.resetPassword({
        mobile: mobile.trim(),
        code: code.trim(),
        newPassword,
      });
      setNewPassword('');
      setConfirmPassword('');
      setResetDone(true);
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'AUTH_SMS_INVALID') {
        setCodeError(err.message);
      } else {
        setFormError(err instanceof MerchantApiError ? err.message : '重置密码失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (resetDone) {
    return (
      <AuthLayout
        title="密码已重置"
        subtitle="请使用新密码登录。"
        leading={<AuthResultMark status="success" />}
        variant="merchant"
      >
        <Button type="button" variant="primary" size="lg" className="auth-submit w-full" onClick={() => void navigate('/login', { replace: true })}>
          前往登录
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="找回登录密码"
      subtitle="重置后，该账号在所有设备上的旧会话将下线。"
      variant="merchant"
    >
      <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

        <FormField label="手机号" error={mobileError}>
          {(control) => (
            <PhoneInput
              {...control}
              name="mobile"
              spellCheck={false}
              autoComplete="tel"
              disabled={submitting}
              plain
              placeholder="请输入 11 位手机号"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value);
                if (mobileError) setMobileError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField label="短信验证码" error={codeError}>
          {(control) => (
            <SmsCodeInput
              {...control}
              name="smsCode"
              spellCheck={false}
              disabled={submitting}
              layout="split"
              placeholder="请输入 6 位验证码"
              value={code}
              cooldownSeconds={cooldown}
              sending={sendingSms}
              onSendCode={() => void handleSendSms()}
              onChange={(e) => {
                setCode(e.target.value);
                if (codeError) setCodeError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField label="新密码" error={passwordError}>
          {(control) => (
            <PasswordInput
              {...control}
              autoComplete="new-password"
              toggleLabel="新密码"
              disabled={submitting}
              placeholder="8–32 位，包含字母和数字"
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (passwordError) setPasswordError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField label="确认新密码" error={confirmError}>
          {(control) => (
            <PasswordInput
              {...control}
              autoComplete="new-password"
              toggleLabel="确认新密码"
              disabled={submitting}
              placeholder="请再次输入新密码"
              value={confirmPassword}
              onChange={(e) => {
                setConfirmPassword(e.target.value);
                if (confirmError) setConfirmError(undefined);
              }}
            />
          )}
        </FormField>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          loading={submitting}
          className="auth-submit w-full"
        >
          重置密码
        </Button>

        <Text as="div" size="label" className="auth-foot flex items-center justify-center">
          <Link to="/login" className={linkClassName({ size: 'label' })}>
            返回登录
          </Link>
        </Text>
      </form>
    </AuthLayout>
  );
}
