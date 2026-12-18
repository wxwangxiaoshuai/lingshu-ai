import { and, eq, sql } from 'drizzle-orm';
import { isTestRunMarked } from '@lingshu/shared/test-env';
import { PLATFORM_TENANT_ID } from '@lingshu/shared';
import { knowledgeBases } from './schema/kb.js';
import type { PlatformTx } from './client.js';

const TENANT_CHILD_TABLES = [
  'kb_search_logs',
  'kb_reindex_jobs',
  'kb_chunk_assets',
  'kb_chunk_vectors',
  'kb_child_chunks',
  'kb_parent_chunks',
  'kb_documents',
  'kb_tenant_mounts',
  'knowledge_bases',
  'audit_logs',
  'users',
  'stores',
] as const;

/** 知识库试点原有的子表删除顺序。表名来自白名单，租户 ID 走参数。 */
export async function deleteKbPilotTenantChildren(tx: PlatformTx, tenantId: string): Promise<void> {
  for (const table of TENANT_CHILD_TABLES) {
    await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
  }
}

export async function deleteKbPilotPlatformKb(tx: PlatformTx, kbId: string): Promise<void> {
  await tx.execute(sql`delete from kb_documents where kb_id = ${kbId}`);
  await tx.execute(sql`delete from knowledge_bases where id = ${kbId}`);
}

export async function deleteKbPilotUserAudit(tx: PlatformTx, userId: string): Promise<void> {
  await tx.execute(sql`delete from audit_logs where actor_user_id = ${userId}`);
}

/** 仅回收本次验证主动创建的哨兵。 */
export async function deleteKbPilotSentinel(tx: PlatformTx, tenantId: string, name: string): Promise<void> {
  await tx.execute(sql`delete from tenants where id = ${tenantId} and name = ${name}`);
}

/** 平台库由带标记的测试管理员创建，按创建人和库名双重标记回收。 */
export async function deleteMarkedKbPilotUserChildren(tx: PlatformTx, userId: string, runId: string): Promise<void> {
  const rows = await tx.select({ id: knowledgeBases.id, name: knowledgeBases.name })
    .from(knowledgeBases).where(and(eq(knowledgeBases.tenantId, PLATFORM_TENANT_ID), eq(knowledgeBases.createdBy, userId)));
  for (const row of rows) {
    if (isTestRunMarked(row.name, runId)) await deleteKbPilotPlatformKb(tx, row.id);
  }
  await deleteKbPilotUserAudit(tx, userId);
}
