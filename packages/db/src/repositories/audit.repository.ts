import { and, desc, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import {
  createPrefixedId,
  redactAuditSnapshot,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { auditLogs } from '../schema/tenant.js';

export type AuditLogRow = typeof auditLogs.$inferSelect;

export interface AppendAuditLogInput {
  readonly tenantId: TenantId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly traceId: TraceId;
  readonly clientIp?: string | null;
  readonly beforeSnapshot?: Record<string, unknown>;
  readonly afterSnapshot?: Record<string, unknown>;
}

export interface AuditPlatformKeyword {
  readonly auditId?: string;
  readonly traceId?: string;
  readonly exactId?: string;
  readonly tenantIds?: readonly TenantId[];
  readonly actorIds?: readonly UserId[];
  readonly targetIds?: readonly string[];
  readonly snapshotName?: string;
}

export interface AuditPlatformListQuery {
  readonly from: Date;
  readonly to: Date;
  readonly action?: string;
  readonly keyword?: AuditPlatformKeyword;
  readonly limit: number;
  readonly offset: number;
}

const SNAPSHOT_NAME_KEYS = ['name', 'companyName', 'displayName', 'title', 'skuCode', 'meterKey', 'queueName', 'deviceName'] as const;

export const auditRepository = {
  // 只取本次成员列表中当前凭据的最新通知记录，迟到的历史短信不能覆盖新版本。
  async passwordNotices(tx: TenantTx, tenantId: TenantId, versions: string[]) {
    if (!versions.length) return [];
    const version = sql<string>`${auditLogs.afterSnapshot}->>'version'`;
    return tx.selectDistinctOn([auditLogs.targetId], {
      userId: auditLogs.targetId, version, action: auditLogs.action,
    }).from(auditLogs).where(and(eq(auditLogs.tenantId, tenantId),
      eq(auditLogs.targetType, 'member_password_notice'), inArray(version, versions)))
      .orderBy(auditLogs.targetId, desc(auditLogs.createdAt), desc(auditLogs.id));
  },

  async append(tx: AnyDbTx, input: AppendAuditLogInput): Promise<AuditLogRow> {
    const rows = await tx
      .insert(auditLogs)
      .values({
        id: createPrefixedId<string>('aud'),
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        traceId: input.traceId,
        clientIp: input.clientIp ?? null,
        beforeSnapshot: redactAuditSnapshot(input.beforeSnapshot) ?? undefined,
        afterSnapshot: redactAuditSnapshot(input.afterSnapshot) ?? undefined,
      })
      .returning();
    return rows[0]!;
  },

  /** 平台跨租户分页。关键词条件必须是或，避免名称落空后扫全表。 */
  async listPlatform(tx: PlatformTx, query: AuditPlatformListQuery): Promise<{ rows: AuditLogRow[]; total: number }> {
    const filters = [gte(auditLogs.createdAt, query.from), lte(auditLogs.createdAt, query.to)];
    if (query.action) filters.push(eq(auditLogs.action, query.action));
    if (query.keyword) filters.push(keywordWhere(query.keyword));
    const where = and(...filters);
    const rows = await tx
      .select()
      .from(auditLogs)
      .where(where)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(query.limit)
      .offset(query.offset);
    const totalRows = await tx.select({ total: sql<number>`count(*)::int` }).from(auditLogs).where(where);
    return { rows, total: totalRows[0]?.total ?? 0 };
  },

  async findByIdPlatform(tx: PlatformTx, id: string): Promise<AuditLogRow | null> {
    const rows = await tx.select().from(auditLogs).where(eq(auditLogs.id, id)).limit(1);
    return rows[0] ?? null;
  },

  async countPlatform(tx: PlatformTx): Promise<number> {
    const rows = await tx.select({ total: sql<number>`count(*)::int` }).from(auditLogs);
    return rows[0]?.total ?? 0;
  },
};

/** 业务成功后按上下文追加一条审计，写入前脱敏。 */
export async function appendAuditFromContext(
  tx: AnyDbTx,
  ctx: TenantContext,
  input: {
    readonly tenantId: TenantId;
    readonly action: string;
    readonly targetType: string;
    readonly targetId: string;
    readonly beforeSnapshot?: Record<string, unknown>;
    readonly afterSnapshot?: Record<string, unknown>;
  },
): Promise<void> {
  await auditRepository.append(tx, {
    tenantId: input.tenantId,
    actorUserId: ctx.userId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    traceId: ctx.traceId,
    clientIp: ctx.clientIp ?? null,
    beforeSnapshot: input.beforeSnapshot,
    afterSnapshot: input.afterSnapshot,
  });
}

function keywordWhere(keyword: AuditPlatformKeyword) {
  const parts = [];
  if (keyword.auditId) parts.push(eq(auditLogs.id, keyword.auditId));
  if (keyword.traceId) parts.push(eq(auditLogs.traceId, keyword.traceId));
  if (keyword.exactId) {
    parts.push(eq(auditLogs.tenantId, keyword.exactId));
    parts.push(eq(auditLogs.actorUserId, keyword.exactId));
    parts.push(eq(auditLogs.targetId, keyword.exactId));
  }
  if (keyword.tenantIds?.length) parts.push(inArray(auditLogs.tenantId, [...keyword.tenantIds]));
  if (keyword.actorIds?.length) parts.push(inArray(auditLogs.actorUserId, [...keyword.actorIds]));
  if (keyword.targetIds?.length) parts.push(inArray(auditLogs.targetId, [...keyword.targetIds]));
  if (keyword.snapshotName) {
    for (const key of SNAPSHOT_NAME_KEYS) {
      parts.push(sql`${auditLogs.afterSnapshot}->>${key} = ${keyword.snapshotName}`);
      parts.push(sql`${auditLogs.beforeSnapshot}->>${key} = ${keyword.snapshotName}`);
    }
  }
  if (parts.length === 0) return sql`false`;
  return or(...parts) ?? sql`false`;
}
