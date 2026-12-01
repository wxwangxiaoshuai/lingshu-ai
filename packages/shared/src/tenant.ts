import type { UserRole } from './enums.js';
import type { StoreId, TenantId, TraceId, UserId } from './ids.js';

export type { UserRole };

/**
 * 不可变多租户执行上下文：所有 API / Worker / Job 入口必须构造并透传
 * 严禁业务层绕过 TenantContext 裸查无租户隔离的数据
 * 注：单门店租户注册时自动创建默认主门店，storeId 统一归属该默认门店
 */
export interface TenantContext {
  readonly traceId: TraceId;
  readonly tenantId: TenantId;
  readonly storeId?: StoreId;
  readonly userId: UserId;
  readonly role: UserRole;
}

/** Redis Key 命名空间强制构造器：杜绝跨租户缓存串数 */
export const RedisKeys = {
  tenant(tenantId: TenantId, module: string, key: string): string {
    return `ls:${tenantId}:${module}:${key}`;
  },
  system(module: string, key: string): string {
    return `ls:sys:${module}:${key}`;
  },
  session(sessionToken: string): string {
    return `ls:sys:session:${sessionToken}`;
  },
  idempotency(tenantId: TenantId, scope: string, key: string): string {
    return `ls:${tenantId}:idem:${scope}:${key}`;
  },
} as const;

/** 腾讯云 COS 租户隔离路径构造器 */
export const CosPaths = {
  tenantObject(tenantId: TenantId, category: 'kyb' | 'assets' | 'sessions' | 'recordings', filename: string): string {
    const now = new Date();
    const yyyy = now.getUTCFullYear();
    const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
    return `tenants/${tenantId}/${category}/${yyyy}/${mm}/${filename}`;
  },
} as const;
