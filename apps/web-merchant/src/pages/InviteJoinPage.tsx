import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AuthLayout, AuthResultMark, Button, FormField, InlineCallout, PasswordInput, PhoneInput, SmsCodeInput, TextInput, toast, Text, linkClassName } from '@lingshu/ui';
import {
  MerchantApiError,
  merchantAuthApi,
  publicInviteApi,
  type PublicInviteMetaDto,
} from '../api-client';

const MOBILE_RE = /^1[3-9]\d{9}$/;
const CODE_RE = /^\d{6}$/;

function isStrongPassword(val: string): boolean {
  return val.length >= 8 && val.length <= 32 && /[A-Za-z]/.test(val) && /\d/.test(val);
}

export function InviteJoinPage() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();

  const [loadingMeta, setLoadingMeta] = useState(true);
  const [inviteMeta, setInviteMeta] = useState<PublicInviteMetaDto | null>(null);
  const [invalidMessage, setInvalidMessage] = useState<string | null>(null);

  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');

  const [mobileError, setMobileError] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [nameError, setNameError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();

  const [sendingSms, setSendingSms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingMeta(true);
    setInvalidMessage(null);
    publicInviteApi
      .getMeta(token)
      .then((meta) => {
        if (!active) return;
        setInviteMeta(meta);
      })
      .catch((err) => {
        if (!active) return;
        setInvalidMessage(
          err instanceof MerchantApiError
            ? err.message
            : '链接可能已过期或被撤销，请联系企业主理人重新获取。',
        );
      })
      .finally(() => {
        if (active) setLoadingMeta(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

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
      const res = await merchantAuthApi.sendSms({ mobile: mobile.trim(), scene: 'invite_join' });
      setCooldown(res.cooldownSeconds);
      toast.success('验证码已发送，请注意查收');
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'RESOURCE_CONFLICT') {
        setMobileError(err.message);
      } else {
        setFormError(err instanceof MerchantApiError ? err.message : '发送验证码失败，请稍后重试');
      }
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

    const nameTrim = displayName.trim();
    const nameOk = nameTrim.length >= 2 && nameTrim.length <= 20;
    setNameError(nameOk ? undefined : '请输入 2~20 字姓名');

    const pwdOk = isStrongPassword(password);
    setPasswordError(pwdOk ? undefined : '密码需为 8~32 位，且同时包含字母和数字');

    if (!mobileOk || !codeOk || !nameOk || !pwdOk) return;

    setSubmitting(true);
    try {
      await publicInviteApi.submitJoinRequest(token, {
        mobile: mobile.trim(),
        code: code.trim(),
        displayName: nameTrim,
        password,
      });
      setSubmitted(true);
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'INVITE_INVALID_OR_EXPIRED') {
        setInvalidMessage(err.message);
      } else if (err instanceof MerchantApiError && err.code === 'AUTH_SMS_INVALID') {
        setCodeError(err.message);
      } else if (
        err instanceof MerchantApiError &&
        (err.code === 'RESOURCE_CONFLICT' || err.code === 'JOIN_REQUEST_DUPLICATE')
      ) {
        setMobileError(err.message);
      } else {
        setFormError(err instanceof MerchantApiError ? err.message : '提交申请失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingMeta) {
    return (
      <AuthLayout
        title="正在读取邀请信息…"
        subtitle="请稍候。"
        leading={<AuthResultMark status="loading" />}
        variant="merchant"
      >
        <p role="status" className="sr-only">正在核验团队邀请信息</p>
      </AuthLayout>
    );
  }

  if (invalidMessage || !inviteMeta) {
    return (
      <AuthLayout
        title="邀请链接已失效"
        subtitle={invalidMessage ?? '链接可能已过期或被撤销，请联系企业主理人重新获取。'}
        leading={<AuthResultMark status="expired" />}
        variant="merchant"
      >
        <Button type="button" variant="primary" size="lg" className="auth-submit w-full" onClick={() => void navigate('/login')}>
          前往登录
        </Button>
      </AuthLayout>
    );
  }

  if (submitted) {
    return (
      <AuthLayout
        title="加入申请已提交"
        subtitle="请等待企业主理人审核，审核通过后会短信通知你。"
        leading={<AuthResultMark status="success" />}
        variant="merchant"
      >
        <Button type="button" variant="primary" size="lg" className="auth-submit w-full" onClick={() => void navigate('/login')}>
          前往登录
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={`受邀加入「${inviteMeta.tenantName}」`}
      subtitle={`${inviteMeta.storeName}\u3000·\u3000${inviteMeta.roleLabel}\u3000·\u3000需主理人审核`}
      subtitleVariant="notice"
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
                onChange={(e) => { setMobile(e.target.value); if (mobileError) setMobileError(undefined); }}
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
                onChange={(e) => { setCode(e.target.value); if (codeError) setCodeError(undefined); }}
              />
            )}
          </FormField>

          <FormField label="真实姓名" error={nameError}>
            {(control) => (
              <TextInput
                {...control}
                name="displayName"
                autoComplete="name"
                maxLength={20}
                disabled={submitting}
                placeholder="请输入真实姓名"
                value={displayName}
                onChange={(e) => { setDisplayName(e.target.value); if (nameError) setNameError(undefined); }}
              />
            )}
          </FormField>

          <FormField label="登录密码" error={passwordError}>
            {(control) => (
              <PasswordInput
                {...control}
                name="password"
                autoComplete="new-password"
                toggleLabel="登录密码"
                disabled={submitting}
                placeholder="8–32 位，包含字母和数字"
                value={password}
                onChange={(e) => { setPassword(e.target.value); if (passwordError) setPasswordError(undefined); }}
              />
            )}
          </FormField>

          <Button type="submit" variant="primary" size="lg" loading={submitting} className="auth-submit w-full">
            提交加入申请
          </Button>

          <Text as="div" size="label" tone="muted" className="auth-foot flex items-center justify-center">
            <Link to="/login" className={linkClassName({ size: 'label' })}>
              返回登录
            </Link>
          </Text>
        </form>
    </AuthLayout>
  );
}
