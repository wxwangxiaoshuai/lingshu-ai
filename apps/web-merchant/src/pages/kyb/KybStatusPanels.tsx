import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { CheckCircle2, FileCheck2, ShieldAlert } from 'lucide-react';
import {
  AlertDialog,
  Button,
  Divider,
  FormField,
  Heading,
  Icon,
  InlineCallout,
  Modal,
  SmsCodeInput,
  Surface,
  Text,
  Textarea,
} from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';
import { kybApi, type MerchantKybStatus, type MerchantKybVerification } from '../../api/kyb-api';
import { KYB_COPY, revokeRateLimitCopy } from './kyb-copy';
import { formatLocalDateTime, newIdempotencyKey } from './kyb-flow';
import { AttemptHint, KybInfoRow } from './kyb-fields';
import { KybLicensePreview } from './KybLicensePreview';

const UNLOCK_ITEMS = [
  '开通 AI 直播助播与合规话术托管',
  '申请专属 AI 外呼线路与外呼任务执行',
  '企业主体信用代码一次认证、全门店复用',
] as const;

const PREPARE_ITEMS = [
  '清晰的营业执照原件照片或 PDF（不超过 10 MB）',
  '企业全称、统一社会信用代码、法定代表人姓名与身份证号',
  '法定代表人本人使用微信扫码完成人脸核身（约 2 分钟）',
] as const;

export function KybStartOverview(props: {
  status: MerchantKybStatus;
  remaining: number;
  isManualOnly: boolean;
  onStart: () => void;
}) {
  const isReentry = props.status.kybStatus === 'REJECTED' || props.status.kybStatus === 'REVOKED';
  const ctaLabel = props.isManualOnly
    ? '发起人工复审'
    : isReentry
      ? '重新发起认证'
      : '开始企业认证';

  return (
    <div className="space-y-5">
      {props.status.kybStatus === 'REJECTED' && props.status.verification?.rejectReason ? (
        <InlineCallout tone="error">
          上次认证未通过：{props.status.verification.rejectReason}
        </InlineCallout>
      ) : null}

      {props.status.kybStatus === 'REVOKED' ? (
        <InlineCallout tone="info">
          原企业实名认证已解除，相关高敏能力已暂停；如需继续使用直播与 AI 外呼，请重新办理认证。
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Surface tone="subtle" radius="md" padding="md" className="space-y-2.5">
          <Text as="p" size="label" weight="semibold">认证前请准备</Text>
          <ul className="space-y-2">
            {PREPARE_ITEMS.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <Icon tone="brand"><FileCheck2 className="size-4" /></Icon>
                <Text size="body">{item}</Text>
              </li>
            ))}
          </ul>
        </Surface>

        <Surface tone="subtle" radius="md" padding="md" className="space-y-2.5">
          <Text as="p" size="label" weight="semibold">完成认证后可解锁</Text>
          <ul className="space-y-2">
            {UNLOCK_ITEMS.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <Icon tone="brand"><CheckCircle2 className="size-4" /></Icon>
                <Text size="body">{item}</Text>
              </li>
            ))}
          </ul>
        </Surface>
      </div>

      <Divider />
      <div className="flex flex-wrap items-center justify-between gap-3">
        {props.isManualOnly ? (
          <Text size="label" tone="muted">免费自动核验次数已用完，本次将提交平台人工复审</Text>
        ) : (
          <AttemptHint remaining={props.remaining} />
        )}
        <Button type="button" variant="primary" onClick={props.onStart}>{ctaLabel}</Button>
      </div>
    </div>
  );
}

export function KybGuideCard(props: {
  copyId: 'COPY-01' | 'COPY-05' | 'COPY-06';
  wide?: boolean;
  onNavigateAway?: () => void;
  onDismiss?: () => void;
}) {
  const navigate = useNavigate();
  const isFrozen = props.copyId === 'COPY-06';
  const isReadonly = props.copyId === 'COPY-05';
  const copy = isFrozen ? KYB_COPY.frozen : isReadonly ? KYB_COPY.frozenReadonly : KYB_COPY.plan;
  const cta = isReadonly ? '前往续费套餐' : props.copyId === 'COPY-01' ? '前往开通套餐' : null;
  const tone = isFrozen ? 'error' : isReadonly ? 'warn' : 'info';

  const goBilling = () => {
    props.onNavigateAway?.();
    void navigate('/settings/billing');
  };

  return (
    <div className="space-y-5">
      <div className={props.wide ? 'grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start' : 'space-y-4'}>
        <InlineCallout tone={tone}>{copy}</InlineCallout>
        <Surface tone="subtle" radius="md" padding="md" className="space-y-2.5">
          <Text as="p" size="label" weight="medium" tone="muted">完成企业认证后可解锁</Text>
          <ul className="space-y-2">
            {UNLOCK_ITEMS.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <Icon tone="brand"><CheckCircle2 className="size-4" /></Icon>
                <Text size="body">{item}</Text>
              </li>
            ))}
          </ul>
        </Surface>
      </div>

      {(cta || props.onDismiss) ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {props.onDismiss ? (
            <Button type="button" variant="secondary" onClick={props.onDismiss}>暂不开通</Button>
          ) : null}
          {cta ? <Button type="button" variant="primary" onClick={goBilling}>{cta}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** 非主理人温和引导卡（无原件预览与写入口，讲清原因与下一步协作方式） */
export function KybReadonlyPanel(props: { status: MerchantKybStatus }) {
  const verification = props.status.verification;
  return (
    <div className="space-y-4">
      <Surface tone="subtle" radius="md" padding="md" className="space-y-2">
        <div className="flex items-center gap-2">
          <Icon tone="brand"><ShieldAlert className="size-4" /></Icon>
          <Text size="body" weight="semibold">需要企业主理人协助完成认证</Text>
        </div>
        <Text as="p" size="body" tone="muted">{KYB_COPY.notOwner}</Text>
        <Text as="p" size="label" tone="muted">
          企业实名认证涉及营业执照签章与法定代表人本人刷脸核身，因此仅主理人账号可提交办理。你可以通知主理人前往「设置 → 企业认证」完成（约 2 分钟），认证通过后全门店立即可用。
        </Text>
      </Surface>

      {verification ? (
        <Surface tone="subtle" radius="md" padding="md" divided>
          <dl>
            <KybInfoRow label="企业名称">{verification.companyName}</KybInfoRow>
            <KybInfoRow label="信用代码" mono>{verification.creditCode}</KybInfoRow>
            <KybInfoRow label="法定代表人">{verification.legalPersonName}</KybInfoRow>
            {verification.verifiedAt ? (
              <KybInfoRow label="认证时间" mono>{formatLocalDateTime(verification.verifiedAt)}</KybInfoRow>
            ) : null}
          </dl>
        </Surface>
      ) : null}
    </div>
  );
}

export function KybPendingPanel(props: { status: MerchantKybStatus; wide?: boolean; onChanged: () => void }) {
  const verification = props.status.verification;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef(newIdempotencyKey());

  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await kybApi.withdraw({ idempotencyKey: keyRef.current });
      setOpen(false);
      props.onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '撤回失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Heading level={3} size="section">平台正在核对你的资料</Heading>
        <Text as="p" size="label" tone="muted">
          人工复审预计 1 个工作日内完成；如需修改资料，可先撤回申请后再重新提交。
        </Text>
      </div>

      {verification ? (
        <div className={props.wide ? 'grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start' : 'space-y-4'}>
          <Surface tone="subtle" radius="md" padding="md" divided>
            <dl>
              <KybInfoRow label="企业名称">{verification.companyName}</KybInfoRow>
              <KybInfoRow label="信用代码" mono>{verification.creditCode}</KybInfoRow>
              <KybInfoRow label="法定代表人">{verification.legalPersonName}</KybInfoRow>
            </dl>
          </Surface>
          <KybLicensePreview url={verification.licensePreviewUrl} onRefresh={props.onChanged} />
        </div>
      ) : null}

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {props.status.capabilities.canWithdrawReview ? (
        <div className="flex justify-end">
          <AlertDialog
            open={open}
            onOpenChange={setOpen}
            title="撤回申请"
            description={KYB_COPY.withdrawConfirm}
            confirmLabel="撤回申请"
            tone="danger"
            loading={busy}
            onConfirm={() => void withdraw()}
            trigger={<Button type="button" variant="danger-outline">撤回申请</Button>}
          />
        </div>
      ) : null}
    </div>
  );
}

export function KybApprovedPanel(props: {
  verification: MerchantKybVerification;
  status: MerchantKybStatus;
  wide?: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const nextAt = props.status.capabilities.nextSelfRevokeAllowedAt;
  const limited = !props.status.capabilities.canSelfRevoke && Boolean(nextAt);

  return (
    <div className="space-y-5">
      <InlineCallout tone="success">
        企业实名认证已生效，直播助播与 AI 外呼等能力可正常开通使用。
      </InlineCallout>

      <div className={props.wide ? 'grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start' : 'space-y-4'}>
        <Surface tone="subtle" radius="md" padding="md" divided>
          <dl>
            <KybInfoRow label="企业名称">{props.verification.companyName}</KybInfoRow>
            <KybInfoRow label="信用代码" mono>{props.verification.creditCode}</KybInfoRow>
            <KybInfoRow label="法定代表人">
              {props.verification.legalPersonName}{' '}
              <Text tone="muted" mono>{props.verification.legalPersonIdMasked}</Text>
            </KybInfoRow>
            <KybInfoRow label="认证时间" mono>{formatLocalDateTime(props.verification.verifiedAt)}</KybInfoRow>
          </dl>
        </Surface>
        <KybLicensePreview url={props.verification.licensePreviewUrl} onRefresh={props.onChanged} />
      </div>

      {limited && nextAt ? <InlineCallout tone="warn">{revokeRateLimitCopy(formatLocalDateTime(nextAt))}</InlineCallout> : null}

      <Divider />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Text size="label" tone="muted">
          需要变更认证主体时，可由企业主理人验证短信后自助解除（30 天限 1 次）。
        </Text>
        <Button
          type="button"
          variant="danger-outline"
          disabled={!props.status.capabilities.canSelfRevoke}
          onClick={() => setOpen(true)}
        >
          解除认证
        </Button>
      </div>
      <KybRevokeDialog open={open} onOpenChange={setOpen} onDone={props.onChanged} />
    </div>
  );
}

function KybRevokeDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const keyRef = useRef(newIdempotencyKey());
  const [masked, setMasked] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [smsError, setSmsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reasonOk = reason.trim().length >= 5 && reason.trim().length <= 200;
  const canConfirm = reasonOk && /^\d{6}$/.test(code);

  useEffect(() => {
    if (!props.open) return;
    keyRef.current = newIdempotencyKey();
    setReason('');
    setCode('');
    setMasked('');
    setSubmitError(null);
    setSmsError(null);
  }, [props.open]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const send = async () => {
    setSubmitError(null);
    setSmsError(null);
    try {
      const data = await kybApi.sendRevokeCode();
      setMasked(data.maskedMobile);
      setCooldown(data.cooldownSeconds);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : '验证码发送失败');
    }
  };

  const confirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setSubmitError(null);
    setSmsError(null);
    try {
      await kybApi.selfRevoke({
        confirmImpact: true,
        smsCode: code,
        reason: reason.trim(),
        idempotencyKey: keyRef.current,
      });
      props.onOpenChange(false);
      props.onDone();
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'KYB_SELF_REVOKE_RATE_LIMITED') {
        const next = typeof err.meta?.nextAllowedAt === 'string' ? formatLocalDateTime(err.meta.nextAllowedAt) : '';
        setSubmitError(revokeRateLimitCopy(next));
      } else if (err instanceof MerchantApiError && err.code === 'AUTH_SMS_INVALID') {
        setSmsError(err.message);
      } else {
        setSubmitError(err instanceof Error ? err.message : '解除失败');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="解除企业认证"
      description={KYB_COPY.revokeImpact}
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>取消</Button>
          <Button type="button" variant="danger" loading={busy} disabled={!canConfirm} onClick={() => void confirm()}>
            确认解除认证
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {masked ? <Text as="p" size="label" tone="muted">验证码已发送至 <Text mono>{masked}</Text></Text> : null}
        {submitError ? <InlineCallout tone="error">{submitError}</InlineCallout> : null}
        <FormField label="解除原因" error={reason.length > 0 && !reasonOk ? '解除原因需要 5 到 200 字' : undefined}>
          {(control) => (
            <Textarea
              {...control}
              name="revokeReason"
              autoComplete="off"
              rows={3}
              placeholder="请说明解除原因，5 到 200 字…"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </FormField>
        <FormField label="短信验证码" error={smsError ?? undefined}>
          {(control) => (
            <SmsCodeInput
              {...control}
              name="smsCode"
              value={code}
              cooldownSeconds={cooldown}
              onChange={(event) => {
                setCode(event.target.value);
                if (smsError) setSmsError(null);
              }}
              onSendCode={() => void send()}
            />
          )}
        </FormField>
      </div>
    </Modal>
  );
}
