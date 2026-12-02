import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Building2, Lock, Sparkles, User } from 'lucide-react';
import {
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  type TenantIndustry,
} from '@lingshu/shared/enums';
import {
  AuthLayout,
  FeishuButton,
  FormField,
  InlineCallout,
  PasswordInput,
  PhoneInput,
  SelectInput,
  SmsCodeInput,
  TextInput,
  toast,
} from '@lingshu/ui';
import { MerchantApiError, merchantAuthApi } from '../api-client';
import { useMerchantSession } from '../session/merchant-session';

const MOBILE_RE = /^1\d{10}$/;
const CODE_RE = /^\d{6}$/;

function isStrongPassword(val: string): boolean {
  return val.length >= 8 && val.length <= 32 && /[A-Za-z]/.test(val) && /\d/.test(val);
}

export function MerchantRegisterPage() {
  const navigate = useNavigate();
  const { applyAuthPayload } = useMerchantSession();

  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [industry, setIndustry] = useState<TenantIndustry | ''>('');

  const [mobileError, setMobileError] = useState<string | undefined>();
  const [mobileConflict, setMobileConflict] = useState(false);
  const [codeError, setCodeError] = useState<string | undefined>();
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [companyError, setCompanyError] = useState<string | undefined>();
  const [displayNameError, setDisplayNameError] = useState<string | undefined>();
  const [industryError, setIndustryError] = useState<string | undefined>();
  const [formError, setFormError] = useState<string | undefined>();

  const [sendingSms, setSendingSms] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const validateMobile = (val: string): boolean => {
    if (!MOBILE_RE.test(val.trim())) {
      setMobileError('请输入正确的 11 位手机号');
      setMobileConflict(false);
      return false;
    }
    setMobileError(undefined);
    return true;
  };

  const handleSendSms = async () => {
    setFormError(undefined);
    setMobileConflict(false);
    if (!validateMobile(mobile)) return;

    setSendingSms(true);
    try {
      const res = await merchantAuthApi.sendSms({ mobile: mobile.trim(), scene: 'register' });
      setCooldown(res.cooldownSeconds);
      toast.success('验证码已发送，请注意查收');
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'RESOURCE_CONFLICT') {
        setMobileError('该手机号已注册，请直接登录');
        setMobileConflict(true);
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
    setMobileConflict(false);

    const mobileOk = validateMobile(mobile);
    const codeOk = CODE_RE.test(code.trim());
    setCodeError(codeOk ? undefined : '请输入 6 位数字验证码');

    const pwdOk = isStrongPassword(password);
    setPasswordError(pwdOk ? undefined : '密码需为 8~32 位，且同时包含字母和数字');

    const compTrim = companyName.trim();
    const compOk = compTrim.length >= 2 && compTrim.length <= 50;
    setCompanyError(compOk ? undefined : '请输入 2~50 字企业或品牌名称');

    const nameTrim = displayName.trim();
    const nameOk = nameTrim.length >= 2 && nameTrim.length <= 20;
    setDisplayNameError(nameOk ? undefined : '请输入 2~20 字主理人姓名');

    const indOk = industry !== '';
    setIndustryError(indOk ? undefined : '请选择所属行业');

    if (!mobileOk || !codeOk || !pwdOk || !compOk || !nameOk || !indOk) return;

    setSubmitting(true);
    try {
      const payload = await merchantAuthApi.register({
        mobile: mobile.trim(),
        code: code.trim(),
        password,
        companyName: compTrim,
        displayName: nameTrim,
        industry,
      });
      applyAuthPayload(payload);
      toast.success('注册成功，已为您创建默认总店');
      void navigate('/workbench', { replace: true });
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'TENANT_NAME_CONFLICT') {
        setCompanyError(err.message);
      } else if (err instanceof MerchantApiError && err.code === 'RESOURCE_CONFLICT') {
        setMobileError('该手机号已注册，请直接登录');
        setMobileConflict(true);
      } else if (err instanceof MerchantApiError && err.code === 'AUTH_SMS_INVALID') {
        setCodeError(err.message);
      } else {
        setFormError(err instanceof MerchantApiError ? err.message : '注册失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="注册灵枢 AI 商家账号"
      subtitle="60 秒开通企业账号，自动创建默认总店并进入工作台"
      variant="merchant"
      promoBanner={
        <div className="flex items-center gap-2.5 text-label">
          <Sparkles className="h-4 w-4 shrink-0 text-brand" strokeWidth={1.75} aria-hidden="true" />
          <span className="text-content-muted">
            <strong className="font-semibold text-content">零门槛体验：</strong>
            注册即用全部基础经营能力，9.9 元认证立返 50 元算力积分
          </span>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

        <FormField
          label="手机号"
          error={
            mobileError ? (
              <span className="inline-flex items-center gap-1.5">
                <span>{mobileError}</span>
                {mobileConflict ? (
                  <Link
                    to={`/login?mobile=${encodeURIComponent(mobile.trim())}`}
                    className="font-medium text-brand underline"
                  >
                    去登录
                  </Link>
                ) : null}
              </span>
            ) : undefined
          }
        >
          {(control) => (
            <PhoneInput
              {...control}
              autoComplete="tel"
              disabled={submitting}
              placeholder="请输入 11 位手机号"
              value={mobile}
              onChange={(e) => {
                setMobile(e.target.value);
                if (mobileError) {
                  setMobileError(undefined);
                  setMobileConflict(false);
                }
              }}
              onBlur={() => {
                if (mobile.trim().length > 0) validateMobile(mobile);
              }}
            />
          )}
        </FormField>

        <FormField label="短信验证码" error={codeError}>
          {(control) => (
            <SmsCodeInput
              {...control}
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
            />
          )}
        </FormField>

        <FormField
          label="登录密码"
          description="8~32 位，需同时包含字母和数字"
          error={passwordError}
        >
          {(control) => (
            <PasswordInput
              {...control}
              autoComplete="new-password"
              disabled={submitting}
              prefixIcon={<Lock className="h-4 w-4" strokeWidth={1.75} />}
              placeholder="请设置登录密码"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (passwordError) setPasswordError(undefined);
              }}
            />
          )}
        </FormField>

        <FormField label="企业或品牌名称" error={companyError}>
          {(control) => (
            <TextInput
              {...control}
              maxLength={50}
              disabled={submitting}
              prefixIcon={<Building2 className="h-4 w-4" strokeWidth={1.75} />}
              placeholder="将自动创建同名默认总店"
              value={companyName}
              onChange={(e) => {
                setCompanyName(e.target.value);
                if (companyError) setCompanyError(undefined);
              }}
            />
          )}
        </FormField>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField label="主理人姓名" error={displayNameError}>
            {(control) => (
              <TextInput
                {...control}
                maxLength={20}
                disabled={submitting}
                prefixIcon={<User className="h-4 w-4" strokeWidth={1.75} />}
                placeholder="您的姓名"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  if (displayNameError) setDisplayNameError(undefined);
                }}
              />
            )}
          </FormField>

          <FormField label="所属行业" error={industryError}>
            {(control) => (
              <SelectInput
                {...control}
                disabled={submitting}
                value={industry}
                onChange={(e) => {
                  setIndustry(e.target.value as TenantIndustry | '');
                  if (industryError) setIndustryError(undefined);
                }}
              >
                <option value="">请选择行业</option>
                {TENANT_INDUSTRIES.map((key) => (
                  <option key={key} value={key}>
                    {TENANT_INDUSTRY_LABELS[key]}
                  </option>
                ))}
              </SelectInput>
            )}
          </FormField>
        </div>

        <FeishuButton
          type="submit"
          variant="primary"
          size="lg"
          loading={submitting}
          className="w-full"
        >
          注册并进入工作台
        </FeishuButton>

        <div className="flex items-center justify-center gap-1 pt-1 text-body text-content-muted">
          <span>已有账号？</span>
          <Link to="/login" className="font-medium text-brand hover:underline">
            前往登录
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
