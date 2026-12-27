import {
  auditRepository,
  kybRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AnyDbTx,
  type InsertKybAttemptInput,
  type KybAttemptRow,
  type KybVerificationRow,
  type LingShuDb,
  type ListAdminKybFilter,
  type PlatformTx,
  type SaveKybVerificationInput,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  type KybAttemptType,
  type KybId,
  type KybStatus,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';

function getPgUniqueConstraint(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } };
  if (rec.code === '23505') return typeof rec.constraint === 'string' ? rec.constraint : '';
  if (rec.cause?.code === '23505') return typeof rec.cause.constraint === 'string' ? rec.cause.constraint : '';
  return null;
}

/** 将 KYB 核心部分唯一索引冲突安全映射为领域错误码 */
export function mapKybUniqueConstraintError(err: unknown): never {
  const constraint = getPgUniqueConstraint(err);
  if (constraint === 'uq_kyb_verifications_approved_credit_code') {
    throw AppError.conflict('该统一社会信用代码已被其他企业完成实名认证', 'KYB_CREDIT_CODE_OCCUPIED');
  }
  if (constraint === 'uq_kyb_verifications_active_tenant') {
    throw AppError.conflict('当前企业已有生效中或待审核的认证单据，请勿重复提交', 'KYB_INVALID_STATE');
  }
  if (constraint === 'uq_kyb_attempts_face_session') {
    throw AppError.of({
      code: 'KYB_FACE_SESSION_INVALID',
      httpStatus: 422,
      message: '该人脸核身会话已被使用，请重新发起人脸核验',
    });
  }
  throw err;
}

export interface KybAuditInput {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetId: KybId;
  readonly traceId: TraceId;
  readonly clientIp?: string | null;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
}

/** KYB 唯一真实 PG16 存储封装（严禁新增 in-memory 假实现） */
export interface KybStore {
  runInTenantTx<T>(tenantId: TenantId, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  runInPlatformTx<T>(fn: (tx: PlatformTx) => Promise<T>): Promise<T>;
  findByTenant(tx: TenantTx, tenantId: TenantId): Promise<KybVerificationRow | null>;
  listByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<KybVerificationRow[]>;
  getTenantKybQuota(tx: AnyDbTx, tenantId: TenantId): Promise<{ kybStatus: KybStatus; remainingFreeAttempts: number }>;
  findByIdPlatform(tx: PlatformTx, kybId: KybId): Promise<KybVerificationRow | null>;
  isCreditCodeOccupiedByOtherTenant(creditCode: string, excludeTenantId: TenantId): Promise<boolean>;
  createVerificationAndSyncTenant(tx: TenantTx, input: SaveKybVerificationInput): Promise<KybVerificationRow>;
  updateVerificationByIdAndSyncTenant(tx: AnyDbTx, input: SaveKybVerificationInput): Promise<KybVerificationRow>;
  insertAttempt(tx: AnyDbTx, input: InsertKybAttemptInput): Promise<KybAttemptRow>;
  findNonErrorAttemptByIdempotencyKey(tx: AnyDbTx, tenantId: TenantId, idempotencyKey: string): Promise<KybAttemptRow | null>;
  findLatestAttemptByType(tx: TenantTx, tenantId: TenantId, attemptType: KybAttemptType): Promise<KybAttemptRow | null>;
  listAttemptsByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<KybAttemptRow[]>;
  listAdminPagedPlatform(tx: PlatformTx, filter: ListAdminKybFilter): Promise<{ items: KybVerificationRow[]; total: number }>;
  writeAuditLog(tx: AnyDbTx, input: KybAuditInput): Promise<void>;
}

export function createPgKybStore(db: LingShuDb): KybStore {
  return {
    runInTenantTx: (tenantId, fn) => withTenantTransaction(db, tenantId, fn),
    runInPlatformTx: (fn) => withPlatformAdminTransaction(db, fn),
    findByTenant: (tx, tenantId) => kybRepository.findByTenant(tx, tenantId),
    listByTenant: (tx, tenantId) => kybRepository.listByTenant(tx, tenantId),
    getTenantKybQuota: (tx, tenantId) => kybRepository.getTenantKybQuota(tx, tenantId),
    findByIdPlatform: (tx, kybId) => kybRepository.findByIdPlatform(tx, kybId),
    isCreditCodeOccupiedByOtherTenant: (creditCode, excludeTenantId) =>
      withPlatformAdminTransaction(db, (tx) =>
        kybRepository.isCreditCodeOccupiedByOtherTenantPlatform(tx, creditCode, excludeTenantId),
      ),
    createVerificationAndSyncTenant: (tx, input) => kybRepository.createVerificationAndSyncTenant(tx, input),
    updateVerificationByIdAndSyncTenant: (tx, input) => kybRepository.updateVerificationByIdAndSyncTenant(tx, input),
    insertAttempt: (tx, input) => kybRepository.insertAttempt(tx, input),
    findNonErrorAttemptByIdempotencyKey: (tx, tenantId, idempotencyKey) =>
      kybRepository.findNonErrorAttemptByIdempotencyKey(tx, tenantId, idempotencyKey),
    findLatestAttemptByType: (tx, tenantId, attemptType) =>
      kybRepository.findLatestAttemptByType(tx, tenantId, attemptType),
    listAttemptsByTenant: (tx, tenantId) => kybRepository.listAttemptsByTenant(tx, tenantId),
    listAdminPagedPlatform: (tx, filter) => kybRepository.listAdminPagedPlatform(tx, filter),
    async writeAuditLog(tx, input) {
      await auditRepository.append(tx, {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: input.action,
        targetType: 'kyb',
        targetId: input.targetId,
        traceId: input.traceId,
        clientIp: input.clientIp ?? null,
        beforeSnapshot: input.beforeSnapshot,
        afterSnapshot: input.afterSnapshot,
      });
    },
  };
}
