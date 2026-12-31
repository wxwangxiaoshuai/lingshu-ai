import { computeSignedNetAvailable, DEFAULT_OVERDRAFT_LIMIT_POINTS, pendingFeeDeadline } from '@lingshu/billing';
import { AppError, IdFactory, type HoldId, type TenantContext } from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type {
  HoldCreditsInput,
  HoldCreditsResult,
  ReleaseHoldInput,
  ReleaseHoldResult,
  RenewHoldInput,
  RenewHoldResult,
} from './domain/credit.types.js';

const DEFAULT_MAX_HOLD_LIFETIME_SECONDS = 7_200;
const HARD_MAX_HOLD_LIFETIME_SECONDS = 86_400;

import { getPendingFee } from './credit-pending-fee.js';
import {
  assertNotBlockedByRefundPause,
  bucketsSpendableDuringRefundPause,
  lockSubscriptionBeforeCredits,
} from './credit-spend-guard.js';

/** FR-03：高并发双层防穿仓预冻结与幂等释放 */
export function createCreditHoldService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  /** 当 Redis 返回 INSUFFICIENT 时兜底检查是否命中历史幂等重放，避免余额见底重试误报 402 */
  async function tryReplayHoldOnInsufficient(
    ctx: TenantContext,
    idempotencyKey: string,
    reqFp: string,
  ): Promise<HoldCreditsResult | null> {
    return deps.store.withTenantTx(ctx.tenantId, async (tx) => {
      const existingHold = await deps.store.findHoldByIdempotencyKey(tx, ctx.tenantId, idempotencyKey);
      if (!existingHold) return null;
      if (existingHold.requestFingerprint !== reqFp) {
        throw AppError.conflict('预冻结幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
      }
      const account = await deps.store.findAccount(tx, ctx.tenantId);
      const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
      const curNet = computeSignedNetAvailable({
        activeBuckets,
        heldPoints: account?.heldPoints ?? 0,
        overdraftPoints: account?.overdraftPoints ?? 0,
        now: new Date(),
      });
      return {
        holdId: existingHold.id,
        estimatedPoints: existingHold.estimatedPoints,
        expiresAt: existingHold.expiresAt,
        netAvailableAfterHold: curNet,
        replayed: true,
      };
    });
  }

  return {
    async holdCredits(ctx: TenantContext, input: HoldCreditsInput): Promise<HoldCreditsResult> {
      if(input.meterKey==='asset.understand'&&(!input.bizRefId||input.idempotencyKey!==input.bizRefId))
        throw AppError.validation({bizRefId:['素材父单必须复用理解尝试键']});
      if (!Number.isInteger(input.estimatedPoints) || input.estimatedPoints <= 0) {
        throw AppError.validation({ estimatedPoints: ['预冻结点数必须为正整数'] });
      }
      if (input.estimatedPoints > deps.config.maxSingleHoldPoints) {
        throw AppError.of({
          code: 'CREDIT_HOLD_LIMIT_EXCEEDED',
          httpStatus: 429,
          message: `单次预冻结超过上限（${deps.config.maxSingleHoldPoints} 点）`,
        });
      }

      const overdraftLimit = input.allowOverdraft
        ? (input.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS)
        : 0;
      const minAllowedBalance = -overdraftLimit;
      const reqFp = creditFingerprint({
        estimatedPoints: input.estimatedPoints,
        meterKey: input.meterKey,
        allowOverdraft: Boolean(input.allowOverdraft),
        overdraftLimit,
      });

      let gateRes = await deps.gate.tryHold({
        tenantId: ctx.tenantId,
        estimatedPoints: input.estimatedPoints,
        minAllowedBalance,
        ttlSeconds: helpers.ttlSeconds,
      });
      if (gateRes.status === 'CACHE_MISS') {
        await helpers.backfillRedisIfMissing(ctx);
        gateRes = await deps.gate.tryHold({
          tenantId: ctx.tenantId,
          estimatedPoints: input.estimatedPoints,
          minAllowedBalance,
          ttlSeconds: helpers.ttlSeconds,
        });
      }
      if (gateRes.status !== 'OK') {
        if (gateRes.status === 'INSUFFICIENT') {
          const replayed = await tryReplayHoldOnInsufficient(ctx, input.idempotencyKey, reqFp);
          if (replayed) return replayed;
        }
        throw AppError.insufficientCredits('算力积分不足，无法启动任务', {
          availablePoints: gateRes.status === 'INSUFFICIENT' ? gateRes.currentAvailable : 0,
          estimatedPoints: input.estimatedPoints,
        });
      }

      const gateVersion = gateRes.gateVersion;
      try {
        const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
          await lockSubscriptionBeforeCredits(tx, ctx.tenantId);
          const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);

          const existingHold = await deps.store.findHoldByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
          if (existingHold) {
            if (existingHold.requestFingerprint !== reqFp) {
              throw AppError.conflict('预冻结幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
            }
            const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
            const curNet = computeSignedNetAvailable({
              activeBuckets,
              heldPoints: account.heldPoints,
              overdraftPoints: account.overdraftPoints,
              now: new Date(),
            });
            return {
              hold: existingHold,
              replayed: true,
              netAfter: curNet,
              syncPayload: null as { signedNet: number; version: number } | null,
            };
          }

          if (account.status === 'FROZEN') {
            throw AppError.of({
              code: 'CREDIT_ACCOUNT_FROZEN',
              httpStatus: 403,
              message: '当前积分账户已风控冻结，暂无法发起新消耗',
            });
          }

          if ((await deps.store.countActiveHolds(tx, ctx.tenantId)) >= deps.config.maxActiveHoldsPerTenant) {
            throw AppError.of({
              code: 'CREDIT_HOLD_LIMIT_EXCEEDED',
              httpStatus: 429,
              retryable: true,
              message: '当前并发在途任务数已达上限，请稍后重试',
            });
          }

          const now = new Date();
          const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
          const spendable = await bucketsSpendableDuringRefundPause(tx, ctx.tenantId, activeBuckets);
          assertNotBlockedByRefundPause({
            all: activeBuckets,
            spendable,
            heldPoints: account.heldPoints,
            overdraftPoints: account.overdraftPoints,
            requiredPoints: input.estimatedPoints,
            overdraftLimit,
            now,
          });
          const signedNetBefore = computeSignedNetAvailable({
            activeBuckets: spendable,
            heldPoints: account.heldPoints,
            overdraftPoints: account.overdraftPoints,
            now,
          });
          if (signedNetBefore - input.estimatedPoints < minAllowedBalance) {
            throw AppError.insufficientCredits('算力积分不足，无法启动任务', {
              availablePoints: signedNetBefore,
              estimatedPoints: input.estimatedPoints,
            });
          }

          const holdTtl = Math.min(Math.max(input.ttlSeconds ?? 900, 30), 86_400);
          const hold = await deps.store.insertHold(tx, {
            id: input.holdId ?? IdFactory.hold(),
            tenantId: ctx.tenantId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: reqFp,
            meterKey: input.meterKey,
            estimatedPoints: input.estimatedPoints,
            status: 'HELD',
            allowOverdraft: Boolean(input.allowOverdraft),
            overdraftLimitPoints: overdraftLimit,
            expiresAt: new Date(now.getTime() + holdTtl * 1000),
            storeId: input.storeId ?? ctx.storeId ?? null,
            actorId: input.actorId ?? ctx.userId,
            bizRefId: input.bizRefId ?? null,
            meta: input.meta ?? {},
          });
          const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
            totalRemainingPoints: account.totalRemainingPoints,
            heldPoints: account.heldPoints + input.estimatedPoints,
            overdraftPoints: account.overdraftPoints,
            incrementVersion: true,
          });
          const netAfter = signedNetBefore - input.estimatedPoints;
          // 899 B-12 / D6：同步 Redis 使用全量 activeBuckets 净额（与 commit/consume/reconcile 口径一致），退款暂停拦截由 PG 权威判定
          const fullNetAfter = computeSignedNetAvailable({
            activeBuckets,
            heldPoints: updatedAcc.heldPoints,
            overdraftPoints: updatedAcc.overdraftPoints,
            now,
          });
          return {
            hold,
            replayed: false,
            netAfter,
            syncPayload: { signedNet: fullNetAfter, version: updatedAcc.version },
          };
        });

        if (txOut.replayed) {
          await deps.gate
            .adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, helpers.ttlSeconds)
            .catch((redisErr) => {
              deps.logger.warn({ redisErr, traceId: ctx.traceId, tenantId: ctx.tenantId }, '幂等重放回补 Redis 额度失败，待对账自愈');
            });
        } else {
          await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'holdCredits', ctx.traceId);
        }

        return {
          holdId: txOut.hold.id,
          estimatedPoints: txOut.hold.estimatedPoints,
          expiresAt: txOut.hold.expiresAt,
          netAvailableAfterHold: txOut.netAfter,
          replayed: txOut.replayed,
        };
      } catch (err) {
        await deps.gate
          .adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, helpers.ttlSeconds)
          .catch((compErr) => {
            deps.logger.error({ err: compErr, traceId: ctx.traceId, tenantId: ctx.tenantId }, 'Hold 失败版本守卫回补异常');
          });
        throw err;
      }
    },

    async bindModelDispatch(ctx: TenantContext, input: { holdId: HoldId; actionId: string }, tx?: import('@lingshu/db').TenantTx) {
      if (tx) {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        return deps.store.bindModelDispatch(tx, ctx.tenantId, input.holdId, input.actionId);
      }
      return deps.store.withTenantTx(ctx.tenantId, async tx => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        return deps.store.bindModelDispatch(tx, ctx.tenantId, input.holdId, input.actionId);
      });
    },

    async markFeeUnknown(ctx: TenantContext, input: {
      readonly holdId: HoldId; readonly kind: 'model' | 'write_tool'; readonly actionId: string; readonly claimDispatch?: boolean;
    }) {
      return deps.store.withTenantTx(ctx.tenantId, async tx => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold || hold.status !== 'HELD') return false;
        // 同一业务任务可有多次独立尝试，待核凭据必须匹配冻结上已持久化的派发动作。
        const bound = hold.meta.modelDispatch;
        const boundId = bound && typeof bound === 'object' && 'actionId' in bound && typeof bound.actionId === 'string'
          ? bound.actionId : undefined;
        const actionId = input.kind === 'model' ? boundId ?? hold.bizRefId ?? input.actionId : input.actionId;
        if (hold.meta.pendingFee !== undefined) {
          const { snapshot } = getPendingFee(hold, await deps.store.pendingFeeClock(tx));
          if (snapshot.actionId !== actionId || snapshot.kind !== input.kind) {
            throw AppError.conflict('预冻结已绑定其他待核动作');
          }
          return !input.claimDispatch;
        }
        const now = await deps.store.pendingFeeClock(tx);
        // P0-5：模型动作的 24h 截止必须锚定首次派发时刻 modelDispatch.atMs，崩溃重启不得漂移
        const dispatch = hold.meta.modelDispatch;
        const anchorMs = input.kind === 'model' && dispatch && typeof dispatch === 'object' &&
          'atMs' in dispatch && typeof dispatch.atMs === 'number' ? dispatch.atMs : now.getTime();
        const deadlineMs = Number(pendingFeeDeadline(input.kind, BigInt(anchorMs)));
        await deps.store.updatePendingFee(tx, ctx.tenantId, hold.id, {
          kind: input.kind, actionId, deadlineMs,
        }, new Date(deadlineMs));
        return true;
      });
    },

    async recordPendingFeeEvidence(ctx: TenantContext, input: {
      readonly holdId: HoldId; readonly actionId: string; readonly receiptId: string;
      readonly actualPoints: number; readonly costCnyMicros: number;
    }) {
      if (!input.receiptId.trim() || ![input.actualPoints, input.costCnyMicros]
        .every(value => Number.isSafeInteger(value) && value >= 0)) {
        throw AppError.validation({ evidence: ['费用凭据缺少回执或有效计量'] });
      }
      return deps.store.withTenantTx(ctx.tenantId, async tx => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold || hold.meta.pendingFee === undefined) throw AppError.conflict('待核冻结不存在');
        const now = await deps.store.pendingFeeClock(tx);
        const { snapshot } = getPendingFee(hold, now);
        if (snapshot.actionId !== input.actionId) throw AppError.conflict('凭据与待核动作不匹配');
        const previous = snapshot.evidence;
        if (previous) {
          if (previous.receiptId !== input.receiptId || previous.actualPoints !== input.actualPoints ||
              previous.costCnyMicros !== input.costCnyMicros) throw AppError.conflict('费用凭据冲突');
          return getPendingFee(hold, now).decision;
        }
        if (hold.status !== 'HELD') {
          // P1-9 + 899 B-11：平台承担释放后的迟到回执经专用方法追加核对记录（不受 status='HELD' 限制）
          const prior = snapshot.lateEvidence ?? [];
          await deps.store.appendLatePendingFeeEvidence(tx, ctx.tenantId, hold.id, [
            ...prior,
            {
              receiptId: input.receiptId,
              actualPoints: input.actualPoints,
              costCnyMicros: input.costCnyMicros,
              receivedAtMs: now.getTime(),
            },
          ]);
          return 'read_ledger';
        }
        const evidence = {
          receiptId: input.receiptId, actualPoints: input.actualPoints,
          costCnyMicros: input.costCnyMicros, receivedAtMs: now.getTime(),
        };
        const pendingFee = { ...snapshot, evidence };
        await deps.store.updatePendingFee(tx, ctx.tenantId, hold.id, pendingFee, hold.expiresAt);
        return getPendingFee({ ...hold, meta: { ...hold.meta, pendingFee } }, now).decision;
      });
    },

    async releaseHold(ctx: TenantContext, input: ReleaseHoldInput): Promise<ReleaseHoldResult> {
      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        let hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold) {
          throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
        }
        if (hold.status !== 'HELD') {
          return {
            holdId: hold.id,
            releasedPoints: 0,
            status: hold.status,
            replayed: true,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        // P0-5：已派发模型流但尚未物化 pendingFee 的冻结，先物化待核，再交由 decidePendingFee 判定
        const dispatched = hold.meta.modelDispatch;
        if (hold.meta.pendingFee === undefined && dispatched && typeof dispatched === 'object' &&
            'actionId' in dispatched && typeof dispatched.actionId === 'string' &&
            'atMs' in dispatched && typeof dispatched.atMs === 'number') {
          const deadlineMs = Number(pendingFeeDeadline('model', BigInt(dispatched.atMs)));
          await deps.store.updatePendingFee(tx, ctx.tenantId, hold.id, {
            actionId: dispatched.actionId, kind: 'model', deadlineMs,
          }, new Date(deadlineMs));
          hold = { ...hold, meta: { ...hold.meta, pendingFee: { actionId: dispatched.actionId, kind: 'model', deadlineMs } } };
        }
        const pending = hold.meta.pendingFee !== undefined;
        const now = pending ? await deps.store.pendingFeeClock(tx) : new Date();
        if (pending) {
          const { decision,snapshot } = getPendingFee(hold, now);
          if(hold.meterKey==='asset.understand'&&decision==='release'){
            const receipt=snapshot.evidence?.receiptId;
            const expected=receipt?.startsWith('asset-success:')?'ZERO_USAGE':receipt;
            if(expected!==input.reason)throw AppError.conflict('素材父单释放原因与回执不符');
          }
          if (decision !== 'release' && decision !== 'release_platform_paid') {
            return { holdId: hold.id, releasedPoints: 0, status: hold.status, replayed: true, syncPayload: null };
          }
        }
        await deps.store.markHoldReleased(tx, ctx.tenantId, hold.id, input.reason, now);
        const nextHeld = Math.max(0, account.heldPoints - hold.estimatedPoints);
        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: account.totalRemainingPoints,
          heldPoints: nextHeld,
          overdraftPoints: account.overdraftPoints,
          incrementVersion: true,
        });
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: nextHeld,
          overdraftPoints: account.overdraftPoints,
          now,
        });
        return {
          holdId: hold.id,
          releasedPoints: hold.estimatedPoints,
          status: 'RELEASED' as const,
          replayed: false,
          syncPayload: { signedNet, version: updatedAcc.version },
        };
      });

      if (!txOut.replayed) {
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'releaseHold', ctx.traceId);
      }
      return {
        holdId: txOut.holdId,
        releasedPoints: txOut.releasedPoints,
        status: txOut.status,
        replayed: txOut.replayed,
      };
    },

    /** 978 长程任务探活续约：仅对单条 hold 行加 FOR UPDATE 锁，不锁账户行、不改 Redis 余额 */
    async renewHold(ctx: TenantContext, input: RenewHoldInput): Promise<RenewHoldResult> {
      if (!Number.isInteger(input.extendSeconds) || input.extendSeconds < 30 || input.extendSeconds > 600) {
        throw AppError.validation({ extendSeconds: ['续约步长必须为 30~600 之间的整数秒'] });
      }
      if (
        input.maxLifetimeSeconds !== undefined &&
        (!Number.isInteger(input.maxLifetimeSeconds) ||
          input.maxLifetimeSeconds < 60 ||
          input.maxLifetimeSeconds > HARD_MAX_HOLD_LIFETIME_SECONDS)
      ) {
        throw AppError.validation({
          maxLifetimeSeconds: [`最大累计生存上限必须为 60~${HARD_MAX_HOLD_LIFETIME_SECONDS} 之间的整数秒`],
        });
      }
      const maxLifetimeSec = input.maxLifetimeSeconds ?? DEFAULT_MAX_HOLD_LIFETIME_SECONDS;

      return deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        const hold = await deps.store.findHoldForUpdate(tx, ctx.tenantId, input.holdId);
        if (!hold) {
          throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
        }
        // BR-10：非 HELD 态幂等返回不阻断主链路（极端过期仍由 995 Late Commit 兜底）
        if (hold.status !== 'HELD') {
          return {
            holdId: hold.id,
            renewed: false,
            status: hold.status,
            expiresAt: hold.expiresAt,
            reason: 'NON_HELD_STATUS' as const,
          };
        }

        const nowMs = Date.now();
        const maxExpiresMs = hold.createdAt.getTime() + maxLifetimeSec * 1000;
        if (nowMs >= maxExpiresMs || hold.expiresAt.getTime() >= maxExpiresMs) {
          return {
            holdId: hold.id,
            renewed: false,
            status: 'HELD' as const,
            expiresAt: hold.expiresAt,
            reason: 'MAX_LIFETIME_REACHED' as const,
          };
        }

        const candidateExpiresMs = Math.min(nowMs + input.extendSeconds * 1000, maxExpiresMs);
        // 单调不回退：若当前 expiresAt 已晚于目标值，保持原值
        const nextExpiresAt = new Date(Math.max(hold.expiresAt.getTime(), candidateExpiresMs));
        await deps.store.updateHoldExpiresAt(tx, ctx.tenantId, hold.id, nextExpiresAt);

        return {
          holdId: hold.id,
          renewed: true,
          status: 'HELD' as const,
          expiresAt: nextExpiresAt,
        };
      });
    },
  };
}
