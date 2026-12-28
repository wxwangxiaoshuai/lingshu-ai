import { Compass, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Heading, Surface, Tag, Text, ViralButton } from '@lingshu/ui';

export interface ViralOnboardingCanvasProps {
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly canChat: boolean;
  readonly onFeed: () => void;
  readonly onAskBoss: () => void;
  readonly onConfigureMonitor: () => void;
}

/** 0 数据首次进入的 3 步上手迎新画布（白底极简，零灰底块，直接可行动） */
export function ViralOnboardingCanvas(props: ViralOnboardingCanvasProps) {
  return (
    <Surface tone="plain" radius="xl" border="outline" padding="lg" className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="blue">3 步上手</Tag>
          <Heading level={2} size="section">
            把同行已经跑通的爆款，改成适合本店的获客内容
          </Heading>
        </div>
        <Text size="label" tone="muted">
          无需剪辑软件，也不用自己想脚本。任选下面一种方式，2 分钟内即可生成多平台可发布草稿。
        </Text>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Surface tone="plain" radius="lg" border="hairline" padding="md" className="flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Text size="label" tone="muted" mono>
              第 1 步 · 最快出片
            </Text>
            <Heading level={3} size="section">
              贴一条爆款链接或截图
            </Heading>
            <Text size="label" tone="muted">
              粘贴抖音/小红书/视频号分享链接，或直接拖入/粘贴爆款截图，AI 自动拆解结构并融合本店实拍生成草稿。
            </Text>
          </div>
          <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onFeed}>
            <Sparkles aria-hidden="true" />
            立刻试做一条
          </ViralButton>
        </Surface>

        <Surface tone="plain" radius="lg" border="hairline" padding="md" className="flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Text size="label" tone="muted" mono>
              第 2 步 · 不知道拍什么
            </Text>
            <Heading level={3} size="section">
              让 AI 总管家全网搜爆款
            </Heading>
            <Text size="label" tone="muted">
              直接让总管家搜一下近期同行业高赞内容，挑出最适合本店翻拍的选题和开场话术。
            </Text>
          </div>
          <ViralButton variant="secondary" disabled={props.readOnly || !props.canChat} onClick={props.onAskBoss}>
            <Compass aria-hidden="true" />
            去工作台搜爆款
          </ViralButton>
        </Surface>

        <Surface tone="plain" radius="lg" border="hairline" padding="md" className="flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <Text size="label" tone="muted" mono>
              第 3 步 · 0 积分长期盯盘
            </Text>
            <Heading level={3} size="section">
              配置行业词与同行对标号
            </Heading>
            <Text size="label" tone="muted">
              填几个行业词或同行主页，系统按套餐频次免费自动巡检，发现高潜爆款主动推送。
            </Text>
          </div>
          <ViralButton variant="secondary" disabled={props.readOnly || !props.canPublish} onClick={props.onConfigureMonitor}>
            <SlidersHorizontal aria-hidden="true" />
            开启免费盯盘
          </ViralButton>
        </Surface>
      </div>
    </Surface>
  );
}
