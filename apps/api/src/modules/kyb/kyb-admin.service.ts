import type { KybAttemptRow, KybVerificationRow, ListAdminKybFilter } from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  PagedResult,
  type FileId,
  type KybId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import { KYB_DEFAULT_FREE_ATTEMPTS } from './domain/kyb.domain.js';
import { KYB_MUTATE_LOCK_RESOURCE } from './kyb.service.js';
import { mapKybUniqueConstraintError, type KybStore } from './kyb.store.js';

const ADMIN_MUTATE_LOCK_TTL_MS = 15_000;

export interface AdminKybDetailView {
  readonly verification: KybVerificationRow;
  /** 该租户全部历史认证单据（含已撤销/已撤回/已驳回与当前生效单据，按创建时间倒序） */
  readonly tenantVerifications: readonly KybVerificationRow[];
  readonly attempts: readonly KybAttemptRow[];
  readonly licensePreviewUrl: string | null;
  readonly supplementPreviewUrls: readonly string[];
}

export interface KybAdminService {
  listKybs(filter: ListAdminKybFilter): Promise<PagedResult<KybVerificationRow>>;
  getKybDetail(ctx: TenantContext, kybId: KybId): Promise<AdminKybDetailView>;
  reviewKyb(
    ctx: TenantContext,
    kybId: KybId,
    input: { decision: 'APPROVE' | 'REJECT'; reviewNote?: string; idempotencyKey: string },
  ): Promise<KybVerificationRow>;
  revokeKyb(
    ctx: TenantContext,
    kybId: KybId,
    input: { reason: string; resetFreeAttempts?: boolean; idempotencyKey: string },
  ): Promise<KybVerificationRow>;
}

/** 平台管理端企业实名认证控制面服务（与商家端共用同一把租户级互斥锁 kyb:mutate） */
export function createKybAdminService(deps: {
  kybStore: KybStore;
  fileQueryPort: FileQueryPort;
  lock: DistributedLockPort;
  now?: () => Date;
}): KybAdminService {
  const nowFn = deps.now ?? (() => new Date());

  async function findByIdOrThrow(kybId: KybId): Promise<KybVerificationRow> {
    const found = await deps.kybStore.runInPlatformTx((tx) => deps.kybStore.findByIdPlatform(tx, kybId));
    if (!found) {
      throw AppError.notFound('企业实名认证档案不存在');
    }
    return found;
  }

  return {
    async listKybs(filter) {
      const { items, total } = await deps.kybStore.runInPlatformTx((tx) =>
        deps.kybStore.listAdminPagedPlatform(tx, filter),
      );
      return PagedResult.of(items, { page: filter.page, pageSize: filter.pageSize, total });
    },

    async getKybDetail(ctx, kybId) {
      const verification = await findByIdOrThrow(kybId);
      const targetTenantId = verification.tenantId as TenantId;
      // 按租户展示完整多单据归档与 1:N 认证历史（含首次 503、撤销、重新发起认证等多轮完整时间线）
      const { tenantVerifications, attempts } = await deps.kybStore.runInPlatformTx(async (tx) => {
        const [verifications, history] = await Promise.all([
          deps.kybStore.listByTenant(tx, targetTenantId),
          deps.kybStore.listAttemptsByTenant(tx, targetTenantId),
        ]);
        return { tenantVerifications: verifications, attempts: history };
      });

      let licensePreviewUrl: string | null = null;
      if (verification.licenseFileId) {
        try {
          const signed = await deps.fileQueryPort.getSignedReadUrlPlatform({
            fileId: verification.licenseFileId as FileId,
            actorUserId: ctx.userId,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            ttlSeconds: 300,
          });
          licensePreviewUrl = signed.url;
        } catch {
          licensePreviewUrl = null;
        }
      }

      const supplementPreviewUrls: string[] = [];
      for (const fileId of verification.supplementFileIds) {
        try {
          const signed = await deps.fileQueryPort.getSignedReadUrlPlatform({
            fileId: fileId as FileId,
            actorUserId: ctx.userId,
            traceId: ctx.traceId,
            clientIp: ctx.clientIp ?? null,
            ttlSeconds: 300,
          });
          supplementPreviewUrls.push(signed.url);
        } catch {
          // 跳过异常文件，不阻断管理端查看档案
        }
      }

      return { verification, tenantVerifications, attempts, licensePreviewUrl, supplementPreviewUrls };
    },

    async reviewKyb(ctx, kybId, input) {
      if (input.decision === 'REJECT' && (!input.reviewNote || input.reviewNote.trim().length < 2)) {
        throw AppError.validation({ reviewNote: ['驳回人工复审时必须填写原因'] });
      }
      const target = await findByIdOrThrow(kybId);
      const targetTenantId = target.tenantId as TenantId;

      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: targetTenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: ADMIN_MUTATE_LOCK_TTL_MS,
          conflictMessage: '该企业实名认证正在处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const now = nowFn();
          try {
            await lease.checkpoint('remote');
            return await deps.kybStore.runInPlatformTx(async (tx) => {
              await lease.checkpoint('remote');
              const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, targetTenantId, input.idempotencyKey);
              await lease.checkpoint('remote');
              const current = await deps.kybStore.findByIdPlatform(tx, kybId);
              if (!current) throw AppError.notFound('企业实名认证档案不存在');
              if (hit) return current;
              if (current.status !== 'MANUAL_REVIEW_PENDING') {
                throw AppError.conflict('当前认证档案不在人工复审待审批状态', 'KYB_INVALID_STATE');
              }

              const approved = input.decision === 'APPROVE';
              await lease.checkpoint('remote');
              const row = await deps.kybStore.updateVerificationByIdAndSyncTenant(tx, {
                ...current,
                id: current.id as KybId,
                tenantId: targetTenantId,
                licenseFileId: current.licenseFileId as FileId,
                status: approved ? 'APPROVED' : 'REJECTED',
                rejectReason: approved ? null : input.reviewNote!.trim(),
                reviewedBy: ctx.userId,
                reviewedAt: now,
                verifiedAt: approved ? now : null,
                now,
              });
              await lease.checkpoint('remote');
              await deps.kybStore.insertAttempt(tx, {
                id: IdFactory.kybAttempt(),
                tenantId: targetTenantId,
                kybId: row.id as KybId,
                attemptType: approved ? 'ADMIN_APPROVE' : 'ADMIN_REJECT',
                checkStatus: approved ? 'PASSED' : 'FAILED',
                idempotencyKey: input.idempotencyKey,
                actorUserId: ctx.userId,
                companyName: row.companyName,
                creditCode: row.creditCode,
                legalPersonName: row.legalPersonName,
                licenseFileId: row.licenseFileId,
                reason: input.reviewNote?.trim() ?? null,
              });
              await lease.checkpoint('remote');
              await deps.kybStore.writeAuditLog(tx, {
                tenantId: targetTenantId,
                actorUserId: ctx.userId,
                action: approved ? 'kyb.admin_approve' : 'kyb.admin_reject',
                targetId: row.id as KybId,
                traceId: ctx.traceId,
                clientIp: ctx.clientIp ?? null,
                beforeSnapshot: { status: current.status },
                afterSnapshot: { status: row.status, reviewNote: input.reviewNote?.trim() ?? null },
              });
              return row;
            });
          } catch (err) {
            mapKybUniqueConstraintError(err);
          }
        },
      );
    },

    async revokeKyb(ctx, kybId, input) {
      const target = await findByIdOrThrow(kybId);
      const targetTenantId = target.tenantId as TenantId;

      return deps.lock.withLock(
        {
          autoRenew: true,
          target: { scope: 'tenant', tenantId: targetTenantId, resource: KYB_MUTATE_LOCK_RESOURCE },
          ttlMs: ADMIN_MUTATE_LOCK_TTL_MS,
          conflictMessage: '该企业实名认证正在处理中，请稍后重试',
          traceId: ctx.traceId,
        },
        async (lease) => {
          const now = nowFn();
          await lease.checkpoint('remote');
          return deps.kybStore.runInPlatformTx(async (tx) => {
            await lease.checkpoint('remote');
            const hit = await deps.kybStore.findNonErrorAttemptByIdempotencyKey(tx, targetTenantId, input.idempotencyKey);
            await lease.checkpoint('remote');
            const current = await deps.kybStore.findByIdPlatform(tx, kybId);
            if (!current) throw AppError.notFound('企业实名认证档案不存在');
            if (hit) return current;
            if (current.status !== 'APPROVED') {
              throw AppError.conflict('仅已认证通过的档案允许执行合规撤销', 'KYB_INVALID_STATE');
            }

            await lease.checkpoint('remote');
            const quota = await deps.kybStore.getTenantKybQuota(tx, targetTenantId);
            const nextAttempts = input.resetFreeAttempts ? KYB_DEFAULT_FREE_ATTEMPTS : quota.remainingFreeAttempts;
            await lease.checkpoint('remote');
            const row = await deps.kybStore.updateVerificationByIdAndSyncTenant(tx, {
              ...current,
              id: current.id as KybId,
              tenantId: targetTenantId,
              licenseFileId: current.licenseFileId as FileId,
              reviewedBy: current.reviewedBy as TenantContext['userId'] | null,
              status: 'REVOKED',
              remainingFreeAttempts: nextAttempts,
              revokedAt: now,
              revokedReason: input.reason.trim(),
              now,
            });
            await lease.checkpoint('remote');
            await deps.kybStore.insertAttempt(tx, {
              id: IdFactory.kybAttempt(),
              tenantId: targetTenantId,
              kybId: row.id as KybId,
              attemptType: 'ADMIN_REVOKE',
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
              tenantId: targetTenantId,
              actorUserId: ctx.userId,
              action: 'kyb.admin_revoke',
              targetId: row.id as KybId,
              traceId: ctx.traceId,
              clientIp: ctx.clientIp ?? null,
              beforeSnapshot: { status: current.status, remainingFreeAttempts: current.remainingFreeAttempts },
              afterSnapshot: {
                status: 'REVOKED',
                remainingFreeAttempts: nextAttempts,
                resetFreeAttempts: Boolean(input.resetFreeAttempts),
                reason: input.reason.trim(),
              },
            });
            return row;
          });
        },
      );
    },
  };
}
