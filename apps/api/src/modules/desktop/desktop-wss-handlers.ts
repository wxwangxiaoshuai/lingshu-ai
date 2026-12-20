import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  agentTurnRepository,
  desktopRepository,
  fileRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  RedisKeys,
  SignalKeys,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopDeviceId,
  type DesktopExecutionCardPatch,
  type DesktopExecutionId,
  type DesktopSlotId,
  type FileId,
  type HandsWsProgressPayload,
  type HandsWsResultPayload,
  type Logger,
  type SessionId,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { RedisHandle } from '@lingshu/redis';

type DesktopRedisClient = RedisHandle['client'];

const RUNNING_TIMEOUT_MS = 15 * 60_000;
const HUMAN_TIMEOUT_MS = 10 * 60_000;
const LEDGER_BUFFER_MS = 2 * 60_000;

export interface WssHandlersDeps {
  readonly db: LingShuDb;
  readonly redis: DesktopRedisClient;
  readonly logger: Logger;
  /** 本地直发 hands.dispatch 并等待 5s hands.ack（供离线队列自动补跑复用） */
  readonly dispatchToLocalDevice: (
    tenantId: TenantId,
    deviceId: DesktopDeviceId,
    payload: Record<string, unknown>,
  ) => Promise<{ readonly accepted: boolean; readonly errorCode?: string; readonly errorMessage?: string }>;
}

function extractEvidenceFileIds(refs: Record<string, unknown> | undefined): FileId[] {
  if (!refs) return [];
  const ids = new Set<FileId>();
  const single = refs['evidenceFileId'] ?? refs['fileId'];
  if (typeof single === 'string' && single.startsWith('file_')) {
    ids.add(single as FileId);
  }
  const list = refs['fileIds'] ?? refs['evidenceFileIds'];
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === 'string' && item.startsWith('file_')) {
        ids.add(item as FileId);
      }
    }
  }
  return [...ids];
}

async function appendDesktopCardUpdate(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: string | null,
  refId: string,
  status: string,
  patch: DesktopExecutionCardPatch,
): Promise<{ readonly sessionId: SessionId; readonly lastSeq: number } | null> {
  if (!turnId) return null;
  const turn = await agentTurnRepository.findById(tx, tenantId, turnId as AgentTurnId);
  if (!turn) return null;
  const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
    sessionId: turn.sessionId as SessionId,
    threadId: turn.threadId as never,
    turnId: turn.id as AgentTurnId,
    runId: null,
    events: [
      {
        eventType: 'card/state_updated',
        payloadJson: {
          cardKind: 'desktop_execution',
          refId,
          status,
          desktopPatch: patch,
        },
        ignorable: true,
      },
    ],
  });
  const lastSeq = seqs[seqs.length - 1];
  return lastSeq !== undefined ? { sessionId: turn.sessionId as SessionId, lastSeq } : null;
}

/** 处理 hands.progress（含 NEED_HUMAN 暂停 15m / 写 10m 人工截止与恢复 RUNNING） */
export async function handleHandsProgress(
  deps: WssHandlersDeps,
  tenantId: TenantId,
  deviceId: DesktopDeviceId,
  payload: HandsWsProgressPayload,
): Promise<void> {
  const now = new Date();
  const committed = await withTenantTransaction(deps.db, tenantId, async (tx) => {
    if (payload.stage === 'NEED_HUMAN') {
      const humanDeadlineAt = new Date(now.getTime() + HUMAN_TIMEOUT_MS);
      const updated = await desktopRepository.markExecutionNeedHuman(
        tx,
        tenantId,
        deviceId,
        payload.executionId,
        humanDeadlineAt,
        now,
      );
      if (!updated) return null;
      await agentLedgerRepository.updateWaitDeadlineIfWaiting(
        tx,
        tenantId,
        payload.executionId as AgentLedgerEntryId,
        new Date(humanDeadlineAt.getTime() + LEDGER_BUFFER_MS),
        { now },
      );
      if (payload.slotId) {
        await desktopRepository.updateSlotHealth(tx, tenantId, deviceId, payload.slotId as DesktopSlotId, 'NEED_HUMAN', now);
      }
      return appendDesktopCardUpdate(tx, tenantId, updated.turnId, payload.executionId, 'NEED_HUMAN', {
        lifecycle: 'NEED_HUMAN',
        executionId: payload.executionId,
        stepLabel: payload.stepLabel,
        errorMessage: payload.humanReason,
      });
    }

    // RUNNING：可能是从 NEED_HUMAN 恢复，也可能是常规阶段进度
    const runningDeadlineAt = new Date(now.getTime() + RUNNING_TIMEOUT_MS);
    const resumed = await desktopRepository.markExecutionResumedFromHuman(
      tx,
      tenantId,
      deviceId,
      payload.executionId,
      runningDeadlineAt,
      now,
    );
    if (resumed) {
      await agentLedgerRepository.updateWaitDeadlineIfWaiting(
        tx,
        tenantId,
        payload.executionId as AgentLedgerEntryId,
        new Date(runningDeadlineAt.getTime() + LEDGER_BUFFER_MS),
        { now },
      );
      if (payload.slotId) {
        await desktopRepository.updateSlotHealth(tx, tenantId, deviceId, payload.slotId as DesktopSlotId, 'BUSY', now);
      }
      return appendDesktopCardUpdate(tx, tenantId, resumed.turnId, payload.executionId, 'RUNNING', {
        lifecycle: 'RUNNING',
        executionId: payload.executionId,
        stepLabel: payload.stepLabel,
      });
    }
    const existing = await desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, payload.executionId);
    if (!existing || existing.deviceId !== deviceId || existing.status !== 'RUNNING') return null;
    return appendDesktopCardUpdate(tx, tenantId, existing.turnId, payload.executionId, 'RUNNING', {
      lifecycle: 'RUNNING',
      executionId: payload.executionId,
      stepLabel: payload.stepLabel,
    });
  });

  if (committed) {
    await deps.redis
      .publish(RedisKeys.agentSessionCommittedChannel(tenantId, committed.sessionId), String(committed.lastSeq))
      .catch((err) => {
        deps.logger.warn({ err, tenantId, deviceId }, '发布桌面端进度卡片事件失败');
      });
  }
}

/** 处理 hands.result：校验存证归属与 CONFIRMED、落终态释放槽位、迟到回调追加 lateCallback、唤醒 Turn 并触发下一条离线队列 */
export async function handleHandsResult(
  deps: WssHandlersDeps,
  tenantId: TenantId,
  deviceId: DesktopDeviceId,
  payload: HandsWsResultPayload,
): Promise<void> {
  const now = new Date();
  const txResult = await withTenantTransaction(deps.db, tenantId, async (tx) => {
    const exec = await desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, payload.executionId);
    if (!exec || exec.deviceId !== deviceId) return null;

    // 核验所有上报的 evidenceFileIds 归属本租户、场景为 desktop/desktop_evidence 且已 CONFIRMED
    const rawIds = extractEvidenceFileIds(payload.evidenceRefs);
    let verifiedEvidenceRefs: Record<string, unknown> | null = payload.evidenceRefs ?? null;
    let firstVerifiedFileId: FileId | undefined;
    if (rawIds.length > 0) {
      const confirmedFiles = await fileRepository.findConfirmedByIds(tx, tenantId, rawIds);
      const expectedPrefix = `dexec:${exec.id}:`;
      const validIds = new Set(
        confirmedFiles
          .filter(
            (f) =>
              f.bizDomain === 'desktop' &&
              f.bizScene === 'desktop_evidence' &&
              Boolean(f.idempotencyKey?.startsWith(expectedPrefix)),
          )
          .map((f) => f.id),
      );
      const keptIds = rawIds.filter((id) => validIds.has(id));
      firstVerifiedFileId = keptIds[0];
      verifiedEvidenceRefs = {
        ...(payload.evidenceRefs ?? {}),
        fileIds: keptIds,
        evidenceFileId: firstVerifiedFileId,
        unverifiedDroppedCount: rawIds.length - keptIds.length,
      };
    }

    // 迟到回调：RECONCILE_REQUIRED 仅追加 lateCallback 留痕供人工参考，绝不覆写终态
    if (exec.status === 'RECONCILE_REQUIRED') {
      await desktopRepository.appendLateCallbackToReconcile(
        tx,
        tenantId,
        deviceId,
        exec.id,
        {
          status: payload.status,
          output: payload.output ?? '',
          errorCode: payload.errorCode,
          evidenceRefs: verifiedEvidenceRefs,
        },
        now,
      );
      return { wakeTurnId: null, committed: null, shouldPullNext: false };
    }

    if (
      exec.status === 'COMPLETED' ||
      exec.status === 'FAILED' ||
      exec.status === 'CANCELLED' ||
      exec.status === 'EXPIRED'
    ) {
      return null;
    }

    const terminalStatus = payload.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
    const updated = await desktopRepository.markExecutionTerminalResult(
      tx,
      tenantId,
      deviceId,
      exec.id,
      {
        status: terminalStatus,
        resultJson: {
          ok: terminalStatus === 'COMPLETED',
          output: payload.output ?? '',
        },
        evidenceRefsJson: verifiedEvidenceRefs,
        errorCode: payload.errorCode ?? null,
        errorMessage: terminalStatus === 'FAILED' ? (payload.output ?? '桌面端执行失败') : null,
      },
      now,
    );
    if (!updated) return null;

    // 仅在 COMPLETED 终态将槽位恢复 READY；FAILED 态保留桌面端上报的真实健康态（如 LOGIN_EXPIRED/NEED_HUMAN）
    if (exec.slotId && terminalStatus === 'COMPLETED') {
      await desktopRepository.updateSlotHealth(tx, tenantId, deviceId, exec.slotId as DesktopSlotId, 'READY', now);
    }

    const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
      signalKey: SignalKeys.exec(payload.executionId as AgentLedgerEntryId),
      idempotencyKey: `desktop_result:${exec.id}:${payload.status}`,
      targetStatus: terminalStatus,
      resultJson: {
        ok: terminalStatus === 'COMPLETED',
        output: payload.output ?? '',
        errorCode: payload.errorCode,
        evidenceRefs: verifiedEvidenceRefs ?? undefined,
      },
      now,
    });

    const committed = await appendDesktopCardUpdate(tx, tenantId, exec.turnId, payload.executionId, terminalStatus, {
      lifecycle: terminalStatus,
      executionId: payload.executionId,
      summary: payload.output?.slice(0, 300),
      evidenceFileId: firstVerifiedFileId,
      errorMessage: terminalStatus === 'FAILED' ? payload.output : undefined,
    });

    return {
      wakeTurnId: sig.shouldPublishWake ? sig.turnId : null,
      committed,
      shouldPullNext: true,
    };
  });

  if (!txResult) return;

  if (txResult.committed) {
    await deps.redis
      .publish(
        RedisKeys.agentSessionCommittedChannel(tenantId, txResult.committed.sessionId),
        String(txResult.committed.lastSeq),
      )
      .catch((err) => {
        deps.logger.warn({ err, tenantId, deviceId }, '发布桌面端终态卡片事件失败');
      });
  }
  if (txResult.wakeTurnId) {
    await deps.redis.publish(RedisKeys.agentTurnWakeChannel(), txResult.wakeTurnId).catch((err) => {
      deps.logger.warn({ err, tenantId, deviceId, turnId: txResult.wakeTurnId }, '发布桌面端终态 Turn 唤醒失败');
    });
  }
  if (txResult.shouldPullNext) {
    await dispatchNextQueuedForDevice(deps, tenantId, deviceId).catch((err) => {
      deps.logger.warn({ err, tenantId, deviceId }, '终态释放槽位后拉取下一条离线任务失败');
    });
  }
}

/** 设备上线完成 slot.report 或单槽位释放后，按 FIFO 逐槽位拉取未过期的 QUEUED_OFFLINE 任务 */
export async function dispatchNextQueuedForDevice(
  deps: WssHandlersDeps,
  tenantId: TenantId,
  deviceId: DesktopDeviceId,
): Promise<number> {
  const now = new Date();
  const { promoted, wakes } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
    const device = await desktopRepository.findDeviceById(tx, tenantId, deviceId);
    if (!device || device.status !== 'ACTIVE' || device.paused) {
      return { promoted: [], wakes: [] as AgentTurnId[] };
    }
    const [queued, slots] = await Promise.all([
      desktopRepository.listUnexpiredQueuedForDevice(tx, tenantId, deviceId, now, 20),
      desktopRepository.listSlots(tx, tenantId, { deviceId }),
    ]);
    if (queued.length === 0) return { promoted: [], wakes: [] as AgentTurnId[] };

    const readySlotIds = new Set(slots.filter((s) => s.health === 'READY').map((s) => s.id));
    const storeActiveCache = new Map<string, boolean>();
    const promotedList: typeof queued = [];
    const seenSlots = new Set<string>();
    const wakeList: AgentTurnId[] = [];

    for (const item of queued) {
      // 复核目标门店仍 ACTIVE；冻结/删除则置 CANCELLED 并立即唤醒 962 Turn
      if (item.storeId) {
        let storeOk = storeActiveCache.get(item.storeId);
        if (storeOk === undefined) {
          const st = await storeRepository.findById(tx, tenantId, item.storeId as StoreId);
          storeOk = Boolean(st && !st.deletedAt && st.status === 'ACTIVE');
          storeActiveCache.set(item.storeId, storeOk);
        }
        if (!storeOk) {
          const cancelled = await desktopRepository.cancelQueuedOfflineByLedgerId(
            tx,
            tenantId,
            item.ledgerEntryId ?? item.id,
            '目标门店已停用，离线待领任务自动取消',
            now,
            'STORE_FROZEN',
          );
          if (cancelled?.ledgerEntryId) {
            const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
              signalKey: SignalKeys.exec(cancelled.ledgerEntryId as AgentLedgerEntryId),
              idempotencyKey: `store_frozen:${cancelled.id}`,
              targetStatus: 'FAILED',
              resultJson: { ok: false, errorCode: 'STORE_FROZEN', output: '目标门店已停用，离线任务自动取消' },
              now,
            });
            if (sig.shouldPublishWake && sig.turnId) wakeList.push(sig.turnId);
          }
          continue;
        }
      }

      if (item.slotId) {
        if (!readySlotIds.has(item.slotId) || seenSlots.has(item.slotId)) continue;
      }

      const ok = await desktopRepository.tryPromoteQueuedToDispatching(
        tx,
        tenantId,
        item.id as DesktopExecutionId,
        now,
      );
      if (ok) {
        if (item.slotId) seenSlots.add(item.slotId);
        promotedList.push(item);
      }
    }
    return { promoted: promotedList, wakes: wakeList };
  });

  if (wakes.length > 0) {
    await Promise.allSettled(wakes.map((t) => deps.redis.publish(RedisKeys.agentTurnWakeChannel(), t)));
  }

  let dispatchedCount = 0;
  for (const item of promoted) {
    const ledgerId = item.ledgerEntryId ?? item.id;
    try {
      const ack = await deps.dispatchToLocalDevice(tenantId, deviceId, {
        executionId: ledgerId,
        turnId: item.turnId ?? '',
        idempotencyKey: item.idempotencyKey,
        toolName: item.actionCode,
        args: {
          ...(item.argsJson ?? {}),
          deviceId: item.deviceId,
          slotId: item.slotId ?? undefined,
          actionCode: item.actionCode,
          taskTitle: item.taskTitle,
        },
        timeoutMs: RUNNING_TIMEOUT_MS,
      });
      if (ack.accepted) {
        const ackNow = new Date();
        const committed = await withTenantTransaction(deps.db, tenantId, async (tx) => {
          await desktopRepository.markRunningAfterAck(
            tx,
            tenantId,
            ledgerId,
            new Date(ackNow.getTime() + RUNNING_TIMEOUT_MS),
            ackNow,
          );
          if (item.ledgerEntryId) {
            await agentLedgerRepository.updateWaitDeadlineIfWaiting(
              tx,
              tenantId,
              item.ledgerEntryId as AgentLedgerEntryId,
              new Date(ackNow.getTime() + RUNNING_TIMEOUT_MS + LEDGER_BUFFER_MS),
              { clearDesktopOfflineQueued: true, now: ackNow },
            );
          }
          return appendDesktopCardUpdate(tx, tenantId, item.turnId, ledgerId, 'RUNNING', {
            lifecycle: 'RUNNING',
            executionId: ledgerId,
            stepLabel: '电脑已上线，正在执行离线待领任务',
          });
        });
        if (committed) {
          await deps.redis
            .publish(RedisKeys.agentSessionCommittedChannel(tenantId, committed.sessionId), String(committed.lastSeq))
            .catch((err) => {
              deps.logger.warn({ err, tenantId, deviceId, ledgerId }, '离线补跑发布会话卡片事件失败');
            });
        }
        dispatchedCount += 1;
      } else {
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          desktopRepository.rollbackDispatchBeforeAck(
            tx,
            tenantId,
            ledgerId,
            ack.errorCode ?? 'DESKTOP_REJECTED',
            ack.errorMessage ?? '桌面端暂未受理离线任务',
          ),
        );
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'SOCKET_NOT_FOUND') {
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          desktopRepository.rollbackDispatchBeforeAck(tx, tenantId, ledgerId, 'DESKTOP_OFFLINE', '发送前连接断开'),
        ).catch((rbErr) => {
          deps.logger.warn({ err: rbErr, tenantId, deviceId, ledgerId }, '离线补跑回退 DISPATCHING 失败');
        });
      } else {
        deps.logger.warn({ err, tenantId, deviceId, ledgerId }, '离线补跑等待 ack 异常，交由 30s 滞留清扫核实');
      }
    }
  }
  return dispatchedCount;
}
