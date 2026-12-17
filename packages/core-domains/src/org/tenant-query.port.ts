import { resolveTenantQuota, type ResolvedTenantQuota } from '@lingshu/billing';
import {
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { AppError, type TenantId } from '@lingshu/shared';

export interface TenantQuotaSnapshot {
  readonly tenantName: string;
  readonly quota: ResolvedTenantQuota;
}

/** 跨模块只读查询与配额锁端口（供 store / team 单向读取，严禁跨表直查 tenants） */
export interface TenantQueryPort {
  getTenantQuota(tenantId: TenantId, tx?: unknown): Promise<TenantQuotaSnapshot>;
  getTenantQuotaForUpdate(tenantId: TenantId, tx?: unknown): Promise<TenantQuotaSnapshot>;
  countActiveTenants(): Promise<number>;
}

/** 供 agent-worker 等无 tenantStore 宿主直接构造的 PG 租户配额只读/加锁端口 */
export function createPgTenantQueryPort(db: LingShuDb): TenantQueryPort {
  async function readQuota(tenantId: TenantId, forUpdate: boolean, existingTx?: unknown): Promise<TenantQuotaSnapshot> {
    const runWithTx = async (tx: TenantTx) => {
      const tenant = forUpdate
        ? await tenantRepository.findByIdForUpdate(tx, tenantId)
        : await tenantRepository.findById(tx, tenantId);
      if (!tenant) {
        throw AppError.of({ code: 'TENANT_NOT_FOUND', httpStatus: 404, message: '企业不存在' });
      }
      const snapshot = (tenant.entitlementsSnapshot ?? {}) as Record<string, unknown>;
      const quota = resolveTenantQuota(snapshot);
      return { tenantName: tenant.name, quota };
    };
    if (existingTx) {
      return runWithTx(existingTx as TenantTx);
    }
    return withTenantTransaction(db, tenantId, runWithTx);
  }

  return {
    getTenantQuota: (tenantId, tx) => readQuota(tenantId, false, tx),
    getTenantQuotaForUpdate: (tenantId, tx) => readQuota(tenantId, true, tx),
    countActiveTenants: () =>
      withPlatformAdminTransaction(db, async (tx) => {
        const res = await tenantRepository.listPagedFiltered(tx, { page: 1, pageSize: 1, status: 'ACTIVE' });
        return res.total;
      }),
  };
}
