import type { KybEntityType, KybStatus, TenantId } from '@lingshu/shared';
import type { KybStore } from './kyb.store.js';

export interface VerifiedEnterpriseSummary {
  readonly tenantId: TenantId;
  readonly entityType: KybEntityType;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly verifiedAt: string;
}

/** 跨模块只读查询 Port：严禁其他业务域直查 kyb_verifications 表 */
export interface KybQueryPort {
  getTenantKybStatus(tenantId: TenantId): Promise<KybStatus>;
  isTenantKybApproved(tenantId: TenantId): Promise<boolean>;
  getVerifiedEnterpriseSummary(tenantId: TenantId): Promise<VerifiedEnterpriseSummary | null>;
}

export function createKybQueryPort(kybStore: KybStore): KybQueryPort {
  return {
    async getTenantKybStatus(tenantId) {
      const row = await kybStore.runInTenantTx(tenantId, (tx) => kybStore.findByTenant(tx, tenantId));
      return row?.status ?? 'UNSUBMITTED';
    },

    async isTenantKybApproved(tenantId) {
      const status = await this.getTenantKybStatus(tenantId);
      return status === 'APPROVED';
    },

    async getVerifiedEnterpriseSummary(tenantId) {
      const row = await kybStore.runInTenantTx(tenantId, (tx) => kybStore.findByTenant(tx, tenantId));
      if (!row || row.status !== 'APPROVED') return null;
      return {
        tenantId: row.tenantId as TenantId,
        entityType: row.entityType,
        companyName: row.companyName,
        creditCode: row.creditCode,
        legalPersonName: row.legalPersonName,
        verifiedAt: (row.verifiedAt ?? row.updatedAt).toISOString(),
      };
    },
  };
}
