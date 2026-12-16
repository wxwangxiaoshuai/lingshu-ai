import { auditRepository, withTenantTransaction, type TenantTx, type LingShuDb } from '@lingshu/db';
import type { PasswordNotice, TenantId, UserId } from '@lingshu/shared';
import type { PasswordNoticeContext } from './domain/team.types.js';

// 凭据随机版本随改密事务登记。通知结果只追加到原版本，迟到回执不能变成新密码的送达证明。
export async function pendingNotice(db: LingShuDb, tx: TenantTx, tenantId: TenantId, userId: UserId,
  version: string, actor: PasswordNoticeContext) {
  const append = (current: TenantTx, action: PasswordNotice) => auditRepository.append(current, {
    ...actor, tenantId, targetType: 'member_password_notice', targetId: userId, action, afterSnapshot: { version },
  });
  await append(tx, 'PENDING');
  return async (sent: boolean) => {
    await withTenantTransaction(db, tenantId, current => append(current, sent ? 'SENT' : 'FAILED'));
  };
}

export async function readNotices(tx: TenantTx, tenantId: TenantId, versions: Map<string, string>) {
  const rows = await auditRepository.passwordNotices(tx, tenantId, [...versions.values()]);
  const results = new Map<string, PasswordNotice>();
  for (const { userId, version, action } of rows) {
    if (versions.get(userId) !== version) continue;
    if (action === 'SENT' || action === 'FAILED' || action === 'PENDING') results.set(userId, action);
  }
  return results;
}
