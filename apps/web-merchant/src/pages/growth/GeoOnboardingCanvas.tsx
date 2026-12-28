import { FileText, Search, Sparkles, Store } from 'lucide-react';
import { Button, Heading, Icon, Surface, Text } from '@lingshu/ui';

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

/** 0 数据首进时的 3 步上手迎新画布（FR-02） */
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
    <Surface tone="plain" radius="xl" border="hairline" elevation="card" padding="lg">
      <div className="mx-auto flex max-w-4xl flex-col items-center gap-6 py-4">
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
            免费赠送豆包 / DeepSeek / 腾讯元宝首轮实查与官方门店名片，不扣能量点
          </Text>
        </div>
      </div>
    </Surface>
  );
}
