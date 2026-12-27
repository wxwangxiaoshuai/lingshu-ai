import { randomBytes } from 'node:crypto';
import {
  AppError,
  USER_ROLE_LABELS,
  type Logger,
  type MerchantSubRole,
  type StoreId,
  type TeamInviteId,
  type TeamInviteStatus,
  type TeamJoinRequestId,
  type TeamJoinRequestStatus,
  type TenantContext,
  type TraceId,
} from '@lingshu/shared';
import { hashPassword, isStrongPassword } from '../infra/security/password.js';
import {
  maskMobile,
  type SmsProviderPort,
  type SmsVerificationServicePort,
} from '../infra/sms/sms.port.js';
import type { LingShuDb } from '@lingshu/db';
import { recordOrgAudit, type OrgAuditOptions } from './org-audit.js';
import { isPgUniqueViolation, toMaskedMemberDto } from './domain/team.rules.js';
import type {
  TeamDataStorePort,
  TeamInviteEntity,
  TeamJoinRequestEntity,
  TeamMemberDto,
} from './domain/team.types.js';

export interface TeamInviteDto {
  readonly id: TeamInviteId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly token: string;
  readonly invitePath: string;
  readonly status: TeamInviteStatus;
  readonly expiresAt: string;
  readonly requestCount: number;
  readonly createdAt: string;
}

export interface TeamJoinRequestDto {
  readonly id: TeamJoinRequestId;
  readonly inviteId: TeamInviteId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly mobile: string;
  readonly displayName: string;
  readonly status: TeamJoinRequestStatus;
  readonly rejectReason: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface PublicInviteMetaDto {
  readonly tenantName: string;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly expiresAt: string;
}

function computeInviteStatus(entity: TeamInviteEntity, now = new Date()): TeamInviteStatus {
  if (entity.persistedStatus === 'REVOKED') return 'REVOKED';
  if (entity.expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'ACTIVE';
}

function toInviteDto(entity: TeamInviteEntity): TeamInviteDto {
  return {
    id: entity.id,
    storeId: entity.storeId,
    storeName: entity.storeName,
    role: entity.role,
    roleLabel: USER_ROLE_LABELS[entity.role],
    token: entity.token,
    invitePath: `/invite/${entity.token}`,
    status: computeInviteStatus(entity),
    expiresAt: entity.expiresAt.toISOString(),
    requestCount: entity.requestCount,
    createdAt: entity.createdAt.toISOString(),
  };
}

function toJoinRequestDto(entity: TeamJoinRequestEntity): TeamJoinRequestDto {
  return {
    id: entity.id,
    inviteId: entity.inviteId,
    storeId: entity.storeId,
    storeName: entity.storeName,
    role: entity.role,
    roleLabel: USER_ROLE_LABELS[entity.role],
    mobile: maskMobile(entity.mobile),
    displayName: entity.displayName,
    status: entity.status,
    rejectReason: entity.rejectReason,
    reviewedAt: entity.reviewedAt ? entity.reviewedAt.toISOString() : null,
    createdAt: entity.createdAt.toISOString(),
  };
}

export function createInviteService(deps: {
  teamStore: TeamDataStorePort;
  smsService?: SmsVerificationServicePort;
  smsProvider: SmsProviderPort;
  logger: Logger;
  db?: LingShuDb;
}) {
  return {
    async listInvites(ctx: TenantContext): Promise<{ items: TeamInviteDto[] }> {
      const rows = await deps.teamStore.listInvites(ctx.tenantId);
      return { items: rows.map(toInviteDto) };
    },

    async createInvite(
      ctx: TenantContext,
      input: { role: MerchantSubRole; storeId: StoreId; expiresInHours?: number; idempotencyKey?: string },
      opts?: OrgAuditOptions,
    ): Promise<{ invite: TeamInviteDto; invitePath: string }> {
      const readByKey = async (key: string) => {
        if (!deps.teamStore.findInviteByIdempotencyKey) return null;
        const existing = await deps.teamStore.findInviteByIdempotencyKey(ctx.tenantId, key);
        if (!existing) return null;
        const dto = toInviteDto(existing);
        return { invite: dto, invitePath: dto.invitePath };
      };

      if (input.idempotencyKey) {
        const replay = await readByKey(input.idempotencyKey);
        if (replay) return replay;
      }
      // 幂等重放已在上方返回，下面只在首次创建成功后记审计。

      const hours = input.expiresInHours ?? 168;
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + hours * 3600 * 1000);

      let created: TeamInviteEntity;
      try {
        created = await deps.teamStore.createInvite(ctx.tenantId, {
          storeId: input.storeId,
          role: input.role,
          token,
          expiresAt,
          createdBy: ctx.userId,
          idempotencyKey: input.idempotencyKey,
        });
      } catch (err) {
        // 并发写入命中唯一索引 (tenant_id, idempotency_key) 冲突时，待插入事务回滚后回读原邀请
        if (input.idempotencyKey && isPgUniqueViolation(err)) {
          const raced = await readByKey(input.idempotencyKey);
          if (raced) return raced;
        }
        throw err;
      }

      const dto = toInviteDto(created);
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.invite.created',
        targetType: 'team_invite',
        targetId: dto.id,
        afterSnapshot: { role: input.role, storeId: input.storeId },
      });
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, inviteId: dto.id, role: input.role },
        '主理人生成团队邀请链接成功',
      );
      return { invite: dto, invitePath: dto.invitePath };
    },

    async revokeInvite(ctx: TenantContext, inviteId: TeamInviteId, opts?: OrgAuditOptions): Promise<{ invite: TeamInviteDto }> {
      const revoked = await deps.teamStore.revokeInvite(ctx.tenantId, inviteId);
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.invite.revoked',
        targetType: 'team_invite',
        targetId: inviteId,
      });
      return { invite: toInviteDto(revoked) };
    },

    async listJoinRequests(
      ctx: TenantContext,
      statusFilter: 'PENDING' | 'ALL',
    ): Promise<{ items: TeamJoinRequestDto[]; pendingCount: number }> {
      const res = await deps.teamStore.listJoinRequests(ctx.tenantId, statusFilter);
      return {
        items: res.items.map(toJoinRequestDto),
        pendingCount: res.pendingCount,
      };
    },

    async approveJoinRequest(
      ctx: TenantContext,
      requestId: TeamJoinRequestId,
      override?: { role?: MerchantSubRole; storeId?: StoreId },
      opts?: OrgAuditOptions,
    ): Promise<{ member: TeamMemberDto; smsSent: boolean }> {
      const approved = await deps.teamStore.approveJoinRequestAtomic(ctx.tenantId, {
        requestId,
        reviewerUserId: ctx.userId,
        overrideRole: override?.role,
        overrideStoreId: override?.storeId,
      });

      let smsSent = true;
      try {
        await deps.smsProvider.sendNotification({
          mobile: approved.mobile,
          templateType: 'join_request_approved',
          params: {
            tenantName: approved.tenantName,
            roleLabel: USER_ROLE_LABELS[approved.role],
          },
          traceId: ctx.traceId,
        });
      } catch {
        smsSent = false;
        deps.logger.error(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, requestId, mobile: maskMobile(approved.mobile) },
          '审批通过通知短信发送失败',
        );
      }

      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, requestId, userId: approved.member.id, smsSent },
        '主理人审批通过入职申请',
      );
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.join.approved',
        targetType: 'team_join_request',
        targetId: requestId,
        afterSnapshot: { userId: approved.member.id },
      });
      return { member: toMaskedMemberDto(approved.member), smsSent };
    },

    async rejectJoinRequest(
      ctx: TenantContext,
      requestId: TeamJoinRequestId,
      rejectReason?: string,
      opts?: OrgAuditOptions,
    ): Promise<{ request: TeamJoinRequestDto }> {
      const rejected = await deps.teamStore.rejectJoinRequest(ctx.tenantId, {
        requestId,
        reviewerUserId: ctx.userId,
        rejectReason,
      });
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.join.rejected',
        targetType: 'team_join_request',
        targetId: requestId,
        afterSnapshot: rejectReason ? { reason: rejectReason } : undefined,
      });
      return { request: toJoinRequestDto(rejected) };
    },

    async getPublicInvite(token: string): Promise<PublicInviteMetaDto> {
      const meta = await deps.teamStore.getPublicInviteByToken(token);
      return {
        tenantName: meta.tenantName,
        storeName: meta.storeName,
        role: meta.role,
        roleLabel: USER_ROLE_LABELS[meta.role],
        expiresAt: meta.expiresAt.toISOString(),
      };
    },

    async submitPublicJoinRequest(input: {
      token: string;
      mobile: string;
      code: string;
      displayName: string;
      password: string;
      traceId: TraceId;
    }): Promise<{ requestId: TeamJoinRequestId; status: 'PENDING' }> {
      if (!isStrongPassword(input.password)) {
        throw AppError.validation({ password: ['密码需为 8~32 位，且同时包含字母和数字'] });
      }
      await deps.teamStore.getPublicInviteByToken(input.token);
      if (!deps.smsService) {
        throw AppError.internal('短信验证服务未装配');
      }
      await deps.smsService.verifyAndConsumeCode({
        mobile: input.mobile,
        scene: 'invite_join',
        code: input.code,
      });

      const passwordHash = await hashPassword(input.password);
      const res = await deps.teamStore.createPublicJoinRequest({
        token: input.token,
        mobile: input.mobile,
        displayName: input.displayName,
        passwordHash,
      });

      deps.logger.info(
        { traceId: input.traceId, requestId: res.requestId, mobile: maskMobile(input.mobile) },
        '受邀员工已提交加入申请',
      );
      return res;
    },
  };
}

export type InviteService = ReturnType<typeof createInviteService>;
