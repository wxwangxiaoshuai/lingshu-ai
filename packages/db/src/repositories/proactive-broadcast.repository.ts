import { and, count, desc, eq, isNull, lt, lte, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type ProactiveBroadcastItemId,
  type ProactiveBroadcastKind,
  type ProactiveBriefProps,
  type ProactiveQuietAlertBufferId,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type RoutineScope,
  type RoutineType,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  proactiveBroadcastItems,
  proactiveQuietAlertBuffers,
  type ProactiveBroadcastItemRow,
  type ProactiveQuietAlertBufferRow,
} from '../schema/proactive-routine.js';

export interface InsertBroadcastItemInput {
  readonly userId: UserId;
  readonly routineId?: ProactiveRoutineId | null;
  readonly runId?: ProactiveRoutineRunId | null;
  readonly broadcastKind: ProactiveBroadcastKind;
  readonly title: string;
  readonly cardPayload: ProactiveBriefProps;
}

export interface UpsertQuietBufferInput {
  readonly routineId: ProactiveRoutineId;
  readonly routineType: RoutineType;
  readonly scope: RoutineScope;
  readonly storeId: StoreId | null;
  readonly recipientUserIds: readonly UserId[];
  readonly triggeredAt: Date;
  readonly reading: Record<string, unknown>;
  readonly flushAfterAt: Date;
}

/** 管家播报收件箱与夜间静默暂存仓储（租户方法强显式 tenantId；平台扫描以 *Platform 命名） */
export const proactiveBroadcastRepository = {
  async insertMany(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly InsertBroadcastItemInput[],
  ): Promise<ProactiveBroadcastItemRow[]> {
    if (items.length === 0) return [];
    const values = items.map((item) => {
      const id = IdFactory.proactiveBroadcastItem();
      return {
        id,
        tenantId,
        userId: item.userId,
        routineId: item.routineId ?? null,
        runId: item.runId ?? null,
        broadcastKind: item.broadcastKind,
        title: item.title,
        cardPayloadJson: { ...item.cardPayload, broadcastId: id },
      };
    });
    return tx.insert(proactiveBroadcastItems).values(values).returning();
  },

  async countUnread(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({ total: count() })
      .from(proactiveBroadcastItems)
      .where(
        scope.where(
          proactiveBroadcastItems,
          eq(proactiveBroadcastItems.userId, userId),
          isNull(proactiveBroadcastItems.readAt),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  /** 按 (tenantId, userId) 游标分页读取播报时间线（cursor 为 `${createdAtIso}|${id}`） */
  async listFeedCursor(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    opts: { readonly cursor?: string; readonly limit?: number },
  ): Promise<{ readonly items: ProactiveBroadcastItemRow[]; readonly nextCursor: string | null }> {
    const scope = createTenantScope(tx, tenantId);
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
    const conds = [eq(proactiveBroadcastItems.userId, userId)];

    if (opts.cursor) {
      const [tsStr, cursorId] = opts.cursor.split('|');
      const cursorDate = tsStr ? new Date(tsStr) : null;
      if (cursorDate && !Number.isNaN(cursorDate.getTime()) && cursorId) {
        conds.push(
          or(
            lt(proactiveBroadcastItems.createdAt, cursorDate),
            and(
              eq(proactiveBroadcastItems.createdAt, cursorDate),
              lt(proactiveBroadcastItems.id, cursorId as ProactiveBroadcastItemId),
            ),
          )!,
        );
      }
    }

    const rows = await scope
      .selectFrom(proactiveBroadcastItems, ...conds)
      .orderBy(desc(proactiveBroadcastItems.createdAt), desc(proactiveBroadcastItems.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const pageItems = hasMore ? rows.slice(0, limit) : rows;
    const last = pageItems[pageItems.length - 1];
    const nextCursor = hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null;
    return { items: pageItems, nextCursor };
  },

  async markRead(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
    upToId?: ProactiveBroadcastItemId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    let cutoff: Date | null = null;
    if (upToId) {
      const target = await scope
        .selectFrom(
          proactiveBroadcastItems,
          eq(proactiveBroadcastItems.id, upToId),
          eq(proactiveBroadcastItems.userId, userId),
        )
        .limit(1);
      cutoff = target[0]?.createdAt ?? null;
    }
    const conds = [
      eq(proactiveBroadcastItems.userId, userId),
      isNull(proactiveBroadcastItems.readAt),
    ];
    if (cutoff) {
      conds.push(lte(proactiveBroadcastItems.createdAt, cutoff));
    }
    const updated = await scope
      .update(proactiveBroadcastItems, { readAt: now }, ...conds)
      .returning({ id: proactiveBroadcastItems.id });
    return updated.length;
  },

  /** 夜间静默异常 UPSERT（同租户同任务 PENDING 去重） */
  async upsertQuietBuffer(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertQuietBufferInput,
  ): Promise<ProactiveQuietAlertBufferRow> {
    const scope = createTenantScope(tx, tenantId);
    const existing = await scope
      .selectFrom(
        proactiveQuietAlertBuffers,
        eq(proactiveQuietAlertBuffers.routineId, input.routineId),
        eq(proactiveQuietAlertBuffers.status, 'PENDING'),
      )
      .limit(1);

    if (existing[0]) {
      const updated = await scope
        .update(
          proactiveQuietAlertBuffers,
          {
            recipientUserIdsJson: [...input.recipientUserIds],
            lastReadingJson: input.reading,
            flushAfterAt: input.flushAfterAt,
            updatedAt: new Date(),
          },
          eq(proactiveQuietAlertBuffers.id, existing[0].id),
        )
        .returning();
      return updated[0]!;
    }

    const inserted = await scope.tx
      .insert(proactiveQuietAlertBuffers)
      .values({
        id: IdFactory.proactiveQuietAlertBuffer(),
        tenantId,
        routineId: input.routineId,
        routineType: input.routineType,
        scope: input.scope,
        storeId: input.storeId,
        recipientUserIdsJson: [...input.recipientUserIds],
        firstTriggeredAt: input.triggeredAt,
        lastReadingJson: input.reading,
        flushAfterAt: input.flushAfterAt,
        status: 'PENDING',
      })
      .returning();
    return inserted[0]!;
  },

  /** 平台守护扫描：分页拉取到期 PENDING 静默缓冲所属租户 */
  async listTenantIdsWithPendingBuffersPlatform(
    tx: PlatformTx,
    nowUtc: Date,
    afterTenantId: string | null,
    batchSize = 50,
  ): Promise<TenantId[]> {
    const conds = [
      eq(proactiveQuietAlertBuffers.status, 'PENDING'),
      lte(proactiveQuietAlertBuffers.flushAfterAt, nowUtc),
    ];
    if (afterTenantId) {
      conds.push(sql`${proactiveQuietAlertBuffers.tenantId} > ${afterTenantId}`);
    }
    const rows = await tx
      .selectDistinct({ tenantId: proactiveQuietAlertBuffers.tenantId })
      .from(proactiveQuietAlertBuffers)
      .where(and(...conds))
      .orderBy(proactiveQuietAlertBuffers.tenantId)
      .limit(batchSize);
    return rows.map((r) => r.tenantId);
  },

  async listDuePendingBuffers(
    tx: TenantTx,
    tenantId: TenantId,
    nowUtc: Date,
  ): Promise<ProactiveQuietAlertBufferRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      proactiveQuietAlertBuffers,
      eq(proactiveQuietAlertBuffers.status, 'PENDING'),
      lte(proactiveQuietAlertBuffers.flushAfterAt, nowUtc),
    );
  },

  async updateQuietBufferStatus(
    tx: TenantTx,
    tenantId: TenantId,
    bufferId: ProactiveQuietAlertBufferId,
    status: 'FLUSHED' | 'RESOLVED_SILENTLY',
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveQuietAlertBuffers,
      { status, updatedAt: new Date() },
      eq(proactiveQuietAlertBuffers.id, bufferId),
    );
  },
};
