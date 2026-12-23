import { useState } from 'react';
import { Link } from 'react-router';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import { Button, buttonVariants, Heading, InlineCallout, StatusBadge, Surface, Text } from '@lingshu/ui';

const SANDBOX_STEPS = [
  {
    step: 1,
    title: '步骤 1：公域扫码强归因入池',
    customerMsg: '你好，我在抖音看到你们门店的护理体验活动，怎么预约？',
    aiReply:
      '您好！欢迎咨询门店护理体验，常规护理 198 元起，新客到店可享免费检测一次。（本回复由门店 AI 助手实时解答，如需专属顾问服务可随时告知）',
    badge: '0 积分自动归因入池 · 抖音活码',
  },
  {
    step: 2,
    title: '步骤 2：7×24 多轮答疑与无感打标',
    customerMsg: '周末下午 2 点有空位吗？我发张照片给你看看位置',
    aiReply:
      '周末下午 2 点目前有 2 个空闲时段，我可以先帮您登记预约意向，到店前顾问会与您确认。',
    badge: '已升级 A 级高意向 · 已匹配企业标签',
  },
  {
    step: 3,
    title: '步骤 3：触发系统必转词一键转人工',
    customerMsg: '我想申请退费，帮我找店长处理一下',
    aiReply:
      '系统已触发安全必转防线：同步企微官方会话转接至门店顾问手机，AI 自动静音 2 小时（员工回复自动顺延 2 小时），零抢话。',
    badge: '已转人工 · AI 静音 2 小时',
  },
] as const;

/** 体验版（TRIAL）3 步可交互私域演练沙箱（COPY-01 + 引导升级） */
export function ScrmTrialSandbox() {
  const [activeStep, setActiveStep] = useState(0);
  const current = SANDBOX_STEPS[activeStep]!;

  return (
    <div className="flex flex-col gap-5">
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">{WECOM_STANDARD_COPY.COPY_01_TRIAL_BANNER}</Text>
          <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
            升级套餐接入企微
          </Link>
        </div>
      </InlineCallout>

      <Surface tone="plain" border="outline" radius="lg" padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={2} size="section">{current.title}</Heading>
            <StatusBadge tone="blue">{current.badge}</StatusBadge>
          </div>

          <div className="flex flex-col gap-3">
            <Surface tone="subtle" radius="md" padding="md">
              <Text size="label" tone="muted">模拟微信客户</Text>
              <Text as="p" size="body">{current.customerMsg}</Text>
            </Surface>

            <Surface tone="plain" border="hairline" radius="md" padding="md">
              <Text size="label" tone="muted">灵枢 AI 私域接待</Text>
              <Text as="p" size="body">{current.aiReply}</Text>
            </Surface>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-2">
              {SANDBOX_STEPS.map((item, idx) => (
                <Button
                  key={item.step}
                  variant={idx === activeStep ? 'primary' : 'secondary'}
                  size="sm"
                  aria-current={idx === activeStep ? 'step' : undefined}
                  aria-pressed={idx === activeStep}
                  onClick={() => setActiveStep(idx)}
                >
                  第 {item.step} 步
                </Button>
              ))}
            </div>
            {activeStep < SANDBOX_STEPS.length - 1 ? (
              <Button variant="primary" size="sm" onClick={() => setActiveStep((s) => s + 1)}>
                演练下一步
              </Button>
            ) : (
              <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
                升级并绑定真实企业微信
              </Link>
            )}
          </div>
        </div>
      </Surface>
    </div>
  );
}
