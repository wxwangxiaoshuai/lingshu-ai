import {
  AppError,
  PagedResult,
  TENANT_INDUSTRY_LABELS,
  USER_ROLE_LABELS,
  type Logger,
  type PlanCode,
  type StoreId,
  type StoreStatus,
  type TenantContext,
  type TenantId,
  type TenantIndustry,
  type TenantStatus,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type { SessionStorePort } from '../../infra/session.store.js';
import { maskMobile } from '../../infra/sms.port.js';
import type { AdminTenantDataStorePort, AdminTenantListFilter } from './admin-tenant.store.js';

export interface AdminTenantSummaryDto {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly industryCode: string;
  readonly ownerMobile: string | null;
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: string | null;
  readonly frozenReason: string | null;
  readonly storeCount: number;
  readonly memberCount: number;
  readonly creditBalance: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt: string;
}

export interface AdminTenantDetailDto {
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly industryCode: string;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: string | null;
    readonly frozenReason: string | null;
    readonly createdAt: string;
  };
  readonly quota: {
    readonly planCode: PlanCode;
    readonly planName: string;
    readonly maxStores: number;
    readonly maxSubAccounts: number;
    readonly maxDesktopNodes: number;
    readonly maxSocialAccounts: number;
  };
  readonly usage: {
    readonly activeStoreCount: number;
    readonly totalStoreCount: number;
    readonly activeSubAccountCount: number;
    readonly totalMemberCount: number;
  };
  readonly balances: {
    readonly creditPoints: number;
    readonly telecomMicros: number;
  };
  readonly stores: readonly {
    readonly id: StoreId;
    readonly name: string;
    readonly city: string;
    readonly address: string;
    readonly status: StoreStatus;
    readonly createdAt: string;
  }[];
  readonly members: readonly {
    readonly id: UserId;
    readonly displayName: string;
    readonly mobile: string;
    readonly role: UserRole;
    readonly roleLabel: string;
    readonly storeId: StoreId | null;
    readonly storeName: string | null;
    readonly status: UserStatus;
    readonly createdAt: string;
  }[];
}

function formatIndustryLabel(industry: string): string {
  return TENANT_INDUSTRY_LABELS[industry as TenantIndustry] ?? industry;
}

export function createAdminTenantService(deps: {
  adminTenantStore: AdminTenantDataStorePort;
  sessionStore: SessionStorePort;
  logger: Logger;
}) {
  return {
    async listTenants(filter: AdminTenantListFilter): Promise<PagedResult<AdminTenantSummaryDto>> {
      const { items, total } = await deps.adminTenantStore.listTenantsFiltered(filter);
      const summaries: AdminTenantSummaryDto[] = items.map((t) => ({
        id: t.id,
        name: t.name,
        industry: formatIndustryLabel(t.industry),
        industryCode: t.industry,
        ownerMobile: t.ownerMobile ? maskMobile(t.ownerMobile) : null,
        planCode: t.quota.planCode,
        planName: t.quota.planName,
        status: t.status,
        isFrozen: t.isFrozen,
        frozenAt: t.frozenAt ? t.frozenAt.toISOString() : null,
        frozenReason: t.frozenReason,
        storeCount: t.storeCount,
        memberCount: t.memberCount,
        creditBalance: t.creditBalance,
        telecomBalanceMicros: t.telecomBalanceMicros,
        createdAt: t.createdAt.toISOString(),
      }));

      return PagedResult.of(summaries, {
        page: filter.page,
        pageSize: filter.pageSize,
        total,
      });
    },

    async getTenantDetail(tenantId: TenantId): Promise<AdminTenantDetailDto> {
      const detail = await deps.adminTenantStore.getTenantDetail(tenantId);
      return {
        tenant: {
          id: detail.tenant.id,
          name: detail.tenant.name,
          industry: formatIndustryLabel(detail.tenant.industry),
          industryCode: detail.tenant.industry,
          status: detail.tenant.status,
          isFrozen: detail.tenant.isFrozen,
          frozenAt: detail.tenant.frozenAt ? detail.tenant.frozenAt.toISOString() : null,
          frozenReason: detail.tenant.frozenReason,
          createdAt: detail.tenant.createdAt.toISOString(),
        },
        quota: detail.quota,
        usage: detail.usage,
        balances: detail.balances,
        stores: detail.stores.map((s) => ({
          id: s.id,
          name: s.name,
          city: s.city,
          address: s.address,
          status: s.status,
          createdAt: s.createdAt.toISOString(),
        })),
        members: detail.members.map((m) => ({
          id: m.id,
          displayName: m.displayName,
          mobile: maskMobile(m.mobile),
          role: m.role,
          roleLabel: USER_ROLE_LABELS[m.role],
          storeId: m.storeId,
          storeName: m.storeName,
          status: m.status,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    },

    async freezeTenant(
      actor: TenantContext,
      targetTenantId: TenantId,
      reason: string,
    ): Promise<{
      tenantId: TenantId;
      status: TenantStatus;
      isFrozen: boolean;
      frozenAt: string | null;
      frozenReason: string | null;
      revokedUsers: number;
      revokedSessions: number;
    }> {
      if (targetTenantId === 'tn_platform') {
        throw AppError.forbidden('平台管理租户不允许冻结');
      }

      const res = await deps.adminTenantStore.freezeTenantWithAudit({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        traceId: actor.traceId,
        reason,
      });

      const revokedSessions =
        res.userIds.length > 0
          ? await deps.sessionStore.revokeUsersSessions('merchant', res.userIds)
          : 0;

      deps.logger.info(
        {
          traceId: actor.traceId,
          actorUserId: actor.userId,
          targetTenantId,
          revokedUsers: res.userIds.length,
          revokedSessions,
        },
        '管理端已风控冻结租户并强踢全员在线会话',
      );

      return {
        tenantId: targetTenantId,
        status: res.tenant.status,
        isFrozen: res.tenant.isFrozen,
        frozenAt: res.tenant.frozenAt ? res.tenant.frozenAt.toISOString() : null,
        frozenReason: res.tenant.frozenReason,
        revokedUsers: res.userIds.length,
        revokedSessions,
      };
    },

    async unfreezeTenant(
      actor: TenantContext,
      targetTenantId: TenantId,
      reason: string,
    ): Promise<{
      tenantId: TenantId;
      status: TenantStatus;
      isFrozen: boolean;
      frozenAt: null;
      frozenReason: null;
    }> {
      if (targetTenantId === 'tn_platform') {
        throw AppError.forbidden('平台管理租户不允许操作');
      }

      const tenant = await deps.adminTenantStore.unfreezeTenantWithAudit({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        traceId: actor.traceId,
        reason,
      });

      deps.logger.info(
        { traceId: actor.traceId, actorUserId: actor.userId, targetTenantId, restoredStatus: tenant.status },
        '管理端已解冻租户并无损保留原业务状态',
      );

      return {
        tenantId: targetTenantId,
        status: tenant.status,
        isFrozen: false,
        frozenAt: null,
        frozenReason: null,
      };
    },

    async countActiveTenants(): Promise<number> {
      return deps.adminTenantStore.countActiveTenants();
    },
  };
}

export type AdminTenantService = ReturnType<typeof createAdminTenantService>;
