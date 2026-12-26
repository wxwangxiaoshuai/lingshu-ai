import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type {
  DesktopDeviceId,
  DesktopExecutionId,
  DesktopSlotId,
  StoreId,
  TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { withSavepoint } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  desktopDevices,
  desktopExecutions,
  desktopSlots,
  type DesktopDeviceRow,
  type DesktopExecutionRow,
  type DesktopSlotRow,
} from '../schema/desktop.js';

export type DesktopExecutionInsert = Omit<typeof desktopExecutions.$inferInsert, 'tenantId'>;

export interface DesktopAuthDeviceRow {
  readonly id: string;
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly tokenHash: string;
  readonly status: string;
  readonly paused: boolean;
  readonly boundByUserId: string;
}

export interface DesktopSweeperCandidate {
  readonly id: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly status: string;
  readonly taskTitle: string;
  readonly turnId: string | null;
  readonly ledgerEntryId: string | null;
  readonly cursorTs: Date;
}

/**
 * 桌面端设备、槽位与执行统一仓储（强租户隔离：租户侧方法强制必填 tenantId）
 */
export const desktopRepository = {
  /** 仅用于 WSS 握手与设备签名 HTTP 鉴权：按 deviceId 查租户归属与 tokenHash（平台只读事务） */
  async findDeviceForAuthPlatform(
    tx: PlatformTx,
    deviceId: DesktopDeviceId,
  ): Promise<DesktopAuthDeviceRow | null> {
    const [row] = await tx
      .select({
        id: desktopDevices.id,
        tenantId: desktopDevices.tenantId,
        storeId: desktopDevices.storeId,
        tokenHash: desktopDevices.tokenHash,
        status: desktopDevices.status,
        paused: desktopDevices.paused,
        boundByUserId: desktopDevices.boundByUserId,
      })
      .from(desktopDevices)
      .where(and(eq(desktopDevices.id, deviceId), isNull(desktopDevices.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  async findDeviceById(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
  ): Promise<DesktopDeviceRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(desktopDevices, eq(desktopDevices.id, deviceId), isNull(desktopDevices.deletedAt))
      .limit(1);
    return row ?? null;
  },

  async listDevices(
    tx: TenantTx,
    tenantId: TenantId,
    opts?: { readonly includeRevoked?: boolean },
  ): Promise<DesktopDeviceRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(desktopDevices.deletedAt)];
    if (!opts?.includeRevoked) {
      conds.push(eq(desktopDevices.status, 'ACTIVE'));
    }
    return scope
      .selectFrom(desktopDevices, ...conds)
      .orderBy(desc(desktopDevices.createdAt));
  },

  async insertDevice(
    tx: TenantTx,
    tenantId: TenantId,
    values: Omit<typeof desktopDevices.$inferInsert, 'tenantId'>,
  ): Promise<DesktopDeviceRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.insert(desktopDevices, values).returning();
    return row!;
  },

  async updateDeviceMeta(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    patch: { readonly deviceName?: string; readonly storeId?: StoreId | null; readonly paused?: boolean; readonly lastSeenAt?: Date },
    now: Date = new Date(),
  ): Promise<DesktopDeviceRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopDevices,
        { ...patch, updatedAt: now },
        eq(desktopDevices.id, deviceId),
        isNull(desktopDevices.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  async countActiveDevices(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [res] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(desktopDevices)
      .where(
        scope.where(
          desktopDevices,
          eq(desktopDevices.status, 'ACTIVE'),
          isNull(desktopDevices.deletedAt),
        ),
      );
    return res?.count ?? 0;
  },

  // ── 槽位 CRUD ────────────────────────────────────────────────────────────────

  async countActiveSlots(tx: TenantTx, tenantId: TenantId): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [res] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(desktopSlots)
      .where(scope.where(desktopSlots, isNull(desktopSlots.deletedAt)));
    return res?.count ?? 0;
  },

  async findSlotById(
    tx: TenantTx,
    tenantId: TenantId,
    slotId: DesktopSlotId,
  ): Promise<DesktopSlotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(desktopSlots, eq(desktopSlots.id, slotId), isNull(desktopSlots.deletedAt))
      .limit(1);
    return row ?? null;
  },

  async listSlots(
    tx: TenantTx,
    tenantId: TenantId,
    filters?: {
      readonly deviceId?: DesktopDeviceId;
      readonly storeId?: StoreId;
      readonly platform?: string;
      readonly purpose?: string;
      readonly health?: string;
    },
  ): Promise<DesktopSlotRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(desktopSlots.deletedAt)];
    if (filters?.deviceId) conds.push(eq(desktopSlots.deviceId, filters.deviceId));
    if (filters?.storeId) conds.push(eq(desktopSlots.storeId, filters.storeId));
    if (filters?.platform) conds.push(eq(desktopSlots.platform, filters.platform));
    if (filters?.purpose) conds.push(eq(desktopSlots.purpose, filters.purpose));
    if (filters?.health) conds.push(eq(desktopSlots.health, filters.health));
    return scope
      .selectFrom(desktopSlots, ...conds)
      .orderBy(asc(desktopSlots.createdAt));
  },

  async insertSlot(
    tx: TenantTx,
    tenantId: TenantId,
    values: Omit<typeof desktopSlots.$inferInsert, 'tenantId'>,
  ): Promise<DesktopSlotRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.insert(desktopSlots, values).returning();
    return row!;
  },

  async updateSlotWithVersion(
    tx: TenantTx,
    tenantId: TenantId,
    slotId: DesktopSlotId,
    expectedVersion: number,
    patch: {
      readonly storeId?: StoreId | null;
      readonly accountLabel?: string;
      readonly purpose?: string;
      readonly health?: string;
      readonly lastHealthAt?: Date;
    },
    now: Date = new Date(),
  ): Promise<DesktopSlotRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopSlots,
        {
          ...patch,
          metadataVersion: expectedVersion + 1,
          updatedAt: now,
        },
        eq(desktopSlots.id, slotId),
        eq(desktopSlots.metadataVersion, expectedVersion),
        isNull(desktopSlots.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  async updateSlotHealth(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    slotId: DesktopSlotId,
    health: string,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      desktopSlots,
      { health, lastHealthAt: now, updatedAt: now },
      eq(desktopSlots.id, slotId),
      eq(desktopSlots.deviceId, deviceId),
      isNull(desktopSlots.deletedAt),
    );
  },

  /** 按健康态分组批量更新槽位状态（避免 slot.report 逐条循环写库） */
  async updateSlotHealthBatch(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    items: ReadonlyArray<{ readonly slotId: DesktopSlotId; readonly health: string }>,
    now: Date = new Date(),
  ): Promise<void> {
    if (items.length === 0) return;
    const byHealth = new Map<string, DesktopSlotId[]>();
    for (const item of items) {
      const list = byHealth.get(item.health) ?? [];
      list.push(item.slotId);
      byHealth.set(item.health, list);
    }
    const scope = createTenantScope(tx, tenantId);
    for (const [health, slotIds] of byHealth) {
      await scope.update(
        desktopSlots,
        { health, lastHealthAt: now, updatedAt: now },
        eq(desktopSlots.deviceId, deviceId),
        inArray(desktopSlots.id, slotIds),
        isNull(desktopSlots.deletedAt),
      );
    }
  },

  async softDeleteSlot(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    slotId: DesktopSlotId,
    now: Date = new Date(),
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopSlots,
        { deletedAt: now, updatedAt: now },
        eq(desktopSlots.id, slotId),
        eq(desktopSlots.deviceId, deviceId),
        isNull(desktopSlots.deletedAt),
      )
      .returning({ id: desktopSlots.id });
    return Boolean(row);
  },

  // ── 执行与 24h 离线待领队列 ───────────────────────────────────────────────────

  async findExecutionById(
    tx: TenantTx,
    tenantId: TenantId,
    executionId: DesktopExecutionId,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(desktopExecutions, eq(desktopExecutions.id, executionId))
      .limit(1);
    return row ?? null;
  },

  async findLatestExecutionByLedgerId(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerEntryId: string,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(desktopExecutions, eq(desktopExecutions.ledgerEntryId, ledgerEntryId))
      .orderBy(desc(desktopExecutions.createdAt))
      .limit(1);
    return row ?? null;
  },

  /** 925 批量查询租户内当前活跃占用的浏览器槽位 ID 集合（DISPATCHING / RUNNING / NEED_HUMAN） */
  async listActiveExecutionSlotIds(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<Set<string>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await tx
      .select({ slotId: desktopExecutions.slotId })
      .from(desktopExecutions)
      .where(
        scope.where(
          desktopExecutions,
          inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
        ),
      );
    const result = new Set<string>();
    for (const row of rows) {
      if (row.slotId) result.add(row.slotId);
    }
    return result;
  },

  /** 离线待领队列入队：先锁设备行，原子校验 20 条上限并按 idempotencyKey 幂等落库 */
  async enqueueOfflineExecution(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly id: DesktopExecutionId;
      readonly deviceId: DesktopDeviceId;
      readonly idempotencyKey: string;
      readonly maxQueuePerDevice: number;
      readonly queuedExpiresAt: Date;
      readonly payload: DesktopExecutionInsert;
    },
  ): Promise<
    | { readonly accepted: true; readonly rowId: string }
    | { readonly accepted: false; readonly reason: 'QUEUE_FULL' | 'DEVICE_REVOKED' }
  > {
    const scope = createTenantScope(tx, tenantId);
    const [device] = await scope
      .selectFrom(desktopDevices, eq(desktopDevices.id, input.deviceId), isNull(desktopDevices.deletedAt))
      .for('update')
      .limit(1);
    if (!device || device.status !== 'ACTIVE') {
      return { accepted: false, reason: 'DEVICE_REVOKED' };
    }

    const [existing] = await scope
      .selectFrom(desktopExecutions, eq(desktopExecutions.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing) {
      return { accepted: true, rowId: existing.id };
    }

    const [cnt] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(desktopExecutions)
      .where(
        scope.where(
          desktopExecutions,
          eq(desktopExecutions.deviceId, input.deviceId),
          eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
        ),
      );
    if ((cnt?.count ?? 0) >= input.maxQueuePerDevice) {
      return { accepted: false, reason: 'QUEUE_FULL' };
    }

    await scope.insert(desktopExecutions, {
      ...input.payload,
      status: 'QUEUED_OFFLINE',
      queuedExpiresAt: input.queuedExpiresAt,
      runningDeadlineAt: null,
    } as Omit<typeof desktopExecutions.$inferInsert, 'tenantId'>);
    return { accepted: true, rowId: input.id };
  },

  /**
   * 原子占领单槽位进入 DISPATCHING（依赖 uq_desktop_executions_active_slot 唯一部分索引）：
   * - R3-P2-3: 若 ledgerEntryId 非空，按 (tenantId, ledgerEntryId) 查最新记录，防漏判 :rN 重试行；
   * - 使用 PG SAVEPOINT 捕获 23505 冲突，避免外层事务进入 25P02 中止态。
   */
  async claimSlotForDispatch(
    tx: TenantTx,
    tenantId: TenantId,
    input: Omit<typeof desktopExecutions.$inferInsert, 'tenantId' | 'status' | 'dispatchedAt'>,
    now: Date,
  ): Promise<
    | { readonly acquired: true; readonly id: string; readonly alreadyCompleted?: boolean }
    | { readonly acquired: false; readonly reason: 'SLOT_BUSY' }
  > {
    const scope = createTenantScope(tx, tenantId);
    const [existing] = input.ledgerEntryId
      ? await scope
          .selectFrom(desktopExecutions, eq(desktopExecutions.ledgerEntryId, input.ledgerEntryId))
          .orderBy(desc(desktopExecutions.createdAt))
          .limit(1)
      : await scope
          .selectFrom(desktopExecutions, eq(desktopExecutions.idempotencyKey, input.idempotencyKey))
          .limit(1);

    let effectiveIdemKey = input.idempotencyKey;
    if (existing) {
      if (existing.status === 'COMPLETED') {
        return { acquired: true, id: existing.id, alreadyCompleted: true };
      }
      if (
        existing.status === 'DISPATCHING' ||
        existing.status === 'RUNNING' ||
        existing.status === 'NEED_HUMAN'
      ) {
        return { acquired: false, reason: 'SLOT_BUSY' };
      }
      const [cnt] = await tx
        .select({ priorCount: sql<number>`count(*)::int` })
        .from(desktopExecutions)
        .where(
          scope.where(
            desktopExecutions,
            input.ledgerEntryId
              ? eq(desktopExecutions.ledgerEntryId, input.ledgerEntryId)
              : eq(desktopExecutions.idempotencyKey, input.idempotencyKey),
          ),
        );
      effectiveIdemKey = `${input.idempotencyKey}:r${cnt?.priorCount ?? 1}`;
    }

    try {
      await withSavepoint(tx, 'desktop_claim_slot', async (spTx) => {
        const spScope = createTenantScope(spTx, tenantId);
        await spScope.insert(desktopExecutions, {
          ...input,
          idempotencyKey: effectiveIdemKey,
          status: 'DISPATCHING',
          dispatchedAt: now,
          runningDeadlineAt: null,
        } as Omit<typeof desktopExecutions.$inferInsert, 'tenantId'>);
      });
      return { acquired: true, id: input.id };
    } catch (err) {
      const pgErr = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
      const code = pgErr?.code ?? pgErr?.cause?.code;
      const constraint = pgErr?.constraint ?? pgErr?.cause?.constraint;
      if (code === '23505' && constraint === 'uq_desktop_executions_active_slot') {
        return { acquired: false, reason: 'SLOT_BUSY' };
      }
      throw err;
    }
  },

  /** 上线拉取未过期的最早 1 条 QUEUED_OFFLINE 任务（R3-P2-3: 显式附加 queuedExpiresAt > now） */
  async listUnexpiredQueuedForDevice(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    now: Date,
    limit = 20,
  ): Promise<DesktopExecutionRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        desktopExecutions,
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
        gt(desktopExecutions.queuedExpiresAt, now),
      )
      .orderBy(asc(desktopExecutions.createdAt), asc(desktopExecutions.id))
      .limit(limit);
  },

  /** 在 SAVEPOINT 内原子将 QUEUED_OFFLINE 推进为 DISPATCHING */
  async tryPromoteQueuedToDispatching(
    tx: TenantTx,
    tenantId: TenantId,
    executionId: DesktopExecutionId,
    now: Date,
  ): Promise<boolean> {
    try {
      return await withSavepoint(tx, 'desktop_promote_queued', async (spTx) => {
        const spScope = createTenantScope(spTx, tenantId);
        const [row] = await spScope
          .update(
            desktopExecutions,
            { status: 'DISPATCHING', dispatchedAt: now, updatedAt: now },
            eq(desktopExecutions.id, executionId),
            eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
            gt(desktopExecutions.queuedExpiresAt, now),
          )
          .returning({ id: desktopExecutions.id });
        return Boolean(row);
      });
    } catch (err) {
      const pgErr = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
      const code = pgErr?.code ?? pgErr?.cause?.code;
      const constraint = pgErr?.constraint ?? pgErr?.cause?.constraint;
      if (code === '23505' && constraint === 'uq_desktop_executions_active_slot') {
        return false;
      }
      throw err;
    }
  },

  async markRunningAfterAck(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerEntryId: string,
    runningDeadlineAt: Date,
    now: Date = new Date(),
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'RUNNING',
          ackedAt: now,
          startedAt: now,
          runningDeadlineAt,
          updatedAt: now,
        },
        eq(desktopExecutions.ledgerEntryId, ledgerEntryId),
        eq(desktopExecutions.status, 'DISPATCHING'),
      )
      .returning();
    return row ?? null;
  },

  async rollbackDispatchBeforeAck(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerEntryId: string,
    errorCode: string,
    errorMessage: string,
    now: Date = new Date(),
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    // 若为 OFFLINE_DEFERRED 回退至 QUEUED_OFFLINE，否则置 FAILED
    const [current] = await scope
      .selectFrom(
        desktopExecutions,
        eq(desktopExecutions.ledgerEntryId, ledgerEntryId),
        eq(desktopExecutions.status, 'DISPATCHING'),
      )
      .orderBy(desc(desktopExecutions.createdAt))
      .limit(1);
    if (!current) return null;
    const target =
      current.dispatchMode === 'OFFLINE_DEFERRED' &&
      current.queuedExpiresAt &&
      current.queuedExpiresAt > now
        ? { status: 'QUEUED_OFFLINE', dispatchedAt: null, updatedAt: now }
        : { status: 'FAILED', errorCode, errorMessage, finishedAt: now, updatedAt: now };
    const [row] = await scope
      .update(
        desktopExecutions,
        target,
        eq(desktopExecutions.id, current.id),
        eq(desktopExecutions.status, 'DISPATCHING'),
      )
      .returning();
    return row ?? null;
  },

  async cancelQueuedOfflineByLedgerId(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerEntryId: string,
    reason?: string,
    now: Date = new Date(),
    errorCode = 'USER_CANCELLED',
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'CANCELLED',
          errorCode,
          errorMessage: reason ?? '用户取消了离线待领任务',
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopExecutions.ledgerEntryId, ledgerEntryId),
        eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
      )
      .returning();
    return row ?? null;
  },

  /** 切换为 NEED_HUMAN 或原地刷新验证二维码：首次设置 10m 截止时间，原地刷新绝不续期原 humanDeadlineAt */
  async markExecutionNeedHuman(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    ledgerEntryId: string,
    humanDeadlineAt: Date,
    now: Date = new Date(),
    humanVerifyMedia?: {
      readonly kind: 'QR_CODE_IMAGE';
      readonly cosKey: string;
      readonly expiresAtIso: string;
      readonly refreshable: boolean;
    } | null,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const patch: Record<string, unknown> = {
      status: 'NEED_HUMAN',
      runningDeadlineAt: null,
      humanDeadlineAt: sql`COALESCE(${desktopExecutions.humanDeadlineAt}, ${humanDeadlineAt})`,
      updatedAt: now,
    };
    if (humanVerifyMedia !== undefined) {
      patch.humanVerifyMediaJson = humanVerifyMedia;
    }
    const [row] = await scope
      .update(
        desktopExecutions,
        patch,
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.ledgerEntryId, ledgerEntryId),
        inArray(desktopExecutions.status, ['RUNNING', 'NEED_HUMAN']),
      )
      .returning();
    return row ?? null;
  },

  /** 从 NEED_HUMAN 恢复 RUNNING：清理人工截止时间并重算 15m 在线执行截止时间 */
  async markExecutionResumedFromHuman(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    ledgerEntryId: string,
    runningDeadlineAt: Date,
    now: Date = new Date(),
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'RUNNING',
          humanDeadlineAt: null,
          runningDeadlineAt,
          updatedAt: now,
        },
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.ledgerEntryId, ledgerEntryId),
        eq(desktopExecutions.status, 'NEED_HUMAN'),
      )
      .returning();
    return row ?? null;
  },

  /** 收到 hands.result 终态回执：CAS 落终态并自动释放 uq_desktop_executions_active_slot */
  async markExecutionTerminalResult(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    executionId: string,
    input: {
      readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
      readonly resultJson?: Record<string, unknown> | null;
      readonly evidenceRefsJson?: Record<string, unknown> | null;
      readonly errorCode?: string | null;
      readonly errorMessage?: string | null;
    },
    now: Date = new Date(),
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: input.status,
          resultJson: input.resultJson ?? null,
          evidenceRefsJson: input.evidenceRefsJson ?? null,
          errorCode: input.errorCode ?? null,
          errorMessage: input.errorMessage ?? null,
          dispatchedAt: null,
          runningDeadlineAt: null,
          humanDeadlineAt: null,
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopExecutions.id, executionId),
        eq(desktopExecutions.deviceId, deviceId),
        inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
      )
      .returning();
    return row ?? null;
  },

  /** 迟到回调留痕：仅追加 result_json.lateCallback 子键供人工核实参考，绝不覆写 RECONCILE_REQUIRED 状态 */
  async appendLateCallbackToReconcile(
    tx: TenantTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    executionId: string,
    lateCallback: Record<string, unknown>,
    now: Date = new Date(),
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [existing] = await scope
      .selectFrom(
        desktopExecutions,
        eq(desktopExecutions.id, executionId),
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.status, 'RECONCILE_REQUIRED'),
      )
      .limit(1);
    if (!existing) return null;
    const mergedResult: Record<string, unknown> = {
      ...(existing.resultJson ?? {}),
      lateCallback: {
        ...lateCallback,
        receivedAtIso: now.toISOString(),
      },
    };
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          resultJson: mergedResult,
          updatedAt: now,
        },
        eq(desktopExecutions.id, executionId),
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.status, 'RECONCILE_REQUIRED'),
      )
      .returning();
    return row ?? null;
  },

  /** 解绑设备事务内原子状态收口 */
  async revokeDeviceAndCleanup(
    tx: AnyDbTx,
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    operatorUserId: string,
    now: Date,
  ) {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      desktopDevices,
      { status: 'REVOKED', revokedAt: now, revokedByUserId: operatorUserId, updatedAt: now },
      eq(desktopDevices.id, deviceId),
      isNull(desktopDevices.deletedAt),
    );

    // 同步软删该设备名下所有账号槽位，释放套餐槽位额度，避免「按渠道账号看」残留幽灵槽位
    await scope.update(
      desktopSlots,
      { deletedAt: now, updatedAt: now },
      eq(desktopSlots.deviceId, deviceId),
      isNull(desktopSlots.deletedAt),
    );

    const cancelledOffline = await scope
      .update(
        desktopExecutions,
        {
          status: 'CANCELLED',
          errorCode: 'DEVICE_UNBOUND',
          errorMessage: '设备已解绑，待领任务自动取消',
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopExecutions.deviceId, deviceId),
        eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
      )
      .returning({
        id: desktopExecutions.id,
        turnId: desktopExecutions.turnId,
        ledgerEntryId: desktopExecutions.ledgerEntryId,
        actionCode: desktopExecutions.actionCode,
        argsJson: desktopExecutions.argsJson,
      });

    const inFlightReconcile = await scope
      .update(
        desktopExecutions,
        {
          status: 'RECONCILE_REQUIRED',
          errorCode: 'DEVICE_UNBOUND_IN_FLIGHT',
          errorMessage: '任务执行期间设备被解绑，请人工核实平台状态',
          dispatchedAt: null,
          runningDeadlineAt: null,
          humanDeadlineAt: null,
          updatedAt: now,
        },
        eq(desktopExecutions.deviceId, deviceId),
        inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
      )
      .returning({
        id: desktopExecutions.id,
        turnId: desktopExecutions.turnId,
        ledgerEntryId: desktopExecutions.ledgerEntryId,
        actionCode: desktopExecutions.actionCode,
        argsJson: desktopExecutions.argsJson,
      });

    return { cancelledOffline, inFlightReconcile };
  },

  // ── 平台守护清扫（PlatformTx） ────────────────────────────────────────────────

  async listExpiredOfflineExecutionsPlatform(
    tx: PlatformTx,
    now: Date,
    limit: number,
    cursor?: { readonly ts: Date; readonly id: string },
  ): Promise<DesktopSweeperCandidate[]> {
    const conds = [
      eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
      lte(desktopExecutions.queuedExpiresAt, now),
    ];
    if (cursor) {
      conds.push(
        or(
          gt(desktopExecutions.queuedExpiresAt, cursor.ts),
          and(eq(desktopExecutions.queuedExpiresAt, cursor.ts), gt(desktopExecutions.id, cursor.id)),
        )!,
      );
    }
    const rows = await tx
      .select({
        id: desktopExecutions.id,
        tenantId: desktopExecutions.tenantId,
        deviceId: desktopExecutions.deviceId,
        status: desktopExecutions.status,
        taskTitle: desktopExecutions.taskTitle,
        turnId: desktopExecutions.turnId,
        ledgerEntryId: desktopExecutions.ledgerEntryId,
        queuedExpiresAt: desktopExecutions.queuedExpiresAt,
      })
      .from(desktopExecutions)
      .where(and(...conds))
      .orderBy(asc(desktopExecutions.queuedExpiresAt), asc(desktopExecutions.id))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      deviceId: r.deviceId,
      status: r.status,
      taskTitle: r.taskTitle,
      turnId: r.turnId,
      ledgerEntryId: r.ledgerEntryId,
      cursorTs: r.queuedExpiresAt ?? now,
    }));
  },

  async listTimedOutActiveExecutionsPlatform(
    tx: PlatformTx,
    now: Date,
    limit: number,
    cursor?: { readonly ts: Date; readonly id: string },
  ): Promise<DesktopSweeperCandidate[]> {
    const dispatchingCutoff = new Date(now.getTime() - 30_000);
    const timeoutCond = or(
      and(eq(desktopExecutions.status, 'NEED_HUMAN'), lte(desktopExecutions.humanDeadlineAt, now)),
      and(eq(desktopExecutions.status, 'RUNNING'), lte(desktopExecutions.runningDeadlineAt, now)),
      and(eq(desktopExecutions.status, 'DISPATCHING'), lte(desktopExecutions.dispatchedAt, dispatchingCutoff)),
    )!;
    const whereClause = cursor
      ? and(
          timeoutCond,
          or(
            gt(desktopExecutions.updatedAt, cursor.ts),
            and(eq(desktopExecutions.updatedAt, cursor.ts), gt(desktopExecutions.id, cursor.id)),
          )!,
        )
      : timeoutCond;
    const rows = await tx
      .select({
        id: desktopExecutions.id,
        tenantId: desktopExecutions.tenantId,
        deviceId: desktopExecutions.deviceId,
        status: desktopExecutions.status,
        taskTitle: desktopExecutions.taskTitle,
        turnId: desktopExecutions.turnId,
        ledgerEntryId: desktopExecutions.ledgerEntryId,
        updatedAt: desktopExecutions.updatedAt,
      })
      .from(desktopExecutions)
      .where(whereClause)
      .orderBy(asc(desktopExecutions.updatedAt), asc(desktopExecutions.id))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      deviceId: r.deviceId,
      status: r.status,
      taskTitle: r.taskTitle,
      turnId: r.turnId,
      ledgerEntryId: r.ledgerEntryId,
      cursorTs: r.updatedAt,
    }));
  },

  async markOfflineExpiredIfStillQueued(
    tx: TenantTx,
    tenantId: TenantId,
    executionId: string,
    now: Date,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'EXPIRED',
          errorCode: 'DESKTOP_OFFLINE_EXPIRED_24H',
          errorMessage: '桌面端超过 24 小时未上线，离线待领任务已自动作废',
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopExecutions.id, executionId),
        eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
      )
      .returning();
    return row ?? null;
  },

  async markHumanTakeoverTimeout(
    tx: TenantTx,
    tenantId: TenantId,
    executionId: string,
    now: Date,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'FAILED',
          errorCode: 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT',
          errorMessage: '本机人工验证超时，任务已安全终止',
          finishedAt: now,
          updatedAt: now,
        },
        eq(desktopExecutions.id, executionId),
        eq(desktopExecutions.status, 'NEED_HUMAN'),
      )
      .returning();
    return row ?? null;
  },

  async markActiveReconcileRequired(
    tx: TenantTx,
    tenantId: TenantId,
    executionId: string,
    now: Date,
  ): Promise<DesktopExecutionRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        desktopExecutions,
        {
          status: 'RECONCILE_REQUIRED',
          errorCode: 'DESKTOP_EXECUTION_TIMEOUT_15M',
          errorMessage: '已下发至桌面端执行后失联超时，请核对目标平台状态',
          dispatchedAt: null,
          runningDeadlineAt: null,
          humanDeadlineAt: null,
          updatedAt: now,
        },
        eq(desktopExecutions.id, executionId),
        inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING']),
      )
      .returning();
    return row ?? null;
  },
};
