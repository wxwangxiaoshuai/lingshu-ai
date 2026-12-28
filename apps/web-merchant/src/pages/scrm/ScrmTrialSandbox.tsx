import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Image as ImageIcon,
  MessageSquare,
  ShieldCheck,
  Sparkles,
  Target,
  UserRound,
} from 'lucide-react';
import QRCode from 'qrcode';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import {
  Button,
  buttonVariants,
  Divider,
  Heading,
  Icon,
  InlineCallout,
  StatusBadge,
  Surface,
  Text,
} from '@lingshu/ui';
import { ScrmSidebarPreviewModal } from './ScrmSidebarPreviewModal';

interface SandboxStepSpec {
  readonly title: string;
  readonly customerName: string;
  readonly customerSource: string;
  readonly timestamp: string;
  readonly customerMsg: string;
  readonly aiReply: string;
  readonly attachmentTitle?: string;
  readonly attachmentMeta?: string;
  readonly note: string;
  readonly insights: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly kind: 'intent' | 'kb' | 'guard' | 'action';
  }>;
}

const SANDBOX_STEPS: readonly SandboxStepSpec[] = [
  {
    title: '问价与实拍图',
    customerName: '陈女士',
    customerSource: '抖音团购活码 · 100㎡ 保洁意向',
    timestamp: '今天 14:22',
    customerMsg: '100 平全屋保洁多少钱？有实拍吗？',
    aiReply: '您好，我是 AI 客服。100㎡ 以内 398 元，给您发一张完工图参考。',
    attachmentTitle: '100㎡ 全屋保洁完工实拍对比.jpg',
    attachmentMeta: '门店授权素材库 · 已过合规校验',
    note: '已附实拍图 · 已发 2 / 5 条',
    insights: [
      { kind: 'intent', label: '客户意向识别', value: 'A 级高意向 · 明确询价并索要完工案例' },
      { kind: 'kb', label: '知识库精准命中', value: '《全屋保洁标准价目表》100㎡ 内 ¥398' },
      { kind: 'guard', label: '合规与素材核验', value: '无广告法极限词 · 自动匹配门店实拍图' },
      { kind: 'action', label: '自动沉淀动作', value: '已入线索中心并标记「待预约上门」' },
    ],
  },
  {
    title: '到店与活码',
    customerName: '陈女士',
    customerSource: '抖音团购活码 · 预约到店',
    timestamp: '今天 14:24',
    customerMsg: '想周日到店，怎么联系？',
    aiReply: '周日九点开门，扫码添加顾问即可预约。',
    note: '演示活码仅供预览，无法接入真实客服。',
    insights: [
      { kind: 'intent', label: '客户意向识别', value: '明确到店意向 · 期望周日预约服务' },
      { kind: 'kb', label: '门店营业事实', value: '周日 09:00–20:00 正常营业 · 自动带入排班' },
      { kind: 'guard', label: '渠道活码归因', value: '自动绑定抖音来源标签，精准核算推广 ROI' },
      { kind: 'action', label: '自动沉淀动作', value: '预约成功后自动向店长发送日历提醒' },
    ],
  },
  {
    title: '转人工提醒',
    customerName: '陈女士',
    customerSource: '高意向议价 · 风控保护触发',
    timestamp: '今天 14:26',
    customerMsg: '最低价多少？找你们店长。',
    aiReply: '',
    note: '命中底价与人工请求，AI 已静音 2 小时。已向店长推送接管提醒。',
    insights: [
      { kind: 'intent', label: '敏感意图识别', value: '触发「底价议价 + 要求转人工」双红线' },
      { kind: 'kb', label: '防乱报价策略', value: '严格遵守门店底价红线，绝不擅自承诺折扣' },
      { kind: 'guard', label: '自动静音保护', value: 'AI 立即静音 2 小时，避免与店长回复冲突' },
      { kind: 'action', label: '人工无缝接管', value: '已附前文摘要推送企微卡片给店长一键接管' },
    ],
  },
];

const NURTURE_PREVIEW_STEPS: readonly SandboxStepSpec[] = [
  {
    title: '智能沉默唤醒',
    customerName: '系统巡检 · 沉默客户池',
    customerSource: '近 7 天未回聊高意向客群',
    timestamp: '每日 10:00 自动执行',
    customerMsg: '扫描到 18 位 7 天未回聊的高意向客户，已按价格顾虑与档期咨询自动拆为 2 组话术。',
    aiReply: '审批后一键派发至顾问企微，员工手机点「发送」即可触达，自动避开日 1 / 月 4 次与 3 天冷却窗。',
    note: '合规官方群发 · 自动防骚扰',
    insights: [
      { kind: 'intent', label: '自动分层筛选', value: '识别 18 位沉默高意向客，按顾虑点拆分话术' },
      { kind: 'kb', label: '话术个性定制', value: '结合历史聊天记录生成 1 对 1 自然问候语' },
      { kind: 'guard', label: '企微防骚扰频控', value: '严格遵守日 1 / 月 4 次与 3 天冷却保护' },
      { kind: 'action', label: '员工零负担执行', value: '老板审批后直达顾问企微，点一次即可群发' },
    ],
  },
  {
    title: '合规朋友圈养熟',
    customerName: '系统巡检 · 门店朋友圈排期',
    customerSource: '周度内容养熟计划',
    timestamp: '每周一 09:00 生成',
    customerMsg: '自动联动门店实拍图与高转化卖点，按门店日常 / 案例答疑 / 轻量福利生成周排期。',
    aiReply: '下发前实时复核素材合规与员工日限 3 条，超时未发表可 0 积分轻催提醒。',
    note: '门店实拍联动 · 官方朋友圈',
    insights: [
      { kind: 'intent', label: '人设内容配比', value: '门店日常 40% + 案例答疑 40% + 福利 20%' },
      { kind: 'kb', label: '实拍素材联动', value: '自动从素材库挑选高清完工图与卖点配文' },
      { kind: 'guard', label: '合规与频次门禁', value: '下发前过广告法预检，严控员工日限 3 条' },
      { kind: 'action', label: '发表追踪提醒', value: '超时未发表自动 0 积分轻催，保障执行率' },
    ],
  },
  {
    title: '盲区与抗拒点反哺',
    customerName: '系统复盘 · 私域对话洞察',
    customerSource: '近 7 天高频未答与流失原因',
    timestamp: '每周日 20:00 汇总',
    customerMsg: '自动聚类近 7 天私域高频未答问题与流失抗拒点，生成可一键沉淀的复盘建议。',
    aiReply: '确认后直接沉淀至商家知识库问答、品牌名片页常见问题草稿或追爆破抗拒选题池。',
    note: '私域反哺公域 · 越用越懂生意',
    insights: [
      { kind: 'intent', label: '流失归因聚类', value: '自动提炼 Top 3 客户犹豫点与常见追问' },
      { kind: 'kb', label: '知识库自进化', value: '一键补充标准问答，下次同类提问秒级答复' },
      { kind: 'guard', label: '公域内容联动', value: '自动同步至 AI 搜店名片与追爆选题池' },
      { kind: 'action', label: '经营复盘闭环', value: '持续降低人工介入率，越用越懂门店生意' },
    ],
  },
];

function InsightIcon({ kind }: { readonly kind: 'intent' | 'kb' | 'guard' | 'action' }) {
  if (kind === 'intent') return <Target className="size-4" strokeWidth={1.75} aria-hidden="true" />;
  if (kind === 'kb') return <BookOpen className="size-4" strokeWidth={1.75} aria-hidden="true" />;
  if (kind === 'guard') return <ShieldCheck className="size-4" strokeWidth={1.75} aria-hidden="true" />;
  return <CheckCircle2 className="size-4" strokeWidth={1.75} aria-hidden="true" />;
}

/** TRIAL 3 步沉浸式企微沙箱橱窗：左真实对话模拟 + 右 AI 实时决策透视面板 */
export function ScrmTrialSandbox() {
  const [scene, setScene] = useState<'reception' | 'nurture'>('reception');
  const [step, setStep] = useState(0);
  const [qrSrc, setQrSrc] = useState('');
  const [sidebarPreviewOpen, setSidebarPreviewOpen] = useState(false);
  const steps = scene === 'reception' ? SANDBOX_STEPS : NURTURE_PREVIEW_STEPS;
  const current = steps[step]!;

  useEffect(() => {
    void QRCode.toDataURL('https://example.invalid/scrm-sandbox', { width: 120, margin: 1 })
      .then(setQrSrc)
      .catch(() => setQrSrc(''));
  }, []);

  return (
    <div className="flex flex-col gap-5">
      {/* 顶部高信任价值横幅 */}
      <Surface tone="selected" border="outline" radius="lg" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="blue">体验沙箱模式</StatusBadge>
              <Text weight="semibold">7×24 企业微信 AI 接待与复购闭环</Text>
            </div>
            <Text size="label" tone="muted">
              {WECOM_STANDARD_COPY.COPY_01_TRIAL_BANNER}
            </Text>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setSidebarPreviewOpen(true)}
            >
              预览聊天侧边栏
            </Button>
            <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
              升级解锁真实企微
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </Surface>

      {/* 场景与演练步骤工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="演练场景切换">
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
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="沙箱步骤">
          {steps.map((item, index) => (
            <Button
              key={item.title}
              variant={index === step ? 'brand-outline' : 'secondary'}
              size="sm"
              aria-pressed={index === step}
              onClick={() => setStep(index)}
            >
              {index + 1} · {item.title}
            </Button>
          ))}
        </div>
      </div>

      {/* 两栏高保真产品橱窗：左真实对话窗 + 右 AI 决策透视 */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 左栏：企微真实对话模拟窗 */}
        <div className="lg:col-span-7">
          <Surface tone="plain" border="outline" radius="lg" className="flex h-full flex-col overflow-hidden">
            {/* 窗口顶栏 */}
            <Surface tone="subtle" padding="sm" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="flex items-center gap-2.5">
                <Surface tone="selected" radius="full" className="flex size-8 items-center justify-center">
                  <Icon tone="brand">
                    {scene === 'reception' ? (
                      <UserRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <MessageSquare className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    )}
                  </Icon>
                </Surface>
                <div className="flex flex-col">
                  <div className="flex items-center gap-2">
                    <Text size="body" weight="semibold">{current.customerName}</Text>
                    <StatusBadge tone={step === 2 && scene === 'reception' ? 'orange' : 'green'}>
                      {step === 2 && scene === 'reception' ? '已转店长接管' : 'AI 托管中'}
                    </StatusBadge>
                  </div>
                  <Text size="label" tone="muted">{current.customerSource}</Text>
                </div>
              </div>
              <Text size="label" tone="subtle" mono>模拟演练 · 0 积分</Text>
            </Surface>

            <Divider />

            {/* 对话消息流 */}
            <div className="flex min-h-[300px] flex-1 flex-col gap-4 p-5">
              <div className="flex justify-center">
                <Text size="label" tone="subtle" mono>{current.timestamp}</Text>
              </div>

              {/* 左侧：顾客/系统监测消息 */}
              <div className="flex items-start gap-2.5">
                <Surface tone="subtle" border="hairline" radius="full" className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                  <Icon tone="muted">
                    <UserRound className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                </Surface>
                <div className="flex max-w-[82%] flex-col gap-1">
                  <Text size="label" tone="muted">
                    {scene === 'reception' ? '顾客咨询' : '系统自动监测'}
                  </Text>
                  <Surface tone="subtle" border="hairline" radius="lg" padding="md">
                    <Text as="p" size="body">{current.customerMsg}</Text>
                  </Surface>
                </div>
              </div>

              {/* 右侧：AI 自动回复 / 转人工告警 */}
              {current.aiReply ? (
                <div className="flex items-start justify-end gap-2.5">
                  <div className="flex max-w-[84%] flex-col items-end gap-1">
                    <div className="flex items-center gap-1.5">
                      <Text size="label" tone="brand" weight="medium">
                        {scene === 'reception' ? '畅营家 AI 客服' : 'AI 策略执行'}
                      </Text>
                      <Text size="label" tone="subtle">· 1.2 秒响应</Text>
                    </div>
                    <Surface tone="selected" border="outline" radius="lg" padding="md">
                      <div className="flex flex-col gap-3">
                        <Text as="p" size="body">{current.aiReply}</Text>

                        {current.attachmentTitle ? (
                          <Surface tone="plain" border="hairline" radius="md" padding="sm">
                            <div className="flex items-center gap-2.5">
                              <Surface tone="selected" radius="md" className="flex size-10 shrink-0 items-center justify-center">
                                <Icon tone="brand">
                                  <ImageIcon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                                </Icon>
                              </Surface>
                              <div className="flex min-w-0 flex-col">
                                <Text size="label" weight="semibold" truncate>{current.attachmentTitle}</Text>
                                <Text size="label" tone="muted">{current.attachmentMeta}</Text>
                              </div>
                            </div>
                          </Surface>
                        ) : null}

                        {scene === 'reception' && step === 1 && qrSrc ? (
                          <Surface tone="plain" border="hairline" radius="md" padding="sm">
                            <div className="flex items-center gap-3">
                              <img src={qrSrc} width={88} height={88} alt="演示活码，仅供预览" />
                              <div className="flex flex-col gap-1">
                                <Text size="label" weight="semibold">门店专属预约活码</Text>
                                <Text size="label" tone="muted">扫码自动绑定抖音渠道来源，预约后推送到店提醒。</Text>
                              </div>
                            </div>
                          </Surface>
                        ) : null}

                        <Text size="label" tone="brand">{current.note}</Text>
                      </div>
                    </Surface>
                  </div>
                  <Surface tone="selected" border="outline" radius="full" className="mt-0.5 flex size-7 shrink-0 items-center justify-center">
                    <Icon tone="brand">
                      <Bot className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </Icon>
                  </Surface>
                </div>
              ) : (
                <div className="pt-1">
                  <InlineCallout tone="warn">
                    <div className="flex flex-col gap-1">
                      <Text size="body" weight="semibold">已触发底价风控 · 无缝转交店长</Text>
                      <Text size="label">{current.note}</Text>
                    </div>
                  </InlineCallout>
                </div>
              )}
            </div>

            <Divider />

            {/* 窗口底栏 */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <Text size="label" tone="subtle" mono>
                演练进度 {step + 1} / {steps.length} · 不外发真实消息
              </Text>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={step === 0}
                  onClick={() => setStep((prev) => Math.max(0, prev - 1))}
                >
                  上一步
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setStep((prev) => (prev + 1) % steps.length)}
                >
                  {step === steps.length - 1 ? '重新体验' : '下一步'}
                </Button>
              </div>
            </div>
          </Surface>
        </div>

        {/* 右栏：AI 实时决策透视面板（展示付费价值） */}
        <div className="lg:col-span-5">
          <Surface tone="plain" border="hairline" radius="lg" padding="md" className="flex h-full flex-col justify-between gap-4">
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Icon tone="brand">
                    <Sparkles className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  </Icon>
                  <Heading level={3} size="section">
                    AI 实时决策透视
                  </Heading>
                </div>
                <StatusBadge tone="blue">自动执行中</StatusBadge>
              </div>

              <div className="flex flex-col">
                {current.insights.map((item, idx) => (
                  <div key={item.label}>
                    {idx > 0 ? <Divider /> : null}
                    <div className="flex items-start gap-3 py-3">
                      <Icon tone="brand" className="mt-0.5 shrink-0">
                        <InsightIcon kind={item.kind} />
                      </Icon>
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <Text size="label" tone="muted">{item.label}</Text>
                        <Text size="body" weight="medium">{item.value}</Text>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <Divider />
              <div className="grid grid-cols-3 gap-4 pt-1 text-center">
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>1.2s</Text>
                  <Text as="div" size="label" tone="muted">平均响应</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>7×24</Text>
                  <Text as="div" size="label" tone="muted">全天托管</Text>
                </div>
                <div className="flex flex-col gap-0.5">
                  <Text as="div" size="heading" weight="semibold" tone="brand" mono>0 漏接</Text>
                  <Text as="div" size="label" tone="muted">底价转人工</Text>
                </div>
              </div>
            </div>
          </Surface>
        </div>
      </div>

      <ScrmSidebarPreviewModal
        open={sidebarPreviewOpen}
        onClose={() => setSidebarPreviewOpen(false)}
      />
    </div>
  );
}
