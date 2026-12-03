import type { CSSProperties } from 'react';
import { Activity, Bot, CheckCircle2, ShieldCheck, Sparkles, TrendingUp } from 'lucide-react';
import { BrandLogo } from './brand-logo.js';

export interface AuthVisualShowcaseProps {
  readonly variant?: 'merchant' | 'admin';
  readonly highlights?: readonly string[];
}

const LEFT_CANVAS_STYLE: CSSProperties = {
  backgroundImage: [
    'radial-gradient(ellipse 68% 55% at 12% 10%, color-mix(in srgb, var(--color-brand) 16%, transparent) 0%, transparent 62%)',
    'radial-gradient(ellipse 60% 50% at 92% 88%, color-mix(in srgb, var(--color-accent) 18%, transparent) 0%, transparent 58%)',
    'radial-gradient(circle at 55% 42%, color-mix(in srgb, var(--color-brand) 6%, transparent) 0%, transparent 50%)',
    'linear-gradient(155deg, var(--color-surface-selected) 0%, var(--color-surface) 52%, var(--color-surface-selected) 100%)',
  ].join(', '),
};

const GRID_OVERLAY_STYLE: CSSProperties = {
  backgroundImage: [
    'linear-gradient(to right, color-mix(in srgb, var(--color-brand) 6%, transparent) 1px, transparent 1px)',
    'linear-gradient(to bottom, color-mix(in srgb, var(--color-brand) 6%, transparent) 1px, transparent 1px)',
  ].join(', '),
  backgroundSize: '36px 36px',
  maskImage: 'radial-gradient(ellipse 75% 70% at 50% 45%, black 35%, transparent 100%)',
};

const MERCHANT_STEPS = [
  { label: '全域内容策划与合规预审', status: '已通过', done: true },
  { label: '高意向线索自动分级跟进', status: '执行中', done: false },
  { label: '门店经营简报实时同步', status: '已同步', done: true },
] as const;

const ADMIN_METRICS = [
  { label: '多租户行级隔离', value: 'RLS 100%', tone: 'brand' as const },
  { label: '双账本实时计价', value: '正常观测', tone: 'accent' as const },
  { label: '会话安全治理', value: '秒级强踢', tone: 'brand' as const },
] as const;

/**
 * 灵枢轻盈科技感认证页左侧展示画布：
 * 蓝青通透极光氛围 + 极细空间网格 + 悬浮磨砂 AI 协作视窗与指标微胶囊，零紫色、高定科技质感
 */
export function AuthVisualShowcase({ variant = 'merchant', highlights }: AuthVisualShowcaseProps) {
  const isAdmin = variant === 'admin';
  const footerSummary =
    highlights && highlights.length > 0
      ? highlights.join(' · ')
      : isAdmin
        ? '多租户数据隔离 · 全链路合规审计 · 会话安全治理'
        : '多租户数据隔离 · 全链路合规审计 · 分级人工确认';

  return (
    <section
      aria-label="平台介绍"
      style={LEFT_CANVAS_STYLE}
      className="relative hidden flex-col justify-between overflow-hidden border-r border-hairline px-10 py-9 xl:px-14 lg:flex"
    >
      {/* 极细轻盈空间点阵网格 */}
      <div aria-hidden="true" style={GRID_OVERLAY_STYLE} className="pointer-events-none absolute inset-0" />

      <div className="relative z-10 flex items-center gap-3">
        <BrandLogo size="sm" />
        <span className="border-l border-outline/80 pl-3 text-label text-content-muted">
          {isAdmin ? '平台运营与风控中心' : 'AI 原生企业经营平台'}
        </span>
      </div>

      <div className="relative z-10 mx-auto my-auto w-full max-w-[460px] space-y-7 py-6">
        <div className="space-y-3">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-brand/15 bg-surface/85 px-3 py-1 text-label font-medium text-brand shadow-xs backdrop-blur-md">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
            <span>{isAdmin ? '安全可控的平台治理中枢' : 'AI 经营总管家 · 数字员工协同'}</span>
          </div>
          <h2 className="text-[28px] font-semibold leading-snug tracking-tight text-content">
            {isAdmin ? (
              <>
                一站式
                <br />
                <span className="bg-gradient-to-r from-brand to-accent bg-clip-text text-transparent">
                  平台运行与安全治理
                </span>
              </>
            ) : (
              <>
                连接全域流量
                <br />
                驱动{' '}
                <span className="bg-gradient-to-r from-brand to-accent bg-clip-text text-transparent">
                  数字员工自主经营
                </span>
              </>
            )}
          </h2>
          <p className="text-body leading-relaxed text-content-muted">
            {isAdmin
              ? '多租户行级隔离、双账本实时毛利监控与高敏操作全链路留痕'
              : '从内容获客、线索转化到私域复购，让经营闭环轻盈运转'}
          </p>
        </div>

        {/* 悬浮磨砂科技感产品秩序微缩视窗 */}
        <div className="relative">
          <div className="rounded-xl border border-surface bg-surface/90 p-5 shadow-overlay backdrop-blur-md">
            <div className="flex items-center justify-between border-b border-hairline pb-3.5">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-gradient-to-br from-brand to-accent text-on-action shadow-xs">
                  {isAdmin ? (
                    <ShieldCheck className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                  ) : (
                    <Bot className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                  )}
                </span>
                <div>
                  <div className="text-label font-semibold text-content">
                    {isAdmin ? '平台运行态势总览' : 'AI 经营任务协作流'}
                  </div>
                  <div className="text-[11px] text-content-subtle">
                    {isAdmin ? '实时健康巡检 · 全链路可溯' : '广告法合规闸门已开启'}
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-success-subtle px-2.5 py-0.5 text-[11px] font-medium text-success">
                <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                <span>运行正常</span>
              </span>
            </div>

            {isAdmin ? (
              <div className="mt-4 space-y-2.5">
                {ADMIN_METRICS.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between rounded-md border border-hairline/80 bg-surface-subtle/70 px-3.5 py-2.5 text-label"
                  >
                    <span className="flex items-center gap-2 text-content-muted">
                      <Activity
                        className={`h-3.5 w-3.5 ${item.tone === 'accent' ? 'text-accent' : 'text-brand'}`}
                        strokeWidth={1.9}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </span>
                    <span className="font-mono font-semibold text-content">{item.value}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {/* 模拟轻盈老板指令气泡 */}
                <div className="rounded-md bg-surface-selected/80 px-3.5 py-2.5 text-label leading-relaxed text-content">
                  “为本周末策划 3 条小红书引流笔记，并自动跟进高意向咨询线索”
                </div>

                {/* 竖向执行轨示意 */}
                <div className="space-y-2 pl-1">
                  {MERCHANT_STEPS.map((step) => (
                    <div
                      key={step.label}
                      className="flex items-center justify-between rounded-md border border-hairline/80 bg-surface-subtle/60 px-3 py-2 text-label"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        {step.done ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" strokeWidth={2} aria-hidden="true" />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-brand ring-4 ring-brand/15" aria-hidden="true" />
                        )}
                        <span className="truncate text-content">{step.label}</span>
                      </div>
                      <span className={`shrink-0 font-medium ${step.done ? 'text-content-muted' : 'text-brand'}`}>
                        {step.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 底部轻盈数据微条 */}
            <div className="mt-4 flex items-center justify-between border-t border-hairline pt-3 text-[11px] text-content-muted">
              <span className="inline-flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-accent" strokeWidth={2} aria-hidden="true" />
                <span>{isAdmin ? '隔离租户与算力账本毫秒级同步' : '高敏操作自动进入分级人工确认'}</span>
              </span>
              <span className="font-mono font-medium text-brand">7×24h</span>
            </div>
          </div>
        </div>
      </div>

      <p className="relative z-10 text-label text-content-muted">{footerSummary}</p>
    </section>
  );
}
