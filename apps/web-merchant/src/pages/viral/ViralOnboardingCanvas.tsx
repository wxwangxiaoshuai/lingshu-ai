import {
  CheckCircle2,
  Compass,
  Flame,
  Layers,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  Divider,
  Heading,
  Icon,
  StatusBadge,
  Surface,
  Tag,
  Text,
  ViralButton,
} from '@lingshu/ui';

export interface ViralOnboardingCanvasProps {
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly canChat: boolean;
  readonly onFeed: () => void;
  readonly onAskBoss: () => void;
  readonly onConfigureMonitor: () => void;
}

const PIPELINE_STEPS = [
  {
    icon: Flame,
    label: '爆款结构拆解',
    value: '自动提取前 3 秒痛点钩子、节奏卡点与高转化结尾话术',
  },
  {
    icon: Layers,
    label: '融合门店实拍',
    value: '直接匹配门店素材库高清实拍，生成专属口播与分镜草稿',
  },
  {
    icon: ShieldCheck,
    label: '合规闸门预检',
    value: '发布前自动排查广告法极限词与平台限流词，降低违规风险',
  },
  {
    icon: TrendingUp,
    label: '错峰发布与归因',
    value: '桌面端自动错峰发往抖音/小红书/视频号，回采播放与线索 ROI',
  },
] as const;

/** 0 数据首次进入的 3 步上手迎新画布 + 爆款拆解效果橱窗 */
export function ViralOnboardingCanvas(props: ViralOnboardingCanvasProps) {
  return (
    <div className="flex flex-col gap-5">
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

      {/* 两栏高保真追爆效果橱窗 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <Surface tone="plain" border="hairline" radius="lg" padding="md" className="flex h-full flex-col justify-between gap-4">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon tone="brand">
                    <Flame className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                  <Heading level={3} size="section">爆款雷达发现示例</Heading>
                </div>
                <StatusBadge tone="blue">同城同行高赞</StatusBadge>
              </div>

              <Surface tone="subtle" border="hairline" radius="md" padding="md" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Text size="body" weight="semibold">“为什么劝你做全屋深度清洁前，一定要先看这 3 个死角？”</Text>
                  <Text size="label" tone="brand" mono weight="semibold">48h 播放 12.8w</Text>
                </div>
                <Text size="label" tone="muted">
                  评论区已识别 36 条高意向询价评论（“求地址”“怎么收费”“周末能约吗”），适配门店实拍快速复刻。
                </Text>
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone="blue">前 3 秒痛点钩子</StatusBadge>
                  <StatusBadge tone="green">实拍前后对比</StatusBadge>
                  <StatusBadge tone="orange">评论区询价截流</StatusBadge>
                </div>
              </Surface>

              <Surface tone="selected" border="outline" radius="md" padding="sm">
                <div className="flex items-start gap-2">
                  <Icon tone="brand" className="mt-0.5 shrink-0">
                    <CheckCircle2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                  <Text size="label">
                    AI 改写建议：保留“3 个死角对比”开场结构，替换为本店真实完工图与透明套餐报价，2 分钟即可产出抖音 + 小红书双版本草稿。
                  </Text>
                </div>
              </Surface>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <Text size="label" tone="subtle">示意样例 · 贴入链接即可按本店事实拆解</Text>
              <ViralButton variant="secondary" disabled={props.readOnly} onClick={props.onFeed}>
                贴链接试拆一条
              </ViralButton>
            </div>
          </Surface>
        </div>

        <div className="lg:col-span-6">
          <Surface tone="plain" border="hairline" radius="lg" padding="md" className="flex h-full flex-col justify-between gap-4">
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon tone="brand">
                    <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                  <Heading level={3} size="section">AI 追爆全自动闭环</Heading>
                </div>
                <StatusBadge tone="green">全流程合规</StatusBadge>
              </div>

              <div className="flex flex-col">
                {PIPELINE_STEPS.map((item, idx) => {
                  const StepIcon = item.icon;
                  return (
                    <div key={item.label}>
                      {idx > 0 ? <Divider /> : null}
                      <div className="flex items-start gap-3 py-2.5">
                        <Icon tone="brand" className="mt-0.5 shrink-0">
                          <StepIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        </Icon>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <Text size="label" weight="semibold">{item.label}</Text>
                          <Text size="label" tone="muted">{item.value}</Text>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <Divider />
              <div className="grid grid-cols-3 gap-4 pt-1 text-center">
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>2 min</Text>
                  <Text as="div" size="label" tone="muted">极速出草稿</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>100%</Text>
                  <Text as="div" size="label" tone="muted">广告法预检</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>0 积分</Text>
                  <Text as="div" size="label" tone="muted">同行自动盯盘</Text>
                </div>
              </div>
            </div>
          </Surface>
        </div>
      </div>
    </div>
  );
}
