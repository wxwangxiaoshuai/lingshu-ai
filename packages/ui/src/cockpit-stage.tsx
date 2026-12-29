import { ArrowUpRight, CheckCircle2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { CockpitHeroOrb, CockpitStepArt, type CockpitStepArtKind } from './cockpit-art.js';
import { Heading, Text } from './primitives.js';
import { StatusBadge } from './tag.js';
import { cn } from './utils/cn.js';

export interface CockpitStageProps {
  readonly children: ReactNode;
  readonly className?: string;
}

/** 经营驾驶舱自适应容器（提供容器查询断点与统一呼吸间距） */
export function CockpitStage({ children, className }: CockpitStageProps) {
  return <div className={cn('cockpit-stage', className)}>{children}</div>;
}

export interface CockpitHeroProps {
  readonly title: string;
  readonly badgeLabel?: string;
  readonly summary: string;
  readonly actions?: ReactNode;
  readonly urgent?: boolean;
  readonly children?: ReactNode;
  readonly className?: string;
}

/** 一体化液态指挥台 Hero 舞台：融合 AI 早报结论、玻璃拟态问数坞与右侧精密科技轨道图腾 */
export function CockpitHero({
  title,
  badgeLabel,
  summary,
  actions,
  urgent = false,
  children,
  className,
}: CockpitHeroProps) {
  return (
    <section className={cn('cockpit-hero', className)} aria-label="AI 经营指挥台">
      <div className="cockpit-hero-main">
        <div className="cockpit-hero-brief">
          <div className="cockpit-hero-brief-copy">
            <span className="cockpit-pulse-dot" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Text size="section" weight="semibold">
                  {title}
                </Text>
                {badgeLabel ? <StatusBadge tone="blue">{badgeLabel}</StatusBadge> : null}
              </div>
              <Text size="label" tone="muted" as="p">
                {summary}
              </Text>
            </div>
          </div>
          {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
        </div>
        {children}
      </div>
      <div className="cockpit-hero-visual">
        <CockpitHeroOrb urgent={urgent} />
      </div>
    </section>
  );
}

/** 兼容旧导出：独立早报条（内部委托为轻盈无框结构） */
export interface CockpitBriefStripProps {
  readonly title: string;
  readonly badgeLabel?: string;
  readonly summary: string;
  readonly actions?: ReactNode;
  readonly className?: string;
}

export function CockpitBriefStrip(props: CockpitBriefStripProps) {
  return <CockpitHero {...props} />;
}

export interface CockpitKpiCardItem {
  readonly key: string;
  readonly label: string;
  readonly valueText: string;
  readonly deltaText: string;
  readonly deltaTrend: 'up' | 'down' | 'flat';
  readonly accent?: boolean;
}

export interface CockpitKpiGridProps {
  readonly items: readonly CockpitKpiCardItem[];
  readonly footer?: ReactNode;
  readonly className?: string;
}

/** 一体化 4 联北极星 KPI 面板（细竖线分隔 + 可选底部无缝融合 AI 省人战绩丝带） */
export function CockpitKpiGrid({ items, footer, className }: CockpitKpiGridProps) {
  return (
    <section className={cn('cockpit-metrics-board', className)} aria-label="核心经营指标">
      <div className="cockpit-kpi-grid">
        {items.map((item) => (
          <div
            key={item.key}
            className={cn('cockpit-kpi-card', item.accent && 'is-brand')}
          >
            <Text size="label" tone="muted">
              {item.label}
            </Text>
            <div className="cockpit-kpi-value">{item.valueText}</div>
            <div
              className={cn(
                'cockpit-kpi-delta',
                item.deltaTrend === 'up' && 'is-up',
                item.deltaTrend === 'down' && 'is-down',
                item.deltaTrend === 'flat' && 'is-flat',
              )}
            >
              {item.deltaText}
            </div>
          </div>
        ))}
      </div>
      {footer}
    </section>
  );
}

export interface CockpitOnboardingStepCardItem {
  readonly key: string;
  readonly indexLabel: string;
  readonly artKind: CockpitStepArtKind;
  readonly title: string;
  readonly description: string;
  readonly ctaLabel: string;
  readonly completed: boolean;
  readonly isCurrent: boolean;
  readonly onClick: () => void;
}

export interface CockpitOnboardingGridProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly progressText?: string;
  readonly items: readonly CockpitOnboardingStepCardItem[];
  readonly className?: string;
}

/** 3 列并排精雕起步卡片（定制瓷釉科技插画 + 仅当前步高亮科技蓝 + 整卡悬停微浮） */
export function CockpitOnboardingGrid({
  title,
  subtitle,
  progressText,
  items,
  className,
}: CockpitOnboardingGridProps) {
  return (
    <section className={cn('cockpit-onboard-section', className)} aria-label={title}>
      <div className="cockpit-onboard-head">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <Heading level={2} size="section">
            {title}
          </Heading>
          {subtitle ? (
            <Text size="label" tone="muted">
              {subtitle}
            </Text>
          ) : null}
        </div>
        {progressText ? (
          <Text size="label" tone="muted" mono>
            {progressText}
          </Text>
        ) : null}
      </div>

      <div className="cockpit-onboard-grid">
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={item.onClick}
            className={cn(
              'cockpit-onboard-card',
              item.isCurrent && 'is-current',
              item.completed && 'is-done',
            )}
          >
            <div className="cockpit-onboard-card-top">
              <CockpitStepArt kind={item.artKind} />
              {item.completed ? (
                <StatusBadge tone="green">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  <span>已完成</span>
                </StatusBadge>
              ) : (
                <StatusBadge tone={item.isCurrent ? 'blue' : 'gray'}>
                  {item.indexLabel}
                </StatusBadge>
              )}
            </div>

            <div className="space-y-1">
              <Text size="body" weight="semibold" as="div">
                {item.title}
              </Text>
              <Text size="label" tone="muted" as="p">
                {item.description}
              </Text>
            </div>

            <span className="cockpit-onboard-cta">
              <span>{item.ctaLabel}</span>
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export interface CockpitRankRowProps {
  readonly rank: number;
  readonly label: string;
  readonly subLabel: string;
  readonly valueText: string;
  readonly secondaryValueText?: string;
  readonly fillPct: number;
  readonly onClick?: () => void;
  readonly ariaLabel?: string;
}

/** 轻盈占比光条排行行（一眼感知差距，支持可选行点击钻取，严禁在 button 上覆写 listitem 角色） */
export function CockpitRankRow({
  rank,
  label,
  subLabel,
  valueText,
  secondaryValueText,
  fillPct,
  onClick,
  ariaLabel,
}: CockpitRankRowProps) {
  const clamped = Math.max(0, Math.min(100, fillPct));
  const inner = (
    <>
      <div
        className="cockpit-rank-fill"
        style={{ width: `${clamped}%` }}
        aria-hidden="true"
      />
      <div className="cockpit-rank-content">
        <div className="min-w-0">
          <Text size="label" weight="medium" truncate as="div">
            {rank}. {label}
          </Text>
          <Text size="label" tone="muted" mono>
            {subLabel}
          </Text>
        </div>
        <div className="shrink-0 text-right">
          <Text size="label" weight="semibold" mono as="div">
            {valueText}
          </Text>
          {secondaryValueText ? (
            <Text size="label" tone="muted" mono>
              {secondaryValueText}
            </Text>
          ) : null}
        </div>
      </div>
    </>
  );

  if (onClick) {
    return (
      <div role="listitem">
        <button
          type="button"
          className="cockpit-rank-row is-clickable"
          onClick={onClick}
          aria-label={ariaLabel ?? `${label}，点击切换视角`}
        >
          {inner}
        </button>
      </div>
    );
  }

  return (
    <div role="listitem" className="cockpit-rank-row">
      {inner}
    </div>
  );
}

export interface CockpitPanelProps {
  readonly title: string;
  readonly badge?: ReactNode;
  readonly headerExtra?: ReactNode;
  readonly urgent?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}

/** 经营驾驶舱轻白描边面板 */
export function CockpitPanel({
  title,
  badge,
  headerExtra,
  urgent = false,
  children,
  className,
}: CockpitPanelProps) {
  return (
    <section className={cn('cockpit-panel', urgent && 'is-urgent', className)}>
      <div className="cockpit-panel-head">
        <div className="flex min-w-0 items-center gap-2">
          <Heading level={2} size="section">
            {title}
          </Heading>
          {badge}
        </div>
        {headerExtra ? <div className="flex shrink-0 items-center gap-2">{headerExtra}</div> : null}
      </div>
      {children}
    </section>
  );
}
