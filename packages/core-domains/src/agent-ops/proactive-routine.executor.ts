import { LeaseError } from '@lingshu/shared';
import {
  proactiveBroadcastRepository,
  proactiveRoutineRepository,
  subscriptionRepository,
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
  type ProactiveRoutineRow,
  type TenantTx,
} from '@lingshu/db';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  IdFactory,
  PROACTIVE_ROUTINE_LIMITS,
  formatChinaShortDateTime,
  type ProactiveBroadcastItemId,
  type ProactiveBriefProps,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type TenantContext,
  type TenantId,
  type TestRunProactiveRoutineResponseDto,
  type UserId,
} from '@lingshu/shared';
import type { ProactiveBriefAggregator } from './proactive-brief.aggregator.js';
import type { ProactiveProbeRunner } from './proactive-probe.runner.js';
import { canManageRoutine, isSubscriptionUsable } from './proactive-routine.policy.js';
import type {
  ProactiveCreditQueryPort,
  ProactiveRoutineService,
} from './proactive-routine.service.js';
import {
  computeNextReachWindowStartUtc,
  isNowInReachWindow,
} from './proactive-schedule.domain.js';

export interface ProactiveConcurrencySlotPort {
  acquire(
    tenantId: TenantId,
    runSlotId: string,
    limit: number,
    ttlMs: number,
  ): Promise<import('@lingshu/redis').LockHandle | null>;
}

export interface CustomRoutineTurnDispatchPort {
  dispatchReadOnlyTurn(input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly runId: ProactiveRoutineRunId;
    readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
    readonly recipientUserIds: readonly UserId[];
  }): Promise<{ readonly turnId: string; readonly sessionId: string }>;
}

export interface ProactiveExecutorDeps {
  readonly db: LingShuDb;
  readonly lock: Pick<DistributedLockPort, 'acquire'>;
  readonly routineService: ProactiveRoutineService;
  readonly creditQueryPort: ProactiveCreditQueryPort;
  readonly briefAggregator: ProactiveBriefAggregator;
  readonly probeRunner: ProactiveProbeRunner;
  readonly concurrencySlot?: ProactiveConcurrencySlotPort;
  readonly customRoutineTurnDispatch?: CustomRoutineTurnDispatchPort;
  /** Feature 934：PRO 套餐 GEO 周期真探针专用执行分支（严禁跌入 BUSINESS_BRIEF 错跑经营简报） */
  readonly geoPeriodicProbeTrigger?: (input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly windowKey: string;
  }) => Promise<{ readonly probeRunId?: string; readonly reservedWords: number; readonly summaryText: string }>;
  /** Feature 931：爆款雷达双模免费定时巡检执行分支（0 积分，仅当 newHighPotentialCount > 0 才推管家播报） */
  readonly viralBenchmarkSweepTrigger?: (input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly windowKey: string;
  }) => Promise<{
    readonly newHighPotentialCount: number;
    readonly summaryText: string;
    readonly bullets: readonly string[];
  }>;
  /** Feature 928/927：企微养熟、复盘与社群健康 4 类巡检专用执行分支（跳过 50 点门槛，支持扇出管家播报） */
  readonly wecomNurtureRoutineTrigger?: (input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly windowKey: string;
  }) => Promise<{
    readonly skippedCredit?: boolean;
    readonly summaryText: string;
    readonly bullets?: readonly string[];
    readonly broadcasts?: ReadonlyArray<{
      readonly broadcastKind: import('@lingshu/shared').ProactiveBroadcastKind;
      readonly title: string;
      readonly cardPayload: import('@lingshu/shared').ProactiveBriefProps;
    }>;
  }>;
  /** Feature 924：公域评论区每日自动巡检执行分支（异步多槽位派发，返回 ASYNC_DISPATCHED） */
  readonly commentPatrolRoutineTrigger?: (input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly runId: ProactiveRoutineRunId;
    readonly windowKey: string;
  }) => Promise<{
    readonly dispatchedCount: number;
    readonly skippedReasonZh?: string;
    readonly summaryText: string;
  }>;
  /** Feature 923：PRO+ 定期商圈门店竞品静默巡检执行分支（无异动返回 hasAnomaly=false 静默跳过） */
  readonly mapDistrictPatrolTrigger?: (input: {
    readonly ctx: TenantContext;
    readonly routine: ProactiveRoutineRow;
    readonly windowKey: string;
  }) => Promise<{
    readonly hasAnomaly: boolean;
    readonly summaryText: string;
    readonly bullets: readonly string[];
  }>;
}

export interface ExecuteRoutineOptions {
  readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
  readonly windowKey: string;
  readonly bypassQuietWindow: boolean;
  readonly now?: Date;
}

export type ExecuteRoutineResult =
  | {
      readonly mode: 'SYNC';
      readonly status: string;
      readonly summaryText: string;
      readonly broadcastId?: ProactiveBroadcastItemId;
      readonly runId?: ProactiveRoutineRunId;
    }
  | {
      readonly mode: 'ASYNC_DISPATCHED';
      readonly status: 'RUNNING';
      readonly runId: ProactiveRoutineRunId;
      readonly summaryText: string;
    }
  | {
      readonly mode: 'CONCURRENCY_REQUEUE';
      readonly delayMs: number;
      readonly summaryText: string;
    };

export interface FinalizeCustomRoutineTurnInput {
  readonly routineId: ProactiveRoutineId;
  readonly runId: ProactiveRoutineRunId;
  readonly triggerMode: 'SCHEDULED' | 'MANUAL_TEST';
  readonly recipientUserIds: readonly UserId[];
  readonly agentRunId: string | null;
  readonly succeeded: boolean;
  readonly finalText: string;
  readonly consumedCredits: number;
  readonly errorMessage?: string | null;
  readonly now?: Date;
}

function truncateText(input: string, maxLen: number): string {
  return input.length <= maxLen ? input : `${input.slice(0, maxLen - 1)}…`;
}

function sanitizeErrorMessage(err: unknown): string {
  if (err instanceof AppError) return err.message;
  if (err instanceof Error) return err.message.slice(0, 200) || '执行发生未知异常';
  return '执行发生未知异常';
}

function buildCreditSkipOrAutoPauseBroadcast(
  routine: ProactiveRoutineRow,
  runId: ProactiveRoutineRunId,
  minPoints: number,
  autoPaused: boolean,
  now: Date,
) {
  const title = autoPaused
    ? `「${routine.name}」因能量点不足已自动暂停`
    : `「${routine.name}」因能量点不足已跳过`;
  const summaryText = autoPaused
    ? `「${routine.name}」已连续 3 次因能量点不足跳过，现已自动暂停。本次跳过未扣费，充值后可一键恢复。`
    : `当前可用能量点不足（最低需 ${minPoints} 点），本次「${routine.name}」已跳过且未扣费。`;
  const cardPayload: ProactiveBriefProps = {
    broadcastKind: autoPaused ? 'AUTO_PAUSED' : 'CREDIT_SKIP',
    routineId: routine.id,
    routineType: routine.routineType,
    routineName: routine.name,
    title,
    timestampLabel: formatChinaShortDateTime(now),
    metaHint: '0 积分 · 未扣费',
    tone: 'warning',
    summaryText,
    primaryNavPath: '/settings/billing',
    primaryNavLabel: '前往充值',
    allowResumeRoutine: autoPaused,
  };
  return {
    routineId: routine.id,
    runId,
    broadcastKind: cardPayload.broadcastKind,
    title,
    cardPayload,
  };
}

function buildErrorAutoPauseBroadcast(
  routine: ProactiveRoutineRow,
  runId: ProactiveRoutineRunId,
  safeReason: string,
  now: Date,
) {
  const title = `「${routine.name}」连续异常已自动暂停`;
  const cardPayload: ProactiveBriefProps = {
    broadcastKind: 'AUTO_PAUSED',
    routineId: routine.id,
    routineType: routine.routineType,
    routineName: routine.name,
    title,
    timestampLabel: formatChinaShortDateTime(now),
    metaHint: '连续 3 次失败已保护暂停',
    tone: 'danger',
    summaryText: `「${routine.name}」已连续 3 次执行失败（最近原因：${safeReason}），系统已自动暂停避免反复报错。`,
    allowResumeRoutine: true,
  };
  return {
    routineId: routine.id,
    runId,
    broadcastKind: 'AUTO_PAUSED' as const,
    title,
    cardPayload,
  };
}

/** 三端共享主动托管执行核（apps/job-worker、apps/api、apps/agent-worker 共同复用） */
export function createProactiveRoutineExecutor(deps: ProactiveExecutorDeps) {
  async function recordFailureAndAutoPauseInTx(
    tx: TenantTx,
    tenantId: TenantId,
    routine: ProactiveRoutineRow,
    runId: ProactiveRoutineRunId,
    recipients: readonly UserId[],
    triggerMode: 'SCHEDULED' | 'MANUAL_TEST',
    safeMsg: string,
    agentRunId: string | null,
    now: Date,
  ): Promise<void> {
    await proactiveRoutineRepository.finishRun(tx, tenantId, runId, {
      status: 'FAILED',
      consumedPoints: 0,
      errorMessage: truncateText(safeMsg, 300),
      summaryText: truncateText(`执行失败：${safeMsg}`, 400),
      agentRunId,
    });
    if (triggerMode === 'SCHEDULED') {
      const nextErrors = routine.consecutiveErrors + 1;
      const shouldAutoPause = nextErrors >= PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_ERRORS;
      await proactiveRoutineRepository.recordErrorOutcome(
        tx,
        tenantId,
        routine.id,
        nextErrors,
        shouldAutoPause,
        truncateText(safeMsg, 180),
      );
      if (shouldAutoPause) {
        await deps.routineService.fanoutBroadcastInTx(
          tx,
          tenantId,
          recipients,
          buildErrorAutoPauseBroadcast(routine, runId, safeMsg, now),
        );
      }
    }
  }

  async function executeScheduledRoutine(
    tenantId: TenantId,
    routineId: ProactiveRoutineId,
    options: ExecuteRoutineOptions,
  ): Promise<ExecuteRoutineResult> {
    const now = options.now ?? new Date();
    const safeWindow = options.windowKey.replace(/[^a-zA-Z0-9_-]/g, '_');

    const lock = await deps.lock.acquire({
      target: { scope: 'tenant', tenantId, resource: `proactive_exec_${routineId}_${safeWindow}` },
      ttlMs: 60_000,
      autoRenew: true,
      waitTimeoutMs: 0,
    });
    if (!lock) {
      return { mode: 'SYNC', status: 'DUPLICATE_SKIPPED', summaryText: '同窗口任务正在执行中，已幂等跳过' };
    }

    let slot: import('@lingshu/redis').LockHandle | null = null;
    const checkLease = async () => {
      await Promise.all([lock.checkpoint('remote'), slot?.checkpoint('remote')]);
      if (lock.checkLocal() !== 'active' || (slot && slot.checkLocal() !== 'active')) {
        throw new LeaseError('LEASE_UNAVAILABLE');
      }
    };
    try {
      const preflight = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const [tenant, sub] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          subscriptionRepository.findByTenant(tx, tenantId),
        ]);
        if (
          !tenant ||
          tenant.status === 'FROZEN_READONLY' ||
          tenant.status === 'ARCHIVED' ||
          tenant.status === 'INACTIVE' ||
          !isSubscriptionUsable(sub)
        ) {
          return { action: 'TENANT_INACTIVE' as const };
        }
        const routine = await proactiveRoutineRepository.findById(tx, tenantId, routineId);
        if (!routine || routine.deletedAt || (options.triggerMode === 'SCHEDULED' && routine.status !== 'ACTIVE')) {
          return { action: 'ROUTINE_INACTIVE' as const };
        }
        const authCheck = await deps.routineService.verifyOwnerAndScopeInTx(tx, tenantId, routine);
        if (!authCheck.valid) {
          await proactiveRoutineRepository.markPausedPermissionRevoked(
            tx,
            tenantId,
            routine.id,
            authCheck.reason,
          );
          await deps.routineService.deliverPermissionPausedNoticeInTx(tx, tenantId, routine);
          return { action: 'PERMISSION_REVOKED' as const };
        }

        const reachWindow = await deps.routineService.getReachWindowInTx(tx, tenantId);
        if (!options.bypassQuietWindow && !isNowInReachWindow(now, reachWindow)) {
          const nextAt = computeNextReachWindowStartUtc(now, reachWindow);
          await proactiveRoutineRepository.rescheduleNextRunAt(tx, tenantId, routine.id, nextAt);
          await proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
            routineId: routine.id,
            windowKey: options.windowKey,
            triggerMode: options.triggerMode,
            status: 'SKIPPED_QUIET',
            consumedPoints: 0,
            summaryText: '命中东八区静默时段，已自动顺延至下一触达窗口执行',
          });
          return { action: 'DEFERRED_QUIET' as const };
        }

        const recipients = await deps.routineService.resolveAuthorizedRecipientsInTx(
          tx,
          tenantId,
          routine,
        );
        const snap = (tenant.entitlementsSnapshot ?? {}) as { cloudConcurrencyLimit?: number };
        const ownerCtx: TenantContext = {
          ...authCheck.ownerCtx,
          entitlements: {
            ...authCheck.ownerCtx.entitlements,
            cloudConcurrencyLimit: snap.cloudConcurrencyLimit,
          },
        };
        return { action: 'PROCEED' as const, routine, ownerCtx, recipients };
      });

      if (preflight.action !== 'PROCEED') {
        return { mode: 'SYNC', status: preflight.action, summaryText: '前置校验已拦截或顺延' };
      }

      if (
        preflight.routine.routineType === 'BUSINESS_BRIEF' &&
        options.triggerMode === 'SCHEDULED' &&
        deps.concurrencySlot
      ) {
        const concLimit = preflight.ownerCtx.entitlements?.cloudConcurrencyLimit ?? 2;
        const runSlotId = `prtn_${routineId}_${safeWindow}`;
        const acquired = await deps.concurrencySlot.acquire(tenantId, runSlotId, concLimit, 60_000);
        if (!acquired) {
          return {
            mode: 'CONCURRENCY_REQUEUE',
            delayMs: 3_000 + Math.floor(Math.random() * 2_000),
            summaryText: '租户云端并发槽已满，延迟重入队等待',
          };
        }
        slot = acquired;
      }

      await checkLease();
      const run = await withTenantTransaction(deps.db, tenantId, (tx) =>
        proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
          routineId: preflight.routine.id,
          windowKey: options.windowKey,
          triggerMode: options.triggerMode,
          status: 'RUNNING',
        }),
      );
      if (!run) {
        return { mode: 'SYNC', status: 'DUPLICATE', summaryText: '同窗口运行记录已存在，已幂等跳过' };
      }

      // 最前置定量只读余额预检（零 Hold、零 LLM；GEO 周期探针、931 爆款雷达巡检与 928 企微 3 类巡检均跳过 50 积分门槛）
      const skipCreditGate =
        preflight.routine.routineType === 'GEO_PERIODIC_PROBE' ||
        preflight.routine.routineType === 'VIRAL_BENCHMARK_SWEEP' ||
        preflight.routine.routineType === 'WECOM_WAKEUP_SCAN' ||
        preflight.routine.routineType === 'WECOM_MOMENTS_SCHEDULE' ||
        preflight.routine.routineType === 'WECOM_FEEDBACK_CLUSTER' ||
        preflight.routine.routineType === 'WECOM_GROUP_HEALTH_PATROL';
      const creditSummary = skipCreditGate
        ? { signedNetAvailablePoints: PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS }
        : await deps.creditQueryPort.getAccountSummary(preflight.ownerCtx);
      const minPoints = PROACTIVE_ROUTINE_LIMITS.MIN_CREDIT_ENTRY_POINTS;
      if (!skipCreditGate && creditSummary.signedNetAvailablePoints < minPoints) {
        await checkLease();
        let firstBroadcastId: ProactiveBroadcastItemId | undefined;
        await withTenantTransaction(deps.db, tenantId, async (tx) => {
          const nextSkips =
            options.triggerMode === 'SCHEDULED'
              ? preflight.routine.consecutiveCreditSkips + 1
              : preflight.routine.consecutiveCreditSkips;
          const shouldAutoPause =
            options.triggerMode === 'SCHEDULED' &&
            nextSkips >= PROACTIVE_ROUTINE_LIMITS.MAX_CONSECUTIVE_CREDIT_SKIPS;
          await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
            status: 'SKIPPED_CREDIT',
            consumedPoints: 0,
            summaryText: truncateText(
              `可用能量点 ${creditSummary.signedNetAvailablePoints} 低于最低准入门槛 ${minPoints} 点，已跳过且未扣费`,
              400,
            ),
          });
          if (options.triggerMode === 'SCHEDULED') {
            await proactiveRoutineRepository.recordCreditSkipOutcome(
              tx,
              tenantId,
              preflight.routine.id,
              nextSkips,
              shouldAutoPause,
            );
          }
          const ids = await deps.routineService.fanoutBroadcastInTx(
            tx,
            tenantId,
            preflight.recipients,
            buildCreditSkipOrAutoPauseBroadcast(
              preflight.routine,
              run.id,
              minPoints,
              shouldAutoPause,
              now,
            ),
          );
          firstBroadcastId = ids[0];
        });
        return {
          mode: 'SYNC',
          status: 'SKIPPED_CREDIT',
          summaryText: '能量点不足，已跳过且未扣费',
          broadcastId: firstBroadcastId,
          runId: run.id,
        };
      }

      if (preflight.routine.routineType === 'CUSTOM_ROUTINE') {
        if (!deps.customRoutineTurnDispatch) {
          throw new Error('自定义周期任务派发端口未配置');
        }
        try {
          await deps.customRoutineTurnDispatch.dispatchReadOnlyTurn({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            runId: run.id,
            triggerMode: options.triggerMode,
            recipientUserIds: preflight.recipients,
          });
          return {
            mode: 'ASYNC_DISPATCHED',
            status: 'RUNNING',
            runId: run.id,
            summaryText: '已提交至 AI 总管家后台试跑，完成后将自动投递至「管家播报」',
          };
        } catch (err) {
        await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `派发失败：${safeMsg}`, runId: run.id };
        }
      }

      if (
        preflight.routine.routineType === 'WECOM_WAKEUP_SCAN' ||
        preflight.routine.routineType === 'WECOM_MOMENTS_SCHEDULE' ||
        preflight.routine.routineType === 'WECOM_FEEDBACK_CLUSTER' ||
        preflight.routine.routineType === 'WECOM_GROUP_HEALTH_PATROL'
      ) {
        if (!deps.wecomNurtureRoutineTrigger) {
          await checkLease();
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              '企微养熟巡检执行器未配置',
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: '企微养熟巡检执行器未配置', runId: run.id };
        }
        try {
          const res = await deps.wecomNurtureRoutineTrigger({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            windowKey: options.windowKey,
          });
          await checkLease();
          if (res.skippedCredit) {
            await withTenantTransaction(deps.db, tenantId, async (tx) => {
              await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
                status: 'SKIPPED_CREDIT',
                consumedPoints: 0,
                summaryText: truncateText(res.summaryText, 400),
              });
            });
            return { mode: 'SYNC', status: 'SKIPPED_CREDIT', summaryText: res.summaryText, runId: run.id };
          }
          let firstBroadcastId: ProactiveBroadcastItemId | undefined;
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SUCCEEDED',
              consumedPoints: 0,
              summaryText: truncateText(res.summaryText, 400),
            });
            // R3-P1-1 & R4-P2-1：同事务扇出 AC-10 三类管家播报（末槽换码/沉寂群破冰/周一侧边栏助攻战报）并记录首条 broadcastId
            for (const b of res.broadcasts ?? []) {
              const ids = await deps.routineService.fanoutBroadcastInTx(tx, tenantId, preflight.recipients, {
                routineId: preflight.routine.id,
                runId: run.id,
                broadcastKind: b.broadcastKind,
                title: b.title,
                cardPayload: b.cardPayload,
              });
              if (!firstBroadcastId && ids[0]) firstBroadcastId = ids[0];
            }
            if (options.triggerMode === 'SCHEDULED') {
              await proactiveRoutineRepository.resetFailureCountersAndMarkRan(tx, tenantId, preflight.routine.id, now, 'SUCCEEDED');
            }
          });
          return { mode: 'SYNC', status: 'SUCCEEDED', summaryText: res.summaryText, runId: run.id, broadcastId: firstBroadcastId };
        } catch (err) {
          await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `执行失败：${safeMsg}`, runId: run.id };
        }
      }

      if (preflight.routine.routineType === 'MAP_DISTRICT_PATROL') {
        if (!deps.mapDistrictPatrolTrigger) {
          await checkLease();
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SKIPPED_NORMAL',
              consumedPoints: 0,
              summaryText: '商圈竞品巡检执行器未装配，本次跳过',
            }),
          );
          return { mode: 'SYNC', status: 'SKIPPED_NORMAL', summaryText: '商圈竞品巡检执行器未装配', runId: run.id };
        }
        try {
          const patrolRes = await deps.mapDistrictPatrolTrigger({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            windowKey: options.windowKey,
          });
          await checkLease();
          if (!patrolRes.hasAnomaly) {
            await withTenantTransaction(deps.db, tenantId, (tx) =>
              proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
                status: 'SKIPPED_NORMAL',
                consumedPoints: 0,
                summaryText: truncateText(patrolRes.summaryText, 400),
              }),
            );
            return { mode: 'SYNC', status: 'SKIPPED_NORMAL', summaryText: patrolRes.summaryText, runId: run.id };
          }
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SUCCEEDED',
              consumedPoints: 0,
              summaryText: truncateText(patrolRes.summaryText, 400),
            });
            await proactiveBroadcastRepository.insertMany(
              tx,
              tenantId,
              preflight.recipients.map((recipientId) => ({
                userId: recipientId,
                routineId: preflight.routine.id as ProactiveRoutineId,
                runId: run.id,
                broadcastKind: 'BRIEF' as const,
                title: `${preflight.routine.name}发现商圈异动`,
                cardPayload: {
                  broadcastId: IdFactory.proactiveBroadcastItem(),
                  routineId: preflight.routine.id as ProactiveRoutineId,
                  routineName: preflight.routine.name,
                  broadcastKind: 'BRIEF' as const,
                  tone: 'brand' as const,
                  title: `${preflight.routine.name}发现商圈异动`,
                  timestampLabel: formatChinaShortDateTime(now),
                  summary: patrolRes.summaryText,
                  bullets: [...patrolRes.bullets].slice(0, 5),
                },
              })),
            );
          });
          return { mode: 'SYNC', status: 'SUCCEEDED', summaryText: patrolRes.summaryText, runId: run.id };
        } catch (err) {
          await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `执行失败：${safeMsg}`, runId: run.id };
        }
      }

      if (preflight.routine.routineType === 'PUBLIC_COMMENT_PATROL') {
        if (!deps.commentPatrolRoutineTrigger) {
          await checkLease();
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              '公域评论每日巡检执行器未配置',
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: '公域评论每日巡检执行器未配置', runId: run.id };
        }
        try {
          const dispatchRes = await deps.commentPatrolRoutineTrigger({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            runId: run.id,
            windowKey: options.windowKey,
          });
          await checkLease();
          if (dispatchRes.dispatchedCount > 0) {
            return {
              mode: 'ASYNC_DISPATCHED',
              status: 'RUNNING',
              runId: run.id,
              summaryText: dispatchRes.summaryText,
            };
          }
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SKIPPED_NORMAL',
              consumedPoints: 0,
              summaryText: truncateText(dispatchRes.skippedReasonZh ?? dispatchRes.summaryText, 400),
            });
          });
          return {
            mode: 'SYNC',
            status: 'SKIPPED_NORMAL',
            summaryText: dispatchRes.skippedReasonZh ?? dispatchRes.summaryText,
            runId: run.id,
          };
        } catch (err) {
          await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `执行失败：${safeMsg}`, runId: run.id };
        }
      }

      if (preflight.routine.routineType === 'VIRAL_BENCHMARK_SWEEP') {
        if (!deps.viralBenchmarkSweepTrigger) {
          await checkLease();
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              '爆款雷达巡检执行器未配置',
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: '爆款雷达巡检执行器未配置', runId: run.id };
        }
        try {
          const sweepRes = await deps.viralBenchmarkSweepTrigger({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            windowKey: options.windowKey,
          });
          await checkLease();
          let firstBroadcastId: ProactiveBroadcastItemId | undefined;
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SUCCEEDED',
              consumedPoints: 0,
              summaryText: truncateText(sweepRes.summaryText, 400),
            });
            if (options.triggerMode === 'SCHEDULED') {
              await proactiveRoutineRepository.resetFailureCountersAndMarkRan(
                tx,
                tenantId,
                preflight.routine.id,
                now,
                'SUCCEEDED',
              );
            }
            if (sweepRes.newHighPotentialCount > 0) {
              const ids = await deps.routineService.fanoutBroadcastInTx(
                tx,
                tenantId,
                preflight.recipients,
                {
                  routineId: preflight.routine.id,
                  runId: run.id,
                  broadcastKind: 'BRIEF',
                  title: `发现 ${sweepRes.newHighPotentialCount} 条高潜爆款推荐`,
                  cardPayload: {
                    broadcastKind: 'BRIEF',
                    routineId: preflight.routine.id,
                    routineType: preflight.routine.routineType,
                    routineName: preflight.routine.name,
                    title: `发现 ${sweepRes.newHighPotentialCount} 条高潜爆款推荐`,
                    timestampLabel: formatChinaShortDateTime(now),
                    tone: 'brand',
                    summaryText: sweepRes.summaryText,
                    bullets: [...sweepRes.bullets].slice(0, 8),
                    primaryNavPath: '/viral',
                    primaryNavLabel: '前往追爆中心',
                    allowDraftChat: true,
                    allowPauseRoutine: true,
                  },
                },
              );
              firstBroadcastId = ids[0];
            }
          });
          return {
            mode: 'SYNC',
            status: 'SUCCEEDED',
            summaryText: sweepRes.summaryText,
            broadcastId: firstBroadcastId,
            runId: run.id,
          };
        } catch (err) {
          await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `巡检失败：${safeMsg}`, runId: run.id };
        }
      }

      if (preflight.routine.routineType === 'GEO_PERIODIC_PROBE') {
        if (!deps.geoPeriodicProbeTrigger) {
          await checkLease();
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              'GEO 周期探针执行器未配置',
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: 'GEO 周期探针执行器未配置', runId: run.id };
        }
        try {
          await checkLease();
          const probeOut = await deps.geoPeriodicProbeTrigger({
            ctx: preflight.ownerCtx,
            routine: preflight.routine,
            windowKey: options.windowKey,
          });
          await checkLease();
          let firstBroadcastId: ProactiveBroadcastItemId | undefined;
          await withTenantTransaction(deps.db, tenantId, async (tx) => {
            await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
              status: 'SUCCEEDED',
              consumedPoints: 0,
              summaryText: truncateText(probeOut.summaryText, 400),
              agentRunId: null,
            });
            if (options.triggerMode === 'SCHEDULED') {
              await proactiveRoutineRepository.resetFailureCountersAndMarkRan(
                tx,
                tenantId,
                preflight.routine.id,
                now,
                'SUCCEEDED',
              );
            }
            const ids = await deps.routineService.fanoutBroadcastInTx(
              tx,
              tenantId,
              preflight.recipients,
              {
                routineId: preflight.routine.id,
                runId: run.id,
                broadcastKind: 'BRIEF',
                title: `${preflight.routine.name}已触发`,
                cardPayload: {
                  broadcastKind: 'BRIEF',
                  routineId: preflight.routine.id,
                  routineType: 'GEO_PERIODIC_PROBE',
                  routineName: preflight.routine.name,
                  title: `${preflight.routine.name}已触发`,
                  timestampLabel: now.toISOString().slice(0, 16).replace('T', ' '),
                  tone: 'brand',
                  summaryText: truncateText(probeOut.summaryText, 240),
                  metrics: [
                    { label: '触发意图词', value: `${probeOut.reservedWords} 词` },
                  ],
                },
              },
            );
            firstBroadcastId = ids[0];
          });
          return {
            mode: 'SYNC',
            status: 'SUCCEEDED',
            summaryText: probeOut.summaryText,
            broadcastId: firstBroadcastId,
            runId: run.id,
          };
        } catch (err) {
          await checkLease();
          const safeMsg = sanitizeErrorMessage(err);
          await withTenantTransaction(deps.db, tenantId, (tx) =>
            recordFailureAndAutoPauseInTx(
              tx,
              tenantId,
              preflight.routine,
              run.id,
              preflight.recipients,
              options.triggerMode,
              safeMsg,
              null,
              now,
            ),
          );
          return { mode: 'SYNC', status: 'FAILED', summaryText: `GEO 周期探针触发失败：${safeMsg}`, runId: run.id };
        }
      }

      // BUSINESS_BRIEF
      try {
        await checkLease();
        const execOutput = await deps.briefAggregator.runBusinessBrief(
          preflight.ownerCtx,
          preflight.routine,
          now,
        );
        await checkLease();
        let firstBroadcastId: ProactiveBroadcastItemId | undefined;
        await withTenantTransaction(deps.db, tenantId, async (tx) => {
          await proactiveRoutineRepository.finishRun(tx, tenantId, run.id, {
            status: 'SUCCEEDED',
            consumedPoints: execOutput.consumedPoints,
            summaryText: truncateText(execOutput.summaryText, 400),
            agentRunId: null,
          });
          if (options.triggerMode === 'SCHEDULED') {
            await proactiveRoutineRepository.resetFailureCountersAndMarkRan(
              tx,
              tenantId,
              preflight.routine.id,
              now,
              'SUCCEEDED',
            );
          }
          const ids = await deps.routineService.fanoutBroadcastInTx(
            tx,
            tenantId,
            preflight.recipients,
            {
              routineId: preflight.routine.id,
              runId: run.id,
              broadcastKind: 'BRIEF',
              title: execOutput.broadcastTitle,
              cardPayload: execOutput.cardPayload,
            },
          );
          firstBroadcastId = ids[0];
        });
        return {
          mode: 'SYNC',
          status: 'SUCCEEDED',
          summaryText: execOutput.summaryText,
          broadcastId: firstBroadcastId,
          runId: run.id,
        };
      } catch (err) {
        await checkLease();
        const safeMsg = sanitizeErrorMessage(err);
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          recordFailureAndAutoPauseInTx(
            tx,
            tenantId,
            preflight.routine,
            run.id,
            preflight.recipients,
            options.triggerMode,
            safeMsg,
            null,
            now,
          ),
        );
        return { mode: 'SYNC', status: 'FAILED', summaryText: `执行失败：${safeMsg}`, runId: run.id };
      }
    } finally {
      await slot?.release();
      await lock.release();
    }
  }

  /** 方案 A 终态同事务回调：由 apps/agent-worker turn-poller 在 Durable Turn 结束时调用 */
  async function finalizeCustomRoutineTurnInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: FinalizeCustomRoutineTurnInput,
  ): Promise<void> {
    const now = input.now ?? new Date();
    const routine = await proactiveRoutineRepository.findById(tx, tenantId, input.routineId);
    if (!routine) return;

    if (!input.succeeded) {
      await recordFailureAndAutoPauseInTx(
        tx,
        tenantId,
        routine,
        input.runId,
        input.recipientUserIds,
        input.triggerMode,
        input.errorMessage ?? '自定义例行任务执行异常',
        input.agentRunId,
        now,
      );
      return;
    }

    const cleanText = input.finalText.trim() || '本次自定义周期任务已完成巡检，暂无异常发现。';
    const bullets = cleanText
      .split(/\n+/)
      .map((line) => line.replace(/^[-*•\d.]+\s*/, '').trim())
      .filter((line) => line.length > 0)
      .slice(0, 5);
    const summaryText = truncateText(bullets[0] ?? cleanText, 400);

    await proactiveRoutineRepository.finishRun(tx, tenantId, input.runId, {
      status: 'SUCCEEDED',
      consumedPoints: Math.max(0, Math.round(input.consumedCredits)),
      summaryText,
      agentRunId: input.agentRunId,
    });
    if (input.triggerMode === 'SCHEDULED') {
      await proactiveRoutineRepository.resetFailureCountersAndMarkRan(
        tx,
        tenantId,
        routine.id,
        now,
        'SUCCEEDED',
      );
    }

    const title = `${routine.name} · 定时播报`;
    const cardPayload: ProactiveBriefProps = {
      broadcastKind: 'BRIEF',
      routineId: routine.id,
      routineType: routine.routineType,
      routineName: routine.name,
      title,
      timestampLabel: formatChinaShortDateTime(now),
      metaHint:
        input.consumedCredits > 0 ? `消耗 ${Math.round(input.consumedCredits)} 能量点` : '自定义巡检',
      tone: 'brand',
      summaryText: truncateText(cleanText, 900),
      bullets: bullets.length > 1 ? bullets : undefined,
      allowDraftChat: true,
      allowPauseRoutine: true,
    };
    await deps.routineService.fanoutBroadcastInTx(tx, tenantId, input.recipientUserIds, {
      routineId: routine.id,
      runId: input.runId,
      broadcastKind: 'BRIEF',
      title,
      cardPayload,
    });
  }

  /** 统一人工「立即试跑」入口（豁免静默时段与冷却期，不影响 next_run_at / last_triggered_at） */
  async function testRunRoutine(
    ctx: TenantContext,
    routineId: ProactiveRoutineId,
    now: Date = new Date(),
  ): Promise<TestRunProactiveRoutineResponseDto> {
    const routine = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      proactiveRoutineRepository.findById(tx, ctx.tenantId, routineId),
    );
    if (!routine || routine.deletedAt) {
      throw AppError.of({ code: 'ROUTINE_NOT_FOUND', httpStatus: 404, message: '该托管任务已删除' });
    }
    if (!canManageRoutine(ctx, routine)) {
      throw AppError.forbidden('当前账号无权试跑此主动托管任务');
    }

    if (routine.kind === 'THRESHOLD') {
      const probeRes = await deps.probeRunner.testRunThresholdProbe(ctx, routine, now);
      const runs = await deps.routineService.listRoutineRuns(ctx, routine.id, 1);
      return {
        mode: 'SYNC',
        run: runs[0] ?? null,
        triggered: probeRes.triggered,
        summaryText: probeRes.summaryText,
        broadcastId: probeRes.broadcastId,
      };
    }

    const windowKey = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const res = await executeScheduledRoutine(ctx.tenantId, routine.id, {
      triggerMode: 'MANUAL_TEST',
      windowKey,
      bypassQuietWindow: true,
      now,
    });
    const runs = await deps.routineService.listRoutineRuns(ctx, routine.id, 1);
    if (res.mode === 'ASYNC_DISPATCHED') {
      return {
        mode: 'ASYNC_DISPATCHED',
        run: runs[0] ?? null,
        triggered: true,
        summaryText: res.summaryText,
      };
    }
    return {
      mode: 'SYNC',
      run: runs[0] ?? null,
      triggered: res.mode === 'SYNC' && res.status === 'SUCCEEDED',
      summaryText: res.summaryText,
      broadcastId: res.mode === 'SYNC' ? res.broadcastId : undefined,
    };
  }

  return {
    executeScheduledRoutine,
    finalizeCustomRoutineTurnInTx,
    testRunRoutine,
  };
}

export type ProactiveRoutineExecutor = ReturnType<typeof createProactiveRoutineExecutor>;
