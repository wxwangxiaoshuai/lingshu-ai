import {
  agentEventRepository,
  agentLedgerRepository,
  agentSignalRepository,
  agentTurnRepository,
  desktopAssetSyncRepo,
  desktopRepository,
  fileRepository,
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  DesktopAssetSyncBatchIdSchema,
  isGeoDesktopActionCode,
  isViralDesktopActionCode,
  RedisKeys,
  SignalKeys,
  VIRAL_DESKTOP_TIMEOUTS_MS,
  type AgentLedgerEntryId,
  type AgentTurnId,
  type DesktopAssetSyncCardPatch,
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
import { buildDesktopSyncCardPatchFromBatch } from './desktop-asset-sync.helpers.js';
import type { RedisHandle } from '@lingshu/redis';
import {
  buildWssGeoRealtimeProbeCardMessage,
  buildWssPublicContentIntelCardMessage,
} from './desktop-intel-cards.js';

const INTEL_COLLAPSIBLE_ACTION_CODES = new Set(['content.search', 'content.inspect', 'geo.probe.batch']);
const SLOT_RISK_COOLDOWN_TTL_SEC = 900;

type DesktopRedisClient = RedisHandle['client'];

const RUNNING_TIMEOUT_MS = 15 * 60_000;
const HUMAN_TIMEOUT_MS = 10 * 60_000;
const LEDGER_BUFFER_MS = 2 * 60_000;

export interface GeoDesktopSettledEnqueuePayload {
  readonly tenantId: TenantId;
  readonly desktopExecutionId?: string;
  readonly probeResultId?: string;
  readonly actionCode?: string;
  readonly contentId?: string;
  readonly backfillAttempt?: 1 | 2 | 3;
  readonly errorCode?: string;
  readonly terminalClass:
    | 'SUCCEEDED'
    | 'FAILED_NOT_DISPATCHED'
    | 'EXPIRED'
    | 'CANCELLED'
    | 'FAILED_AFTER_DISPATCH'
    | 'RECONCILE_REQUIRED';
  readonly evidence?: Record<string, unknown>;
  readonly publishedUrl?: string | null;
  readonly draftSaved?: boolean;
}

export interface ViralDesktopSettledEnqueuePayload {
  readonly tenantId: TenantId;
  readonly desktopExecutionId: string;
  readonly publishItemId?: string;
  readonly actionCode?: string;
  readonly storeId?: StoreId;
  readonly platform?: string;
  readonly monitorId?: string;
  readonly windowType?: string;
  readonly outcome: 'PUBLISHED' | 'PRE_SUBMIT_ABORTED' | 'PLATFORM_REJECTED' | 'TIMEOUT_OR_DISCONNECTED';
  readonly publishedUrl?: string | null;
  readonly platformWorkId?: string | null;
  readonly evidenceFileIds?: readonly string[];
}

export interface CommentScanSettledEnqueuePayload {
  readonly tenantId: TenantId;
  readonly desktopExecutionId: string;
  readonly succeeded: boolean;
  readonly riskCircuitOpen?: boolean;
  readonly workId?: string | null;
  readonly workTitle?: string | null;
  readonly workAuthorName?: string | null;
  readonly comments?: ReadonlyArray<Record<string, unknown>>;
  readonly failureReasonZh?: string;
}

/** R2-P1-1：923 桌面端 poi.reviews.scan 回执轻量入队载荷（由 job-worker 异步调 AI/980 结算） */
export interface MapPoiReviewsSettledEnqueuePayload {
  readonly tenantId: TenantId;
  readonly executionId: string;
  readonly snapshotId: string;
  readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly platform: 'dianping' | 'douyin';
  readonly result?: Record<string, unknown>;
  readonly errorMessage?: string;
}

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
  /** Feature 934：GEO 探针或寄生发布到达终态时幂等入队 geo.desktop-exec-settled */
  readonly enqueueGeoDesktopSettled?: (payload: GeoDesktopSettledEnqueuePayload) => Promise<void>;
  /** Feature 931：追爆发布/回采到达终态时幂等入队 viral.desktop-exec-settled（R2-P1-3） */
  readonly enqueueViralDesktopSettled?: (payload: ViralDesktopSettledEnqueuePayload) => Promise<void>;
  /** Feature 924：公域评论区只读巡检到达终态时入队 comment-scan-settled（延迟 Turn 唤醒消除竞态 F-01） */
  readonly enqueueCommentScanSettled?: (payload: CommentScanSettledEnqueuePayload) => Promise<void>;
  /** Feature 923（R2-P1-1）：桌面端 poi.reviews.scan 到达终态时入队 map.poi-reviews-settled */
  readonly enqueueMapPoiReviewsSettled?: (payload: MapPoiReviewsSettledEnqueuePayload) => Promise<void>;
  /** Feature 934：NEED_HUMAN 阶段实时签发 120s 二维码预签名 URL */
  readonly signVerifyMediaUrl?: (cosKey: string, ttlSec: number) => Promise<string | null>;
}

function tryParseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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

async function appendDesktopAssetSyncCardUpdate(
  tx: TenantTx,
  tenantId: TenantId,
  turnId: string | null,
  refId: string,
  status: string,
  patch: DesktopAssetSyncCardPatch,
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
          cardKind: 'desktop_asset_sync',
          refId,
          status,
          desktopAssetSyncPatch: patch,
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
  // 事件流只写有效期，由有权限的用户按需请求短效链接。
  const expectedPrefix = `tenants/${tenantId}/desktop/verify/${payload.executionId}/`;
  const verifiedMedia =
    payload.stage === 'NEED_HUMAN' &&
    payload.humanVerifyMedia &&
    payload.humanVerifyMedia.cosKey.startsWith(expectedPrefix) &&
    Date.parse(payload.humanVerifyMedia.expiresAtIso) > now.getTime() &&
    Date.parse(payload.humanVerifyMedia.expiresAtIso) <= now.getTime() + HUMAN_TIMEOUT_MS
      ? payload.humanVerifyMedia
      : undefined;
  const committed = await withTenantTransaction(deps.db, tenantId, async (tx) => {
    // R2-P1-3：931 追爆动作码按 15m 人工接管 / 30m 视频上传写入截止时间，防止 935 sweeper 按 10m/15m 误杀
    const currentExec = await desktopRepository.findLatestExecutionByLedgerId(tx, tenantId, payload.executionId);
    const isViralAction = isViralDesktopActionCode(currentExec?.actionCode);
    const effectiveHumanTimeoutMs = isViralAction ? VIRAL_DESKTOP_TIMEOUTS_MS.NEED_HUMAN : HUMAN_TIMEOUT_MS;
    const effectiveRunningTimeoutMs = isViralAction ? VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD : RUNNING_TIMEOUT_MS;

    if (payload.stage === 'NEED_HUMAN') {
      const humanDeadlineAt = new Date(now.getTime() + effectiveHumanTimeoutMs);
      const updated = await desktopRepository.markExecutionNeedHuman(
        tx,
        tenantId,
        deviceId,
        payload.executionId,
        humanDeadlineAt,
        now,
        verifiedMedia,
      );
      if (!updated) return null;
      // 原地刷新不续期原 humanDeadlineAt，waitDeadline 以实际落库的 humanDeadlineAt 为准
      const effectiveHumanDeadline = updated.humanDeadlineAt ?? humanDeadlineAt;
      await agentLedgerRepository.updateWaitDeadlineIfWaiting(
        tx,
        tenantId,
        payload.executionId as AgentLedgerEntryId,
        new Date(effectiveHumanDeadline.getTime() + LEDGER_BUFFER_MS),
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
        ...(verifiedMedia ? { humanVerifyExpiresAt: verifiedMedia.expiresAtIso } : {}),
      });
    }

    // RUNNING：可能是从 NEED_HUMAN 恢复，也可能是常规阶段进度
    const runningDeadlineAt = new Date(now.getTime() + effectiveRunningTimeoutMs);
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
    let verifiedFileIdSet = new Set<string>();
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
      verifiedFileIdSet = validIds;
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

    const envelope = tryParseJsonObject(payload.output);
    const parsedOut =
      envelope?.data && typeof envelope.data === 'object'
        ? (envelope.data as Record<string, unknown>)
        : envelope;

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
          ...(parsedOut ? { data: parsedOut } : {}),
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

    const signalOutput =
      terminalStatus === 'COMPLETED' && exec.actionCode === 'content.inspect'
        ? `${payload.output ?? ''}\n\n[系统指令] 请基于上述真实采集结果提炼钩子、结构与评论痛点后，必须立即调用 desktop_present_inspect_card(executionId="${payload.executionId}", ...) 呈现单条爆款深挖卡，严禁在正文中手写长表。`
        : (payload.output ?? '');

    // Feature 924/923：comments.scan 与 poi.reviews.scan 延迟/交由 job-worker 异步结算，跳过默认 signalTurn；comments.prefill_reply 走 Redis pubsub 15s 直连回执
    const isCommentScanAction = exec.actionCode === 'comments.scan';
    const isCommentPrefillAction = exec.actionCode === 'comments.prefill_reply';
    const isMapPoiReviewsScanAction = exec.actionCode === 'poi.reviews.scan';
    const sig =
      isCommentScanAction || isCommentPrefillAction || isMapPoiReviewsScanAction
        ? { shouldPublishWake: false as const, turnId: null as AgentTurnId | null }
        : await agentSignalRepository.signalTurn(tx, tenantId, {
            signalKey: SignalKeys.exec(payload.executionId as AgentLedgerEntryId),
            idempotencyKey: `desktop_result:${exec.id}:${payload.status}`,
            targetStatus: terminalStatus,
            resultJson: {
              ok: terminalStatus === 'COMPLETED',
              output: signalOutput,
              errorCode: payload.errorCode,
              evidenceRefs: verifiedEvidenceRefs ?? undefined,
            },
            now,
          });

    const shouldCollapse = INTEL_COLLAPSIBLE_ACTION_CODES.has(exec.actionCode);
    let committed: { readonly sessionId: SessionId; readonly lastSeq: number } | null = null;
    if (exec.actionCode === 'folder.sync') {
      // 922 R2：优先按 hands.result 附带的 batchId 主键查询（校验归属 exec.id），兜底按 executionId 查
      const parsedBatchId = DesktopAssetSyncBatchIdSchema.safeParse(parsedOut?.['batchId']);
      let batch = parsedBatchId.success
        ? await desktopAssetSyncRepo.findBatchById(tx, tenantId, parsedBatchId.data)
        : null;
      if (batch && batch.executionId && batch.executionId !== exec.id) {
        batch = null;
      }
      if (!batch) {
        batch = await desktopAssetSyncRepo.findBatchByExecutionId(tx, tenantId, exec.id as DesktopExecutionId);
      }
      const syncPatch = await buildDesktopSyncCardPatchFromBatch(
        tx,
        tenantId,
        batch,
        terminalStatus,
        terminalStatus === 'FAILED' ? payload.output : undefined,
      );
      committed = await appendDesktopAssetSyncCardUpdate(
        tx,
        tenantId,
        exec.turnId,
        payload.executionId,
        terminalStatus,
        syncPatch,
      );
    } else {
      committed = await appendDesktopCardUpdate(tx, tenantId, exec.turnId, payload.executionId, terminalStatus, {
        lifecycle: terminalStatus,
        executionId: payload.executionId,
        summary: payload.output?.slice(0, 300),
        evidenceFileId: firstVerifiedFileId,
        errorMessage: terminalStatus === 'FAILED' ? payload.output : undefined,
        ...(shouldCollapse ? { collapsedWhenCompleted: true } : {}),
      });
    }

    // 925 D-03：content.search 与 geo.probe.batch 终态在服务端确定性写入 a2ui/surface 业务卡
    if (terminalStatus === 'COMPLETED' && parsedOut && exec.turnId) {
      let businessCardMsg = null;
      if (exec.actionCode === 'content.search') {
        businessCardMsg = buildWssPublicContentIntelCardMessage(exec.argsJson ?? null, parsedOut);
      } else if (exec.actionCode === 'geo.probe.batch') {
        businessCardMsg = await buildWssGeoRealtimeProbeCardMessage(
          tx,
          tenantId,
          exec.argsJson ?? null,
          parsedOut,
          verifiedFileIdSet,
        );
      }
      if (businessCardMsg) {
        const turn = await agentTurnRepository.findById(tx, tenantId, exec.turnId as AgentTurnId);
        if (turn) {
          const seqs = await agentEventRepository.appendEventsAtomic(tx, tenantId, {
            sessionId: turn.sessionId as SessionId,
            threadId: turn.threadId as never,
            turnId: turn.id as AgentTurnId,
            runId: null,
            events: [{ eventType: 'a2ui/surface', payloadJson: { message: businessCardMsg } }],
          });
          if (seqs.length > 0) {
            committed = { sessionId: turn.sessionId as SessionId, lastSeq: seqs[seqs.length - 1]! };
          }
        }
      }
    }

    const riskCooldownSlotId =
      exec.slotId && (parsedOut?.['riskCircuitOpen'] === true || payload.errorCode === 'RISK_CIRCUIT_OPEN')
        ? exec.slotId
        : null;
    const geoSettledPayload: GeoDesktopSettledEnqueuePayload | null = isGeoDesktopActionCode(exec.actionCode)
      ? {
          tenantId,
          desktopExecutionId: payload.executionId,
          probeResultId:
            typeof exec.argsJson?.['probeResultId'] === 'string'
              ? (exec.argsJson['probeResultId'] as string)
              : undefined,
          actionCode: exec.actionCode,
          contentId:
            typeof exec.argsJson?.['contentId'] === 'string'
              ? (exec.argsJson['contentId'] as string)
              : undefined,
          backfillAttempt:
            exec.argsJson?.['backfillAttempt'] === 1 ||
            exec.argsJson?.['backfillAttempt'] === 2 ||
            exec.argsJson?.['backfillAttempt'] === 3
              ? (exec.argsJson['backfillAttempt'] as 1 | 2 | 3)
              : undefined,
          errorCode: payload.errorCode,
          terminalClass: terminalStatus === 'COMPLETED' ? 'SUCCEEDED' : 'FAILED_AFTER_DISPATCH',
          evidence: parsedOut
            ? {
                answerSummary: parsedOut.answerSummary,
                citedDomains: parsedOut.citedDomains,
                citedUrlsJson: parsedOut.citedUrls,
                found: parsedOut.found,
                publishedUrl: parsedOut.publishedUrl,
                skippedReason: parsedOut.skippedReason,
                screenshotCosKey: firstVerifiedFileId ? 'file:' + firstVerifiedFileId : null,
              }
            : undefined,
          publishedUrl:
            typeof parsedOut?.['publishedUrl'] === 'string'
              ? (parsedOut['publishedUrl'] as string)
              : typeof parsedOut?.articleUrl === 'string'
                ? parsedOut.articleUrl
                : typeof verifiedEvidenceRefs?.['publishedUrl'] === 'string'
                  ? (verifiedEvidenceRefs['publishedUrl'] as string)
                  : null,
          draftSaved: parsedOut?.['draftSaved'] === true,
        }
      : null;

    // R2-P1-3 & 925 D-05：931 追爆动作终态出口轻量入队 viral.desktop-exec-settled
    const viralSettledPayload: ViralDesktopSettledEnqueuePayload | null = isViralDesktopActionCode(exec.actionCode)
      ? {
          tenantId,
          desktopExecutionId: payload.executionId,
          publishItemId:
            typeof exec.argsJson?.['publishItemId'] === 'string'
              ? (exec.argsJson['publishItemId'] as string)
              : undefined,
          actionCode: exec.actionCode,
          storeId:
            (exec.storeId as StoreId | null) ??
            (typeof exec.argsJson?.['storeId'] === 'string' ? (exec.argsJson['storeId'] as StoreId) : undefined),
          platform:
            typeof exec.argsJson?.['platform'] === 'string'
              ? (exec.argsJson['platform'] as string)
              : undefined,
          monitorId:
            typeof exec.argsJson?.['monitorId'] === 'string'
              ? (exec.argsJson['monitorId'] as string)
              : undefined,
          windowType:
            typeof exec.argsJson?.['windowType'] === 'string'
              ? (exec.argsJson['windowType'] as string)
              : undefined,
          outcome:
            parsedOut?.['status'] === 'PRE_SUBMIT_ABORTED'
              ? 'PRE_SUBMIT_ABORTED'
              : terminalStatus === 'COMPLETED'
                ? 'PUBLISHED'
                : payload.errorCode === 'PLATFORM_REJECTED'
                  ? 'PLATFORM_REJECTED'
                  : 'TIMEOUT_OR_DISCONNECTED',
          publishedUrl:
            typeof parsedOut?.['publishedUrl'] === 'string' ? (parsedOut['publishedUrl'] as string) : null,
          platformWorkId:
            typeof parsedOut?.['platformWorkId'] === 'string' ? (parsedOut['platformWorkId'] as string) : null,
          evidenceFileIds: firstVerifiedFileId ? [firstVerifiedFileId] : [],
        }
      : null;

    // Feature 924：comments.scan 终态入队异步结算，comments.prefill_reply 走 15s pubsub 通知
    const commentScanSettledPayload: CommentScanSettledEnqueuePayload | null = isCommentScanAction
      ? {
          tenantId,
          desktopExecutionId: payload.executionId,
          succeeded: terminalStatus === 'COMPLETED',
          riskCircuitOpen: parsedOut?.['riskCircuitOpen'] === true,
          workId: typeof parsedOut?.['workId'] === 'string' ? (parsedOut['workId'] as string) : null,
          workTitle: typeof parsedOut?.['workTitle'] === 'string' ? (parsedOut['workTitle'] as string) : null,
          workAuthorName:
            typeof parsedOut?.['workAuthorName'] === 'string' ? (parsedOut['workAuthorName'] as string) : null,
          comments: Array.isArray(parsedOut?.['comments'])
            ? (parsedOut['comments'] as ReadonlyArray<Record<string, unknown>>)
            : [],
          failureReasonZh: terminalStatus === 'FAILED' ? payload.output?.slice(0, 240) : undefined,
        }
      : null;

    const commentPrefillDonePayload: { readonly prefilled: boolean; readonly fallbackReasonZh?: string } | null =
      isCommentPrefillAction
        ? {
            prefilled: terminalStatus === 'COMPLETED' && parsedOut?.['prefilled'] === true,
            fallbackReasonZh:
              typeof parsedOut?.['fallbackReasonZh'] === 'string'
                ? (parsedOut['fallbackReasonZh'] as string)
                : terminalStatus === 'FAILED'
                  ? payload.output?.slice(0, 200) || '桌面端预填失败，已自动复制话术'
                  : undefined,
          }
        : null;

    const mapPoiReviewsSettledPayload: MapPoiReviewsSettledEnqueuePayload | null =
      isMapPoiReviewsScanAction && typeof exec.argsJson?.['snapshotId'] === 'string'
        ? {
            tenantId,
            executionId: payload.executionId,
            snapshotId: exec.argsJson['snapshotId'] as string,
            status: terminalStatus,
            platform: exec.argsJson?.['platform'] === 'douyin' ? 'douyin' : 'dianping',
            result: parsedOut ?? undefined,
            errorMessage: terminalStatus === 'FAILED' ? payload.output?.slice(0, 240) : undefined,
          }
        : null;

    return {
      wakeTurnId: sig.shouldPublishWake ? sig.turnId : null,
      committed,
      shouldPullNext: true,
      geoSettledPayload,
      viralSettledPayload,
      commentScanSettledPayload,
      commentPrefillDonePayload,
      mapPoiReviewsSettledPayload,
      riskCooldownSlotId,
      platform: typeof exec.argsJson?.['platform'] === 'string' ? exec.argsJson['platform'] : undefined,
    };
  });

  if (!txResult) return;

  if (txResult.riskCooldownSlotId) {
    const untilIso = new Date(Date.now() + SLOT_RISK_COOLDOWN_TTL_SEC * 1000).toISOString();
    await deps.redis
      .set(
        RedisKeys.desktopSlotCooldown(tenantId, txResult.riskCooldownSlotId),
        JSON.stringify({ reason: 'RISK_CIRCUIT_OPEN', platform: txResult.platform, untilIso }),
        'EX',
        SLOT_RISK_COOLDOWN_TTL_SEC,
      )
      .catch((err) => {
        deps.logger.warn({ err, tenantId, slotId: txResult.riskCooldownSlotId }, '写入桌面槽位风控冷却键失败');
      });
  }

  if (txResult.geoSettledPayload && deps.enqueueGeoDesktopSettled) {
    await deps.enqueueGeoDesktopSettled(txResult.geoSettledPayload).catch((err) => {
      deps.logger.warn(
        { err, tenantId, executionId: payload.executionId },
        '935 终态出口入队 geo.desktop-exec-settled 失败',
      );
    });
  }

  if (txResult.viralSettledPayload && deps.enqueueViralDesktopSettled) {
    await deps.enqueueViralDesktopSettled(txResult.viralSettledPayload).catch((err) => {
      deps.logger.warn(
        { err, tenantId, executionId: payload.executionId },
        '935 终态出口入队 viral.desktop-exec-settled 失败',
      );
    });
  }

  if (txResult.commentScanSettledPayload && deps.enqueueCommentScanSettled) {
    await deps.enqueueCommentScanSettled(txResult.commentScanSettledPayload).catch((err) => {
      deps.logger.warn(
        { err, tenantId, executionId: payload.executionId },
        '924 终态出口入队 comment-scan-settled 失败',
      );
    });
  }

  if (txResult.mapPoiReviewsSettledPayload && deps.enqueueMapPoiReviewsSettled) {
    await deps.enqueueMapPoiReviewsSettled(txResult.mapPoiReviewsSettledPayload).catch((err) => {
      deps.logger.warn(
        { err, tenantId, executionId: payload.executionId },
        '923 终态出口入队 map.poi-reviews-settled 失败',
      );
    });
  }

  if (txResult.commentPrefillDonePayload) {
    await deps.redis
      .publish(
        RedisKeys.desktopExecDoneChannel(tenantId, payload.executionId),
        JSON.stringify(txResult.commentPrefillDonePayload),
      )
      .catch((err) => {
        deps.logger.warn(
          { err, tenantId, executionId: payload.executionId },
          '924 发布 comments.prefill_reply 终态回执失败',
        );
      });
  }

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
  const {
    promoted,
    wakes,
    cancelledGeoItems,
    cancelledViralItems,
    cancelledCommentScanItems,
    cancelledPoiReviewsItems,
  } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
    const device = await desktopRepository.findDeviceById(tx, tenantId, deviceId);
    if (!device || device.status !== 'ACTIVE' || device.paused) {
      return {
        promoted: [],
        wakes: [] as AgentTurnId[],
        cancelledGeoItems: [] as GeoDesktopSettledEnqueuePayload[],
        cancelledViralItems: [] as ViralDesktopSettledEnqueuePayload[],
        cancelledCommentScanItems: [] as CommentScanSettledEnqueuePayload[],
        cancelledPoiReviewsItems: [] as MapPoiReviewsSettledEnqueuePayload[],
      };
    }
    const [queued, slots] = await Promise.all([
      desktopRepository.listUnexpiredQueuedForDevice(tx, tenantId, deviceId, now, 20),
      desktopRepository.listSlots(tx, tenantId, { deviceId }),
    ]);
    if (queued.length === 0) {
      return {
        promoted: [],
        wakes: [] as AgentTurnId[],
        cancelledGeoItems: [] as GeoDesktopSettledEnqueuePayload[],
        cancelledViralItems: [] as ViralDesktopSettledEnqueuePayload[],
        cancelledCommentScanItems: [] as CommentScanSettledEnqueuePayload[],
        cancelledPoiReviewsItems: [] as MapPoiReviewsSettledEnqueuePayload[],
      };
    }

    const readySlotIds = new Set(slots.filter((s) => s.health === 'READY').map((s) => s.id));
    const storeActiveCache = new Map<string, boolean>();
    const promotedList: typeof queued = [];
    const seenSlots = new Set<string>();
    const wakeList: AgentTurnId[] = [];
    const cancelledGeo: GeoDesktopSettledEnqueuePayload[] = [];
    const cancelledViral: ViralDesktopSettledEnqueuePayload[] = [];
    const cancelledCommentScan: CommentScanSettledEnqueuePayload[] = [];
    const cancelledPoiReviews: MapPoiReviewsSettledEnqueuePayload[] = [];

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
          if (cancelled?.ledgerEntryId && item.actionCode !== 'comments.scan' && item.actionCode !== 'poi.reviews.scan') {
            const sig = await agentSignalRepository.signalTurn(tx, tenantId, {
              signalKey: SignalKeys.exec(cancelled.ledgerEntryId as AgentLedgerEntryId),
              idempotencyKey: `store_frozen:${cancelled.id}`,
              targetStatus: 'FAILED',
              resultJson: { ok: false, errorCode: 'STORE_FROZEN', output: '目标门店已停用，离线任务自动取消' },
              now,
            });
            if (sig.shouldPublishWake && sig.turnId) wakeList.push(sig.turnId);
          }
          if (cancelled && item.actionCode === 'comments.scan') {
            cancelledCommentScan.push({
              tenantId,
              desktopExecutionId: item.id,
              succeeded: false,
              failureReasonZh: '目标门店已停用，离线评论巡检任务自动取消',
            });
          }
          if (cancelled && item.actionCode === 'poi.reviews.scan' && typeof item.argsJson?.['snapshotId'] === 'string') {
            cancelledPoiReviews.push({
              tenantId,
              executionId: item.id,
              snapshotId: item.argsJson['snapshotId'] as string,
              status: 'CANCELLED',
              platform: item.argsJson['platform'] === 'douyin' ? 'douyin' : 'dianping',
              errorMessage: '目标门店已停用，离线 POI 评价采集任务自动取消',
            });
          }
          if (cancelled && isGeoDesktopActionCode(item.actionCode)) {
            cancelledGeo.push({
              tenantId,
              desktopExecutionId: item.ledgerEntryId ?? item.id,
              probeResultId:
                typeof item.argsJson?.['probeResultId'] === 'string'
                  ? (item.argsJson['probeResultId'] as string)
                  : undefined,
              terminalClass: 'CANCELLED',
            });
          }
          if (cancelled && isViralDesktopActionCode(item.actionCode)) {
            cancelledViral.push({
              tenantId,
              desktopExecutionId: item.ledgerEntryId ?? item.id,
              publishItemId:
                typeof item.argsJson?.['publishItemId'] === 'string'
                  ? (item.argsJson['publishItemId'] as string)
                  : undefined,
              outcome: 'PRE_SUBMIT_ABORTED',
            });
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
    return {
      promoted: promotedList,
      wakes: wakeList,
      cancelledGeoItems: cancelledGeo,
      cancelledViralItems: cancelledViral,
      cancelledCommentScanItems: cancelledCommentScan,
      cancelledPoiReviewsItems: cancelledPoiReviews,
    };
  });

  if (cancelledGeoItems.length > 0 && deps.enqueueGeoDesktopSettled) {
    await Promise.allSettled(cancelledGeoItems.map((p) => deps.enqueueGeoDesktopSettled!(p)));
  }
  if (cancelledViralItems.length > 0 && deps.enqueueViralDesktopSettled) {
    await Promise.allSettled(cancelledViralItems.map((p) => deps.enqueueViralDesktopSettled!(p)));
  }
  if (cancelledCommentScanItems.length > 0 && deps.enqueueCommentScanSettled) {
    await Promise.allSettled(cancelledCommentScanItems.map((p) => deps.enqueueCommentScanSettled!(p)));
  }
  if (cancelledPoiReviewsItems.length > 0 && deps.enqueueMapPoiReviewsSettled) {
    await Promise.allSettled(cancelledPoiReviewsItems.map((p) => deps.enqueueMapPoiReviewsSettled!(p)));
  }

  if (wakes.length > 0) {
    await Promise.allSettled(wakes.map((t) => deps.redis.publish(RedisKeys.agentTurnWakeChannel(), t)));
  }

  let dispatchedCount = 0;
  for (const item of promoted) {
    const ledgerId = item.ledgerEntryId ?? item.id;
    // R2-P1-3：931 追爆动作离线补跑同样放宽至 30 分钟
    const itemRunningTimeoutMs = isViralDesktopActionCode(item.actionCode)
      ? VIRAL_DESKTOP_TIMEOUTS_MS.RUNNING_UPLOAD
      : RUNNING_TIMEOUT_MS;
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
        timeoutMs: itemRunningTimeoutMs,
      });
      if (ack.accepted) {
        const ackNow = new Date();
        const committed = await withTenantTransaction(deps.db, tenantId, async (tx) => {
          await desktopRepository.markRunningAfterAck(
            tx,
            tenantId,
            ledgerId,
            new Date(ackNow.getTime() + itemRunningTimeoutMs),
            ackNow,
          );
          if (item.ledgerEntryId) {
            await agentLedgerRepository.updateWaitDeadlineIfWaiting(
              tx,
              tenantId,
              item.ledgerEntryId as AgentLedgerEntryId,
              new Date(ackNow.getTime() + itemRunningTimeoutMs + LEDGER_BUFFER_MS),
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
