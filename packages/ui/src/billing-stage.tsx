import type { ReactNode } from 'react';
import { CheckCircle2, Phone } from 'lucide-react';
import { AgentMechaAvatar, type AgentMechaRole } from './ai/agent-mecha-avatar.js';
import { cn } from './utils/cn.js';
import type { CreditBucketSegment } from './credit-bucket-ratio-bar.js';

export interface BillingHeroProps {
  readonly title: string;
  readonly subtitle: string;
  readonly crewRoles?: readonly AgentMechaRole[];
  readonly actions?: ReactNode;
  readonly benefits?: readonly { readonly label: string; readonly value: string }[];
  readonly className?: string;
}

const DEFAULT_CREW: readonly AgentMechaRole[] = ['acquisition', 'wecom_basic', 'orchestrator'];

/** 订阅页顶部增长小队英雄区：重叠机甲小队 + 权益条，对齐 billing.html `.hero` */
export function BillingHero({
  title,
  subtitle,
  crewRoles = DEFAULT_CREW,
  actions,
  benefits,
  className,
}: BillingHeroProps) {
  return (
    <section className={cn('billing-hero', className)} aria-label={title}>
      <div className="billing-hero-row">
        <div className="billing-crew" aria-hidden="true">
          {crewRoles.map((role) => (
            <AgentMechaAvatar key={role} roleCode={role} size="md" decorative />
          ))}
        </div>
        <div className="billing-hero-copy">
          <h2>{title}</h2>
          <small>{subtitle}</small>
        </div>
        {actions ? <div className="billing-hero-actions">{actions}</div> : null}
      </div>
      {benefits && benefits.length > 0 ? (
        <div className="billing-benefits">
          {benefits.map((item) => (
            <div key={item.label} className="billing-benefit">
              {item.label} <b>{item.value}</b>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export interface BillingMoneyStripProps {
  readonly netAvailable: number;
  readonly totalRemaining: number;
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly telecomLabel?: string;
  readonly telecomAmount?: string;
  readonly telecomHint?: string;
  readonly className?: string;
}

/** 净可用积分焦点行 + 三格拆解 + 独立通讯余额，对齐 `.money` */
export function BillingMoneyStrip({
  netAvailable,
  totalRemaining,
  heldPoints,
  overdraftPoints,
  telecomLabel = '独立通讯余额',
  telecomAmount,
  telecomHint = '外呼专用 · 明细接入中',
  className,
}: BillingMoneyStripProps) {
  return (
    <div className={cn('billing-money', className)}>
      <div className="billing-amount" data-tone={netAvailable < 0 ? 'danger' : undefined}>
        <small>净可用积分 · 点</small>
        <strong>{netAvailable.toLocaleString()}</strong>
      </div>
      <div className="billing-breakdown">
        <div>
          <small>剩余总额</small>
          <b>{totalRemaining.toLocaleString()}</b>
        </div>
        <div>
          <small>执行中暂扣</small>
          <b>{heldPoints.toLocaleString()}</b>
        </div>
        <div>
          <small>待补扣</small>
          <b>{overdraftPoints.toLocaleString()}</b>
        </div>
      </div>
      <div className="billing-phone">
        <div className="billing-phone-row">
          <Phone className="size-4" strokeWidth={1.8} aria-hidden="true" />
          {telecomLabel}
        </div>
        {telecomAmount ? <b className="billing-phone-amount">{telecomAmount}</b> : null}
        <small>{telecomHint}</small>
      </div>
    </div>
  );
}

const RING_HUE: Readonly<Record<CreditBucketSegment['hue'], string>> = {
  blue: 'var(--color-hue-blue)',
  turquoise: 'var(--color-hue-turquoise)',
  wathet: 'var(--color-hue-wathet)',
  orange: 'var(--color-hue-orange)',
};

export interface CreditBucketMixRingProps {
  readonly totalPoints: number;
  readonly segments: readonly CreditBucketSegment[];
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** 活跃桶环形占比（conic-gradient），对齐 billing.html `.ring` / `.mix` */
export function CreditBucketMixRing({
  totalPoints,
  segments,
  ariaLabel = '活跃积分桶构成',
  className,
}: CreditBucketMixRingProps) {
  const safeTotal = Number.isFinite(totalPoints) && totalPoints > 0 ? totalPoints : 0;
  const active = segments.filter((s) => Number.isFinite(s.points) && s.points > 0);
  const sum = active.reduce((acc, s) => acc + s.points, 0);
  const denom = safeTotal > 0 ? Math.max(safeTotal, sum) : 0;

  let cursor = 0;
  const stops: string[] = [];
  if (denom > 0) {
    for (const seg of active) {
      const start = cursor;
      const end = cursor + (seg.points / denom) * 100;
      stops.push(`${RING_HUE[seg.hue]} ${start.toFixed(2)}% ${end.toFixed(2)}%`);
      cursor = end;
      if (cursor < 100) {
        stops.push(`var(--color-surface) ${cursor.toFixed(2)}% ${(cursor + 0.6).toFixed(2)}%`);
        cursor += 0.6;
      }
    }
    if (cursor < 100) {
      stops.push(`var(--color-surface) ${cursor.toFixed(2)}% 100%`);
    }
  }

  return (
    <div className={cn('billing-mix', className)} role="img" aria-label={ariaLabel}>
      <div
        className="billing-ring"
        style={{
          background:
            denom > 0
              ? `conic-gradient(${stops.join(',')})`
              : 'var(--color-surface-hover)',
        }}
      >
        <div className="billing-ring-core">
          <small>剩余</small>
          <b>{safeTotal.toLocaleString()}</b>
        </div>
      </div>
      <ul className="billing-mix-list">
        {segments.map((seg) => (
          <li key={seg.key}>
            <i data-hue={seg.hue} aria-hidden="true" />
            {seg.label}
            <b>{(Number.isFinite(seg.points) ? Math.max(0, seg.points) : 0).toLocaleString()}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface BillingShopTitleProps {
  readonly title: string;
  readonly description: string;
  readonly cycleControl?: ReactNode;
}

export function BillingShopTitle({ title, description, cycleControl }: BillingShopTitleProps) {
  return (
    <div className="billing-shop-title">
      <h2>{title}</h2>
      <p>{description}</p>
      {cycleControl}
    </div>
  );
}

export interface BillingOfferCardProps {
  readonly name: string;
  readonly description: string;
  readonly priceLabel: ReactNode;
  readonly perks: readonly string[];
  readonly selected?: boolean;
  readonly tint?: 'blue' | 'teal' | 'gold';
  readonly bust?: ReactNode;
  readonly chooseLabel?: string;
  readonly onSelect?: () => void;
  readonly disabled?: boolean;
  readonly packs?: boolean;
  readonly leading?: ReactNode;
}

/** 居中选购窗方案卡，对齐 `.offer` */
export function BillingOfferCard({
  name,
  description,
  priceLabel,
  perks,
  selected = false,
  tint = 'blue',
  bust,
  chooseLabel,
  onSelect,
  disabled,
  packs,
  leading,
}: BillingOfferCardProps) {
  return (
    <button
      type="button"
      className="billing-offer"
      data-tint={tint}
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
    >
      {bust ? <span className="billing-offer-bust">{bust}</span> : null}
      {leading}
      <span className="billing-offer-name">{name}</span>
      <span className="billing-offer-desc">{description}</span>
      <span className="billing-offer-price">{priceLabel}</span>
      <span className="billing-offer-perks">
        {perks.map((perk) => (
          <span key={perk}>
            <CheckCircle2 className="size-4 shrink-0 text-hue-turquoise-fg" strokeWidth={1.8} aria-hidden="true" />
            {perk}
          </span>
        ))}
      </span>
      <span className="billing-offer-choose">
        {selected ? `✓  ${chooseLabel ?? '已选择'}` : (chooseLabel ?? '选择该方案')}
      </span>
    </button>
  );
}

export interface BillingCoinStackProps {
  readonly count: 1 | 2 | 3;
}

const COIN_HEIGHTS = [34, 54, 68] as const;

/** 加油包金币堆叠装饰，对齐 `.coins` */
export function BillingCoinStack({ count }: BillingCoinStackProps) {
  return (
    <span className="billing-coins" aria-hidden="true">
      {COIN_HEIGHTS.slice(0, count).map((h) => (
        <i key={h} style={{ ['--billing-coin-h' as string]: `${h}px` }} />
      ))}
    </span>
  );
}

export interface BillingShopBuyBarProps {
  readonly title: string;
  readonly detail: string;
  readonly amountLabel: string;
  readonly amount: string;
  readonly action: ReactNode;
}

export function BillingShopBuyBar({
  title,
  detail,
  amountLabel,
  amount,
  action,
}: BillingShopBuyBarProps) {
  return (
    <div className="billing-shop-buy">
      <div>
        <b>{title}</b>
        <small>{detail}</small>
      </div>
      <div>
        <small>{amountLabel}</small>
        <strong>{amount}</strong>
      </div>
      {action}
    </div>
  );
}

export function BillingOffersGrid(props: {
  readonly cols?: 2 | 3;
  readonly packs?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div
      className={cn('billing-offers', props.className)}
      data-packs={props.packs ? '' : undefined}
      style={{ ['--billing-cols' as string]: String(props.cols ?? 3) }}
    >
      {props.children}
    </div>
  );
}

export function BillingLedgerBar(props: {
  readonly title: string;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="billing-ledger-bar">
      <h2>{props.title}</h2>
      {props.actions ? <div className="billing-hero-actions">{props.actions}</div> : null}
    </div>
  );
}

export function BillingChartHead(props: {
  readonly title: string;
  readonly periodControl?: ReactNode;
}) {
  return (
    <div className="billing-chart-head">
      <b>{props.title}</b>
      <div className="billing-legend">
        <span>每日消耗</span>
        <span>每日入账</span>
      </div>
      {props.periodControl}
    </div>
  );
}

export function BillingGraphs(props: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn('billing-graphs', props.className)}>{props.children}</div>;
}
