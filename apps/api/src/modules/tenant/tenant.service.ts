import {
  AppError,
  PagedResult,
  type Logger,
  type TenantContext,
  type TenantId,
  type TenantStatus,
} from '@lingshu/shared';
import type { SessionStorePort } from '../../infra/session/session.store.js';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import { toTenantDetailDto, toTenantSummaryDto } from './domain/tenant.rules.js';
import type {
  AdminTenantDetailDto,
  AdminTenantSummaryDto,
  TenantListFilter,
} from './domain/tenant.types.js';
import type { TenantStorePort } from './tenant.store.js';

export function createTenantService(deps: {
  tenantStore: TenantStorePort;
  creditQueryPort: CreditQueryPort;
  sessionStore: SessionStorePort;
  logger: Logger;
}) {
  return {
    async listTenants(filter: TenantListFilter): Promise<PagedResult<AdminTenantSummaryDto>> {
      const { items, total } = await deps.tenantStore.listTenantsFiltered(filter);
      // 跨模块通过 CreditQueryPort 批量读取积分余额，杜绝直接查 credit_buckets 表
      const creditMap = await deps.creditQueryPort.getBalancesByTenantIds(items.map((t) => t.id));
      const summaries = items.map((t) => toTenantSummaryDto(t, creditMap.get(t.id) ?? 0));
      return PagedResult.of(summaries, {
        page: filter.page,
        pageSize: filter.pageSize,
        total,
      });
    },

    async getTenantDetail(tenantId: TenantId): Promise<AdminTenantDetailDto> {
      const [detail, creditSummary] = await Promise.all([
        deps.tenantStore.getTenantDetail(tenantId),
        deps.creditQueryPort.getAccountSummaryByTenantId(tenantId),
      ]);
      return toTenantDetailDto(detail, creditSummary.availablePoints);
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

      const res = await deps.tenantStore.freezeTenantWithAudit({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        traceId: actor.traceId,
        clientIp: actor.clientIp ?? null,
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

      const tenant = await deps.tenantStore.unfreezeTenantWithAudit({
        tenantId: targetTenantId,
        actorUserId: actor.userId,
        traceId: actor.traceId,
        clientIp: actor.clientIp ?? null,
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
  };
}

export type TenantService = ReturnType<typeof createTenantService>;
