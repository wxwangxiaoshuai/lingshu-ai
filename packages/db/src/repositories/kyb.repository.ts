import { and, count, desc, eq, ilike, ne, type SQL } from 'drizzle-orm';
import type {
  FileId,
  KybAttemptId,
  KybAttemptType,
  KybCheckStatus,
  KybEntityType,
  KybId,
  KybStatus,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { kybVerificationAttempts, kybVerifications, tenants } from '../schema/tenant.js';

export type KybVerificationRow = typeof kybVerifications.$inferSelect;
export type KybAttemptRow = typeof kybVerificationAttempts.$inferSelect;

export interface SaveKybVerificationInput {
  readonly id: KybId;
  readonly tenantId: TenantId;
  readonly entityType: KybEntityType;
  readonly verificationMethod: string;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdMasked: string;
  readonly legalPersonIdHash: string;
  readonly licenseFileId: FileId;
  readonly supplementFileIds: readonly string[];
  readonly appealNote: string | null;
  readonly aliyunCheckStatus: KybCheckStatus;
  readonly huiyanCheckStatus: KybCheckStatus;
  readonly status: KybStatus;
  readonly remainingFreeAttempts: number;
  readonly rejectReason: string | null;
  readonly reviewedBy: UserId | null;
  readonly reviewedAt: Date | null;
  readonly verifiedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly revokedReason: string | null;
  readonly now: Date;
}

export interface InsertKybAttemptInput {
  readonly id: KybAttemptId;
  readonly tenantId: TenantId;
  /** 未建单据前触发上游 503 故障时为 null，杜绝孤儿 kyb_id */
  readonly kybId: KybId | null;
  readonly attemptType: KybAttemptType;
  readonly checkStatus: KybCheckStatus;
  readonly idempotencyKey: string | null;
  readonly actorUserId: UserId;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly licenseFileId: string;
  readonly enterpriseProvider?: string | null;
  readonly faceProvider?: string | null;
  readonly faceSessionId?: string | null;
  readonly reason?: string | null;
  readonly providerMeta?: Record<string, unknown>;
}

export interface ListAdminKybFilter {
  readonly tenantId?: TenantId;
  readonly status?: KybStatus;
  readonly companyName?: string;
  readonly creditCode?: string;
  readonly page: number;
  readonly pageSize: number;
}

export const kybRepository = {
  /** 读取租户最新 1 条认证单据（支持多单据归档，按创建时间倒序取最新） */
  async findByTenant(tx: TenantTx, tenantId: TenantId): Promise<KybVerificationRow | null> {
    const rows = await tx
      .select()
      .from(kybVerifications)
      .where(eq(kybVerifications.tenantId, tenantId))
      .orderBy(desc(kybVerifications.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 读取租户全部历史认证单据（含已撤销/已撤回/已驳回与当前生效单据） */
  async listByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<KybVerificationRow[]> {
    return tx
      .select()
      .from(kybVerifications)
      .where(eq(kybVerifications.tenantId, tenantId))
      .orderBy(desc(kybVerifications.createdAt));
  },

  /** 读取租户级 KYB 状态与剩余免费自动核验额度 */
  async getTenantKybQuota(
    tx: AnyDbTx,
    tenantId: TenantId,
  ): Promise<{ kybStatus: KybStatus; remainingFreeAttempts: number }> {
    const rows = await tx
      .select({
        kybStatus: tenants.kybStatus,
        remainingFreeAttempts: tenants.kybRemainingFreeAttempts,
      })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return rows[0] ?? { kybStatus: 'UNSUBMITTED', remainingFreeAttempts: 2 };
  },

  async findByIdPlatform(tx: PlatformTx, kybId: KybId): Promise<KybVerificationRow | null> {
    const rows = await tx
      .select()
      .from(kybVerifications)
      .where(eq(kybVerifications.id, kybId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 极窄跨租户查重：仅返回布尔值，严禁泄露他租户信息（需在 withPlatformAdminTransaction 内调用） */
  async isCreditCodeOccupiedByOtherTenantPlatform(
    tx: PlatformTx,
    creditCode: string,
    excludeTenantId: TenantId,
  ): Promise<boolean> {
    const rows = await tx
      .select({ id: kybVerifications.id })
      .from(kybVerifications)
      .where(
        and(
          eq(kybVerifications.creditCode, creditCode),
          eq(kybVerifications.status, 'APPROVED'),
          ne(kybVerifications.tenantId, excludeTenantId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /** 新建认证单据并原子同步 tenants.kyb_status 与剩余免费额度（保留历史已撤销/驳回/撤回单据完整归档） */
  async createVerificationAndSyncTenant(
    tx: TenantTx,
    input: SaveKybVerificationInput,
  ): Promise<KybVerificationRow> {
    const rows = await tx
      .insert(kybVerifications)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        entityType: input.entityType,
        verificationMethod: input.verificationMethod,
        companyName: input.companyName,
        creditCode: input.creditCode,
        legalPersonName: input.legalPersonName,
        legalPersonIdMasked: input.legalPersonIdMasked,
        legalPersonIdHash: input.legalPersonIdHash,
        licenseFileId: input.licenseFileId,
        supplementFileIds: [...input.supplementFileIds],
        appealNote: input.appealNote,
        aliyunCheckStatus: input.aliyunCheckStatus,
        huiyanCheckStatus: input.huiyanCheckStatus,
        status: input.status,
        remainingFreeAttempts: input.remainingFreeAttempts,
        rejectReason: input.rejectReason,
        reviewedBy: input.reviewedBy,
        reviewedAt: input.reviewedAt,
        verifiedAt: input.verifiedAt,
        revokedAt: input.revokedAt,
        revokedReason: input.revokedReason,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .returning();

    await tx
      .update(tenants)
      .set({
        kybStatus: input.status,
        kybRemainingFreeAttempts: input.remainingFreeAttempts,
        updatedAt: input.now,
      })
      .where(eq(tenants.id, input.tenantId));

    return rows[0]!;
  },

  /** 按单据 ID 更新现有活跃单据（撤回/解除/管理端审批/管理端撤销）并原子同步 tenants */
  async updateVerificationByIdAndSyncTenant(
    tx: AnyDbTx,
    input: SaveKybVerificationInput,
  ): Promise<KybVerificationRow> {
    const rows = await tx
      .update(kybVerifications)
      .set({
        entityType: input.entityType,
        verificationMethod: input.verificationMethod,
        companyName: input.companyName,
        creditCode: input.creditCode,
        legalPersonName: input.legalPersonName,
        legalPersonIdMasked: input.legalPersonIdMasked,
        legalPersonIdHash: input.legalPersonIdHash,
        licenseFileId: input.licenseFileId,
        supplementFileIds: [...input.supplementFileIds],
        appealNote: input.appealNote,
        aliyunCheckStatus: input.aliyunCheckStatus,
        huiyanCheckStatus: input.huiyanCheckStatus,
        status: input.status,
        remainingFreeAttempts: input.remainingFreeAttempts,
        rejectReason: input.rejectReason,
        reviewedBy: input.reviewedBy,
        reviewedAt: input.reviewedAt,
        verifiedAt: input.verifiedAt,
        revokedAt: input.revokedAt,
        revokedReason: input.revokedReason,
        updatedAt: input.now,
      })
      .where(and(eq(kybVerifications.id, input.id), eq(kybVerifications.tenantId, input.tenantId)))
      .returning();

    await tx
      .update(tenants)
      .set({
        kybStatus: input.status,
        kybRemainingFreeAttempts: input.remainingFreeAttempts,
        updatedAt: input.now,
      })
      .where(eq(tenants.id, input.tenantId));

    return rows[0]!;
  },

  async insertAttempt(tx: AnyDbTx, input: InsertKybAttemptInput): Promise<KybAttemptRow> {
    const rows = await tx
      .insert(kybVerificationAttempts)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        kybId: input.kybId,
        attemptType: input.attemptType,
        checkStatus: input.checkStatus,
        idempotencyKey: input.idempotencyKey,
        actorUserId: input.actorUserId,
        companyName: input.companyName,
        creditCode: input.creditCode,
        legalPersonName: input.legalPersonName,
        licenseFileId: input.licenseFileId,
        enterpriseProvider: input.enterpriseProvider ?? null,
        faceProvider: input.faceProvider ?? null,
        faceSessionId: input.faceSessionId ?? null,
        reason: input.reason ?? null,
        providerMeta: input.providerMeta ?? {},
      })
      .returning();
    return rows[0]!;
  },

  async findNonErrorAttemptByIdempotencyKey(
    tx: AnyDbTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<KybAttemptRow | null> {
    const rows = await tx
      .select()
      .from(kybVerificationAttempts)
      .where(
        and(
          eq(kybVerificationAttempts.tenantId, tenantId),
          eq(kybVerificationAttempts.idempotencyKey, idempotencyKey),
          ne(kybVerificationAttempts.checkStatus, 'ERROR'),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async findLatestAttemptByType(
    tx: TenantTx,
    tenantId: TenantId,
    attemptType: KybAttemptType,
  ): Promise<KybAttemptRow | null> {
    const rows = await tx
      .select()
      .from(kybVerificationAttempts)
      .where(and(eq(kybVerificationAttempts.tenantId, tenantId), eq(kybVerificationAttempts.attemptType, attemptType)))
      .orderBy(desc(kybVerificationAttempts.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 按租户查询完整 1:N 认证历史（覆盖首次 503、撤销与重新发起等多轮全生命周期记录） */
  async listAttemptsByTenant(tx: AnyDbTx, tenantId: TenantId): Promise<KybAttemptRow[]> {
    return tx
      .select()
      .from(kybVerificationAttempts)
      .where(eq(kybVerificationAttempts.tenantId, tenantId))
      .orderBy(desc(kybVerificationAttempts.createdAt));
  },

  async listAdminPagedPlatform(
    tx: PlatformTx,
    filter: ListAdminKybFilter,
  ): Promise<{ items: KybVerificationRow[]; total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const conditions: SQL[] = [];
    if (filter.tenantId) conditions.push(eq(kybVerifications.tenantId, filter.tenantId));
    if (filter.status) conditions.push(eq(kybVerifications.status, filter.status));
    if (filter.companyName?.trim()) {
      conditions.push(ilike(kybVerifications.companyName, `%${filter.companyName.trim()}%`));
    }
    if (filter.creditCode?.trim()) {
      conditions.push(eq(kybVerifications.creditCode, filter.creditCode.trim().toUpperCase()));
    }
    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [items, totalRows] = await Promise.all([
      tx
        .select()
        .from(kybVerifications)
        .where(whereClause)
        .orderBy(desc(kybVerifications.updatedAt))
        .limit(filter.pageSize)
        .offset(offset),
      tx.select({ total: count() }).from(kybVerifications).where(whereClause),
    ]);

    return { items, total: Number(totalRows[0]?.total ?? 0) };
  },
};
