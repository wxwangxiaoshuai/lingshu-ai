import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  TENANT_INDUSTRIES,
  TENANT_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRIES_BY_PARENT,
  TENANT_SUB_INDUSTRY_LABELS,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared/enums';
import { AuthLayout, Button, FormField, InlineCallout, PasswordInput, PhoneInput, SelectInput, SmsCodeInput, TextInput, toast, Text, linkClassName } from '@lingshu/ui';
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
  const [subIndustry, setSubIndustry] = useState<TenantSubIndustry | ''>('');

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
      setMobileError('请输入 11 位手机号');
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
        ...(subIndustry ? { subIndustry } : {}),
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
      title="注册商家账号"
      subtitle="注册后自动创建默认总店。"
      variant="merchant"
    >
      <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
        {formError ? <InlineCallout tone="error">{formError}</InlineCallout> : null}

        <FormField
          label="手机号"
          error={
            mobileConflict ? (
              <Link to={`/login?mobile=${encodeURIComponent(mobile.trim())}`} className={linkClassName()}>
                该手机号已注册，请直接登录
              </Link>
            ) : (
              mobileError
            )
          }
        >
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
                if (mobileError) { setMobileError(undefined); setMobileConflict(false); }
              }}
              onBlur={() => { if (mobile.trim().length > 0) validateMobile(mobile); }}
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

        <FormField label="企业或品牌名称" error={companyError}>
          {(control) => (
            <TextInput
              {...control}
              name="companyName"
              autoComplete="organization"
              maxLength={50}
              disabled={submitting}
              placeholder="将自动创建同名总店"
              value={companyName}
              onChange={(e) => { setCompanyName(e.target.value); if (companyError) setCompanyError(undefined); }}
            />
          )}
        </FormField>

        <FormField label="主理人姓名" error={displayNameError}>
          {(control) => (
            <TextInput
              {...control}
              name="displayName"
              autoComplete="name"
              maxLength={20}
              disabled={submitting}
              placeholder="请输入姓名"
              value={displayName}
              onChange={(e) => { setDisplayName(e.target.value); if (displayNameError) setDisplayNameError(undefined); }}
            />
          )}
        </FormField>

        <FormField label="所属行业" error={industryError}>
          {(control) => (
            <SelectInput
              {...control}
              disabled={submitting}
              value={industry}
              placeholder="请选择行业"
              onValueChange={(next) => {
                setIndustry(next as TenantIndustry | '');
                setSubIndustry('');
                if (industryError) setIndustryError(undefined);
              }}
              options={TENANT_INDUSTRIES.map((key) => ({
                value: key,
                label: TENANT_INDUSTRY_LABELS[key],
              }))}
            />
          )}
        </FormField>

        {industry && (TENANT_SUB_INDUSTRIES_BY_PARENT[industry]?.length ?? 0) > 0 ? (
          <FormField
            label="细分赛道（选填）"
            description="细分后可获得更贴合业务的 AI 获客渠道建议，后续可在企业设置随时调整"
          >
            {(control) => (
              <SelectInput
                {...control}
                disabled={submitting}
                value={subIndustry}
                placeholder="不限 / 暂不细分"
                onValueChange={(next) => setSubIndustry(next as TenantSubIndustry | '')}
                options={[
                  { value: '', label: '暂不细分（使用主行业通用方案）' },
                  ...(TENANT_SUB_INDUSTRIES_BY_PARENT[industry] ?? []).map((key) => ({
                    value: key,
                    label: TENANT_SUB_INDUSTRY_LABELS[key],
                  })),
                ]}
              />
            )}
          </FormField>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          loading={submitting}
          className="auth-submit w-full"
        >
          注册并进入工作台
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
