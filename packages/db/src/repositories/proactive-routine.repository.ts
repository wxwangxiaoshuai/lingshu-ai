import { and, count, desc, eq, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type RoutineKind,
  type RoutineRecipientPolicy,
  type RoutineRunStatus,
  type RoutineRunTriggerMode,
  type RoutineScheduleConfig,
  type RoutineScope,
  type RoutineStatus,
  type RoutineThresholdConfig,
  type RoutineType,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  proactiveRoutineRuns,
  proactiveRoutines,
  type ProactiveRoutineRow,
  type ProactiveRoutineRunRow,
} from '../schema/proactive-routine.js';

export interface InsertProactiveRoutineInput {
  readonly id?: ProactiveRoutineId;
  readonly scope: RoutineScope;
  readonly storeId: StoreId | null;
  readonly ownerUserId: UserId;
  readonly recipientPolicy: RoutineRecipientPolicy;
  readonly kind: RoutineKind;
  readonly routineType: RoutineType;
  readonly name: string;
  readonly scheduleConfig: RoutineScheduleConfig | null;
  readonly thresholdConfig: RoutineThresholdConfig | null;
  readonly instructionText: string | null;
  readonly nextRunAt: Date | null;
}

export interface UpdateProactiveRoutineFields {
  readonly scope?: RoutineScope;
  readonly storeId?: StoreId | null;
  readonly recipientPolicy?: RoutineRecipientPolicy;
  readonly name?: string;
  readonly scheduleConfig?: RoutineScheduleConfig | null;
  readonly thresholdConfig?: RoutineThresholdConfig | null;
  readonly instructionText?: string | null;
  readonly nextRunAt?: Date | null;
  readonly status?: RoutineStatus;
  readonly statusReason?: string | null;
}

export interface TryInsertRoutineRunInput {
  readonly routineId: ProactiveRoutineId;
  readonly windowKey: string;
  readonly triggerMode: RoutineRunTriggerMode;
  readonly status: RoutineRunStatus;
  readonly consumedPoints?: number;
  readonly summaryText?: string | null;
  readonly errorMessage?: string | null;
  readonly agentRunId?: string | null;
  readonly finishedAt?: Date | null;
}

/** 主动托管任务与执行历史仓储（全部租户方法强制显式 tenantId；平台守护方法以 *Platform 命名） */
export const proactiveRoutineRepository = {
  async insert(
    tx: TenantTx,
    tenantId: TenantId,
    input: InsertProactiveRoutineInput,
  ): Promise<ProactiveRoutineRow> {
    const scope = createTenantScope(tx, tenantId);
    const id = input.id ?? IdFactory.proactiveRoutine();
    const rows = await scope.tx
      .insert(proactiveRoutines)
      .values({
        id,
        tenantId,
        scope: input.scope,
        storeId: input.storeId,
        ownerUserId: input.ownerUserId,
        recipientPolicy: input.recipientPolicy,
        kind: input.kind,
        routineType: input.routineType,
        name: input.name,
        scheduleConfigJson: input.scheduleConfig,
        thresholdConfigJson: input.thresholdConfig,
        instructionText: input.instructionText,
        status: 'ACTIVE',
        nextRunAt: input.nextRunAt,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
  ): Promise<ProactiveRoutineRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(proactiveRoutines, eq(proactiveRoutines.id, routineId))
      .limit(1);
    return rows[0] ?? null;
  },

  async listActiveOrPaused(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<ProactiveRoutineRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(proactiveRoutines, isNull(proactiveRoutines.deletedAt))
      .orderBy(desc(proactiveRoutines.createdAt));
  },

  async countByTenant(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({ total: count() })
      .from(proactiveRoutines)
      .where(scope.where(proactiveRoutines, isNull(proactiveRoutines.deletedAt)));
    return Number(rows[0]?.total ?? 0);
  },

  async countPersonalByUser(
    tx: TenantTx,
    tenantId: TenantId,
    userId: UserId,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({ total: count() })
      .from(proactiveRoutines)
      .where(
        scope.where(
          proactiveRoutines,
          isNull(proactiveRoutines.deletedAt),
          eq(proactiveRoutines.scope, 'USER'),
          eq(proactiveRoutines.ownerUserId, userId),
        ),
      );
    return Number(rows[0]?.total ?? 0);
  },

  /** 同作用域同类阈值巡检去重查询 */
  async findDuplicateThresholdProbe(
    tx: TenantTx,
    tenantId: TenantId,
    params: {
      readonly routineType: RoutineType;
      readonly scope: RoutineScope;
      readonly storeId: StoreId | null;
      readonly ownerUserId: UserId;
      readonly excludeId?: ProactiveRoutineId;
    },
  ): Promise<ProactiveRoutineRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [
      isNull(proactiveRoutines.deletedAt),
      eq(proactiveRoutines.kind, 'THRESHOLD'),
      eq(proactiveRoutines.routineType, params.routineType),
      eq(proactiveRoutines.scope, params.scope),
    ];
    if (params.storeId) {
      conds.push(eq(proactiveRoutines.storeId, params.storeId));
    } else {
      conds.push(isNull(proactiveRoutines.storeId));
    }
    if (params.scope === 'USER') {
      conds.push(eq(proactiveRoutines.ownerUserId, params.ownerUserId));
    }
    if (params.excludeId) {
      conds.push(ne(proactiveRoutines.id, params.excludeId));
    }
    const rows = await scope.selectFrom(proactiveRoutines, ...conds).limit(1);
    return rows[0] ?? null;
  },

  async updateFields(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    fields: UpdateProactiveRoutineFields,
  ): Promise<ProactiveRoutineRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (fields.scope !== undefined) patch.scope = fields.scope;
    if (fields.storeId !== undefined) patch.storeId = fields.storeId;
    if (fields.recipientPolicy !== undefined) patch.recipientPolicy = fields.recipientPolicy;
    if (fields.name !== undefined) patch.name = fields.name;
    if (fields.scheduleConfig !== undefined) patch.scheduleConfigJson = fields.scheduleConfig;
    if (fields.thresholdConfig !== undefined) patch.thresholdConfigJson = fields.thresholdConfig;
    if (fields.instructionText !== undefined) patch.instructionText = fields.instructionText;
    if (fields.nextRunAt !== undefined) patch.nextRunAt = fields.nextRunAt;
    if (fields.status !== undefined) patch.status = fields.status;
    if (fields.statusReason !== undefined) patch.statusReason = fields.statusReason;

    const rows = await scope
      .update(
        proactiveRoutines,
        patch,
        eq(proactiveRoutines.id, routineId),
        isNull(proactiveRoutines.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        proactiveRoutines,
        { deletedAt: now, updatedAt: now, status: 'PAUSED_MANUAL' },
        eq(proactiveRoutines.id, routineId),
        isNull(proactiveRoutines.deletedAt),
      )
      .returning({ id: proactiveRoutines.id });
    return rows.length > 0;
  },

  /** 按类型单条 SQL 批量暂停活跃托管任务（供解绑/降级联锁调用，消除循环 I/O） */
  async pauseActiveByTypesInTx(
    tx: TenantTx,
    tenantId: TenantId,
    routineTypes: readonly RoutineType[],
    reason: string,
  ): Promise<number> {
    if (routineTypes.length === 0) return 0;
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        proactiveRoutines,
        {
          status: 'PAUSED_MANUAL',
          statusReason: reason.trim().slice(0, 200),
          updatedAt: now,
        },
        isNull(proactiveRoutines.deletedAt),
        eq(proactiveRoutines.status, 'ACTIVE'),
        inArray(proactiveRoutines.routineType, [...routineTypes]),
      )
      .returning({ id: proactiveRoutines.id });
    return rows.length;
  },

  async rescheduleNextRunAt(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    nextRunAt: Date,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveRoutines,
      { nextRunAt, updatedAt: new Date() },
      eq(proactiveRoutines.id, routineId),
      isNull(proactiveRoutines.deletedAt),
    );
  },

  async recordCreditSkipOutcome(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    nextSkips: number,
    shouldAutoPause: boolean,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    await scope.update(
      proactiveRoutines,
      {
        consecutiveCreditSkips: nextSkips,
        lastRunAt: now,
        lastRunStatus: 'SKIPPED_CREDIT',
        status: shouldAutoPause ? 'PAUSED_INSUFFICIENT_CREDITS' : 'ACTIVE',
        statusReason: shouldAutoPause ? '连续 3 次能量点不足已自动暂停' : null,
        updatedAt: now,
      },
      eq(proactiveRoutines.id, routineId),
    );
  },

  async recordErrorOutcome(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    nextErrors: number,
    shouldAutoPause: boolean,
    reason: string,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    await scope.update(
      proactiveRoutines,
      {
        consecutiveErrors: nextErrors,
        lastRunAt: now,
        lastRunStatus: 'FAILED',
        status: shouldAutoPause ? 'PAUSED_ERROR' : 'ACTIVE',
        statusReason: shouldAutoPause ? `连续 3 次执行异常已自动暂停：${reason}` : reason,
        updatedAt: now,
      },
      eq(proactiveRoutines.id, routineId),
    );
  },

  async resetFailureCounters(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveRoutines,
      {
        consecutiveCreditSkips: 0,
        consecutiveErrors: 0,
        statusReason: null,
        updatedAt: new Date(),
      },
      eq(proactiveRoutines.id, routineId),
    );
  },

  async resetFailureCountersAndMarkRan(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    ranAt: Date,
    lastRunStatus: RoutineRunStatus,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveRoutines,
      {
        consecutiveCreditSkips: 0,
        consecutiveErrors: 0,
        lastRunAt: ranAt,
        lastRunStatus,
        statusReason: null,
        updatedAt: ranAt,
      },
      eq(proactiveRoutines.id, routineId),
    );
  },

  async markTriggered(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    triggeredAt: Date,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveRoutines,
      {
        lastTriggeredAt: triggeredAt,
        lastRunAt: triggeredAt,
        lastRunStatus: 'SUCCEEDED',
        updatedAt: triggeredAt,
      },
      eq(proactiveRoutines.id, routineId),
    );
  },

  async markPausedPermissionRevoked(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    reason: string,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      proactiveRoutines,
      {
        status: 'PAUSED_PERMISSION_REVOKED',
        statusReason: reason,
        updatedAt: new Date(),
      },
      eq(proactiveRoutines.id, routineId),
      isNull(proactiveRoutines.deletedAt),
    );
  },

  /** 套餐降级/到期时批量暂停该租户所有活跃的 GEO_PERIODIC_PROBE 主动托管任务 */
  async pauseActiveGeoPeriodicRoutines(
    tx: TenantTx,
    tenantId: TenantId,
    reason = 'PLAN_DOWNGRADED',
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope
      .update(
        proactiveRoutines,
        {
          status: 'PAUSED_PERMISSION_REVOKED',
          statusReason: reason,
          updatedAt: new Date(),
        },
        eq(proactiveRoutines.routineType, 'GEO_PERIODIC_PROBE'),
        eq(proactiveRoutines.status, 'ACTIVE'),
        isNull(proactiveRoutines.deletedAt),
      )
      .returning({ id: proactiveRoutines.id });
    return updated.length;
  },

  async listActiveByOwner(
    tx: TenantTx,
    tenantId: TenantId,
    ownerUserId: UserId,
  ): Promise<ProactiveRoutineRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      proactiveRoutines,
      isNull(proactiveRoutines.deletedAt),
      eq(proactiveRoutines.status, 'ACTIVE'),
      eq(proactiveRoutines.ownerUserId, ownerUserId),
    );
  },

  async listActiveByStore(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
  ): Promise<ProactiveRoutineRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      proactiveRoutines,
      isNull(proactiveRoutines.deletedAt),
      eq(proactiveRoutines.status, 'ACTIVE'),
      eq(proactiveRoutines.storeId, storeId),
    );
  },

  async tryInsertRun(
    tx: TenantTx,
    tenantId: TenantId,
    input: TryInsertRoutineRunInput,
  ): Promise<ProactiveRoutineRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const id = IdFactory.proactiveRoutineRun();
    const rows = await scope.tx
      .insert(proactiveRoutineRuns)
      .values({
        id,
        tenantId,
        routineId: input.routineId,
        windowKey: input.windowKey,
        triggerMode: input.triggerMode,
        status: input.status,
        consumedPoints: input.consumedPoints ?? 0,
        summaryText: input.summaryText ?? null,
        errorMessage: input.errorMessage ?? null,
        agentRunId: input.agentRunId ?? null,
        finishedAt: input.finishedAt ?? (input.status === 'RUNNING' ? null : new Date()),
      })
      .onConflictDoNothing({
        target: [
          proactiveRoutineRuns.tenantId,
          proactiveRoutineRuns.routineId,
          proactiveRoutineRuns.windowKey,
        ],
      })
      .returning();
    return rows[0] ?? null;
  },

  async finishRun(
    tx: TenantTx,
    tenantId: TenantId,
    runId: ProactiveRoutineRunId,
    patch: {
      readonly status: RoutineRunStatus;
      readonly consumedPoints: number;
      readonly summaryText?: string | null;
      readonly errorMessage?: string | null;
      readonly agentRunId?: string | null;
    },
  ): Promise<ProactiveRoutineRunRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        proactiveRoutineRuns,
        {
          status: patch.status,
          consumedPoints: patch.consumedPoints,
          summaryText: patch.summaryText ?? null,
          errorMessage: patch.errorMessage ?? null,
          ...(patch.agentRunId !== undefined ? { agentRunId: patch.agentRunId } : {}),
          finishedAt: new Date(),
        },
        eq(proactiveRoutineRuns.id, runId),
      )
      .returning();
    return rows[0] ?? null;
  },

  async listRecentRuns(
    tx: TenantTx,
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    limit = 5,
  ): Promise<ProactiveRoutineRunRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(proactiveRoutineRuns, eq(proactiveRoutineRuns.routineId, routineId))
      .orderBy(desc(proactiveRoutineRuns.createdAt))
      .limit(Math.min(Math.max(limit, 1), 20));
  },

  /** 平台守护扫描：查到期周期任务（每次最多 batchSize 条） */
  async findDueScheduledRoutinesPlatform(
    tx: PlatformTx,
    nowUtc: Date,
    batchSize = 100,
  ): Promise<ProactiveRoutineRow[]> {
    return tx
      .select()
      .from(proactiveRoutines)
      .where(
        and(
          isNull(proactiveRoutines.deletedAt),
          eq(proactiveRoutines.status, 'ACTIVE'),
          eq(proactiveRoutines.kind, 'SCHEDULED'),
          lte(proactiveRoutines.nextRunAt, nowUtc),
        ),
      )
      .orderBy(proactiveRoutines.nextRunAt)
      .limit(batchSize);
  },

  /** 平台守护扫描：乐观条件推进 next_run_at，防止多实例重复入队 */
  async advanceNextRunAtOptimisticPlatform(
    tx: PlatformTx,
    routineId: ProactiveRoutineId,
    expectedNextRunAt: Date,
    newNextRunAt: Date,
  ): Promise<boolean> {
    const rows = await tx
      .update(proactiveRoutines)
      .set({ nextRunAt: newNextRunAt, updatedAt: new Date() })
      .where(
        and(
          eq(proactiveRoutines.id, routineId),
          eq(proactiveRoutines.status, 'ACTIVE'),
          isNull(proactiveRoutines.deletedAt),
          eq(proactiveRoutines.nextRunAt, expectedNextRunAt),
        ),
      )
      .returning({ id: proactiveRoutines.id });
    return rows.length > 0;
  },

  /** 平台守护扫描：按租户分页拉取拥有活跃阈值任务的租户 ID */
  async listTenantIdsWithActiveThresholdPlatform(
    tx: PlatformTx,
    afterTenantId: string | null,
    batchSize = 50,
  ): Promise<TenantId[]> {
    const conds = [
      isNull(proactiveRoutines.deletedAt),
      eq(proactiveRoutines.status, 'ACTIVE'),
      eq(proactiveRoutines.kind, 'THRESHOLD'),
    ];
    if (afterTenantId) {
      conds.push(sql`${proactiveRoutines.tenantId} > ${afterTenantId}`);
    }
    const rows = await tx
      .selectDistinct({ tenantId: proactiveRoutines.tenantId })
      .from(proactiveRoutines)
      .where(and(...conds))
      .orderBy(proactiveRoutines.tenantId)
      .limit(batchSize);
    return rows.map((r) => r.tenantId);
  },

  /** 租户内拉取活跃阈值任务 */
  async listActiveThresholdRoutines(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<ProactiveRoutineRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      proactiveRoutines,
      isNull(proactiveRoutines.deletedAt),
      eq(proactiveRoutines.status, 'ACTIVE'),
      eq(proactiveRoutines.kind, 'THRESHOLD'),
    );
  },

  /** 租户内统计运行中与异常暂停任务数（供播报顶栏与提醒点使用） */
  async listVisibleForUser(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly userId: UserId; readonly managedStoreId?: StoreId | null; readonly isOwner: boolean },
  ): Promise<ProactiveRoutineRow[]> {
    const scope = createTenantScope(tx, tenantId);
    if (filter.isOwner) {
      // AC-08 跨用户隔离：企业主理人可见租户/门店级任务及本人个人任务，不可见其他员工的 USER 个人任务
      return scope
        .selectFrom(
          proactiveRoutines,
          isNull(proactiveRoutines.deletedAt),
          or(
            ne(proactiveRoutines.scope, 'USER'),
            eq(proactiveRoutines.ownerUserId, filter.userId),
          )!,
        )
        .orderBy(desc(proactiveRoutines.createdAt));
    }
    const visibility = filter.managedStoreId
      ? or(
          and(eq(proactiveRoutines.scope, 'USER'), eq(proactiveRoutines.ownerUserId, filter.userId)),
          and(eq(proactiveRoutines.scope, 'STORE'), eq(proactiveRoutines.storeId, filter.managedStoreId)),
        )!
      : and(eq(proactiveRoutines.scope, 'USER'), eq(proactiveRoutines.ownerUserId, filter.userId))!;
    return scope
      .selectFrom(proactiveRoutines, isNull(proactiveRoutines.deletedAt), visibility)
      .orderBy(desc(proactiveRoutines.createdAt));
  },
};
