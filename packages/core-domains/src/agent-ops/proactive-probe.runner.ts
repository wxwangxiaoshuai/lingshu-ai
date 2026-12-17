import {
  proactiveBroadcastRepository,
  proactiveMetricsRepository,
  proactiveRoutineRepository,
  subscriptionRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type ProactiveRoutineRow,
  type TenantTx,
} from '@lingshu/db';
import {
  createLogger,
  formatChinaShortDateTime,
  type ProactiveBroadcastItemId,
  type ProactiveBriefItemRow,
  type ProactiveBriefProps,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { DesktopStatusQueryPort } from './desktop-status.port.js';
import { isSubscriptionUsable } from './proactive-routine.policy.js';
import type { ProactiveCreditQueryPort, ProactiveRoutineService } from './proactive-routine.service.js';
import {
  computeNextReachWindowStartUtc,
  isNowInReachWindow,
} from './proactive-schedule.domain.js';

const logger = createLogger('proactive-probe-runner');

export interface ProbeEvaluationResult {
  readonly triggered: boolean;
  readonly currentSummary: string;
  readonly alertTitle?: string;
  readonly alertDetail?: string;
  readonly routePath?: string;
  readonly ctaLabel?: string;
  readonly reading?: Record<string, unknown>;
}

export interface ProactiveProbeRunnerDeps {
  readonly db: LingShuDb;
  readonly routineService: ProactiveRoutineService;
  readonly creditQueryPort: ProactiveCreditQueryPort;
  readonly desktopStatusPort: DesktopStatusQueryPort;
}

/** 0 积分确定性阈值探针与次日晨间二次核验合并执行器 */
export function createProactiveProbeRunner(deps: ProactiveProbeRunnerDeps) {
  async function evaluateSingleProbe(
    ownerCtx: TenantContext,
    routine: ProactiveRoutineRow,
    now: Date,
  ): Promise<ProbeEvaluationResult> {
    const cfg = routine.thresholdConfigJson;
    if (!cfg) {
      return { triggered: false, currentSummary: '未配置阈值参数' };
    }

    if (routine.routineType === 'CREDIT_LOW_ALERT') {
      const credit = await deps.creditQueryPort.getAccountSummary(ownerCtx);
      const avail = credit.signedNetAvailablePoints;
      if (cfg.thresholdUnit === 'PERCENT_OF_GRANT') {
        const monthlyGrant = credit.monthlyGrantPoints;
        if (typeof monthlyGrant !== 'number' || monthlyGrant <= 0) {
          return {
            triggered: false,
            currentSummary: '当前套餐无月度赠送基线，暂不触发百分比能量点预警',
          };
        }
      }
      const thresholdPoints =
        cfg.thresholdUnit === 'PERCENT_OF_GRANT'
          ? Math.floor(((credit.monthlyGrantPoints ?? 0) * cfg.thresholdValue) / 100)
          : cfg.thresholdValue;
      const triggered = avail < thresholdPoints;
      return {
        triggered,
        currentSummary: `当前可用能量点 ${avail.toLocaleString('zh-CN')} 点（预警线 ${thresholdPoints.toLocaleString('zh-CN')} 点）`,
        alertTitle: `能量点低于预警线（剩余 ${avail.toLocaleString('zh-CN')} 点）`,
        alertDetail: `当前可用能量点 ${avail.toLocaleString('zh-CN')} 点，已低于设定的 ${thresholdPoints.toLocaleString('zh-CN')} 点预警阈值。`,
        routePath: '/settings/billing',
        ctaLabel: '前往充值',
        reading: { availablePoints: avail, thresholdPoints },
      };
    }

    if (routine.routineType === 'APPROVAL_EXPIRY_ALERT') {
      const deadlineBeforeUtc = new Date(now.getTime() + cfg.thresholdValue * 60 * 60 * 1000);
      const expiring = await withTenantTransaction(deps.db, ownerCtx.tenantId, (tx) =>
        proactiveMetricsRepository.listExpiringPendingApprovals(tx, ownerCtx.tenantId, {
          nowUtc: now,
          deadlineBeforeUtc,
          storeId: routine.scope === 'STORE' ? routine.storeId : null,
          ownerUserId: routine.scope === 'USER' ? ownerCtx.userId : undefined,
        }),
      );
      const triggered = expiring.length > 0;
      return {
        triggered,
        currentSummary: triggered
          ? `发现 ${expiring.length} 项审批距超时不足 ${cfg.thresholdValue} 小时`
          : `无距超时不足 ${cfg.thresholdValue} 小时的待处理审批`,
        alertTitle: `${expiring.length} 项审批即将超时`,
        alertDetail: `有 ${expiring.length} 项待处理审批将在 ${cfg.thresholdValue} 小时内过期（如「${expiring[0]?.title ?? ''}」），请尽快处理。`,
        routePath: '/approvals?status=PENDING',
        ctaLabel: '去处理审批',
        reading: { expiringCount: expiring.length, thresholdHours: cfg.thresholdValue },
      };
    }

    // DESKTOP_OFFLINE_ALERT
    const desktop = await deps.desktopStatusPort.getDesktopStatus({
      tenantId: ownerCtx.tenantId,
      storeId: routine.scope === 'STORE' ? routine.storeId : null,
      userId: routine.scope === 'USER' ? ownerCtx.userId : undefined,
    });
    if (desktop.status === 'NOT_CONNECTED_YET') {
      return {
        triggered: false,
        currentSummary: '桌面端在线态数据接入中，暂未触发离线预警',
      };
    }
    const offlineHit = desktop.offlineDevices.filter(
      (d) => d.offlineMinutes >= cfg.thresholdValue,
    );
    const triggered = offlineHit.length > 0;
    const names = offlineHit.slice(0, 3).map((d) => d.deviceName).join('、');
    return {
      triggered,
      currentSummary: triggered
        ? `${offlineHit.length} 台桌面端离线超过 ${cfg.thresholdValue} 分钟（${names}）`
        : `已绑定 ${desktop.totalBoundCount} 台桌面端状态正常`,
      alertTitle: `${offlineHit.length} 台桌面端已离线`,
      alertDetail: `${names} 持续离线超过 ${cfg.thresholdValue} 分钟，请检查桌面执行端网络与登录状态。`,
      routePath: '/settings/desktop',
      ctaLabel: '查看重连指引',
      reading: { offlineCount: offlineHit.length, thresholdMinutes: cfg.thresholdValue },
    };
  }

  function buildThresholdAlertCard(
    routine: ProactiveRoutineRow,
    evalRes: ProbeEvaluationResult,
    now: Date,
  ): ProactiveBriefProps {
    return {
      broadcastKind: 'THRESHOLD_ALERT',
      routineId: routine.id,
      routineType: routine.routineType,
      routineName: routine.name,
      title: evalRes.alertTitle ?? routine.name,
      timestampLabel: formatChinaShortDateTime(now),
      metaHint: '0 积分巡检',
      tone: 'warning',
      summaryText: evalRes.alertDetail ?? evalRes.currentSummary,
      primaryNavPath: evalRes.routePath,
      primaryNavLabel: evalRes.ctaLabel,
      allowPauseRoutine: true,
    };
  }

  async function isTenantActiveInTx(tx: TenantTx, tenantId: TenantId): Promise<boolean> {
    const [tenant, sub] = await Promise.all([
      tenantRepository.findById(tx, tenantId),
      subscriptionRepository.findByTenant(tx, tenantId),
    ]);
    if (
      !tenant ||
      tenant.status === 'FROZEN_READONLY' ||
      tenant.status === 'ARCHIVED' ||
      tenant.status === 'INACTIVE'
    ) {
      return false;
    }
    return isSubscriptionUsable(sub);
  }

  /** 分批巡检全部活跃阈值任务（每批 50 租户 + 单租户 try/catch 错误隔离） */
  async function runThresholdProbeSweep(now: Date = new Date()): Promise<{
    readonly scannedTenants: number;
    readonly triggeredCount: number;
    readonly bufferedCount: number;
  }> {
    let cursorTenantId: string | null = null;
    let scannedTenants = 0;
    let triggeredCount = 0;
    let bufferedCount = 0;

    while (true) {
      const tenantIds = await withPlatformAdminTransaction(deps.db, (tx) =>
        proactiveRoutineRepository.listTenantIdsWithActiveThresholdPlatform(tx, cursorTenantId, 50),
      );
      if (tenantIds.length === 0) break;
      cursorTenantId = tenantIds[tenantIds.length - 1]!;

      for (const tenantId of tenantIds) {
        scannedTenants += 1;
        try {
          const res = await processTenantThresholdProbes(tenantId, now);
          triggeredCount += res.triggeredCount;
          bufferedCount += res.bufferedCount;
        } catch (err) {
          logger.error({ tenantId, err }, '单租户阈值探针巡检异常，已隔离跳过');
        }
      }
      if (tenantIds.length < 50) break;
    }

    return { scannedTenants, triggeredCount, bufferedCount };
  }

  async function processTenantThresholdProbes(
    tenantId: TenantId,
    now: Date,
  ): Promise<{ readonly triggeredCount: number; readonly bufferedCount: number }> {
    const prep = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      if (!(await isTenantActiveInTx(tx, tenantId))) return null;
      const [routines, reachWindow] = await Promise.all([
        proactiveRoutineRepository.listActiveThresholdRoutines(tx, tenantId),
        deps.routineService.getReachWindowInTx(tx, tenantId),
      ]);
      return { routines, reachWindow };
    });
    if (!prep) return { triggeredCount: 0, bufferedCount: 0 };

    const inWindow = isNowInReachWindow(now, prep.reachWindow);
    let triggeredCount = 0;
    let bufferedCount = 0;

    for (const routine of prep.routines) {
      const cooldownMin = routine.thresholdConfigJson?.cooldownMinutes ?? 60;
      if (
        routine.lastTriggeredAt &&
        now.getTime() - routine.lastTriggeredAt.getTime() < cooldownMin * 60_000
      ) {
        continue;
      }

      const authRes = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const check = await deps.routineService.verifyOwnerAndScopeInTx(tx, tenantId, routine);
        if (!check.valid) {
          await proactiveRoutineRepository.markPausedPermissionRevoked(
            tx,
            tenantId,
            routine.id,
            check.reason,
          );
          await deps.routineService.deliverPermissionPausedNoticeInTx(tx, tenantId, routine);
          return null;
        }
        const recipients = await deps.routineService.resolveAuthorizedRecipientsInTx(
          tx,
          tenantId,
          routine,
        );
        return { ownerCtx: check.ownerCtx, recipients };
      });
      if (!authRes || authRes.recipients.length === 0) continue;

      const evalRes = await evaluateSingleProbe(authRes.ownerCtx, routine, now);
      if (!evalRes.triggered) continue;

      if (inWindow) {
        const windowKey = `probe_${now.toISOString().slice(0, 16)}`;
        await withTenantTransaction(deps.db, tenantId, async (tx) => {
          const run = await proactiveRoutineRepository.tryInsertRun(tx, tenantId, {
            routineId: routine.id,
            windowKey,
            triggerMode: 'PROBE',
            status: 'SUCCEEDED',
            consumedPoints: 0,
            summaryText: evalRes.currentSummary.slice(0, 400),
          });
          if (!run) return;
          await proactiveRoutineRepository.markTriggered(tx, tenantId, routine.id, now);
          await deps.routineService.fanoutBroadcastInTx(tx, tenantId, authRes.recipients, {
            routineId: routine.id,
            runId: run.id,
            broadcastKind: 'THRESHOLD_ALERT',
            title: evalRes.alertTitle ?? routine.name,
            cardPayload: buildThresholdAlertCard(routine, evalRes, now),
          });
        });
        triggeredCount += 1;
      } else {
        const flushAfterAt = computeNextReachWindowStartUtc(now, prep.reachWindow);
        await withTenantTransaction(deps.db, tenantId, async (tx) => {
          await proactiveBroadcastRepository.upsertQuietBuffer(tx, tenantId, {
            routineId: routine.id,
            routineType: routine.routineType,
            scope: routine.scope,
            storeId: routine.storeId,
            recipientUserIds: authRes.recipients,
            triggeredAt: now,
            reading: evalRes.reading ?? {},
            flushAfterAt,
          });
        });
        bufferedCount += 1;
      }
    }

    return { triggeredCount, bufferedCount };
  }

  /** 次日触达窗口开启时二次核验夜间静默异常并按接收人合并投递晨间提醒（COPY-07） */
  async function runMorningFlushSweep(now: Date = new Date()): Promise<{
    readonly scannedTenants: number;
    readonly flushedDigests: number;
    readonly resolvedSilently: number;
  }> {
    let cursorTenantId: string | null = null;
    let scannedTenants = 0;
    let flushedDigests = 0;
    let resolvedSilently = 0;

    while (true) {
      const tenantIds = await withPlatformAdminTransaction(deps.db, (tx) =>
        proactiveBroadcastRepository.listTenantIdsWithPendingBuffersPlatform(
          tx,
          now,
          cursorTenantId,
          50,
        ),
      );
      if (tenantIds.length === 0) break;
      cursorTenantId = tenantIds[tenantIds.length - 1]!;

      for (const tenantId of tenantIds) {
        scannedTenants += 1;
        try {
          const res = await processTenantMorningFlush(tenantId, now);
          flushedDigests += res.flushedDigests;
          resolvedSilently += res.resolvedSilently;
        } catch (err) {
          logger.error({ tenantId, err }, '单租户晨间二次核验合并异常，已隔离跳过');
        }
      }
      if (tenantIds.length < 50) break;
    }

    return { scannedTenants, flushedDigests, resolvedSilently };
  }

  async function processTenantMorningFlush(
    tenantId: TenantId,
    now: Date,
  ): Promise<{ readonly flushedDigests: number; readonly resolvedSilently: number }> {
    const buffers = await withTenantTransaction(deps.db, tenantId, async (tx) => {
      if (!(await isTenantActiveInTx(tx, tenantId))) return [];
      return proactiveBroadcastRepository.listDuePendingBuffers(tx, tenantId, now);
    });
    if (buffers.length === 0) return { flushedDigests: 0, resolvedSilently: 0 };

    const perUserAlerts = new Map<UserId, ProactiveBriefItemRow[]>();
    let resolvedSilently = 0;

    for (const buf of buffers) {
      const routineInfo = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const routine = await proactiveRoutineRepository.findById(tx, tenantId, buf.routineId);
        if (!routine || routine.deletedAt || routine.status !== 'ACTIVE') return null;
        const auth = await deps.routineService.verifyOwnerAndScopeInTx(tx, tenantId, routine);
        if (!auth.valid) return null;
        const recipients = await deps.routineService.resolveAuthorizedRecipientsInTx(
          tx,
          tenantId,
          routine,
        );
        return { routine, ownerCtx: auth.ownerCtx, recipients };
      });

      if (!routineInfo) {
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          proactiveBroadcastRepository.updateQuietBufferStatus(
            tx,
            tenantId,
            buf.id,
            'RESOLVED_SILENTLY',
          ),
        );
        resolvedSilently += 1;
        continue;
      }

      const recheck = await evaluateSingleProbe(routineInfo.ownerCtx, routineInfo.routine, now);
      if (!recheck.triggered) {
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          proactiveBroadcastRepository.updateQuietBufferStatus(
            tx,
            tenantId,
            buf.id,
            'RESOLVED_SILENTLY',
          ),
        );
        resolvedSilently += 1;
        continue;
      }

      const alertItem: ProactiveBriefItemRow = {
        title: recheck.alertTitle ?? routineInfo.routine.name,
        detail: recheck.alertDetail ?? recheck.currentSummary,
        firstTriggeredAtLabel: formatChinaShortDateTime(buf.firstTriggeredAt),
        routePath: recheck.routePath,
        ctaLabel: recheck.ctaLabel,
      };
      for (const uid of routineInfo.recipients) {
        const list = perUserAlerts.get(uid) ?? [];
        list.push(alertItem);
        perUserAlerts.set(uid, list);
      }

      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        await proactiveBroadcastRepository.updateQuietBufferStatus(tx, tenantId, buf.id, 'FLUSHED');
        await proactiveRoutineRepository.markTriggered(tx, tenantId, routineInfo.routine.id, now);
      });
    }

    let flushedDigests = 0;
    if (perUserAlerts.size > 0) {
      await withTenantTransaction(deps.db, tenantId, async (tx) => {
        for (const [userId, rows] of perUserAlerts.entries()) {
          const title = `晨间经营提醒（${rows.length} 项待关注）`;
          const cardPayload: ProactiveBriefProps = {
            broadcastKind: 'MORNING_DIGEST',
            title,
            timestampLabel: formatChinaShortDateTime(now),
            metaHint: '夜间静默汇总 · 已二次核验 · 0 积分',
            tone: 'warning',
            summaryText: `夜间静默时段共发现 ${rows.length} 项仍待处理的经营提醒，已为你合并如下：`,
            alertRows: rows.slice(0, 10),
            primaryNavPath: rows[0]?.routePath,
            primaryNavLabel: rows[0]?.ctaLabel,
          };
          await deps.routineService.fanoutBroadcastInTx(tx, tenantId, [userId], {
            broadcastKind: 'MORNING_DIGEST',
            title,
            cardPayload,
          });
          flushedDigests += 1;
        }
      });
    }

    return { flushedDigests, resolvedSilently };
  }

  /** 人工试跑阈值探针（豁免静默时段与冷却期，不更新 lastTriggeredAt） */
  async function testRunThresholdProbe(
    ctx: TenantContext,
    routine: ProactiveRoutineRow,
    now: Date = new Date(),
  ): Promise<{
    readonly triggered: boolean;
    readonly summaryText: string;
    readonly broadcastId?: ProactiveBroadcastItemId;
    readonly runId: string;
  }> {
    const evalRes = await evaluateSingleProbe(ctx, routine, now);
    const windowKey = `manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const summaryText = evalRes.triggered
        ? evalRes.alertDetail ?? evalRes.currentSummary
        : `试跑检测完成：当前状态正常（${evalRes.currentSummary}），未触发预警。`;

      const run = await proactiveRoutineRepository.tryInsertRun(tx, ctx.tenantId, {
        routineId: routine.id,
        windowKey,
        triggerMode: 'MANUAL_TEST',
        status: evalRes.triggered ? 'SUCCEEDED' : 'SKIPPED_NORMAL',
        consumedPoints: 0,
        summaryText: summaryText.slice(0, 400),
      });

      let broadcastId: ProactiveBroadcastItemId | undefined;
      if (evalRes.triggered) {
        const ids = await deps.routineService.fanoutBroadcastInTx(tx, ctx.tenantId, [ctx.userId], {
          routineId: routine.id,
          runId: run?.id ?? null,
          broadcastKind: 'THRESHOLD_ALERT',
          title: evalRes.alertTitle ?? routine.name,
          cardPayload: buildThresholdAlertCard(routine, evalRes, now),
        });
        broadcastId = ids[0];
      }

      return {
        triggered: evalRes.triggered,
        summaryText,
        broadcastId,
        runId: run?.id ?? '',
      };
    });
  }

  return {
    evaluateSingleProbe,
    runThresholdProbeSweep,
    runMorningFlushSweep,
    testRunThresholdProbe,
  };
}

export type ProactiveProbeRunner = ReturnType<typeof createProactiveProbeRunner>;
