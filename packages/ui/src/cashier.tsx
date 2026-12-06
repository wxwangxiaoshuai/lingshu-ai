import type { ReactNode } from 'react';
import { CheckCircle2, Clock, Copy, Landmark, Lock, Sparkles } from 'lucide-react';
import { Skeleton } from './skeleton.js';
import { cn } from './utils/cn.js';

export type CashierChannelId = 'WECHAT_NATIVE' | 'ALIPAY_NATIVE' | 'BANK_TRANSFER';

export interface CashierChannelOption {
  readonly code: CashierChannelId;
  readonly label: string;
  readonly desc: string;
  readonly badge?: string;
  readonly enabled: boolean;
}

/** 渠道官方品牌矢量徽标（全语义 Token，无硬编码色值） */
function ChannelBrandIcon({ code, disabled }: { readonly code: CashierChannelId; readonly disabled?: boolean }) {
  if (code === 'WECHAT_NATIVE') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex size-6 shrink-0 items-center justify-center rounded-sm',
          disabled ? 'bg-surface-subtle text-content-disabled' : 'bg-hue-green-bg text-hue-green-fg',
        )}
      >
        <svg viewBox="0 0 24 24" className="size-3.5 fill-current">
          <path d="M9.5 4C5.36 4 2 6.84 2 10.35c0 2.02 1.11 3.82 2.84 4.98l-.72 2.15 2.49-1.24c.91.27 1.88.41 2.89.41.3 0 .6-.02.89-.05-.2-.57-.31-1.18-.31-1.82 0-3.2 2.97-5.8 6.64-5.8.27 0 .54.02.8.05C16.82 6.13 13.48 4 9.5 4zm-2.6 5.1a1 1 0 1 1 0-2 1 1 0 0 1 0 2zm5.2 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
          <path d="M16.72 10.1c-3.19 0-5.78 2.18-5.78 4.88 0 2.7 2.59 4.88 5.78 4.88.78 0 1.52-.13 2.2-.36l1.95.97-.56-1.68c1.32-.9 2.19-2.26 2.19-3.81 0-2.7-2.59-4.88-5.78-4.88zm-1.92 4.1a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7zm3.84 0a.85.85 0 1 1 0-1.7.85.85 0 0 1 0 1.7z" />
        </svg>
      </span>
    );
  }
  if (code === 'ALIPAY_NATIVE') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex size-6 shrink-0 items-center justify-center rounded-sm',
          disabled ? 'bg-surface-subtle text-content-disabled' : 'bg-hue-blue-bg text-hue-blue-fg',
        )}
      >
        <svg viewBox="0 0 24 24" className="size-3.5 fill-current">
          <path d="M19.5 3h-15A1.5 1.5 0 0 0 3 4.5v15A1.5 1.5 0 0 0 4.5 21h15a1.5 1.5 0 0 0 1.5-1.5v-15A1.5 1.5 0 0 0 19.5 3zm-1.4 12.66c-2.2-.92-4.2-1.72-5.4-2.16-.92 1.38-2.36 2.5-4.3 2.5-1.85 0-3.15-1.08-3.15-2.56 0-1.6 1.36-2.74 3.55-2.74 1.12 0 2.25.25 3.35.62.42-.9.74-1.88.94-2.82H7.6V7.3h3.8V6h1.65v1.3h3.95v1.2h-2.15c-.26 1.24-.68 2.48-1.26 3.58 1.56.58 3.25 1.32 4.91 2.02l-.4 1.56zM8.76 11.8c-1.26 0-2.06.56-2.06 1.48 0 .82.68 1.4 1.74 1.4 1.32 0 2.38-.78 3.06-1.92-.92-.34-1.84-.96-2.74-.96z" />
        </svg>
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-sm',
        disabled ? 'bg-surface-subtle text-content-disabled' : 'bg-hue-wathet-bg text-hue-wathet-fg',
      )}
    >
      <Landmark className="size-3.5" strokeWidth={1.75} />
    </span>
  );
}

/** 金融级金额拆分：区分货币符号、整元与小数尾数，提升数字可读性与精致感 */
function splitCurrencyParts(formatted: string): { symbol: string; whole: string; frac: string } {
  const clean = formatted.trim();
  const hasSymbol = clean.startsWith('¥');
  const numPart = hasSymbol ? clean.slice(1) : clean;
  const dotIdx = numPart.indexOf('.');
  if (dotIdx < 0) return { symbol: hasSymbol ? '¥' : '', whole: numPart, frac: '' };
  return {
    symbol: hasSymbol ? '¥' : '',
    whole: numPart.slice(0, dotIdx),
    frac: numPart.slice(dotIdx),
  };
}

export interface CashierHeaderProps {
  readonly subject: string;
  readonly orderId: string;
  readonly formattedAmount: string;
  readonly countdownText?: string | null;
  readonly isUrgent?: boolean;
  readonly onCopyOrderId: () => void;
}

/** 极简高定收银台金额焦点头：去边框嵌套，突出超大金融级金额排版与优雅倒计时 */
export function CashierHeader({
  subject,
  orderId,
  formattedAmount,
  countdownText,
  isUrgent = false,
  onCopyOrderId,
}: CashierHeaderProps) {
  const { symbol, whole, frac } = splitCurrencyParts(formattedAmount);

  return (
    <div className="flex flex-col items-center gap-2 pt-1 pb-2 text-center">
      <div className="flex max-w-full items-center gap-2">
        <p className="truncate text-body font-medium text-content-muted" title={subject}>
          {subject}
        </p>
        {countdownText ? (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-label font-medium num',
              isUrgent ? 'bg-warning-subtle text-warning' : 'bg-surface-subtle text-content-muted',
            )}
          >
            <Clock className="size-3" aria-hidden="true" />
            <span>{countdownText}</span>
          </span>
        ) : null}
      </div>

      <div className="num flex items-baseline justify-center font-mono tracking-tight text-content">
        {symbol ? (
          <span className="mr-1 text-section font-medium text-content-muted">{symbol}</span>
        ) : null}
        <span className="text-display-md font-semibold leading-none">{whole}</span>
        {frac ? (
          <span className="text-heading font-medium text-content-muted">{frac}</span>
        ) : null}
      </div>

      <button
        type="button"
        aria-label="复制订单号"
        onClick={onCopyOrderId}
        className="group inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-label text-content-subtle transition-colors duration-fast hover:bg-surface-subtle hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20"
      >
        <span>单号 {orderId}</span>
        <Copy className="size-3 opacity-60 transition-opacity group-hover:opacity-100" aria-hidden="true" />
      </button>
    </div>
  );
}

export interface CashierChannelSelectorProps {
  readonly options: readonly CashierChannelOption[];
  readonly selectedCode: CashierChannelId;
  readonly onSelect?: (code: CashierChannelId) => void;
}

/** 极简分段式多渠道切换胶囊条（一行紧凑不厚重，预留支付宝/对公转账扩展位） */
export function CashierChannelSelector({
  options,
  selectedCode,
  onSelect,
}: CashierChannelSelectorProps) {
  return (
    <div
      role="radiogroup"
      aria-label="支付渠道选择"
      className="grid grid-cols-3 gap-1.5 rounded-lg bg-surface-subtle p-1"
    >
      {options.map((slot) => {
        const isSelected = slot.code === selectedCode && slot.enabled;
        return (
          <button
            key={slot.code}
            type="button"
            role="radio"
            aria-checked={isSelected}
            disabled={!slot.enabled}
            onClick={() => slot.enabled && onSelect?.(slot.code)}
            className={cn(
              'flex items-center justify-center gap-2 rounded-md px-2.5 py-2 text-center transition-all duration-fast motion-reduce:transition-none',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25',
              isSelected
                ? 'bg-surface text-content shadow-xs ring-1 ring-hairline'
                : slot.enabled
                  ? 'text-content-muted hover:text-content'
                  : 'cursor-not-allowed text-content-disabled',
            )}
          >
            <ChannelBrandIcon code={slot.code} disabled={!slot.enabled} />
            <div className="min-w-0 text-left">
              <div className="truncate text-label font-semibold leading-tight">{slot.label}</div>
              {!slot.enabled ? (
                <div className="truncate text-label text-content-disabled leading-tight">
                  {slot.badge ?? '敬请期待'}
                </div>
              ) : null}
            </div>
          </button>
        );
      })}
    </div>
  );
}

export interface CashierQrStageProps {
  readonly qrDataUrl: string | null;
  readonly loading: boolean;
  readonly channelLabel: string;
  readonly fallbackAction?: ReactNode;
}

/** 纯净大留白扫码舞台：去掉冗余边框嵌套，突出二维码焦点、柔和悬浮阴影与呼吸等待态 */
export function CashierQrStage({
  qrDataUrl,
  loading,
  channelLabel,
  fallbackAction,
}: CashierQrStageProps) {
  return (
    <div className="flex flex-col items-center gap-4 py-3">
      <div className="rounded-xl border border-hairline bg-surface p-3.5 shadow-card">
        {qrDataUrl ? (
          <img
            src={qrDataUrl}
            alt={`${channelLabel}二维码`}
            width={184}
            height={184}
            className="block h-[184px] w-[184px] rounded-sm"
          />
        ) : loading ? (
          <Skeleton className="h-[184px] w-[184px]" />
        ) : (
          <div className="flex h-[184px] w-[184px] items-center justify-center">
            {fallbackAction}
          </div>
        )}
      </div>

      <div className="flex flex-col items-center gap-1.5 text-center">
        <div className="flex items-center gap-1.5 text-body font-medium text-content">
          <ChannelBrandIcon code="WECHAT_NATIVE" />
          <span>打开微信扫一扫付款</span>
        </div>
        <div
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-2 text-label text-content-muted"
        >
          <span className="relative flex size-2">
            <span className="absolute inline-flex h-full w-full rounded-full bg-accent opacity-75 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2 rounded-full bg-accent" />
          </span>
          <span>等待支付确认，付款后自动开通权益</span>
        </div>
        <div className="mt-0.5 inline-flex items-center gap-1 text-label text-content-subtle">
          <Lock className="size-3" aria-hidden="true" />
          <span>微信官方加密通道 · 支付后权益秒级到账 · 资金与数据安全保障</span>
        </div>
      </div>
    </div>
  );
}

export interface CashierZeroCardProps {
  readonly originalAmount: string;
  readonly discountAmount: string;
  readonly action: ReactNode;
}

/** 极简零元全额抵扣确认区 */
export function CashierZeroCard({
  originalAmount,
  discountAmount,
  action,
}: CashierZeroCardProps) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-xl bg-surface-subtle/60 px-6 py-7 text-center">
      <span className="inline-flex size-10 items-center justify-center rounded-full bg-brand-subtle text-brand">
        <Sparkles className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <p className="text-section font-semibold text-content">优惠已全额抵扣，无需线上付款</p>
        <p className="num font-mono text-label text-content-muted">
          原价 {originalAmount} · 已抵扣 -{discountAmount}
        </p>
      </div>
      {action}
    </div>
  );
}

export interface CashierBenefitStripProps {
  readonly summary: string;
  readonly savingsText?: string | null;
}

/** 收银台金额下方权益到账摘要胶囊（FR-C04） */
export function CashierBenefitStrip({ summary, savingsText }: CashierBenefitStripProps) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-2 rounded-md bg-surface-selected px-3 py-2 text-center text-label font-medium text-brand-strong">
      <span>{summary}</span>
      {savingsText ? (
        <span className="inline-flex items-center rounded-xs bg-hue-turquoise-bg px-1.5 py-0.5 font-mono text-label font-semibold text-hue-turquoise-fg num">
          {savingsText}
        </span>
      ) : null}
    </div>
  );
}

export interface CashierSuccessReceiptItem {
  readonly label: string;
  readonly value: string;
}

export interface CashierSuccessViewProps {
  readonly title: string;
  readonly subtitle: string;
  readonly receiptItems?: readonly CashierSuccessReceiptItem[];
  readonly primaryAction?: ReactNode;
  readonly secondaryAction?: ReactNode;
}

/** 收银台支付成功成交仪式感回执态（FR-C04：≤ 300ms 轻动效，严格尊重减少动态效果） */
export function CashierSuccessView({
  title,
  subtitle,
  receiptItems = [],
  primaryAction,
  secondaryAction,
}: CashierSuccessViewProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center gap-4 rounded-xl bg-surface-subtle/60 px-6 py-7 text-center motion-safe:transition-opacity motion-safe:duration-base"
    >
      <span className="inline-flex size-12 items-center justify-center rounded-full bg-hue-turquoise-bg text-hue-turquoise-fg">
        <CheckCircle2 className="size-6" strokeWidth={2} aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <p className="text-heading font-semibold text-content">{title}</p>
        <p className="text-label text-content-muted">{subtitle}</p>
      </div>
      {receiptItems.length > 0 ? (
        <div className="w-full space-y-2 rounded-lg border border-hairline bg-surface px-4 py-3 text-left">
          {receiptItems.map((item) => (
            <div key={item.label} className="flex items-center justify-between gap-3 text-label">
              <span className="text-content-muted">{item.label}</span>
              <span className="num font-mono font-semibold text-content">{item.value}</span>
            </div>
          ))}
        </div>
      ) : null}
      {(primaryAction || secondaryAction) ? (
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {secondaryAction}
          {primaryAction}
        </div>
      ) : null}
    </div>
  );
}
