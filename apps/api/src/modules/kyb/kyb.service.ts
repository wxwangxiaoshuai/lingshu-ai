import { loadKybMaterials } from './kyb-materials.js';
import type { KybVerificationRow } from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  type FileId,
  type KybAttemptType,
  type KybCheckStatus,
  type KybEntityType,
  type KybId,
  type KybMaterial,
  type KybStatus,
  type Logger,
  type TenantContext,
  type TenantId,
  type TenantStatus,
} from '@lingshu/shared';
import type { ApiEnv } from '../../config/env.js';
import {
  KybProviderUnavailableError,
  type EnterpriseVerifyProviderPort,
  type FaceVerifyProviderPort,
  type ProviderRegistry,
} from '../../infra/kyb/kyb-provider.port.js';
import { maskMobile } from '../../infra/sms/sms.port.js';
import type { SmsService } from '../../infra/sms/sms.service.js';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  assertCanSubmitAuto,
  assertCanSubmitManualReview,
  assertSelfRevokeRateLimit,
  computeNextSelfRevokeAllowedAt,
  hashLegalPersonId,
  KYB_COPY,
  KYB_DEFAULT_FREE_ATTEMPTS,
  KYB_FACE_POLL_THROTTLE_MS,
  maskLegalPersonId,
  normalizeCreditCode,
  resolveKybEligibility,
  resolveSafeHuiyanRedirectUrl,
  type KybEligibilityView,
} from './domain/kyb.domain.js';
import type { FaceSessionStore } from './face-session.store.js';
import { mapKybUniqueConstraintError, type KybStore } from './kyb.store.js';

export const KYB_MUTATE_LOCK_RESOURCE = 'kyb:mutate';
const KYB_MUTATE_LOCK_TTL_MS = 25_000;

export interface MerchantKybVerificationView {
  readonly kybId: KybId;
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdMasked: string;
  readonly status: KybStatus;
  readonly remainingFreeAttempts: number;
  readonly rejectReason: string | null;
  readonly verifiedAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  /** 营业执照文件编号。撤回后前端没有原文件名，用它回填「已上传的营业执照」。 */
  readonly licenseFileId?: string;
  readonly materials?: readonly KybMaterial[];
  readonly licensePreviewUrl?: string;
}

export interface MerchantKybHistoryItem {
  readonly kybId: KybId;
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdMasked: string;
  readonly status: KybStatus;
  readonly appealNote: string | null;
  readonly rejectReason: string | null;
  readonly revokedReason: string | null;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
  readonly revokedAt: string | null;
}

export interface MerchantKybAttemptItem {
  readonly materials?: readonly KybMaterial[];
  readonly id: string;
  readonly kybId: string | null;
  readonly attemptType: KybAttemptType;
  readonly checkStatus: KybCheckStatus;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface MerchantKybStatusResponse {
  readonly kybStatus: KybStatus;
  readonly eligibility: KybEligibilityView;
  readonly capabilities: {
    readonly canWithdrawReview: boolean;
    readonly canSelfRevoke: boolean;
    readonly nextSelfRevokeAllowedAt: string | null;
  };
  readonly verification: MerchantKybVerificationView | null;
  /** 本租户历史认证单据列表（按创建时间倒序） */
  readonly history: readonly MerchantKybHistoryItem[];
  /** 本租户认证全生命周期流水（脱敏快照，按创建时间倒序） */
  readonly attempts: readonly MerchantKybAttemptItem[];
}

function toMerchantView(row: KybVerificationRow, licensePreviewUrl?: string): MerchantKybVerificationView {
  return {
    kybId: row.id as KybId,
    entityType: row.entityType,
    companyName: row.companyName,
    creditCode: row.creditCode,
    legalPersonName: row.legalPersonName,
    legalPersonIdMasked: row.legalPersonIdMasked,
    status: row.status,
    remainingFreeAttempts: row.remainingFreeAttempts,
    rejectReason: row.rejectReason ?? null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    revokedReason: row.revokedReason ?? null,
    licenseFileId: row.licenseFileId,
    licensePreviewUrl,
  };
}

export interface KybServiceDeps {
  readonly kybStore: KybStore;
  readonly faceSessionStore: FaceSessionStore;
  readonly enterpriseRegistry: ProviderRegistry<EnterpriseVerifyProviderPort>;
  readonly faceRegistry: ProviderRegistry<FaceVerifyProviderPort>;
  readonly fileQueryPort: FileQueryPort;
  readonly hasEligiblePurchase: (tenantId: TenantId) => Promise<boolean>;
  readonly smsService: SmsService;
  readonly lock: DistributedLockPort;
  readonly env: ApiEnv;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface KybService {
  getMerchantStatus(
    ctx: TenantContext,
    tenantMeta: { status: TenantStatus; isFrozen: boolean },
  ): Promise<MerchantKybStatusResponse>;
  initFaceSession(
    ctx: TenantContext,
    input: { legalPersonName: string; legalPersonIdNo: string; redirectUrl?: string },
  ): Promise<{ faceSessionId: string; verifyUrl: string; sdkToken: string; expiresAt: string }>;
  pollFaceSession(
    ctx: TenantContext,
    faceSessionId: string,
  ): Promise<{
    faceSessionId: string;
    status: 'PENDING' | 'PASSED' | 'FAILED' | 'EXPIRED';
    reason?: string;
    pollAfterMs: number;
  }>;
  submitAutoVerification(
    ctx: TenantContext,
    input: {
      entityType?: KybEntityType;
      companyName: string;
      creditCode: string;
      legalPersonName: string;
      legalPersonIdNo: string;
      licenseFileId: FileId;
      faceSessionId: string;
      idempotencyKey: string;
    },
  ): Promise<MerchantKybVerificationView>;
  submitManualReview(
    ctx: TenantContext,
    input: {
      entityType?: KybEntityType;
      companyName: string;
      creditCode: string;
      legalPersonName: string;
      licenseFileId: FileId;
      supplementFileIds?: readonly FileId[];
      appealNote: string;
      idempotencyKey: string;
    },
  ): Promise<MerchantKybVerificationView>;
  withdrawManualReview(
    ctx: TenantContext,
    input: { idempotencyKey: string; reason?: string },
  ): Promise<MerchantKybVerificationView>;
  sendMerchantRevokeSmsCode(
    ctx: TenantContext,
    input: { actorMobile: string; clientIp: string },
  ): Promise<{ maskedMobile: string; cooldownSeconds: number }>;
  merchantSelfRevoke(
    ctx: TenantContext,
    input: { actorMobile: string; confirmImpact: true; smsCode: string; reason: string; idempotencyKey: string },
  ): Promise<MerchantKybVerificationView>;
}

/** 商家端独立企业实名认证（KYB）用例服务：全环境直连真实 PG16 + Redis 7 */
export function createKybService(deps: KybServiceDeps): KybService {
  const nowFn = deps.now ?? (() => new Date());

  async function requirePaidOrder(tenantId: TenantId): Promise<void> {
    // 用原价 > 0 认定“已开通套餐”：排除 ZERO_AMOUNT 原价 0 元单，同时放行管理端改价 / 全额优惠后实付为 0 的已履约正式单
    const ok = await deps.hasEligiblePurchase(tenantId);
    if (!ok) {
      throw AppError.of({
        code: 'KYB_PAYMENT_REQUIRED',
        httpStatus: 403,
        action: 'UPGRADE_PLAN',
        message: KYB_COPY.PLAN_ACTIVATION_REQUIRED,
      });
    }
  }

  return {
    async getMerchantStatus(ctx, tenantMeta) {
      const now = nowFn();
      const [hasPaidOrder, state] = await Promise.all([
        deps.hasEligiblePurchase(ctx.tenantId),
        deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
          const [verification, allVerifications, allAttempts, lastRevoke] = await Promise.all([
            deps.kybStore.findByTenant(tx, ctx.tenantId),
            deps.kybStore.listByTenant(tx, ctx.tenantId),
            deps.kybStore.listAttemptsByTenant(tx, ctx.tenantId),
            deps.kybStore.findLatestAttemptByType(tx, ctx.tenantId, 'MERCHANT_REVOKE'),
          ]);
          return { verification, allVerifications, allAttempts, lastRevoke };
        }),
      ]);

      const eligibility = resolveKybEligibility({
        tenantStatus: tenantMeta.status,
        isFrozen: tenantMeta.isFrozen,
        hasPaidOrder,
      });
      const nextAllowed = computeNextSelfRevokeAllowedAt(state.lastRevoke?.createdAt ?? null);
      const canSelfRevoke =
        ctx.role === 'tenant_owner' &&
        state.verification?.status === 'APPROVED' &&
        (!nextAllowed || nextAllowed.getTime() <= now.getTime());

      let previewUrl: string | undefined;
      const materials = ctx.role === 'tenant_owner'
        ? await loadKybMaterials(deps.fileQueryPort, ctx.tenantId, state.allVerifications, state.allAttempts)
        : undefined;
      if (materials && state.verification?.licenseFileId) {
        try {
          const signed = await deps.fileQueryPort.getSignedReadUrl(
            ctx.tenantId,
            state.verification.licenseFileId as FileId,
          );
          previewUrl = signed.url;
        } catch {
          previewUrl = undefined;
        }
      }

      return {
        kybStatus: state.verification?.status ?? 'UNSUBMITTED',
        eligibility,
        capabilities: {
          canWithdrawReview: ctx.role === 'tenant_owner' && state.verification?.status === 'MANUAL_REVIEW_PENDING',
          canSelfRevoke,
          nextSelfRevokeAllowedAt: nextAllowed && nextAllowed.getTime() > now.getTime() ? nextAllowed.toISOString() : null,
        },
        verification: state.verification ? {
          ...toMerchantView(state.verification, previewUrl),
          licenseFileId: materials ? state.verification.licenseFileId : undefined,
          materials: materials?.({ kybId: state.verification.id, licenseFileId: state.verification.licenseFileId }),
        } : null,
        history: state.allVerifications.map((row) => ({
          kybId: row.id as KybId,
          entityType: row.entityType,
          companyName: row.companyName,
          creditCode: row.creditCode,
          legalPersonName: row.legalPersonName,
          legalPersonIdMasked: row.legalPersonIdMasked,
          status: row.status,
          appealNote: row.appealNote ?? null,
          rejectReason: row.rejectReason ?? null,
          revokedReason: row.revokedReason ?? null,
          createdAt: row.createdAt.toISOString(),
          verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
          revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
        })),
        attempts: state.allAttempts.map((row) => ({
          materials: materials?.(row),
          id: row.id,
          kybId: row.kybId ?? null,
          attemptType: row.attemptType,
          checkStatus: row.checkStatus,
          companyName: row.companyName,
          creditCode: row.creditCode,
          legalPersonName: row.legalPersonName,
          reason: row.reason ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },

    async initFaceSession(ctx, input) {
      const quota = await deps.kybStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.kybStore.getTenantKybQuota(tx, ctx.tenantId),
      );
      assertCanSubmitAuto({ status: quota.kybStatus, remainingFreeAttempts: quota.remainingFreeAttempts });
      await requirePaidOrder(ctx.tenantId);

      const redirectUrl = resolveSafeHuiyanRedirectUrl({
        requested: input.redirectUrl,
        defaultUrl: deps.env.TENCENT_HUIYAN_REDIRECT_URL,
        corsAllowedOrigins: deps.env.CORS_ALLOWED_ORIGINS,
        isProduction: deps.env.NODE_ENV === 'production',
      });

      const faceProvider = deps.faceRegistry.getDefault();
      let session;
      try {
        session = await faceProvider.initFaceSession({
          legalPersonName: input.legalPersonName.trim(),
          legalPersonIdNo: input.legalPersonIdNo.trim().toUpperCase(),
          redirectUrl,
          traceId: ctx.traceId,
        });
      } catch (err) {
        if (err instanceof KybProviderUnavailableError) {
          throw AppError.of({
            code: 'KYB_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            retryable: true,
            message: '人脸核身服务暂时不可用，请稍后重试',
          });
        }
        throw err;
      }

      const ttlSeconds = Math.max(60, Math.ceil((session.expiresAt.getTime() - nowFn().getTime()) / 1000));
      await deps.faceSessionStore.save(
        {
          faceSessionId: session.faceSessionId,
          tenantId: ctx.tenantId,
          legalPersonName: input.legalPersonName.trim(),
          legalPersonIdHash: hashLegalPersonId(input.legalPersonIdNo, deps.env.KYB_ID_HASH_SALT),
          providerCode: faceProvider.getProviderCode(),
          status: 'PENDING',
          lastPolledAt: null,
          expiresAt: session.expiresAt.toISOString(),
          consumedAt: null,
        },
        ttlSeconds,
      );

      return {
        faceSessionId: session.faceSessionId,
        verifyUrl: session.verifyUrl,
        sdkToken: session.sdkToken,
        expiresAt: session.expiresAt.toISOString(),
      };
    },

    async pollFaceSession(ctx, faceSessionId) {
      const now = nowFn();
      const session = await deps.faceSessionStore.get(ctx.tenantId, faceSessionId);
      if (!session) {
        throw AppError.notFound('人脸核身会话不存在或已过期');
      }
      if (new Date(session.expiresAt).getTime() <= now.getTime()) {
        return { faceSessionId, status: 'EXPIRED', pollAfterMs: KYB_FACE_POLL_THROTTLE_MS };
      }
      // 终态直接命中缓存，避免重复打腾讯查单接口
      if (session.status === 'PASSED' || session.status === 'FAILED') {
        return {
          faceSessionId,
          status: session.status,
          reason: session.failureReason,
          pollAfterMs: KYB_FACE_POLL_THROTTLE_MS,
        };
      }
      // 2 秒服务端节流，防止 PC 高频轮询打爆腾讯 API 限流
      if (session.lastPolledAt && now.getTime() - new Date(session.lastPolledAt).getTime() < KYB_FACE_POLL_THROTTLE_MS) {
        return { faceSessionId, status: 'PENDING', pollAfterMs: KYB_FACE_POLL_THROTTLE_MS };
      }

      const faceProvider = deps.faceRegistry.get(session.providerCode);
      let polled;
      try {
        polled = await faceProvider.queryFaceResult({
          faceSessionId,
          legalPersonName: session.legalPersonName,
          traceId: ctx.traceId,
        });
      } catch (err) {
        if (err instanceof KybProviderUnavailableError) {
          throw AppError.of({
            code: 'KYB_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            retryable: true,
            message: '人脸核身状态查询暂时不可用，请稍后重试',
          });
        }
        throw err;
      }

      await deps.faceSessionStore.updatePollState(ctx.tenantId, faceSessionId, {
        status: polled.status,
        failureReason: polled.status === 'FAILED' ? polled.reason : undefined,
        lastPolledAt: now,
      });

      return {
        faceSessionId,
        status: polled.status,
        reason: polled.status === 'FAILED' ? polled.reason : undefined,
        pollAfterMs: KYB_FACE_POLL_THROTTLE_MS,
      };
    },

    async submitAutoVerification(ctx, input) {
      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: KYB_MUTATE_LOCK_TTL_MS,
          conflictMessage: '企业实名认证正在处理中，请勿重复提交',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const normalizedCreditCode = normalizeCreditCode(input.creditCode);
          const idHash = hashLegalPersonId(input.legalPersonIdNo, deps.env.KYB_ID_HASH_SALT);
          const idMasked = maskLegalPersonId(input.legalPersonIdNo);
          const entityType = input.entityType ?? 'ENTERPRISE';

          await lease.checkpoint('remote');
          const precheck = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
            await lease.checkpoint('remote');
            const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
            await lease.checkpoint('remote');
            const quota = await deps.kybStore.getTenantKybQuota(tx, ctx.tenantId);
            if (hit && existing) return { type: 'HIT' as const, existing, quota };
            assertCanSubmitAuto({ status: quota.kybStatus, remainingFreeAttempts: quota.remainingFreeAttempts });
            return { type: 'PROCEED' as const, existing, quota };
          });
          if (precheck.type === 'HIT') return toMerchantView(precheck.existing);

          await lease.checkpoint('remote');
          await requirePaidOrder(ctx.tenantId);
          await lease.checkpoint('remote');
          await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, input.licenseFileId, {
            bizDomain: 'kyb',
            bizScene: 'business_license',
          });

          await lease.checkpoint('remote');
          const faceSession = await deps.faceSessionStore.get(ctx.tenantId, input.faceSessionId);
          if (
            !faceSession ||
            faceSession.consumedAt !== null ||
            new Date(faceSession.expiresAt).getTime() <= nowFn().getTime() ||
            faceSession.legalPersonName !== input.legalPersonName.trim() ||
            faceSession.legalPersonIdHash !== idHash
          ) {
            throw AppError.of({
              code: 'KYB_FACE_SESSION_INVALID',
              httpStatus: 422,
              message: '人脸核身会话无效或已过期，请重新核验',
            });
          }

          await lease.checkpoint('remote');
          const occupied = await deps.kybStore.isCreditCodeOccupiedByOtherTenant(normalizedCreditCode, ctx.tenantId);
          if (occupied) {
            throw AppError.conflict('该统一社会信用代码已被其他企业完成实名认证', 'KYB_CREDIT_CODE_OCCUPIED');
          }

          const enterpriseProvider = deps.enterpriseRegistry.getDefault();
          const faceProvider = deps.faceRegistry.get(faceSession.providerCode);
          let fourFactorRes;
          let faceRes: { status: 'PENDING' | 'PASSED' | 'FAILED'; reason?: string; rawMeta?: Record<string, unknown> } | null = null;

          try {
            await lease.checkpoint('remote');
            fourFactorRes = await enterpriseProvider.verifyEnterpriseFourFactors({
              companyName: input.companyName.trim(),
              creditCode: normalizedCreditCode,
              legalPersonName: input.legalPersonName.trim(),
              legalPersonIdNo: input.legalPersonIdNo.trim().toUpperCase(),
              traceId: ctx.traceId,
            });
            if (fourFactorRes.passed) {
              // 复评 P1 约定：PC 扫码轮询已缓存权威 PASSED 时直接复用，不再重复调用外部查单
              if (faceSession.status === 'PASSED') {
                faceRes = { status: 'PASSED', rawMeta: { cachedFromPoll: true } };
              } else {
                await lease.checkpoint('remote');
                faceRes = await faceProvider.queryFaceResult({
                  faceSessionId: input.faceSessionId,
                  legalPersonName: input.legalPersonName.trim(),
                  traceId: ctx.traceId,
                });
              }
            }
          } catch (err) {
            if (err instanceof KybProviderUnavailableError) {
              // 上游 503 不建新单据，kybId 记 null 杜绝孤儿 kyb_id，按租户历史仍完整可查
              await lease.checkpoint('remote');
              await deps.kybStore.runInTenantTx(ctx.tenantId, (tx) =>
                deps.kybStore.insertAttempt(tx, {
                  id: IdFactory.kybAttempt(),
                  tenantId: ctx.tenantId,
                  kybId: null,
                  attemptType: 'AUTO_VERIFY',
                  checkStatus: 'ERROR',
                  idempotencyKey: input.idempotencyKey,
                  actorUserId: ctx.userId,
                  companyName: input.companyName.trim(),
                  creditCode: normalizedCreditCode,
                  legalPersonName: input.legalPersonName.trim(),
                  licenseFileId: input.licenseFileId,
                  enterpriseProvider: enterpriseProvider.getProviderCode(),
                  faceProvider: faceProvider.getProviderCode(),
                  faceSessionId: input.faceSessionId,
                  reason: err.message,
                }),
              );
              throw AppError.of({
                code: 'KYB_PROVIDER_UNAVAILABLE',
                httpStatus: 503,
                retryable: true,
                message: '实名核验服务暂时不可用，未扣减免费次数，请稍后重试',
              });
            }
            throw err;
          }

          // 用户未完成刷脸直接提交：不扣减次数，引导先完成人脸核身
          if (faceRes && faceRes.status === 'PENDING') {
            throw AppError.of({
              code: 'KYB_FACE_SESSION_INVALID',
              httpStatus: 422,
              message: '请先完成法人人脸核身后再提交认证',
            });
          }

          const now = nowFn();
          const passed = fourFactorRes.passed && faceRes?.status === 'PASSED';
          const prevAttempts = precheck.quota.remainingFreeAttempts ?? KYB_DEFAULT_FREE_ATTEMPTS;
          const nextAttempts = passed ? prevAttempts : Math.max(0, prevAttempts - 1);
          const rejectReason = passed
            ? null
            : (!fourFactorRes.passed ? fourFactorRes.reason : faceRes?.reason) ?? '企业实名核验未通过';
          // 每次新一轮自动核验新建独立单据（保留旧已撤销/驳回单据完整归档，由部分唯一索引保障同时仅 1 条生效单据）
          const kybId = IdFactory.kyb();

          let saved: KybVerificationRow;
          try {
            await lease.checkpoint('remote');
            saved = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
              await lease.checkpoint('remote');
              const row = await deps.kybStore.createVerificationAndSyncTenant(tx, {
                id: kybId,
                tenantId: ctx.tenantId,
                entityType,
                verificationMethod: 'AUTO_FOUR_FACTOR_FACE',
                companyName: input.companyName.trim(),
                creditCode: normalizedCreditCode,
                legalPersonName: input.legalPersonName.trim(),
                legalPersonIdMasked: idMasked,
                legalPersonIdHash: idHash,
                licenseFileId: input.licenseFileId,
                supplementFileIds: [],
                appealNote: null,
                aliyunCheckStatus: fourFactorRes.passed ? 'PASSED' : 'FAILED',
                huiyanCheckStatus: faceRes ? (faceRes.status === 'PASSED' ? 'PASSED' : 'FAILED') : 'PENDING',
                status: passed ? 'APPROVED' : 'REJECTED',
                remainingFreeAttempts: nextAttempts,
                rejectReason,
                reviewedBy: null,
                reviewedAt: null,
                verifiedAt: passed ? now : null,
                revokedAt: null,
                revokedReason: null,
                now,
              });
              await lease.checkpoint('remote');
              await deps.kybStore.insertAttempt(tx, {
                id: IdFactory.kybAttempt(),
                tenantId: ctx.tenantId,
                kybId: row.id as KybId,
                attemptType: 'AUTO_VERIFY',
                checkStatus: passed ? 'PASSED' : 'FAILED',
                idempotencyKey: input.idempotencyKey,
                actorUserId: ctx.userId,
                companyName: row.companyName,
                creditCode: row.creditCode,
                legalPersonName: row.legalPersonName,
                licenseFileId: row.licenseFileId,
                enterpriseProvider: enterpriseProvider.getProviderCode(),
                faceProvider: faceProvider.getProviderCode(),
                faceSessionId: input.faceSessionId,
                reason: rejectReason,
                providerMeta: { fourFactor: fourFactorRes.rawMeta ?? {}, face: faceRes?.rawMeta ?? {} },
              });
              await lease.checkpoint('remote');
              await deps.kybStore.writeAuditLog(tx, {
                tenantId: ctx.tenantId,
                actorUserId: ctx.userId,
                action: passed ? 'kyb.auto_approve' : 'kyb.auto_reject',
                targetId: row.id as KybId,
                traceId: ctx.traceId,
                clientIp: ctx.clientIp ?? null,
                beforeSnapshot: { status: precheck.existing?.status ?? 'UNSUBMITTED', remainingFreeAttempts: prevAttempts },
                afterSnapshot: { status: row.status, remainingFreeAttempts: row.remainingFreeAttempts, rejectReason },
              });
              return row;
            });
          } catch (err) {
            mapKybUniqueConstraintError(err);
          }

          try {
            await lease.checkpoint('remote');
            await deps.faceSessionStore.markConsumed(ctx.tenantId, input.faceSessionId, now);
          } catch (err) {
            deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, err }, '标记 Redis 人脸会话已消费失败（PG 唯一索引已兜底）');
          }
          await lease.checkpoint('remote');
          return toMerchantView(saved);
        },
      );
    },

    async submitManualReview(ctx, input) {
      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: KYB_MUTATE_LOCK_TTL_MS,
          conflictMessage: '企业实名认证正在处理中，请勿重复提交',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const normalizedCreditCode = normalizeCreditCode(input.creditCode);
          const supplementIds = input.supplementFileIds ?? [];

          await lease.checkpoint('remote');
          const precheck = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
            await lease.checkpoint('remote');
            const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
            await lease.checkpoint('remote');
            const quota = await deps.kybStore.getTenantKybQuota(tx, ctx.tenantId);
            if (hit && existing) return { type: 'HIT' as const, existing, quota };
            assertCanSubmitManualReview({ status: quota.kybStatus, remainingFreeAttempts: quota.remainingFreeAttempts });
            return { type: 'PROCEED' as const, existing: existing!, quota };
          });
          if (precheck.type === 'HIT') return toMerchantView(precheck.existing);

          await lease.checkpoint('remote');
          await requirePaidOrder(ctx.tenantId);
          await lease.checkpoint('remote');
          await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, input.licenseFileId, {
            bizDomain: 'kyb',
            bizScene: 'business_license',
          });
          for (const fileId of supplementIds) {
            await lease.checkpoint('remote');
            await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fileId, {
              bizDomain: 'kyb',
              bizScene: 'supplement_doc',
            });
          }

          await lease.checkpoint('remote');
          const occupied = await deps.kybStore.isCreditCodeOccupiedByOtherTenant(normalizedCreditCode, ctx.tenantId);
          if (occupied) {
            throw AppError.conflict('该统一社会信用代码已被其他企业完成实名认证', 'KYB_CREDIT_CODE_OCCUPIED');
          }

          const now = nowFn();
          let saved: KybVerificationRow;
          try {
            await lease.checkpoint('remote');
            saved = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
              // 每次提交人工复审新建独立单据，保留历史已驳回/已撤回/已撤销单据归档
              await lease.checkpoint('remote');
              const row = await deps.kybStore.createVerificationAndSyncTenant(tx, {
                id: IdFactory.kyb(),
                tenantId: ctx.tenantId,
                entityType: input.entityType ?? precheck.existing.entityType,
                verificationMethod: 'MANUAL_REVIEW',
                companyName: input.companyName.trim(),
                creditCode: normalizedCreditCode,
                legalPersonName: input.legalPersonName.trim(),
                legalPersonIdMasked: precheck.existing.legalPersonIdMasked,
                legalPersonIdHash: precheck.existing.legalPersonIdHash,
                licenseFileId: input.licenseFileId,
                supplementFileIds: [...supplementIds],
                appealNote: input.appealNote.trim(),
                aliyunCheckStatus: precheck.existing.aliyunCheckStatus,
                huiyanCheckStatus: precheck.existing.huiyanCheckStatus,
                status: 'MANUAL_REVIEW_PENDING',
                remainingFreeAttempts: precheck.quota.remainingFreeAttempts,
                rejectReason: null,
                reviewedBy: null,
                reviewedAt: null,
                verifiedAt: null,
                revokedAt: null,
                revokedReason: null,
                now,
              });
              await lease.checkpoint('remote');
              await deps.kybStore.insertAttempt(tx, {
                id: IdFactory.kybAttempt(),
                tenantId: ctx.tenantId,
                kybId: row.id as KybId,
                attemptType: 'MANUAL_REVIEW',
                checkStatus: 'PENDING',
                idempotencyKey: input.idempotencyKey,
                actorUserId: ctx.userId,
                companyName: row.companyName,
                creditCode: row.creditCode,
                legalPersonName: row.legalPersonName,
                licenseFileId: row.licenseFileId,
                reason: input.appealNote.trim(),
              });
              await lease.checkpoint('remote');
              await deps.kybStore.writeAuditLog(tx, {
                tenantId: ctx.tenantId,
                actorUserId: ctx.userId,
                action: 'kyb.manual_review_submit',
                targetId: row.id as KybId,
                traceId: ctx.traceId,
                clientIp: ctx.clientIp ?? null,
                beforeSnapshot: { status: precheck.existing.status },
                afterSnapshot: { status: row.status, supplementCount: supplementIds.length },
              });
              return row;
            });
          } catch (err) {
            mapKybUniqueConstraintError(err);
          }
          return toMerchantView(saved);
        },
      );
    },

    async withdrawManualReview(ctx, input) {
      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: KYB_MUTATE_LOCK_TTL_MS,
          conflictMessage: '企业实名认证正在处理中，请稍后再试',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const now = nowFn();
          await lease.checkpoint('remote');
          const saved = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
            await lease.checkpoint('remote');
            const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
            if (hit && existing) return existing;
            if (!existing || existing.status !== 'MANUAL_REVIEW_PENDING') {
              throw AppError.conflict('当前不在人工复审中，无法撤回申请', 'KYB_INVALID_STATE');
            }
            await lease.checkpoint('remote');
            const row = await deps.kybStore.updateVerificationByIdAndSyncTenant(tx, {
              ...existing,
              id: existing.id as KybId,
              tenantId: ctx.tenantId,
              licenseFileId: existing.licenseFileId as FileId,
              reviewedBy: existing.reviewedBy as TenantContext['userId'] | null,
              status: 'WITHDRAWN',
              now,
            });
            await lease.checkpoint('remote');
            await deps.kybStore.insertAttempt(tx, {
              id: IdFactory.kybAttempt(),
              tenantId: ctx.tenantId,
              kybId: row.id as KybId,
              attemptType: 'MERCHANT_WITHDRAW',
              checkStatus: 'PASSED',
              idempotencyKey: input.idempotencyKey,
              actorUserId: ctx.userId,
              companyName: row.companyName,
              creditCode: row.creditCode,
              legalPersonName: row.legalPersonName,
              licenseFileId: row.licenseFileId,
              reason: input.reason?.trim() || '商家主理人主动撤回人工复审申请',
            });
            await lease.checkpoint('remote');
            await deps.kybStore.writeAuditLog(tx, {
              tenantId: ctx.tenantId,
              actorUserId: ctx.userId,
              action: 'kyb.merchant_withdraw',
              targetId: row.id as KybId,
              traceId: ctx.traceId,
              clientIp: ctx.clientIp ?? null,
              beforeSnapshot: { status: existing.status },
              afterSnapshot: { status: 'WITHDRAWN', reason: input.reason ?? null },
            });
            return row;
          });
          return toMerchantView(saved);
        },
      );
    },

    async sendMerchantRevokeSmsCode(ctx, input) {
      const now = nowFn();
      await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
        if (!existing || existing.status !== 'APPROVED') {
          throw AppError.conflict('当前企业未处于已认证状态，无法解除认证', 'KYB_INVALID_STATE');
        }
        const lastRevoke = await deps.kybStore.findLatestAttemptByType(tx, ctx.tenantId, 'MERCHANT_REVOKE');
        assertSelfRevokeRateLimit(lastRevoke?.createdAt ?? null, now);
      });

      const res = await deps.smsService.sendVerificationCode({
        mobile: input.actorMobile,
        scene: 'kyb_revoke',
        clientIp: input.clientIp,
        traceId: ctx.traceId,
      });
      return {
        maskedMobile: maskMobile(input.actorMobile),
        cooldownSeconds: res.cooldownSeconds,
      };
    },

    async merchantSelfRevoke(ctx, input) {
      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: KYB_MUTATE_LOCK_TTL_MS,
          conflictMessage: '企业实名认证正在处理中，请稍后再试',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const now = nowFn();
          // 1. 优先幂等查重（必须在 verifyAndConsumeCode 之前，防止超时重试误报验证码失效）
          await lease.checkpoint('remote');
          const precheck = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
            await lease.checkpoint('remote');
            const existing = await deps.kybStore.findByTenant(tx, ctx.tenantId);
            if (hit && existing) return { type: 'HIT' as const, existing };
            if (!existing || existing.status !== 'APPROVED') {
              throw AppError.conflict('当前企业未处于已认证状态，无法解除认证', 'KYB_INVALID_STATE');
            }
            await lease.checkpoint('remote');
            const lastRevoke = await deps.kybStore.findLatestAttemptByType(tx, ctx.tenantId, 'MERCHANT_REVOKE');
            assertSelfRevokeRateLimit(lastRevoke?.createdAt ?? null, now);
            return { type: 'PROCEED' as const, existing };
          });
          if (precheck.type === 'HIT') return toMerchantView(precheck.existing);

          // 2. 校验并原子消费主理人绑定手机短信验证码
          await lease.checkpoint('remote');
          await deps.smsService.verifyAndConsumeCode({
            mobile: input.actorMobile,
            scene: 'kyb_revoke',
            code: input.smsCode,
          });

          // 3. 原子置 REVOKED（严禁重置 remainingFreeAttempts，自动释放信用代码与活跃租户唯一占用）
          await lease.checkpoint('remote');
          const saved = await deps.kybStore.runInTenantTx(ctx.tenantId, async (tx) => {
            await lease.checkpoint('remote');
            const quota = await deps.kybStore.getTenantKybQuota(tx, ctx.tenantId);
            await lease.checkpoint('remote');
            const row = await deps.kybStore.updateVerificationByIdAndSyncTenant(tx, {
              ...precheck.existing,
              id: precheck.existing.id as KybId,
              tenantId: ctx.tenantId,
              licenseFileId: precheck.existing.licenseFileId as FileId,
              reviewedBy: precheck.existing.reviewedBy as TenantContext['userId'] | null,
              status: 'REVOKED',
              remainingFreeAttempts: quota.remainingFreeAttempts,
              revokedAt: now,
              revokedReason: input.reason.trim(),
              now,
            });
            await lease.checkpoint('remote');
            await deps.kybStore.insertAttempt(tx, {
              id: IdFactory.kybAttempt(),
              tenantId: ctx.tenantId,
              kybId: row.id as KybId,
              attemptType: 'MERCHANT_REVOKE',
              checkStatus: 'PASSED',
              idempotencyKey: input.idempotencyKey,
              actorUserId: ctx.userId,
              companyName: row.companyName,
              creditCode: row.creditCode,
              legalPersonName: row.legalPersonName,
              licenseFileId: row.licenseFileId,
              reason: input.reason.trim(),
            });
            await lease.checkpoint('remote');
            await deps.kybStore.writeAuditLog(tx, {
              tenantId: ctx.tenantId,
              actorUserId: ctx.userId,
              action: 'kyb.merchant_revoke',
              targetId: row.id as KybId,
              traceId: ctx.traceId,
              clientIp: ctx.clientIp ?? null,
              beforeSnapshot: { status: 'APPROVED', remainingFreeAttempts: precheck.existing.remainingFreeAttempts },
              afterSnapshot: { status: 'REVOKED', remainingFreeAttempts: row.remainingFreeAttempts, reason: input.reason.trim() },
            });
            return row;
          });
          return toMerchantView(saved);
        },
      );
    },
  };
}
