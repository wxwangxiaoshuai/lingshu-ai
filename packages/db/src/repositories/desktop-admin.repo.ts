import { and, desc, eq, exists, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { DesktopDeviceId, TenantId } from '@lingshu/shared';
import type { PlatformTx } from '../client.js';
import {
  desktopDevices,
  desktopExecutions,
  desktopSlots,
  type DesktopDeviceRow,
  type DesktopExecutionRow,
  type DesktopSlotRow,
} from '../schema/desktop.js';

const ACTIVE_DEVICE_CAP = 2000;

export interface DesktopAdminListFilters {
  readonly q?: string;
  readonly tenantIds?: readonly TenantId[];
  readonly paused?: 'all' | 'paused' | 'active';
  readonly platform?: 'macos' | 'windows';
  readonly appVersion?: string;
  readonly attention?: 'queued' | 'running' | 'login_expired' | 'need_human';
  readonly includeRevokedExactId?: boolean;
}

export interface DesktopAdminDeviceKey {
  readonly id: string;
  readonly tenantId: string;
}

export interface DesktopAdminFleetBase {
  readonly activeCount: number;
  readonly pausedCount: number;
  readonly queuedTaskCount: number;
  readonly runningTaskCount: number;
  readonly loginExpiredSlotCount: number;
  readonly needHumanSlotCount: number;
  readonly appVersions: readonly string[];
  readonly activeKeys: readonly DesktopAdminDeviceKey[];
}

function activeDeviceWhere() {
  return and(eq(desktopDevices.status, 'ACTIVE'), isNull(desktopDevices.deletedAt));
}

function attentionExists(tx: PlatformTx, attention: DesktopAdminListFilters['attention']) {
  if (attention === 'queued') {
    return exists(
      tx
        .select({ one: sql`1` })
        .from(desktopExecutions)
        .where(
          and(
            eq(desktopExecutions.deviceId, desktopDevices.id),
            eq(desktopExecutions.status, 'QUEUED_OFFLINE'),
          ),
        ),
    );
  }
  if (attention === 'running') {
    return exists(
      tx
        .select({ one: sql`1` })
        .from(desktopExecutions)
        .where(
          and(
            eq(desktopExecutions.deviceId, desktopDevices.id),
            inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
          ),
        ),
    );
  }
  if (attention === 'login_expired' || attention === 'need_human') {
    const health = attention === 'login_expired' ? 'LOGIN_EXPIRED' : 'NEED_HUMAN';
    return exists(
      tx
        .select({ one: sql`1` })
        .from(desktopSlots)
        .where(
          and(
            eq(desktopSlots.deviceId, desktopDevices.id),
            eq(desktopSlots.health, health),
            isNull(desktopSlots.deletedAt),
          ),
        ),
    );
  }
  return undefined;
}

/** 平台级桌面运维只读查询：跨租户聚合，禁止回传 tokenHash 与任务原文 */
export const desktopAdminRepository = {
  async listDeviceKeysPlatform(
    tx: PlatformTx,
    filters: DesktopAdminListFilters,
  ): Promise<DesktopDeviceRow[]> {
    const q = filters.q?.trim();
    if (filters.includeRevokedExactId && q) {
      return tx
        .select()
        .from(desktopDevices)
        .where(and(eq(desktopDevices.id, q), isNull(desktopDevices.deletedAt)))
        .limit(1);
    }

    const conds = [activeDeviceWhere()];
    if (filters.paused === 'paused') conds.push(eq(desktopDevices.paused, true));
    if (filters.paused === 'active') conds.push(eq(desktopDevices.paused, false));
    if (filters.platform) conds.push(eq(desktopDevices.platform, filters.platform));
    if (filters.appVersion) conds.push(eq(desktopDevices.appVersion, filters.appVersion));
    if (q) {
      const keyword = or(
        ilike(desktopDevices.deviceName, `%${q}%`),
        eq(desktopDevices.id, q),
        filters.tenantIds && filters.tenantIds.length > 0
          ? inArray(desktopDevices.tenantId, [...filters.tenantIds])
          : undefined,
      );
      if (keyword) conds.push(keyword);
    }
    const attention = attentionExists(tx, filters.attention);
    if (attention) conds.push(attention);

    return tx
      .select()
      .from(desktopDevices)
      .where(and(...conds))
      .orderBy(desc(desktopDevices.lastSeenAt), desc(desktopDevices.createdAt))
      .limit(ACTIVE_DEVICE_CAP);
  },

  async findDeviceByIdPlatform(
    tx: PlatformTx,
    deviceId: DesktopDeviceId,
  ): Promise<DesktopDeviceRow | null> {
    const [row] = await tx
      .select()
      .from(desktopDevices)
      .where(and(eq(desktopDevices.id, deviceId), isNull(desktopDevices.deletedAt)))
      .limit(1);
    return row ?? null;
  },

  async listSlotsByDeviceIdsPlatform(
    tx: PlatformTx,
    deviceIds: readonly string[],
  ): Promise<DesktopSlotRow[]> {
    if (deviceIds.length === 0) return [];
    return tx
      .select()
      .from(desktopSlots)
      .where(and(inArray(desktopSlots.deviceId, [...deviceIds]), isNull(desktopSlots.deletedAt)));
  },

  async listRecentExecutionsPlatform(
    tx: PlatformTx,
    deviceId: DesktopDeviceId,
    limit = 10,
  ): Promise<
    Array<
      Pick<
        DesktopExecutionRow,
        'id' | 'taskTitle' | 'actionCode' | 'status' | 'errorMessage' | 'createdAt' | 'finishedAt'
      >
    >
  > {
    return tx
      .select({
        id: desktopExecutions.id,
        taskTitle: desktopExecutions.taskTitle,
        actionCode: desktopExecutions.actionCode,
        status: desktopExecutions.status,
        errorMessage: desktopExecutions.errorMessage,
        createdAt: desktopExecutions.createdAt,
        finishedAt: desktopExecutions.finishedAt,
      })
      .from(desktopExecutions)
      .where(eq(desktopExecutions.deviceId, deviceId))
      .orderBy(desc(desktopExecutions.createdAt))
      .limit(limit);
  },

  async loadFleetBasePlatform(tx: PlatformTx): Promise<DesktopAdminFleetBase> {
    const activeKeys = await tx
      .select({ id: desktopDevices.id, tenantId: desktopDevices.tenantId })
      .from(desktopDevices)
      .where(activeDeviceWhere())
      .limit(ACTIVE_DEVICE_CAP);

    const [paused] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(desktopDevices)
      .where(and(activeDeviceWhere(), eq(desktopDevices.paused, true)));

    const activeIds = activeKeys.map((row) => row.id);
    const emptyCounts = {
      queuedTaskCount: 0,
      runningTaskCount: 0,
      loginExpiredSlotCount: 0,
      needHumanSlotCount: 0,
    };
    const taskAndSlot = activeIds.length === 0 ? emptyCounts : await countTasksAndSlots(tx, activeIds);

    const versionRows = await tx
      .selectDistinct({ appVersion: desktopDevices.appVersion })
      .from(desktopDevices)
      .where(activeDeviceWhere());

    return {
      activeCount: activeKeys.length,
      pausedCount: paused?.count ?? 0,
      ...taskAndSlot,
      appVersions: versionRows.map((row) => row.appVersion).sort(),
      activeKeys,
    };
  },
};

async function countTasksAndSlots(tx: PlatformTx, activeIds: readonly string[]) {
  const [queued] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(desktopExecutions)
    .where(
      and(inArray(desktopExecutions.deviceId, [...activeIds]), eq(desktopExecutions.status, 'QUEUED_OFFLINE')),
    );
  const [running] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(desktopExecutions)
    .where(
      and(
        inArray(desktopExecutions.deviceId, [...activeIds]),
        inArray(desktopExecutions.status, ['DISPATCHING', 'RUNNING', 'NEED_HUMAN']),
      ),
    );
  const [loginExpired] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(desktopSlots)
    .where(
      and(
        inArray(desktopSlots.deviceId, [...activeIds]),
        eq(desktopSlots.health, 'LOGIN_EXPIRED'),
        isNull(desktopSlots.deletedAt),
      ),
    );
  const [needHuman] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(desktopSlots)
    .where(
      and(
        inArray(desktopSlots.deviceId, [...activeIds]),
        eq(desktopSlots.health, 'NEED_HUMAN'),
        isNull(desktopSlots.deletedAt),
      ),
    );
  return {
    queuedTaskCount: queued?.count ?? 0,
    runningTaskCount: running?.count ?? 0,
    loginExpiredSlotCount: loginExpired?.count ?? 0,
    needHumanSlotCount: needHuman?.count ?? 0,
  };
}
