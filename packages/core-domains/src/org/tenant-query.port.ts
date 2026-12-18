import {
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { AppError, type TenantId } from '@lingshu/shared';

/** 跨模块名称查询与门店生命周期事务锁端口（供 store / team 单向读取，严禁跨表直查 tenants） */
export interface TenantQueryPort {
  getTenantName(tenantId: TenantId, tx?: TenantTx): Promise<string>;
  lockTenantForStoreLifecycle(tenantId: TenantId, tx: TenantTx): Promise<void>;
  countActiveTenants(): Promise<number>;
}

/** 供 agent-worker 等无 tenantStore 宿主直接构造的 PG 租户名称查询及门店生命周期事务锁端口 */
export function createPgTenantQueryPort(db: LingShuDb): TenantQueryPort {
  async function readTenantName(tenantId: TenantId, forUpdate: boolean, existingTx?: TenantTx): Promise<string> {
    const runWithTx = async (tx: TenantTx) => {
      const tenant = forUpdate
        ? await tenantRepository.findByIdForUpdate(tx, tenantId)
        : await tenantRepository.findById(tx, tenantId);
      if (!tenant) {
        throw AppError.of({ code: 'TENANT_NOT_FOUND', httpStatus: 404, message: '企业不存在' });
      }
      return tenant.name;
    };
    if (existingTx) {
      return runWithTx(existingTx);
    }
    return withTenantTransaction(db, tenantId, runWithTx);
  }

  return {
    getTenantName: (tenantId, tx) => readTenantName(tenantId, false, tx),
    lockTenantForStoreLifecycle: async (tenantId, tx) => { await readTenantName(tenantId, true, tx); },
    countActiveTenants: () =>
      withPlatformAdminTransaction(db, async (tx) => {
        const res = await tenantRepository.listPagedFiltered(tx, { page: 1, pageSize: 1, status: 'ACTIVE' });
        return res.total;
      }),
  };
}
