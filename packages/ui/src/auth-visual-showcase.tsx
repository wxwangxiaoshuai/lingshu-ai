import type { CSSProperties } from 'react';
import { CheckCircle2, ShieldCheck, Sparkles } from 'lucide-react';
import { BrandLogo } from './brand-logo.js';

export interface AuthVisualShowcaseProps {
  readonly variant?: 'merchant' | 'admin';
  readonly highlights?: readonly string[];
}

const LEFT_CANVAS_STYLE: CSSProperties = {
  backgroundImage: [
    'radial-gradient(circle at 16% 14%, color-mix(in srgb, var(--color-brand) 7%, transparent) 0%, transparent 48%)',
    'radial-gradient(circle at 86% 86%, color-mix(in srgb, var(--color-accent) 7%, transparent) 0%, transparent 46%)',
    'linear-gradient(160deg, var(--color-surface-selected) 0%, var(--color-canvas) 54%, var(--color-surface) 100%)',
  ].join(', '),
};

const MERCHANT_PREVIEW_TASKS = [
  { label: '全域内容策划与合规预审', status: '已通过' },
  { label: '高意向线索分级跟进', status: '执行中' },
  { label: '门店经营简报自动汇总', status: '已同步' },
] as const;

const ADMIN_PREVIEW_METRICS = [
  { label: '多租户行级隔离', value: 'RLS 100%' },
  { label: '双账本实时计价', value: '正常观测' },
  { label: '会话安全治理', value: '秒级生效' },
] as const;

/**
 * 灵枢极简非对称认证页左侧秩序展示画布：
 * 低饱和度蓝白弥散背景 + 品牌标语 + 单块抽象产品秩序微缩视窗，彻底去除营销广告堆砌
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
      className="hidden flex-col justify-between border-r border-hairline px-10 py-9 xl:px-14 lg:flex"
    >
      <div className="flex items-center">
        <BrandLogo size="sm" />
      </div>

      <div className="mx-auto my-auto w-full max-w-[420px] space-y-7 py-6">
        <div className="space-y-2.5">
          <h2 className="text-[26px] font-semibold leading-snug tracking-tight text-content">
            {isAdmin ? '安全可控的平台治理中枢' : '连接全域流量，驱动自主经营'}
          </h2>
          <p className="text-body leading-relaxed text-content-muted">
            {isAdmin
              ? '多租户隔离、双账本计价与高敏合规审计一站式观测'
              : '面向中小企业的 AI 原生获客与私域经营闭环工作台'}
          </p>
        </div>

        {/* 单块抽象产品秩序微缩视窗 */}
        <div className="rounded-xl border border-hairline bg-surface/95 p-5 shadow-card backdrop-blur-sm">
          <div className="flex items-center justify-between border-b border-hairline pb-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-sm bg-surface-selected text-brand">
                {isAdmin ? (
                  <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                )}
              </span>
              <span className="text-label font-semibold text-content">
                {isAdmin ? '平台运行态势总览' : 'AI 经营任务协作流'}
              </span>
            </div>
            <span className="inline-flex items-center gap-1 rounded-xs bg-success-subtle px-2 py-0.5 text-[11px] font-medium text-success">
              <CheckCircle2 className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              <span>运行正常</span>
            </span>
          </div>

          {isAdmin ? (
            <div className="mt-4 space-y-2.5">
              {ADMIN_PREVIEW_METRICS.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between rounded-sm bg-surface-subtle/80 px-3 py-2.5 text-label"
                >
                  <span className="text-content-muted">{item.label}</span>
                  <span className="font-mono font-medium text-content">{item.value}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-4 space-y-2.5">
              {MERCHANT_PREVIEW_TASKS.map((task, idx) => (
                <div
                  key={task.label}
                  className="flex items-center justify-between rounded-sm bg-surface-subtle/80 px-3 py-2.5 text-label"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        idx === 1 ? 'bg-brand' : 'bg-success'
                      }`}
                    />
                    <span className="truncate text-content">{task.label}</span>
                  </div>
                  <span
                    className={`shrink-0 font-medium ${
                      idx === 1 ? 'text-brand' : 'text-content-muted'
                    }`}
                  >
                    {task.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <p className="text-label text-content-subtle">{footerSummary}</p>
    </section>
  );
}
