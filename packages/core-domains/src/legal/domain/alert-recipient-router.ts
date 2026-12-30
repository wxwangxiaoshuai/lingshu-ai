import type { StoreId, UserId, UserRole } from '@lingshu/shared';

export interface ActiveTenantUser {
  readonly userId: UserId;
  readonly role: UserRole;
  readonly storeId: StoreId | null;
  readonly status: 'ACTIVE' | 'DISABLED';
}

/**
 * 合同履约预警 & 企微高危客诉 946 播报收件人纯函数路由（零越权不变量）：
 * - targetStoreId === null（总部级合同/无门店客诉）：仅投递 ACTIVE tenant_owner；
 * - targetStoreId !== null（门店级）：投递 ACTIVE tenant_owner + 该门店 ACTIVE store_manager；
 * - store_operator 全场景物理排除。
 */
export function resolveLegalAlertRecipients(
  users: readonly ActiveTenantUser[],
  targetStoreId: StoreId | null,
): UserId[] {
  const recipients: UserId[] = [];
  for (const u of users) {
    if (u.status !== 'ACTIVE') continue;
    if (u.role === 'tenant_owner') {
      recipients.push(u.userId);
      continue;
    }
    if (u.role === 'store_manager' && targetStoreId !== null && u.storeId === targetStoreId) {
      recipients.push(u.userId);
    }
  }
  return recipients;
}

/** 按东八区自然日计算节点命中的最高优先级提醒档位（<=7 -> D7, <=15 -> D15, <=30 -> D30） */
export function resolveAlertTier(daysLeft: number): 'D7' | 'D15' | 'D30' | null {
  if (daysLeft <= 7) return 'D7';
  if (daysLeft <= 15) return 'D15';
  if (daysLeft <= 30) return 'D30';
  return null;
}
