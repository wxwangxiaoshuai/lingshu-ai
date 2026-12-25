import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import QRCode from 'qrcode';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import { Button, buttonVariants, Heading, InlineCallout, Surface, Text } from '@lingshu/ui';
import { ScrmSidebarPreviewModal } from './ScrmSidebarPreviewModal';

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

const NURTURE_PREVIEW_STEPS = [
  {
    title: '智能沉默唤醒',
    customerMsg: '扫描到 18 位 7 天未回聊的高意向客户，已按价格顾虑与档期咨询自动拆为 2 组话术。',
    aiReply: '审批后一键派发至顾问企微，员工手机点「发送」即可触达，自动避开日 1 / 月 4 次与 3 天冷却窗。',
    note: '合规官方群发 · 自动防骚扰',
  },
  {
    title: '合规朋友圈养熟',
    customerMsg: '自动联动门店实拍图与高转化卖点，按门店日常 / 案例答疑 / 轻量福利生成周排期。',
    aiReply: '下发前实时复核素材合规与员工日限 3 条，超时未发表可 0 积分轻催提醒。',
    note: '门店实拍联动 · 官方朋友圈',
  },
  {
    title: '盲区与抗拒点反哺',
    customerMsg: '自动聚类近 7 天私域高频未答问题与流失抗拒点，生成可一键沉淀的复盘建议。',
    aiReply: '确认后直接沉淀至商家知识库问答、品牌名片页常见问题草稿或追爆破抗拒选题池。',
    note: '私域反哺公域 · 越用越懂生意',
  },
] as const;

/** TRIAL 3 步沙箱：COPY-01 + 升级解锁真实企微（支持接待演练 / 养熟与复盘预览切换） */
export function ScrmTrialSandbox() {
  const [scene, setScene] = useState<'reception' | 'nurture'>('reception');
  const [step, setStep] = useState(0);
  const [qrSrc, setQrSrc] = useState('');
  const [sidebarPreviewOpen, setSidebarPreviewOpen] = useState(false);
  const steps = scene === 'reception' ? SANDBOX_STEPS : NURTURE_PREVIEW_STEPS;
  const current = steps[step]!;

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
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <Heading level={2} size="section">
              {scene === 'reception' ? '体验一次客户接待' : '预览私域养熟与复盘闭环'}
            </Heading>
            <Text size="body" tone="muted">模拟演练，不外发消息，不消耗积分。</Text>
          </div>
          <div className="flex items-center gap-2" role="group" aria-label="演练场景切换">
            <Button
              variant={scene === 'reception' ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={scene === 'reception'}
              onClick={() => {
                setScene('reception');
                setStep(0);
              }}
            >
              客户接待演练
            </Button>
            <Button
              variant={scene === 'nurture' ? 'primary' : 'secondary'}
              size="sm"
              aria-pressed={scene === 'nurture'}
              onClick={() => {
                setScene('nurture');
                setStep(0);
              }}
            >
              养熟与复盘预览
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSidebarPreviewOpen(true)}
            >
              预览 340px 聊天侧边栏
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="沙箱步骤">
          {steps.map((item, index) => (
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
                {scene === 'reception' && step === 1 && qrSrc ? (
                  <img src={qrSrc} width={144} height={144} alt="演示活码，仅供预览" />
                ) : null}
                <Text size="label" tone="brand">{current.note}</Text>
              </Surface>
            ) : (
              <InlineCallout tone="warn">{current.note}</InlineCallout>
            )}
          </div>
        </Surface>
        <Button variant="primary" onClick={() => setStep((prev) => (prev + 1) % steps.length)}>
          {step === steps.length - 1 ? '重新体验' : '下一步'}
        </Button>
      </div>
      <ScrmSidebarPreviewModal
        open={sidebarPreviewOpen}
        onClose={() => setSidebarPreviewOpen(false)}
      />
    </div>
  );
}
