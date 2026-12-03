import {
  TENANT_INDUSTRY_LABELS,
  USER_ROLE_LABELS,
  type TenantIndustry,
} from '@lingshu/shared';
import { maskMobile } from '../../../infra/sms/sms.port.js';
import type {
  AdminTenantDetailDto,
  AdminTenantSummaryDto,
  TenantDetailRecord,
  TenantSummaryRecord,
} from './tenant.types.js';

/** 将行业编码格式化为前端可读中文标签 */
export function formatIndustryLabel(industry: string): string {
  return TENANT_INDUSTRY_LABELS[industry as TenantIndustry] ?? industry;
}

export function toTenantSummaryDto(
  record: TenantSummaryRecord,
  creditBalance: number,
): AdminTenantSummaryDto {
  return {
    id: record.id,
    name: record.name,
    industry: formatIndustryLabel(record.industry),
    industryCode: record.industry,
    ownerMobile: record.ownerMobile ? maskMobile(record.ownerMobile) : null,
    planCode: record.quota.planCode,
    planName: record.quota.planName,
    status: record.status,
    isFrozen: record.isFrozen,
    frozenAt: record.frozenAt ? record.frozenAt.toISOString() : null,
    frozenReason: record.frozenReason,
    storeCount: record.storeCount,
    memberCount: record.memberCount,
    creditBalance,
    telecomBalanceMicros: record.telecomBalanceMicros,
    createdAt: record.createdAt.toISOString(),
  };
}

export function toTenantDetailDto(
  detail: TenantDetailRecord,
  creditPoints: number,
): AdminTenantDetailDto {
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
    balances: {
      creditPoints,
      telecomMicros: detail.telecomMicros,
    },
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
}
