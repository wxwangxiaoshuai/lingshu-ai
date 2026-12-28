import { MessageSquare, QrCode, Sparkles } from 'lucide-react';
import { Button, Heading, Icon, InlineCallout, StatusBadge, Surface, Text } from '@lingshu/ui';

export interface ScrmOnboardingCanvasProps {
  readonly canManage: boolean;
  readonly onStartConnect: () => void;
  readonly onOpenSidebarPreview: () => void;
}

const ONBOARDING_STEPS = [
  {
    step: '第 1 步',
    title: '5 分钟接入企业微信',
    desc: '填写自建应用信息，向导自动生成回调地址一键复制；支持按部门批量将顾问归属门店。',
    icon: MessageSquare,
  },
  {
    step: '第 2 步',
    title: '活码引流与 7×24 AI 接待',
    desc: '统一管理好友活码、微信客服与客户群活码，扫码自动归因入线索池，AI 自动接待并精准转人工。',
    icon: QrCode,
  },
  {
    step: '第 3 步',
    title: '侧边栏助攻与养熟复购',
    desc: '员工企微右侧 3 秒看客户简报、一键发门店实拍图，自动唤醒沉默客与合规发朋友圈。',
    icon: Sparkles,
  },
] as const;

/** 付费未接入态 3 步迎新画布：讲清价值、准备材料清单与立即接入主 CTA */
export function ScrmOnboardingCanvas({
  canManage,
  onStartConnect,
  onOpenSidebarPreview,
}: ScrmOnboardingCanvasProps) {
  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="lg">
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <StatusBadge tone="blue">私域经营闭环</StatusBadge>
          <Heading level={2} size="heading">
            3 步接通企业微信，开启 7×24 AI 接待与复购闭环
          </Heading>
          <Text size="body" tone="muted">
            接入后即可使用实时托管、活码归因、客户群运营、沉默唤醒、合规朋友圈与 340px 企微聊天侧边栏。
          </Text>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {ONBOARDING_STEPS.map((item) => (
            <Surface key={item.step} tone="subtle" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge tone="blue">{item.step}</StatusBadge>
                  <Icon tone="brand">
                    <item.icon className="size-4" />
                  </Icon>
                </div>
                <Heading level={3} size="section">
                  {item.title}
                </Heading>
                <Text as="p" size="label" tone="muted">
                  {item.desc}
                </Text>
              </div>
            </Surface>
          ))}
        </div>

        <InlineCallout tone="info">
          <Text size="label">
            接入前建议提前在企业微信管理后台准备好：企业 ID（CorpID）、自建应用编号（AgentId）与应用密钥（Secret）。
          </Text>
        </InlineCallout>

        <div className="flex flex-wrap items-center justify-center gap-3">
          {canManage ? (
            <Button variant="primary" size="lg" onClick={onStartConnect}>
              开始接入企业微信
            </Button>
          ) : (
            <Text size="label" tone="muted">
              当前账号无企业接入权限，请联系企业老板完成首次企微接入。
            </Text>
          )}
          <Button variant="secondary" size="lg" onClick={onOpenSidebarPreview}>
            预览 340px 聊天侧边栏
          </Button>
        </div>
      </div>
    </Surface>
  );
}
