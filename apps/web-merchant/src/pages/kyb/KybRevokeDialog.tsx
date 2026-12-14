import { useEffect, useRef, useState } from 'react';
import {
  Button,
  FormField,
  InlineCallout,
  Modal,
  SmsCodeInput,
  Text,
  Textarea,
} from '@lingshu/ui';
import { MerchantApiError } from '../../api-client';
import { kybApi } from '../../api/kyb-api';
import { KYB_COPY, revokeRateLimitCopy } from './kyb-copy';
import { formatLocalDateTime, newIdempotencyKey } from './kyb-flow';

export function KybRevokeDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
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
