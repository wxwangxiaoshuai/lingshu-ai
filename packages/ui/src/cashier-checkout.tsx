import type { ReactNode } from 'react';
import { Layers, ScanLine, Zap } from 'lucide-react';
import { cn } from './utils/cn.js';

export interface CashierCheckoutLayoutProps {
  readonly receipt: ReactNode;
  readonly scan: ReactNode;
  readonly className?: string;
}

/** 独立收银台双栏：左回执明细 + 右扫码，对齐 orders.html `.checkout` */
export function CashierCheckoutLayout({ receipt, scan, className }: CashierCheckoutLayoutProps) {
  return (
    <div className={cn('cashier-checkout', className)}>
      <div className="cashier-receipt">
        <svg className="cashier-receipt-waves" viewBox="0 0 360 108" aria-hidden="true">
          {Array.from({ length: 12 }, (_, j) => (
            <path
              key={j}
              d={`M-10 ${30 + j * 6} C110 ${165 - j * 5} 206 ${-48 + j * 8} 370 ${56 - j * 3}`}
            />
          ))}
        </svg>
        {receipt}
      </div>
      <div className="cashier-scan">{scan}</div>
    </div>
  );
}

export interface CashierReceiptSummaryProps {
  readonly planName: string;
  readonly planBadge?: string;
  readonly dueLabel?: string;
  readonly amountWhole: string;
  readonly amountFrac?: string;
  readonly lines: readonly { readonly label: string; readonly value: string }[];
  readonly footer?: ReactNode;
}

export function CashierReceiptSummary({
  planName,
  planBadge,
  dueLabel = '应付金额',
  amountWhole,
  amountFrac,
  lines,
  footer,
}: CashierReceiptSummaryProps) {
  return (
    <>
      <div className="cashier-plan">
        <Layers className="size-5 text-brand" strokeWidth={1.8} aria-hidden="true" />
        {planName}
        {planBadge ? <em>{planBadge}</em> : null}
      </div>
      <div className="cashier-due">{dueLabel}</div>
      <div className="cashier-price">
        ¥<strong>{amountWhole}</strong>
        {amountFrac ?? ''}
      </div>
      <div className="cashier-lines">
        {lines.map((line) => (
          <div key={line.label} className="cashier-kv">
            <span>{line.label}</span>
            <b>{line.value}</b>
          </div>
        ))}
      </div>
      {footer}
    </>
  );
}

export interface CashierScanPanelProps {
  readonly title?: string;
  readonly qr: ReactNode;
  readonly badge?: string;
  readonly children?: ReactNode;
}

export function CashierScanPanel({
  title = '微信扫码支付',
  qr,
  badge,
  children,
}: CashierScanPanelProps) {
  return (
    <>
      <b>
        <ScanLine className="size-5 text-hue-turquoise-fg" strokeWidth={1.8} aria-hidden="true" />
        {title}
      </b>
      <div className="cashier-matrix">
        {qr}
        {badge ? <span className="cashier-matrix-badge">{badge}</span> : null}
      </div>
      {children}
    </>
  );
}

export interface OrderIdentityMarkProps {
  readonly energy?: boolean;
}

/** 订单列表身份图标：套餐 Layers / 加油包 Zap */
export function OrderIdentityMark({ energy = false }: OrderIdentityMarkProps) {
  return (
    <span className="cashier-order-mark" data-energy={energy ? '' : undefined} aria-hidden="true">
      {energy ? (
        <Zap className="size-4" strokeWidth={1.8} />
      ) : (
        <Layers className="size-4" strokeWidth={1.8} />
      )}
    </span>
  );
}

export type OrderStatusDotTone = 'green' | 'orange' | 'red' | 'dim';

/** 将 StatusBadge tone 映射为订单列表圆点色相（对齐 orders.html `.dot`） */
export function toOrderStatusDotTone(tone: string): OrderStatusDotTone {
  if (tone === 'green') return 'green';
  if (tone === 'orange' || tone === 'blue') return 'orange';
  if (tone === 'red') return 'red';
  return 'dim';
}

export interface OrderStatusDotProps {
  readonly label: string;
  readonly tone: OrderStatusDotTone | string;
  readonly className?: string;
}

export function OrderStatusDot({ label, tone, className }: OrderStatusDotProps) {
  const resolved = tone === 'green' || tone === 'orange' || tone === 'red' || tone === 'dim'
    ? tone
    : toOrderStatusDotTone(tone);
  return (
    <span className={cn('cashier-order-status', className)} data-tone={resolved}>
      {label}
    </span>
  );
}

export interface OrderListToplineProps {
  readonly title?: string;
  readonly action?: ReactNode;
  readonly className?: string;
}

export function OrderListTopline({ title = '订单记录', action, className }: OrderListToplineProps) {
  return (
    <div className={cn('cashier-order-topline', className)}>
      <h2>{title}</h2>
      {action}
    </div>
  );
}

export interface OrderRecordRowData {
  readonly id: string;
  readonly subject: string;
  readonly bizLabel?: string;
  readonly energy?: boolean;
  readonly amountLabel: string;
  readonly refundLabel?: string;
  readonly paymentLabel: string;
  readonly paymentTone: OrderStatusDotTone | string;
  readonly fulfillmentLabel: string;
  readonly fulfillmentTone: OrderStatusDotTone | string;
  readonly dateLabel: string;
  readonly timeLabel?: string;
}

export interface OrderRecordListProps {
  readonly rows: readonly OrderRecordRowData[];
  readonly loading?: boolean;
  readonly renderActions: (row: OrderRecordRowData) => ReactNode;
  readonly className?: string;
}

/** 订单记录栅格列表：对齐 orders.html `.record`（非 DataTable 卡片壳） */
export function OrderRecordList({
  rows,
  loading = false,
  renderActions,
  className,
}: OrderRecordListProps) {
  return (
    <div
      className={cn('cashier-order-list', className)}
      role="table"
      aria-label="企业订单列表"
      aria-busy={loading || undefined}
    >
      <div className="cashier-order-row is-head" role="row">
        <span role="columnheader">订单信息</span>
        <span role="columnheader">应付金额</span>
        <span role="columnheader">支付状态</span>
        <span role="columnheader">履约状态</span>
        <span className="cashier-order-date" role="columnheader">创建时间</span>
        <span role="columnheader">操作</span>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="cashier-order-row" role="row">
          <div className="cashier-order-id" role="cell">
            {row.energy && <OrderIdentityMark energy />}
            <div className="min-w-0">
              <b>
                {row.subject}
                {row.bizLabel ? ` · ${row.bizLabel}` : ''}
              </b>
              <small title={row.id}>{row.id}</small>
              {row.dateLabel ? <small className="cashier-order-when">{row.dateLabel} {row.timeLabel}</small> : null}
            </div>
          </div>
          <b className="cashier-order-amount" role="cell">
            {row.amountLabel}
            {row.refundLabel ? <small>{row.refundLabel}</small> : null}
          </b>
          <div role="cell">
            <OrderStatusDot label={row.paymentLabel} tone={row.paymentTone} />
          </div>
          <div role="cell">
            {row.fulfillmentLabel ? <OrderStatusDot label={row.fulfillmentLabel} tone={row.fulfillmentTone} /> : '—'}
          </div>
          <span className="cashier-order-date" role="cell">
            {row.dateLabel}
            {row.timeLabel ? <small>{row.timeLabel}</small> : null}
          </span>
          <div className="cashier-order-ops" role="cell">
            {renderActions(row)}
          </div>
        </div>
      ))}
    </div>
  );
}

export interface OrderBillHeaderProps {
  readonly title: string;
  readonly payment: ReactNode;
  readonly amount?: string;
  readonly fulfillment: ReactNode;
  readonly className?: string;
}

/** 金额和商品放在同一行，支付与履约结果独立展示。 */
export function OrderBillHeader({ title, payment, fulfillment, amount, className }: OrderBillHeaderProps) {
  return (
    <div className={cn('cashier-order-bill', className)}>
      <div>
        <h3>{title}</h3>
        <div className="flex flex-wrap items-center gap-2">
          {payment}
          {fulfillment}
        </div>
      </div>
      {amount && <div className="cashier-order-total">应付金额<strong>{amount}</strong></div>}
    </div>
  );
}

export interface OrderKvRowProps {
  readonly label: string;
  readonly value: ReactNode;
  readonly className?: string;
}

export function OrderKvRow({ label, value, className }: OrderKvRowProps) {
  return (
    <div className={cn('cashier-order-kv', className)}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

export interface OrderInlineNoteProps {
  readonly children: ReactNode;
  readonly className?: string;
}

export function OrderInlineNote({ children, className }: OrderInlineNoteProps) {
  return <div className={cn('cashier-order-note', className)}>{children}</div>;
}
