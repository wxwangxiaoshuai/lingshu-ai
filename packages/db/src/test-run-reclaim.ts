import { eq } from 'drizzle-orm';
import { canDeleteNamedRow } from '@lingshu/shared/test-env';
import type { PlatformTx } from './client.js';
import { tenants, users } from './schema/tenant.js';

export {
  deleteKbPilotPlatformKb,
  deleteKbPilotSentinel,
  deleteKbPilotTenantChildren,
  deleteKbPilotUserAudit,
  deleteMarkedKbPilotUserChildren,
} from './test-run-kb-pilot.js';

export { deleteTestAgentTenantRows } from './test-run-agent.js';

export interface ReclaimMarkedRowsInput {
  readonly runId: string;
  readonly tenantIds: readonly string[];
  readonly userIds: readonly string[];
  /** 仅在租户名称带本次标记后调用。名称不匹配时不会进入这里。 */
  readonly deleteTenantChildren?: (tx: PlatformTx, tenantId: string) => Promise<void>;
  readonly deleteUserChildren?: (tx: PlatformTx, userId: string) => Promise<void>;
}

async function reclaimTenant(tx: PlatformTx, input: ReclaimMarkedRowsInput, tenantId: string): Promise<void> {
  const rows = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1).for('update');
  const name = rows[0]?.name ?? null;
  if (!canDeleteNamedRow(input.runId, name, true)) return;
  if (input.deleteTenantChildren) await input.deleteTenantChildren(tx, tenantId);
  await tx.delete(tenants).where(eq(tenants.id, tenantId));
}

async function reclaimUser(tx: PlatformTx, input: ReclaimMarkedRowsInput, userId: string): Promise<void> {
  const rows = await tx.select({ displayName: users.displayName }).from(users).where(eq(users.id, userId)).limit(1).for('update');
  const displayName = rows[0]?.displayName ?? null;
  if (!canDeleteNamedRow(input.runId, displayName, true)) return;
  if (input.deleteUserChildren) await input.deleteUserChildren(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
}

/**
 * 只删除已登记且名称带运行标记的租户和用户。
 * 名称不匹配则跳过该租户的全部子表，避免误登记的开发租户被清掉门店或知识库。
 */
export async function reclaimMarkedRows(tx: PlatformTx, input: ReclaimMarkedRowsInput): Promise<void> {
  for (const tenantId of input.tenantIds) {
    await reclaimTenant(tx, input, tenantId);
  }
  for (const userId of input.userIds) {
    await reclaimUser(tx, input, userId);
  }
}
