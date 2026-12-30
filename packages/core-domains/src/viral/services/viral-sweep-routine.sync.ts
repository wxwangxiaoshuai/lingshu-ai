import {
  type RoutineScheduleConfig,
  type TenantContext,
  type ViralPlanEntitlements,
} from '@lingshu/shared';
import { proactiveRoutineRepository, type TenantTx } from '@lingshu/db';
import {
  computeNextScheduledRunAt,
  DEFAULT_REACH_WINDOW,
} from '../../agent-ops/proactive-schedule.domain.js';

interface ViralSweepSlotSpec {
  readonly marker: string;
  readonly name: string;
  readonly scheduleConfig: RoutineScheduleConfig;
}

/** 按套餐 sweepCadence 生成对应的 946 爆款雷达自动巡检计划槽位（东八区结构化频次） */
export function buildViralSweepSlotSpecs(
  cadence: ViralPlanEntitlements['sweepCadence'],
): readonly ViralSweepSlotSpec[] {
  if (cadence === 'WEEKLY_2') {
    return [
      {
        marker: 'system:viral_sweep:slot1',
        name: '爆款雷达自动巡检（周一）',
        scheduleConfig: { cadence: 'WEEKLY', dayOfWeek: 1, timeHm: '09:30' },
      },
      {
        marker: 'system:viral_sweep:slot2',
        name: '爆款雷达自动巡检（周四）',
        scheduleConfig: { cadence: 'WEEKLY', dayOfWeek: 4, timeHm: '09:30' },
      },
    ];
  }
  if (cadence === 'DAILY_2') {
    return [
      {
        marker: 'system:viral_sweep:slot1',
        name: '爆款雷达自动巡检（早间）',
        scheduleConfig: { cadence: 'DAILY', timeHm: '09:30' },
      },
      {
        marker: 'system:viral_sweep:slot2',
        name: '爆款雷达自动巡检（晚间）',
        scheduleConfig: { cadence: 'DAILY', timeHm: '18:30' },
      },
    ];
  }
  return [
    {
      marker: 'system:viral_sweep:slot1',
      name: '爆款雷达自动巡检（每日）',
      scheduleConfig: { cadence: 'DAILY', timeHm: '09:30' },
    },
  ];
}

/** 幂等同步租户爆款雷达自动巡检任务，使套餐 sweepCadence 真正落地调度 */
export async function syncViralSweepRoutinesInTx(
  tx: TenantTx,
  ctx: TenantContext,
  cadence: ViralPlanEntitlements['sweepCadence'],
  hasActiveMonitors: boolean,
): Promise<void> {
  const existing = (await proactiveRoutineRepository.listActiveOrPaused(tx, ctx.tenantId)).filter(
    (r) =>
      r.routineType === 'VIRAL_BENCHMARK_SWEEP' &&
      r.instructionText?.startsWith('system:viral_sweep:'),
  );
  if (!hasActiveMonitors) {
    for (const row of existing) {
      if (row.status === 'ACTIVE') {
        await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, row.id, {
          status: 'PAUSED_MANUAL',
          statusReason: '暂无启用中的行业词或对标账号，已自动暂停巡检',
        });
      }
    }
    return;
  }

  const desiredSlots = buildViralSweepSlotSpecs(cadence);
  const desiredMarkers = new Set(desiredSlots.map((s) => s.marker));
  const byMarker = new Map(existing.map((r) => [r.instructionText ?? '', r]));
  const now = new Date();

  for (const slot of desiredSlots) {
    const nextRunAt = computeNextScheduledRunAt(slot.scheduleConfig, now, DEFAULT_REACH_WINDOW);
    const prev = byMarker.get(slot.marker);
    if (prev) {
      await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, prev.id, {
        name: slot.name,
        scheduleConfig: slot.scheduleConfig,
        status: 'ACTIVE',
        statusReason: null,
        nextRunAt,
      });
    } else {
      await proactiveRoutineRepository.insert(tx, ctx.tenantId, {
        scope: 'TENANT',
        storeId: null,
        ownerUserId: ctx.userId,
        recipientPolicy: 'SCOPE_MANAGERS',
        kind: 'SCHEDULED',
        routineType: 'VIRAL_BENCHMARK_SWEEP',
        name: slot.name,
        scheduleConfig: slot.scheduleConfig,
        thresholdConfig: null,
        instructionText: slot.marker,
        nextRunAt,
      });
    }
  }

  for (const row of existing) {
    if (!desiredMarkers.has(row.instructionText ?? '') && row.status === 'ACTIVE') {
      await proactiveRoutineRepository.updateFields(tx, ctx.tenantId, row.id, {
        status: 'PAUSED_MANUAL',
        statusReason: '已按当前套餐巡检频次自动收口',
      });
    }
  }
}
