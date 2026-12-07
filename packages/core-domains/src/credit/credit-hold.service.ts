import { computeSignedNetAvailable, DEFAULT_OVERDRAFT_LIMIT_POINTS } from '@lingshu/billing';
import { AppError, IdFactory, type TenantContext } from '@lingshu/shared';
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
          const signedNetBefore = computeSignedNetAvailable({
            activeBuckets,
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
          return {
            hold,
            replayed: false,
            netAfter,
            syncPayload: { signedNet: netAfter, version: updatedAcc.version },
          };
        });

        if (txOut.replayed) {
          await deps.gate.adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, helpers.ttlSeconds);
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

    async releaseHold(ctx: TenantContext, input: ReleaseHoldInput): Promise<ReleaseHoldResult> {
      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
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

        const now = new Date();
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
