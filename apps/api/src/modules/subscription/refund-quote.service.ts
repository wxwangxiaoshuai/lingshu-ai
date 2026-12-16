import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { refundQuoteRepository as repo, subscriptionSegmentRepository as segRepo, type TenantTx } from '@lingshu/db';
import { AppError, MICROS_PER_FEN, type RefundConfirmation, type RefundQuoteEvidence,
  type RefundQuoteRequest, type TenantContext, type UserId } from '@lingshu/shared';
import type { OrderEntity } from '@lingshu/core-domains/order';
import type { SubscriptionRefundPreviewResult } from '@lingshu/billing';
import type { SubscriptionRefundServiceDeps } from './subscription-refund.service.js';

type Calculate = (actor: TenantContext, order: OrderEntity, input: RefundQuoteRequest, now: Date,
  tx: TenantTx) => Promise<SubscriptionRefundPreviewResult>;
type Row = Awaited<ReturnType<typeof repo.lock>>;
const stale = () => AppError.conflict('退款依据已变化或报价已失效，请重新试算');

function replay(row: Row, actor: UserId, request: RefundQuoteRequest) {
  if (row.operatorId !== actor || !isDeepStrictEqual(row.evidence.request, request)) {
    throw AppError.conflict('试算键已绑定其他请求');
  }
  return row.evidence.result;
}

export function checkConfirmation(row: Row, cmd: RefundConfirmation, now: Date) {
  const { request, result } = row.evidence;
  if (row.acceptedKey && row.acceptedKey !== cmd.idempotencyKey) throw AppError.conflict('报价已使用');
  if (!row.acceptedKey && now.getTime() >= Date.parse(result.expiresAt)) throw stale();
  const amount = Number(cmd.amountMicros);
  if (!Number.isSafeInteger(amount) || amount <= 0 || !result.allowed || amount % MICROS_PER_FEN || amount > Number(result.maxRefundableMicros) ||
    (request.refundMode === 'STANDARD_REVOKE' && cmd.amountMicros !== result.maxRefundableMicros)) {
    throw AppError.validation({ amountMicros: ['撤销金额必须与报价一致，折让不能超过上限，金额精确到分'] });
  }
}

export function createRefundQuotes(deps: SubscriptionRefundServiceDeps, calculate: Calculate) {
  const store = deps.subStore;

  async function facts(tx: TenantTx, ctx: TenantContext, order: OrderEntity, request: RefundQuoteRequest, at?: Date) {
    const { tenantId } = request;
    if (order.tenantId !== tenantId || order.id !== request.orderId) throw AppError.notFound('订单不存在');
    // 全仓统一加锁顺序：subscriptions -> credit_accounts，避免与发分/履约/回调 AB-BA 死锁（P0-3）
    const sub = await store.ensureAndLockSubscription(tx, tenantId, new Date());
    const account = await deps.creditQueryPort.lockRefundAccount(tx, tenantId);
    const now = await repo.clock(tx);
    const cutoff = at ?? now;
    const standard = request.refundMode === 'STANDARD_REVOKE';
    if (standard && account.heldPoints > 0) throw AppError.conflict('存在冻结积分，请等待结算后重新试算');
    // P1-1：已登记服务段的订单按服务段推导范围与重排，不再硬拒后购订单；无服务段的存量订单保持原保护
    const hasSegments = (await segRepo.listSegmentsByOrderId(tx, tenantId, order.id)).length > 0;
    if (standard && order.bizType.startsWith('PLAN_') && !hasSegments && sub.lastOrderId !== order.id) {
      const segs = await segRepo.listSegmentsByTenant(tx, tenantId);
      const live = segs.some((s) => s.orderId === order.id && s.state !== 'REVOKED' && s.state !== 'COMPLETED');
      if (!live) throw AppError.conflict('存在后购订单，需先核对服务期与抵扣来源');
    }
    const preview = await calculate(ctx, order, request, cutoff, tx);
    const value = Math.floor(preview.maxRefundableMicros / MICROS_PER_FEN) * MICROS_PER_FEN;
    const paid = order.paymentStatus === 'PAID' || order.paymentStatus === 'PARTIAL_REFUNDED';
    return { now, accountVersion: account.version, subscriptionVersion: sub.version,
      orderUpdatedAt: order.updatedAt.toISOString(), preview: { ...preview,
        allowed: paid && preview.allowed && value > 0, maxRefundableMicros: String(value) } };
  }

  async function quote(ctx: TenantContext, request: RefundQuoteRequest) {
    const { tenantId, idempotencyKey } = request;
    const prior = await store.runInTenantTx(tenantId, tx => repo.byKey(tx, tenantId, idempotencyKey));
    if (prior) return replay(prior, ctx.userId, request);
    const { order, refunds } = await deps.orderService.getAdminOrderDetail(request.orderId);
    if (order.tenantId !== tenantId) throw AppError.notFound('订单不存在');
    if (refunds.some(r => !r.isDuplicatePaymentRefund && r.status === 'PENDING')) {
      throw AppError.conflict('已有退款待确认，请先查原单');
    }
    return store.runInTenantTx(tenantId, async tx => {
      const { now, preview, ...versions } = await facts(tx, ctx, order, request);
      const evidence: RefundQuoteEvidence = { request, ...versions, result: { ...preview, quoteId: randomUUID(),
        cutoff: now.toISOString(), expiresAt: new Date(now.getTime() + 300_000).toISOString() } };
      await repo.save(tx, tenantId, ctx.userId, evidence);
      const row = await repo.byKey(tx, tenantId, idempotencyKey);
      if (!row) throw stale();
      return replay(row, ctx.userId, request);
    });
  }

  async function resolve(ctx: TenantContext, cmd: RefundConfirmation) {
    return store.runInTenantTx(cmd.tenantId, async tx => {
      const row = await repo.lock(tx, cmd.tenantId, cmd.quoteId, ctx.userId);
      checkConfirmation(row, cmd, await repo.clock(tx));
      return row.evidence;
    });
  }

  async function accept(tx: TenantTx, order: OrderEntity, ctx: TenantContext, cmd: RefundConfirmation) {
    const row = await repo.lock(tx, order.tenantId, cmd.quoteId, ctx.userId);
    const { request, result, ...expected } = row.evidence;
    const { quoteId, expiresAt, cutoff, ...original } = result;
    // 使用原截止计算，另以当前版本检查试算后是否发生新消费、续购或退款。
    const { now, preview, ...actual } = await facts(tx, ctx, order, request, new Date(cutoff));
    checkConfirmation(row, cmd, now);
    if (!isDeepStrictEqual(expected, actual) || !isDeepStrictEqual(original, preview)) throw stale();
    await repo.accept(tx, order.tenantId, quoteId, cmd.idempotencyKey);
    return row.evidence;
  }

  return { quote, resolve, accept };
}
