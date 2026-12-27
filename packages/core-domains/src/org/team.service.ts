import {
  USER_ROLE_LABELS,
  type Logger,
  type MerchantSubRole,
  type StoreId,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import { generateReadableInitialPassword, hashPassword } from '../infra/security/password.js';
import type { LingShuDb } from '@lingshu/db';
import type { SessionStorePort } from '../infra/session/session.store.js';
import { recordOrgAudit, type OrgAuditOptions } from './org-audit.js';
import { maskMobile, type SmsProviderPort } from '../infra/sms/sms.port.js';
import { toMaskedMemberDto } from './domain/team.rules.js';
import type {
  TeamDataStorePort,
  TeamMemberDto,
  TeamMembersFilter,
} from './domain/team.types.js';

export type { TeamMemberDto } from './domain/team.types.js';

export function createTeamService(deps: {
  teamStore: TeamDataStorePort;
  sessionStore: SessionStorePort;
  smsProvider: SmsProviderPort;
  logger: Logger;
  db?: LingShuDb;
}) {
  return {
    async listMembers(
      ctx: TenantContext,
      filter: TeamMembersFilter,
    ): Promise<{
      items: TeamMemberDto[];
      pendingJoinRequestCount: number;
    }> {
      const res = await deps.teamStore.listMembers(ctx.tenantId, filter);
      return {
        items: res.items.map(toMaskedMemberDto),
        pendingJoinRequestCount: res.pendingJoinRequestCount,
      };
    },

    async createMemberDirect(
      ctx: TenantContext,
      input: { mobile: string; displayName: string; role: MerchantSubRole; storeId: StoreId },
      opts?: OrgAuditOptions,
    ): Promise<{ member: TeamMemberDto; smsSent: boolean }> {
      const plainPassword = generateReadableInitialPassword(10);
      const passwordHash = await hashPassword(plainPassword);

      const created = await deps.teamStore.createSubAccountAtomic(ctx.tenantId, { ...input, passwordHash },
          { actorUserId: ctx.userId, traceId: ctx.traceId, clientIp: ctx.clientIp ?? null });

      let smsSent = true;
      try {
        await deps.smsProvider.sendNotification({
          mobile: input.mobile,
          templateType: 'member_created',
          params: {
            tenantName: created.tenantName,
            roleLabel: USER_ROLE_LABELS[input.role],
            password: plainPassword,
          },
          traceId: ctx.traceId,
        });
      } catch {
        smsSent = false;
        deps.logger.error(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: created.member.id, mobile: maskMobile(input.mobile) },
          '新成员初始密码短信发送失败（已隐藏明文）',
        );
      }

      await created.recordDelivery?.(smsSent).catch(() => {
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId }, '短信结果未能登记，保留待确认状态');
      });
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId: created.member.id, role: input.role, smsSent },
        '主理人直接创建子账号成功',
      );
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.member.created',
        targetType: 'user',
        targetId: created.member.id,
        afterSnapshot: { displayName: created.member.displayName, role: input.role },
      });
      return { member: toMaskedMemberDto(created.member), smsSent };
    },

    async updateMember(
      ctx: TenantContext,
      userId: UserId,
      input: { displayName?: string; role?: MerchantSubRole; storeId?: StoreId },
      opts?: OrgAuditOptions,
    ): Promise<{ member: TeamMemberDto; revokedSessions: number }> {
      const res = await deps.teamStore.updateSubAccount(ctx.tenantId, userId, input);
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.member.updated',
        targetType: 'user',
        targetId: userId,
        afterSnapshot: { displayName: res.member.displayName, role: res.member.role },
      });
      const revokedSessions = res.shouldRevokeSessions
        ? await deps.sessionStore.revokeUserSessions('merchant', userId)
        : 0;
      return { member: toMaskedMemberDto(res.member), revokedSessions };
    },

    async disableMember(
      ctx: TenantContext,
      userId: UserId,
      opts?: OrgAuditOptions,
    ): Promise<{ member: TeamMemberDto; revokedSessions: number }> {
      const updated = await deps.teamStore.disableSubAccount(ctx.tenantId, userId);
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.member.disabled',
        targetType: 'user',
        targetId: userId,
        afterSnapshot: { displayName: updated.displayName, status: updated.status },
      });
      const revokedSessions = await deps.sessionStore.revokeUserSessions('merchant', userId);
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId, revokedSessions },
        '主理人已停用子账号并强踢在线会话',
      );
      return { member: toMaskedMemberDto(updated), revokedSessions };
    },

    async enableMember(ctx: TenantContext, userId: UserId, opts?: OrgAuditOptions): Promise<{ member: TeamMemberDto }> {
      const updated = await deps.teamStore.enableSubAccountAtomic(ctx.tenantId, userId);
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.member.enabled',
        targetType: 'user',
        targetId: userId,
        afterSnapshot: { displayName: updated.displayName, status: updated.status },
      });
      return { member: toMaskedMemberDto(updated) };
    },

    async resetMemberPassword(
      ctx: TenantContext,
      userId: UserId,
      opts?: OrgAuditOptions,
    ): Promise<{ userId: UserId; smsSent: boolean; revokedSessions: number }> {
      const plainPassword = generateReadableInitialPassword(10);
      const passwordHash = await hashPassword(plainPassword);
      const res = await deps.teamStore.resetSubAccountPassword(ctx.tenantId, userId, passwordHash,
        { actorUserId: ctx.userId, traceId: ctx.traceId, clientIp: ctx.clientIp ?? null });
      const revokedSessions = await deps.sessionStore.revokeUserSessions('merchant', userId).catch(() => {
        // 新凭据已提交，旧会话被版本校验拒绝。缓存清除失败也要发送本次通知。
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId, userId }, '旧会话缓存清理失败');
        return 0;
      });

      let smsSent = true;
      try {
        await deps.smsProvider.sendNotification({
          mobile: res.mobile,
          templateType: 'password_reset',
          params: { password: plainPassword },
          traceId: ctx.traceId,
        });
      } catch {
        smsSent = false;
        deps.logger.error(
          { traceId: ctx.traceId, tenantId: ctx.tenantId, userId, mobile: maskMobile(res.mobile) },
          '成员重置密码通知短信发送失败（已隐藏明文）',
        );
      }

      await res.recordDelivery?.(smsSent).catch(() => {
        deps.logger.warn({ traceId: ctx.traceId, tenantId: ctx.tenantId }, '短信结果未能登记，保留待确认状态');
      });
      deps.logger.info(
        { traceId: ctx.traceId, tenantId: ctx.tenantId, userId, smsSent, revokedSessions },
        '主理人已重置子账号密码并强踢旧会话',
      );
      await recordOrgAudit(deps.db, ctx, opts, {
        action: 'team.member.password_reset',
        targetType: 'user',
        targetId: userId,
        afterSnapshot: { userId },
      });
      return { userId, smsSent, revokedSessions };
    },
  };
}

export type TeamService = ReturnType<typeof createTeamService>;
