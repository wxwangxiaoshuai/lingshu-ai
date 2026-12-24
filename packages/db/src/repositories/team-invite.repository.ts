import { and, count, desc, eq, sql } from 'drizzle-orm';
import {
  AppError,
  type MerchantSubRole,
  type StoreId,
  type TeamInviteId,
  type TeamJoinRequestId,
  type TeamJoinRequestStatus,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb, RawTx, TenantTx } from '../client.js';
import { tenantGuardStorage } from '../tenant-guard.js';
import { stores, teamInvites, teamJoinRequests, tenants, users } from '../schema/tenant.js';
import type { StoreRow } from './store.repository.js';
import type { TenantRow } from './tenant.repository.js';

export type TeamInviteRow = typeof teamInvites.$inferSelect;
export type TeamJoinRequestRow = typeof teamJoinRequests.$inferSelect;

/**
 * 公开受邀页面专用受控窄事务：
 * 严禁从 @lingshu/db 顶层导出，仅允许按精确 token 查询脱敏元信息与写入 PENDING 申请
 */
async function withPublicInviteLookupTransaction<T>(
  db: LingShuDb,
  fn: (tx: RawTx) => Promise<T>,
): Promise<T> {
  return tenantGuardStorage.run({ mode: 'platform' }, () =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.is_platform_admin', 'true', true)`);
      return fn(tx);
    }),
  );
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; cause?: { code?: unknown } };
  return record.code === '23505' || record.cause?.code === '23505';
}

export interface CreateTeamInviteInput {
  readonly id: TeamInviteId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId;
  readonly role: MerchantSubRole;
  readonly token: string;
  readonly expiresAt: Date;
  readonly createdBy: UserId;
  readonly idempotencyKey?: string;
}

export interface CreatePublicJoinRequestInput {
  readonly id: TeamJoinRequestId;
  readonly token: string;
  readonly mobile: string;
  readonly displayName: string;
  readonly passwordHash: string;
}

export interface PublicInviteLookupResult {
  readonly invite: TeamInviteRow;
  readonly tenant: TenantRow | null;
  readonly store: StoreRow | null;
}

/** 团队邀请与加入申请仓储：所有租户侧查询与变更均强制显式绑定 tenantId，不依赖数据库 RLS */
export const teamInviteRepository = {
  async createInvite(tx: TenantTx, input: CreateTeamInviteInput): Promise<TeamInviteRow> {
    const rows = await tx
      .insert(teamInvites)
      .values({
        id: input.id,
        tenantId: input.tenantId,
        storeId: input.storeId,
        role: input.role,
        token: input.token,
        status: 'ACTIVE',
        expiresAt: input.expiresAt,
        createdBy: input.createdBy,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      })
      .returning();
    return rows[0]!;
  },

  async findInviteByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<TeamInviteRow | null> {
    const rows = await tx
      .select()
      .from(teamInvites)
      .where(and(eq(teamInvites.tenantId, tenantId), eq(teamInvites.idempotencyKey, idempotencyKey)))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 会话脱敏只读取凭证，不加载邀请详情或统计申请。 */
  async listRedactionKeys(tx: TenantTx, tenantId: TenantId) {
    return tx.select({ invite: { id: teamInvites.id, token: teamInvites.token } })
      .from(teamInvites).where(eq(teamInvites.tenantId, tenantId));
  },

  async listInvitesByTenant(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<Array<{ invite: TeamInviteRow; requestCount: number }>> {
    const [inviteRows, reqRows] = await Promise.all([
      tx
        .select()
        .from(teamInvites)
        .where(eq(teamInvites.tenantId, tenantId))
        .orderBy(desc(teamInvites.createdAt)),
      tx
        .select({
          inviteId: teamJoinRequests.inviteId,
          cnt: count(),
        })
        .from(teamJoinRequests)
        .where(eq(teamJoinRequests.tenantId, tenantId))
        .groupBy(teamJoinRequests.inviteId),
    ]);

    const countMap = new Map<string, number>();
    for (const r of reqRows) {
      countMap.set(r.inviteId, Number(r.cnt ?? 0));
    }
    return inviteRows.map((invite) => ({
      invite,
      requestCount: countMap.get(invite.id) ?? 0,
    }));
  },

  async findInviteById(
    tx: TenantTx,
    tenantId: TenantId,
    inviteId: TeamInviteId,
  ): Promise<TeamInviteRow | null> {
    const rows = await tx
      .select()
      .from(teamInvites)
      .where(and(eq(teamInvites.tenantId, tenantId), eq(teamInvites.id, inviteId)))
      .limit(1);
    return rows[0] ?? null;
  },

  async revokeInvite(
    tx: TenantTx,
    tenantId: TenantId,
    inviteId: TeamInviteId,
  ): Promise<TeamInviteRow | null> {
    const now = new Date();
    const rows = await tx
      .update(teamInvites)
      .set({
        status: 'REVOKED',
        revokedAt: now,
        updatedAt: now,
      })
      .where(and(eq(teamInvites.tenantId, tenantId), eq(teamInvites.id, inviteId)))
      .returning();
    return rows[0] ?? null;
  },

  async listJoinRequestsByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    statusFilter: 'PENDING' | 'ALL',
  ): Promise<TeamJoinRequestRow[]> {
    if (statusFilter === 'PENDING') {
      return tx
        .select()
        .from(teamJoinRequests)
        .where(and(eq(teamJoinRequests.tenantId, tenantId), eq(teamJoinRequests.status, 'PENDING')))
        .orderBy(desc(teamJoinRequests.createdAt));
    }
    return tx
      .select()
      .from(teamJoinRequests)
      .where(eq(teamJoinRequests.tenantId, tenantId))
      .orderBy(desc(teamJoinRequests.createdAt));
  },

  async countPendingJoinRequests(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const rows = await tx
      .select({ value: count() })
      .from(teamJoinRequests)
      .where(and(eq(teamJoinRequests.tenantId, tenantId), eq(teamJoinRequests.status, 'PENDING')));
    return Number(rows[0]?.value ?? 0);
  },

  async findJoinRequestByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    requestId: TeamJoinRequestId,
  ): Promise<TeamJoinRequestRow | null> {
    const rows = await tx
      .select()
      .from(teamJoinRequests)
      .where(and(eq(teamJoinRequests.tenantId, tenantId), eq(teamJoinRequests.id, requestId)))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async markJoinRequestApproved(
    tx: TenantTx,
    tenantId: TenantId,
    requestId: TeamJoinRequestId,
    input: {
      role: MerchantSubRole;
      storeId: StoreId;
      reviewedBy: UserId;
      createdUserId: UserId;
    },
  ): Promise<TeamJoinRequestRow | null> {
    const now = new Date();
    const rows = await tx
      .update(teamJoinRequests)
      .set({
        status: 'APPROVED' satisfies TeamJoinRequestStatus,
        role: input.role,
        storeId: input.storeId,
        reviewedBy: input.reviewedBy,
        reviewedAt: now,
        createdUserId: input.createdUserId,
        updatedAt: now,
      })
      .where(
        and(
          eq(teamJoinRequests.tenantId, tenantId),
          eq(teamJoinRequests.id, requestId),
          eq(teamJoinRequests.status, 'PENDING'),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async markJoinRequestRejected(
    tx: TenantTx,
    tenantId: TenantId,
    requestId: TeamJoinRequestId,
    input: { reviewedBy: UserId; rejectReason?: string },
  ): Promise<TeamJoinRequestRow | null> {
    const now = new Date();
    const rows = await tx
      .update(teamJoinRequests)
      .set({
        status: 'REJECTED' satisfies TeamJoinRequestStatus,
        reviewedBy: input.reviewedBy,
        reviewedAt: now,
        rejectReason: input.rejectReason ?? null,
        updatedAt: now,
      })
      .where(
        and(
          eq(teamJoinRequests.tenantId, tenantId),
          eq(teamJoinRequests.id, requestId),
          eq(teamJoinRequests.status, 'PENDING'),
        ),
      )
      .returning();
    return rows[0] ?? null;
  },

  async findPublicInviteByToken(db: LingShuDb, token: string): Promise<PublicInviteLookupResult | null> {
    return withPublicInviteLookupTransaction(db, async (tx) => {
      const rows = await tx
        .select({
          invite: teamInvites,
          tenant: tenants,
          store: stores,
        })
        .from(teamInvites)
        .leftJoin(tenants, eq(teamInvites.tenantId, tenants.id))
        .leftJoin(stores, eq(teamInvites.storeId, stores.id))
        .where(eq(teamInvites.token, token))
        .limit(1);
      const first = rows[0];
      if (!first) return null;
      return {
        invite: first.invite,
        tenant: first.tenant,
        store: first.store,
      };
    });
  },

  async createPublicJoinRequest(
    db: LingShuDb,
    input: CreatePublicJoinRequestInput,
  ): Promise<TeamJoinRequestRow> {
    try {
      return await withPublicInviteLookupTransaction(db, async (tx) => {
        const rows = await tx
          .select({
            invite: teamInvites,
            tenant: tenants,
            store: stores,
          })
          .from(teamInvites)
          .leftJoin(tenants, eq(teamInvites.tenantId, tenants.id))
          .leftJoin(stores, eq(teamInvites.storeId, stores.id))
          .where(eq(teamInvites.token, input.token))
          .limit(1);

        const found = rows[0];
        const now = new Date();
        if (
          !found ||
          found.invite.status !== 'ACTIVE' ||
          found.invite.expiresAt.getTime() <= now.getTime() ||
          !found.tenant ||
          found.tenant.deletedAt !== null ||
          found.tenant.status === 'ARCHIVED' ||
          found.tenant.isFrozen ||
          found.tenant.status === 'FROZEN_READONLY' ||
          !found.store ||
          found.store.deletedAt !== null ||
          found.store.status !== 'ACTIVE'
        ) {
          throw AppError.of({
            code: 'INVITE_INVALID_OR_EXPIRED',
            httpStatus: 410,
            message: '邀请链接已失效，请联系企业主理人重新获取',
          });
        }

        const existingUser = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.mobile, input.mobile))
          .limit(1);
        if (existingUser.length > 0) {
          throw AppError.conflict('该手机号已注册，暂不支持重复加入，请联系企业主理人或平台客服处理。');
        }

        const [created] = await tx
          .insert(teamJoinRequests)
          .values({
            id: input.id,
            tenantId: found.invite.tenantId,
            inviteId: found.invite.id,
            storeId: found.invite.storeId,
            role: found.invite.role,
            mobile: input.mobile,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            status: 'PENDING',
          })
          .returning();

        return created!;
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (isPgUniqueViolation(err)) {
        throw AppError.conflict('该手机号已提交过加入申请，请耐心等待企业主理人审核', 'JOIN_REQUEST_DUPLICATE');
      }
      throw err;
    }
  },
};
