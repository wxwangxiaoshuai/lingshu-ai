import {
  formatChinaShortDateTime,
  IdFactory,
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopExecutionId,
  type Logger,
  type ProactiveRoutineId,
  type ProactiveRoutineRunId,
  type RawScannedComment,
  type SessionId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  agentEventRepository,
  agentSignalRepository,
  agentTurnRepository,
  commentMiningRepository,
  desktopRepository,
  proactiveRoutineRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { ProactiveRoutineService } from '@lingshu/core-domains/agent-ops';
import type { CommentMiningService } from '@lingshu/core-domains/comment-mining';

export interface CommentScanSettledJobPayload {
  readonly tenantId: TenantId;
  readonly desktopExecutionId: string;
  readonly succeeded: boolean;
  readonly riskCircuitOpen?: boolean;
  readonly workId?: string | null;
  readonly workTitle?: string | null;
  readonly workAuthorName?: string | null;
  readonly comments?: readonly RawScannedComment[];
  readonly failureReasonZh?: string;
}

export interface CommentScanSettledHandlerDeps {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
  readonly logger: Logger;
  readonly commentMiningService: CommentMiningService;
  readonly routineService: ProactiveRoutineService;
}

/**
 * 参照 925 D-03：服务端确定性写入折叠步骤轨 + a2ui/surface(comment_lead_radar)，再 signalTurn 并唤醒 Turn
 */
export function createCommentRadarSurfaceEmitter(deps: {
  readonly db: LingShuDb;
  readonly redis: { publish(channel: string, message: string): Promise<number> };
  readonly logger: Logger;
}) {
  return {
    async emitRadarSurfaceAndWakeTurn(input: {
      readonly tenantId: TenantId;
      readonly desktopExecutionId: DesktopExecutionId;
      readonly cardProps: import('@lingshu/shared').CommentLeadRadarCardProps;
      readonly summaryText: string;
    }): Promise<void> {
      const now = new Date();
      const txRes = await withTenantTransaction(deps.db, input.tenantId, async (tx) => {
        const exec = await desktopRepository.findLatestExecutionByLedgerId(
          tx,
          input.tenantId,
          input.desktopExecutionId,
        );
        if (!exec || !exec.turnId) return null;

        const turn = await agentTurnRepository.findById(tx, input.tenantId, exec.turnId as AgentTurnId);
        if (!turn) return null;

        const surfaceId = IdFactory.surface();
        const seqs = await agentEventRepository.appendEventsAtomic(tx, input.tenantId, {
          sessionId: turn.sessionId as SessionId,
          threadId: turn.threadId as never,
          turnId: turn.id as AgentTurnId,
          runId: null,
          events: [
            {
              eventType: 'card/state_updated',
              payloadJson: {
                cardKind: 'desktop_execution',
                refId: input.desktopExecutionId,
                status: 'COMPLETED',
                desktopPatch: {
                  lifecycle: 'COMPLETED',
                  executionId: input.desktopExecutionId,
                  summary: input.summaryText,
                  collapsedWhenCompleted: true,
                },
              },
              ignorable: true,
            },
            {
              eventType: 'a2ui/surface',
              payloadJson: {
                message: {
                  version: '1.0',
                  createSurface: {
                    surfaceId,
                    catalogId: 'lingshu.business',
                    catalogVersion: '1.0',
                  },
                },
              },
            },
            {
              eventType: 'a2ui/surface',
              payloadJson: {
                message: {
                  version: '1.0',
                  updateComponents: {
                    surfaceId,
                    components: [{ id: 'root', component: 'comment_lead_radar', props: input.cardProps }],
                  },
                },
              },
            },
          ],
        });

        const sig = await agentSignalRepository.signalTurn(tx, input.tenantId, {
          signalKey: SignalKeys.exec(input.desktopExecutionId as unknown as AgentLedgerEntryId),
          idempotencyKey: `comment_settled:${input.desktopExecutionId}`,
          targetStatus: 'COMPLETED',
          resultJson: {
            ok: true,
            output: input.summaryText,
            highIntentCount: input.cardProps.highIntentCount,
            localHighCount: input.cardProps.localHighCount,
          },
          now,
        });

        return {
          sessionId: turn.sessionId as SessionId,
          lastSeq: seqs[seqs.length - 1],
          wakeTurnId: sig.shouldPublishWake ? sig.turnId : null,
        };
      });

      if (!txRes) return;
      if (txRes.lastSeq !== undefined) {
        await deps.redis
          .publish(RedisKeys.agentSessionCommittedChannel(input.tenantId, txRes.sessionId), String(txRes.lastSeq))
          .catch((err) => deps.logger.warn({ err, tenantId: input.tenantId }, '发布评论雷达卡事件失败'));
      }
      if (txRes.wakeTurnId) {
        await deps.redis
          .publish(RedisKeys.agentTurnWakeChannel(), txRes.wakeTurnId)
          .catch((err) => deps.logger.warn({ err, tenantId: input.tenantId }, '唤醒评论巡检 Turn 失败'));
      }
    },
  };
}

/**
 * 946 PUBLIC_COMMENT_PATROL 异步多账号齐备汇总器（修复 F-04）：
 * 当同 routineRunId 下所有子批次均离开 RUNNING 后，统一 finishRun 并推送 1 条合并播报（0 意向静默）
 */
export async function finalizeCommentPatrolRun(
  deps: Pick<CommentScanSettledHandlerDeps, 'db' | 'routineService' | 'logger'>,
  input: {
    readonly tenantId: TenantId;
    readonly routineId: ProactiveRoutineId;
    readonly routineRunId: ProactiveRoutineRunId;
  },
): Promise<void> {
  const now = new Date();
  await withTenantTransaction(deps.db, input.tenantId, async (tx) => {
    const batches = await commentMiningRepository.listBatchesByRoutineRunId(
      tx,
      input.tenantId,
      input.routineRunId,
    );
    if (batches.length === 0) return;
    // 仍有子批次处于 RUNNING 时暂不收口，等待其余槽位结算或超时回收
    if (batches.some((b) => b.status === 'RUNNING')) return;

    const routine = await proactiveRoutineRepository.findById(tx, input.tenantId, input.routineId);
    if (!routine) return;

    const allFailed = batches.every((b) => b.status === 'FAILED');
    const totalScanned = batches.reduce((acc, b) => acc + b.totalScanned, 0);
    const totalHigh = batches.reduce((acc, b) => acc + b.highIntentCount, 0);
    const totalLocalHigh = batches.reduce((acc, b) => acc + b.localHighCount, 0);

    // 连续 3 次自动巡检 0 意向检测：在总结与批次钩子建议中附带 931 转化钩子优化建议（AC-07）
    let consecutiveZeroHookTip: string | null = null;
    if (!allFailed && totalHigh === 0) {
      const recentBatches = await commentMiningRepository.listRecentRoutineBatches(
        tx,
        input.tenantId,
        input.routineId,
        30,
      );
      const runHighMap = new Map<string, { high: number; hasSuccess: boolean }>();
      const orderedRunIds: string[] = [];
      for (const b of recentBatches) {
        if (!b.routineRunId || b.status === 'RUNNING') continue;
        if (!runHighMap.has(b.routineRunId)) {
          runHighMap.set(b.routineRunId, { high: 0, hasSuccess: false });
          orderedRunIds.push(b.routineRunId);
        }
        const agg = runHighMap.get(b.routineRunId)!;
        if (b.status !== 'FAILED') {
          agg.hasSuccess = true;
          agg.high += b.highIntentCount;
        }
      }
      const recentThree = orderedRunIds
        .map((id) => runHighMap.get(id)!)
        .filter((r) => r.hasSuccess)
        .slice(0, 3);
      if (recentThree.length >= 3 && recentThree.every((r) => r.high === 0)) {
        consecutiveZeroHookTip =
          '已连续 3 次巡检暂无高意向询盘，建议前往追爆内容中心优化下期作品评论区转化钩子（如“评论扣 1 领门店体验价或到店指引”）。';
      }
    }

    const summaryText = allFailed
      ? '本轮公域评论自动巡检均未成功完成，已免计配额'
      : totalHigh > 0
        ? `今日巡检 ${batches.length} 个账号共 ${totalScanned} 条评论，发现 ${totalHigh} 条高意向线索（同城 ${totalLocalHigh} 条）已自动入池`
        : consecutiveZeroHookTip
          ? `今日巡检 ${batches.length} 个账号共 ${totalScanned} 条评论，暂无新增高意向询盘（静默归档）。${consecutiveZeroHookTip}`
          : `今日巡检 ${batches.length} 个账号共 ${totalScanned} 条评论，暂无新增高意向询盘（静默归档）`;

    await proactiveRoutineRepository.finishRun(tx, input.tenantId, input.routineRunId, {
      status: allFailed ? 'FAILED' : 'SUCCEEDED',
      consumedPoints: 0,
      summaryText,
    });

    if (!allFailed) {
      await proactiveRoutineRepository.resetFailureCountersAndMarkRan(
        tx,
        input.tenantId,
        routine.id,
        now,
        'SUCCEEDED',
      );
    }

    // 仅当本轮合计发现 >= 1 条新 A 级高意向时，推送 1 条合并播报（0 意向静默降噪）
    if (!allFailed && totalHigh > 0) {
      const recipients = [routine.ownerUserId as UserId];
      await deps.routineService.fanoutBroadcastInTx(tx, input.tenantId, recipients, {
        routineId: routine.id,
        runId: input.routineRunId,
        broadcastKind: 'BRIEF',
        title: `公域评论区发现 ${totalHigh} 位高意向准客户`,
        cardPayload: {
          broadcastKind: 'BRIEF',
          routineId: routine.id,
          routineType: routine.routineType,
          routineName: routine.name,
          title: `公域评论区发现 ${totalHigh} 位高意向准客户`,
          timestampLabel: formatChinaShortDateTime(now),
          tone: 'brand',
          summaryText,
          primaryNavPath: '/crm?viewFilter=SOCIAL_COMMENT',
          primaryNavLabel: '去线索池查看并回复',
        },
      });
    }
  });
}

/** 10 分钟超时 RUNNING 批次守护回收（游标分页 + 单条异常隔离，防饥饿与级联中止 · D-08） */
export async function sweepTimedOutCommentScanBatches(
  deps: Pick<CommentScanSettledHandlerDeps, 'db' | 'routineService' | 'logger'>,
  timeoutMs = 10 * 60 * 1000,
): Promise<number> {
  const cutoff = new Date(Date.now() - timeoutMs);
  let totalSettled = 0;
  let afterId: import('@lingshu/shared').CommentScanBatchId | undefined;

  for (let page = 0; page < 20; page++) {
    const stale = await withPlatformAdminTransaction(deps.db, (tx) =>
      commentMiningRepository.listTimedOutRunningBatchesPlatform(tx, cutoff, 50, afterId),
    );
    if (stale.length === 0) break;
    afterId = stale[stale.length - 1]!.id;

    for (const batch of stale) {
      try {
        await withTenantTransaction(deps.db, batch.tenantId, (tx) =>
          commentMiningRepository.updateBatchSettlement(tx, batch.tenantId, batch.id, {
            status: 'FAILED',
            totalScanned: 0,
            newDedupedCount: 0,
            highIntentCount: 0,
            localHighCount: 0,
            mediumIntentCount: 0,
            lockedCount: 0,
            riskCircuitOpen: false,
            atmosphereSummary: '巡检超时未收到桌面端回执，已自动释放本次配额',
          }),
        );
        totalSettled += 1;
        if (batch.routineId && batch.routineRunId) {
          await finalizeCommentPatrolRun(deps, {
            tenantId: batch.tenantId,
            routineId: batch.routineId,
            routineRunId: batch.routineRunId,
          }).catch((err) => deps.logger.warn({ err, batchId: batch.id }, '超时回收触发 946 汇总失败'));
        }
      } catch (err) {
        deps.logger.warn(
          { err, tenantId: batch.tenantId, batchId: batch.id },
          '超时回收单个评论巡检批次异常，已隔离跳过',
        );
      }
    }
    if (stale.length < 50) break;
  }
  return totalSettled;
}

/** BullMQ comment-scan-settled 消费者工厂 */
export function createCommentScanSettledHandler(deps: CommentScanSettledHandlerDeps) {
  return async (payload: CommentScanSettledJobPayload): Promise<void> => {
    const batch = await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
      commentMiningRepository.findBatchByDesktopExecutionId(
        tx,
        payload.tenantId,
        payload.desktopExecutionId as DesktopExecutionId,
      ),
    );
    if (!batch) {
      deps.logger.warn(
        { tenantId: payload.tenantId, desktopExecutionId: payload.desktopExecutionId },
        'comment-scan-settled 未找到对应巡检批次，跳过',
      );
      return;
    }

    const ctx: TenantContext = {
      traceId: IdFactory.trace() as TraceId,
      tenantId: payload.tenantId,
      storeId: batch.storeId,
      userId: (batch.createdByUserId ?? ('system_comment_worker' as UserId)) as UserId,
      role: 'tenant_owner',
    };

    await deps.commentMiningService.settleScanBatch(ctx, {
      desktopExecutionId: payload.desktopExecutionId as DesktopExecutionId,
      succeeded: payload.succeeded,
      riskCircuitOpen: payload.riskCircuitOpen,
      workId: payload.workId,
      workTitle: payload.workTitle,
      workAuthorName: payload.workAuthorName,
      comments: payload.comments,
      failureReasonZh: payload.failureReasonZh,
    });
  };
}
