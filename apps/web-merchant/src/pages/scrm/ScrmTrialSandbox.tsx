import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import QRCode from 'qrcode';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import { Button, buttonVariants, Heading, InlineCallout, Surface, Text } from '@lingshu/ui';

const SANDBOX_STEPS = [
  {
    title: '问价与实拍图',
    customerMsg: '100 平全屋保洁多少钱？有实拍吗？',
    aiReply: '您好，我是 AI 客服。100㎡ 以内 398 元，给您发一张完工图参考。',
    note: '已附实拍图 · 已发 2 / 5 条',
  },
  {
    title: '到店与活码',
    customerMsg: '想周日到店，怎么联系？',
    aiReply: '周日九点开门，扫码添加顾问即可预约。',
    note: '演示活码仅供预览，无法接入真实客服。',
  },
  {
    title: '转人工提醒',
    customerMsg: '最低价多少？找你们店长。',
    aiReply: '',
    note: '命中底价与人工请求，AI 已静音 2 小时。已向店长推送接管提醒。',
  },
] as const;

/** TRIAL 3 步沙箱：COPY-01 + 升级解锁真实企微 */
export function ScrmTrialSandbox() {
  const [step, setStep] = useState(0);
  const [qrSrc, setQrSrc] = useState('');
  const current = SANDBOX_STEPS[step]!;

  useEffect(() => {
    void QRCode.toDataURL('https://example.invalid/scrm-sandbox', { width: 144, margin: 1 })
      .then(setQrSrc)
      .catch(() => setQrSrc(''));
  }, []);

  return (
    <div className="flex flex-col gap-5">
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">{WECOM_STANDARD_COPY.COPY_01_TRIAL_BANNER}</Text>
          <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
            升级解锁真实企微
          </Link>
        </div>
      </InlineCallout>

      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <Heading level={2} size="section">体验一次客户接待</Heading>
        <Text size="body" tone="muted">模拟对话，不外发消息，不消耗积分。</Text>
        <div className="flex flex-wrap gap-2" role="group" aria-label="沙箱步骤">
          {SANDBOX_STEPS.map((item, index) => (
            <Button
              key={item.title}
              variant={index === step ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={index === step}
              onClick={() => setStep(index)}
            >
              {index + 1}　{item.title}
            </Button>
          ))}
        </div>
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <div className="flex flex-col gap-3">
            <Surface tone="subtle" radius="md" padding="md">
              <Text as="p" size="body">{current.customerMsg}</Text>
            </Surface>
            {current.aiReply ? (
              <Surface tone="selected" radius="md" padding="md">
                <Text as="p" size="body">{current.aiReply}</Text>
                {step === 1 && qrSrc ? (
                  <img src={qrSrc} width={144} height={144} alt="演示活码，仅供预览" />
                ) : null}
                <Text size="label" tone="brand">{current.note}</Text>
              </Surface>
            ) : (
              <InlineCallout tone="warn">{current.note}</InlineCallout>
            )}
          </div>
        </Surface>
        <Button variant="primary" onClick={() => setStep((prev) => (prev + 1) % SANDBOX_STEPS.length)}>
          {step === 2 ? '重新体验' : '下一步'}
        </Button>
      </div>
    </div>
  );
}
