import { MICROS_PER_FEN } from '@lingshu/shared';
import { addCalendarMonths } from './subscription-pricing.js';

const fen = BigInt(MICROS_PER_FEN);
const offset = 8 * 3600_000;

export interface RefundFraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

function fraction(numerator: bigint, denominator = 1n): RefundFraction {
  if (denominator <= 0n) throw new RangeError('缺少退款计价基数');
  // 合并多个来源前约分，避免支付数量增大时分母连乘膨胀。
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

function positive(value: bigint) {
  if (value < 0n) throw new RangeError('退款依据不能为负');
  return value;
}

function add(a: RefundFraction, b: RefundFraction) {
  return fraction(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator);
}

function limit(a: RefundFraction, cap: bigint) {
  if (a.numerator <= 0n) return fraction(0n);
  return a.numerator > cap * a.denominator ? fraction(cap) : a;
}

// 每次从初始北京时间锚点推算，避免二月钳位导致三月份继续落在 28/29 日。
export function serviceMonthBoundary(anchor: Date, index: number): Date {
  if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('服务月序号无效');
  const shifted = new Date(anchor.getTime() + offset);
  return new Date(addCalendarMonths(shifted, index).getTime() - offset);
}

interface Usage {
  readonly base: bigint;
  readonly netUsed: bigint;
}

// 完整服务月只计一次。短期升级传入补差金额和增量配额即可复用。
export function unusedServiceValue(priceMicros: bigint, start: Date, end: Date, at: Date, usage: Usage) {
  const span = BigInt(end.getTime()) - BigInt(start.getTime());
  const elapsed = BigInt(at.getTime()) - BigInt(start.getTime());
  const { base, netUsed } = usage;
  positive(priceMicros);
  positive(base);
  positive(netUsed);
  if (span <= 0n || (!base && netUsed)) throw new RangeError('服务期或消费归属异常');
  if (elapsed <= 0n) return fraction(priceMicros);
  if (elapsed >= span || (base && netUsed >= base)) return fraction(0n);
  return netUsed * span > elapsed * base
    ? fraction(priceMicros * (base - netUsed), base)
    : fraction(priceMicros * (span - elapsed), span);
}

export function unusedPackValue(paidMicros: bigint, granted: bigint, available: bigint) {
  if (available > granted) throw new RangeError('剩余积分超过发放数量');
  return fraction(positive(paidMicros) * positive(available), granted);
}

interface SubscriptionValue {
  readonly anchor: Date;
  readonly at: Date;
  readonly paidMicros: bigint;
  readonly monthlyMicros: bigint;
  readonly quarterlyMicros: bigint;
  readonly months: readonly Usage[];
  readonly gift?: { readonly used: bigint; readonly agreedMonthlyBase: bigint };
}

// 仅接收已核实的购买快照和净消费。历史退款与在途金额留给支付分摊层扣一次。
export function subscriptionRefundValue(input: SubscriptionValue): RefundFraction {
  const { anchor, at, months, gift } = input;
  if (![1, 3, 12].includes(months.length)) throw new RangeError('服务月证据不完整');
  const paid = positive(input.paidMicros);
  const price = months.length === 1 ? paid : positive(input.monthlyMicros);
  const cap = months.length === 1 ? paid : positive(input.quarterlyMicros);
  let remaining = fraction(paid);
  let quarter = fraction(0n);
  for (const [index, usage] of months.entries()) {
    const unused = unusedServiceValue(price, serviceMonthBoundary(anchor, index),
      serviceMonthBoundary(anchor, index + 1), at, usage);
    quarter = add(quarter, fraction(price * unused.denominator - unused.numerator, unused.denominator));
    if (index % 3 === 2 || index === months.length - 1) {
      const charge = limit(quarter, cap);
      remaining = add(remaining, fraction(-charge.numerator, charge.denominator));
      quarter = fraction(0n);
    }
  }
  if (gift?.used) {
    remaining = add(remaining, fraction(-positive(input.monthlyMicros) * positive(gift.used), gift.agreedMonthlyBase));
  }
  return limit(remaining, paid);
}

interface PaymentShare {
  readonly paymentId: string;
  readonly paidAt: Date;
  readonly paymentRemainingMicros: bigint;
  readonly ranges: readonly {
    readonly raw: RefundFraction;
    readonly inheritedCapMicros: bigint;
    readonly returnedMicros: bigint;
    readonly pendingMicros: bigint;
  }[];
}

function paymentValue(payment: PaymentShare) {
  let total = fraction(0n);
  let ceiling = 0n;
  for (const row of payment.ranges) {
    const cap = positive(row.inheritedCapMicros);
    const raw = limit(fraction(positive(row.raw.numerator), row.raw.denominator), cap);
    const deductions = positive(row.returnedMicros) + positive(row.pendingMicros);
    total = add(total, limit(add(raw, fraction(-deductions)), cap));
    if (cap > deductions) ceiling += cap - deductions;
  }
  const available = positive(payment.paymentRemainingMicros);
  const max = available < ceiling ? available : ceiling;
  const value = limit(total, max);
  const unit = value.denominator * fen;
  return {
    paymentId: payment.paymentId, time: BigInt(payment.paidAt.getTime()), max,
    amountMicros: value.numerator / unit * fen,
    residue: fraction(value.numerator % unit, unit),
  };
}

// 联合取整后只把尾差补给还有硬额度的原支付。无法补足时由调用方转人工核算。
export function allocateRefundPayments(payments: readonly PaymentShare[]) {
  if (!payments.length || new Set(payments.map(p => p.paymentId)).size !== payments.length) {
    throw new RangeError('支付来源缺失或重复');
  }
  const rows = payments.map(paymentValue);
  const residues = rows.reduce((sum, row) => add(sum, row.residue), fraction(0n));
  let missing = residues.numerator / residues.denominator;
  rows.sort((a, b) => {
    const diff = b.residue.numerator * a.residue.denominator - a.residue.numerator * b.residue.denominator;
    if (diff) return diff > 0n ? 1 : -1;
    if (a.paymentId === b.paymentId) return 0;
    if (a.time !== b.time) return a.time < b.time ? -1 : 1;
    return a.paymentId < b.paymentId ? -1 : 1;
  });
  for (const row of rows) {
    if (!missing) break;
    if (!row.residue.numerator || row.amountMicros + fen > row.max) continue;
    row.amountMicros += fen;
    missing--;
  }
  return {
    manualReviewMicros: missing * fen,
    payments: rows.map(({ paymentId, amountMicros }) => ({ paymentId, amountMicros })),
  };
}
