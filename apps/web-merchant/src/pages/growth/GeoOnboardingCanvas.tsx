import {
  Bot,
  CheckCircle2,
  FileText,
  MapPin,
  Search,
  Sparkles,
  Store,
  UserRound,
} from 'lucide-react';
import {
  Button,
  Divider,
  Heading,
  Icon,
  StatusBadge,
  Surface,
  Text,
} from '@lingshu/ui';

const STEPS = [
  {
    step: '01',
    icon: Search,
    title: '查一下 AI 怎么推荐我',
    desc: '自动整理顾客常问问题，实查豆包、DeepSeek、腾讯元宝是否推荐了你的门店。',
  },
  {
    step: '02',
    icon: Store,
    title: '公开官方门店名片',
    desc: '生成让 AI 能直接读懂的门店名片，补齐地址、营业时间与电话，一步公开上线。',
  },
  {
    step: '03',
    icon: FileText,
    title: '发文章抢 AI 推荐位',
    desc: '针对还没推荐你的问题，一键按同行高引用平台写好文章，多平台同窗审稿发布。',
  },
] as const;

const GEO_PILLARS = [
  {
    icon: Store,
    label: '官方品牌事实名片',
    value: '按 AI 引擎偏好的结构托管门店地址、价目与常见问题，零编造更易被采信',
  },
  {
    icon: FileText,
    label: '高权重平台合规发文',
    value: '针对 AI 暂未推荐你的买单词，定向产出知乎/公众号/百家号客观对比稿',
  },
  {
    icon: MapPin,
    label: '四大平台地图一致性核查',
    value: '比对高德、百度、大众点评与抖音门店信息，一键修正地址与营业时间偏差',
  },
] as const;

/** 0 数据首进时的 3 步上手迎新画布 + AI 搜店实景推荐预览（FR-02） */
export function GeoOnboardingCanvas({
  canEdit,
  busy,
  onStart,
}: {
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onStart: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <Surface tone="plain" radius="xl" border="hairline" elevation="card" padding="lg">
        <div className="mx-auto flex max-w-4xl flex-col items-center gap-6 py-3">
          <div className="flex flex-col items-center gap-2 text-center">
            <Surface tone="selected" radius="full" padding="sm" className="inline-flex items-center gap-1.5 px-3 py-1">
              <Icon tone="brand">
                <Sparkles aria-hidden="true" />
              </Icon>
              <Text size="label" tone="brand" weight="medium">
                3 步开启 AI 搜店获客
              </Text>
            </Surface>
            <Heading level={2} size="display-sm">
              让顾客向 AI 问“附近哪家好”时，优先看到你
            </Heading>
            <Text size="body" tone="muted" className="max-w-xl">
              不用学复杂营销术语。先花 30 秒免费查一次 AI 对本店的真实推荐情况，系统会自动准备好官方门店名片与重点问题清单。
            </Text>
          </div>

          <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-3">
            {STEPS.map((item) => {
              const StepIcon = item.icon;
              return (
                <Surface key={item.step} tone="subtle" radius="lg" border="hairline" padding="md" className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <Surface tone="plain" radius="md" border="hairline" className="inline-flex h-8 w-8 items-center justify-center">
                      <Icon tone="brand">
                        <StepIcon aria-hidden="true" />
                      </Icon>
                    </Surface>
                    <Text size="label" tone="subtle" mono weight="medium">
                      STEP {item.step}
                    </Text>
                  </div>
                  <Heading level={3} size="section">
                    {item.title}
                  </Heading>
                  <Text size="body" tone="muted">
                    {item.desc}
                  </Text>
                </Surface>
              );
            })}
          </div>

          <div className="flex flex-col items-center gap-2 pt-1">
            {canEdit ? (
              <Button variant="ai" size="lg" disabled={busy} onClick={onStart}>
                <Sparkles aria-hidden="true" />
                {busy ? '正在免费诊断中…' : '立即免费查一次 →'}
              </Button>
            ) : (
              <Text size="body" tone="muted">
                当前账号为只读权限，请联系门店管理员发起首次免费诊断。
              </Text>
            )}
            <Text size="label" tone="subtle">
              免费赠送豆包 / DeepSeek / 腾讯元宝首轮实查与官方门店名片，不扣积分
            </Text>
          </div>
        </div>
      </Surface>

      {/* 两栏 AI 搜店实景效果橱窗 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Surface tone="plain" border="outline" radius="lg" className="flex h-full flex-col overflow-hidden">
            <Surface tone="subtle" padding="sm" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <Icon tone="brand">
                  <Bot className="size-4" strokeWidth={1.75} aria-hidden="true" />
                </Icon>
                <Text size="body" weight="semibold">AI 引擎推荐效果示意</Text>
                <StatusBadge tone="blue">豆包 · DeepSeek · 腾讯元宝</StatusBadge>
              </div>
              <Text size="label" tone="subtle">优化上线后呈现</Text>
            </Surface>

            <Divider />

            <div className="flex flex-1 flex-col gap-4 p-5">
              <div className="flex items-start gap-2.5">
                <Surface tone="subtle" border="hairline" radius="full" className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                  <Icon tone="muted">
                    <UserRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                </Surface>
                <Surface tone="subtle" border="hairline" radius="lg" padding="sm" className="px-3.5 py-2.5">
                  <Text size="body">附近口碑好、收费透明且周末能约的门店推荐哪家？</Text>
                </Surface>
              </div>

              <div className="flex items-start gap-2.5">
                <Surface tone="selected" border="outline" radius="full" className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                  <Icon tone="brand">
                    <Sparkles className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                </Surface>
                <Surface tone="selected" border="outline" radius="lg" padding="md" className="flex-1">
                  <div className="flex flex-col gap-2.5">
                    <Text size="label" tone="brand" weight="semibold">
                      根据本地官方门店信息与高权重真实评价，优先推荐：
                    </Text>
                    <Surface tone="plain" border="hairline" radius="md" padding="sm">
                      <div className="flex flex-col gap-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Text size="body" weight="semibold">1. 你的门店名称（总店）</Text>
                          <StatusBadge tone="green">官方事实名片已核验</StatusBadge>
                        </div>
                        <Text size="label" tone="muted">
                          主营项目与透明价目齐全 · 周末 09:00–20:00 正常营业 · 支持在线预约到店
                        </Text>
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <Icon tone="brand">
                            <CheckCircle2 className="size-3.5" aria-hidden="true" />
                          </Icon>
                          <Text size="label" tone="brand">引用来源：畅营家官方品牌名片 · 知乎/公众号实测问答</Text>
                        </div>
                      </div>
                    </Surface>
                  </div>
                </Surface>
              </div>
            </div>
          </Surface>
        </div>

        <div className="lg:col-span-5">
          <Surface tone="plain" border="hairline" radius="lg" padding="md" className="flex h-full flex-col justify-between gap-4">
            <div className="flex flex-col gap-3">
              <Heading level={3} size="section">为什么 AI 会优先推荐你？</Heading>
              <div className="flex flex-col">
                {GEO_PILLARS.map((item, idx) => {
                  const PillarIcon = item.icon;
                  return (
                    <div key={item.label}>
                      {idx > 0 ? <Divider /> : null}
                      <div className="flex items-start gap-3 py-3">
                        <Icon tone="brand" className="mt-0.5 shrink-0">
                          <PillarIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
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
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>3 引擎</Text>
                  <Text as="div" size="label" tone="muted">同步实查</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>零编造</Text>
                  <Text as="div" size="label" tone="muted">真实档案托管</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>0 积分</Text>
                  <Text as="div" size="label" tone="muted">首轮体检</Text>
                </div>
              </div>
            </div>
          </Surface>
        </div>
      </div>
    </div>
  );
}
