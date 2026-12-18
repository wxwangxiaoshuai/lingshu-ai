import { sql } from 'drizzle-orm';
import type { TenantId } from '@lingshu/shared';
import type { PlatformTx } from './client.js';

const AGENT_FIXTURE_TABLES = [
  'model_invocation_logs',
  'agent_thread_states',
  'agent_ledger_entries',
  'agent_events',
  'agent_runs',
  'agent_turns',
  'agent_threads',
  'agent_sessions',
  'storage_files',
] as const;

/** 只清理由调用方生成并独占的测试租户，避免残留 Turn 被全局 Worker 抢占。 */
export async function deleteTestAgentTenantRows(tx: PlatformTx, tenantId: TenantId): Promise<void> {
  for (const table of AGENT_FIXTURE_TABLES) {
    await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
  }
}
