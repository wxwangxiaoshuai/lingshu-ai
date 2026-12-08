export type TenantWhitelistDisplayStatus = 'revoked' | 'expired' | 'active';

/** BR-07 三态判定：!isActive 优先于过期判定，仅 isActive=true 时允许撤回 */
export function resolveWhitelistStatus(
  row: { readonly isActive: boolean; readonly expiresAt: string | null },
  nowMs: number = Date.now(),
): TenantWhitelistDisplayStatus {
  if (!row.isActive) return 'revoked';
  if (row.expiresAt && Date.parse(row.expiresAt) <= nowMs) return 'expired';
  return 'active';
}
