import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Readable } from 'node:stream';
import type { AssetScope, DesktopPreprocessStage } from '@lingshu/shared';
import type { PreprocessBinaryManager } from '../preprocess/binary-manager.js';
import type { DesktopMediaProcessor } from '../preprocess/media-processor.js';
import { buildPreprocessCacheKey, isAssetQuotaFull } from '../preprocess/preprocess-policy.js';
import type { DesktopPreprocessStore } from '../preprocess/preprocess-store.js';
import {
  cleanupPreparedTempFile,
  preprocessSingleCandidate,
  type PreparedUploadCandidate,
} from '../preprocess/sync-preprocess-runner.js';
import { assertWithinAuthorizedRoot, filterStableFilesBatch, resolveMimeByExtension } from './path-guard.js';
import { scanFolderStageOne, type ScannedCandidateFile } from './scanner.js';
import type { LocalFolderWhitelistStore } from './whitelist-store.js';

export interface SyncQueueSnapshot {
  readonly activeBatchId: string | null;
  readonly activeFolderId: string | null;
  readonly running: boolean;
  readonly total: number;
  readonly uploaded: number;
  readonly dedupSkipped: number;
  readonly quotaBlocked: number;
  readonly failed: number;
  readonly currentFileName: string | null;
  readonly stage?: DesktopPreprocessStage;
  readonly stagePercent?: number | null;
  readonly batchSavedBytes?: number;
  readonly degradedNotices?: readonly string[];
}

export interface TargetedSyncFileInput {
  readonly pendingId?: string;
  readonly filePath: string;
  readonly trimSeconds?: number;
}

export interface FolderSyncInput {
  readonly folderId: string;
  readonly batchId?: string;
  readonly executionId?: string;
  readonly triggerSource: 'MANUAL' | 'AUTO_WATCH' | 'WEB_REMOTE' | 'AGENT_CHAT' | 'DRAG_DROP';
  readonly understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
  readonly onlyRecent30d: boolean;
  readonly targetedFiles?: readonly TargetedSyncFileInput[];
}

export interface DesktopSyncEngineDeps {
  readonly apiBaseUrl: string;
  readonly getAuthHeader: () => string | null;
  readonly whitelistStore: LocalFolderWhitelistStore;
  readonly onQueueChanged: (snapshot: SyncQueueSnapshot) => void;
  readonly onRemoteResult?: (payload: Record<string, unknown>) => void;
  readonly onSyncFinished?: () => void;
  readonly stableRetryIntervalMs?: number;
  readonly getPlanCode?: () => string | undefined;
  readonly getAssetQuota?: () => { readonly usedBytes: number; readonly quotaBytes: number } | undefined;
  readonly getFolderScope?: (folderId: string) => { readonly scope?: AssetScope; readonly storeId?: string | null } | undefined;
  readonly preprocessStore?: DesktopPreprocessStore;
  readonly binaryManager?: PreprocessBinaryManager;
  readonly mediaProcessor?: DesktopMediaProcessor;
  readonly onPendingDecisionAdded?: (info: { readonly triggerSource: FolderSyncInput['triggerSource']; readonly addedCount: number }) => void;
}

interface CandidateTask {
  readonly candidate: ScannedCandidateFile;
  readonly trimSeconds: number | null;
  readonly pendingId?: string;
}

interface UploadTicket {
  readonly fileId: string;
  readonly presignIdempotencyKey: string;
  readonly uploadUrl: string;
  readonly headers: Record<string, string>;
}

const PRECHECK_CHUNK_SIZE = 10;
const PIPELINE_CHUNK_SIZE = 4;
const SHA256_CONCURRENCY = 4;
const UPLOAD_CONCURRENCY = 2;
const MAX_STABLE_RETRY_ROUNDS = 3;
const MAX_DEFER_RETRY_ROUNDS = 3;

/** 有界并发映射，避免大目录（上限 2,000 文件）无界并发读盘算 SHA-256（C-05） */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * 922 + 921 桌面端同步与本机预处理执行引擎：
 * - 批量写稳防抖 → 本地缓存 preview-dedup 零写入核验 → 空间满前置拦截 → 单并发本机预处理 → 分片预检 → 2 并发流式 COS PUT → confirm → 统一结批。
 */
export class DesktopSyncEngine {
  private running = false;
  private cancelled = false;
  private runAbortController: AbortController | null = null;
  private readonly pendingRuns: FolderSyncInput[] = [];
  private snapshot: SyncQueueSnapshot = {
    activeBatchId: null,
    activeFolderId: null,
    running: false,
    total: 0,
    uploaded: 0,
    dedupSkipped: 0,
    quotaBlocked: 0,
    failed: 0,
    currentFileName: null,
    stage: 'IDLE',
    stagePercent: null,
    batchSavedBytes: 0,
    degradedNotices: [],
  };

  constructor(private readonly deps: DesktopSyncEngineDeps) {}

  getSnapshot(): SyncQueueSnapshot {
    return this.snapshot;
  }

  /** 取消在途同步、清空排队批次并立即回收组件下载与 ffmpeg/ffprobe 子进程（BR-01 / C-03） */
  cancelCurrent(): void {
    this.cancelled = true;
    this.pendingRuns.length = 0;
    this.runAbortController?.abort();
    this.deps.binaryManager?.abortDownload();
    this.deps.mediaProcessor?.abortAll();
  }

  /** 轻量内存串行排队（F-03）：解决待确认弹窗确认与 running 互斥，并支持跨目录全部截取 */
  enqueueFolderSync(input: FolderSyncInput): void {
    if (this.running) {
      if (!input.targetedFiles && this.pendingRuns.some((r) => !r.targetedFiles && r.folderId === input.folderId)) {
        return;
      }
      this.pendingRuns.push(input);
      return;
    }
    void this.drainSyncQueue(input);
  }

  private async drainSyncQueue(first: FolderSyncInput): Promise<void> {
    let next: FolderSyncInput | undefined = first;
    while (next) {
      await this.runFolderSync(next);
      if (this.cancelled) {
        this.pendingRuns.length = 0;
        break;
      }
      next = this.pendingRuns.shift();
    }
  }

  acceptRemoteDispatch(input: {
    readonly executionId: string;
    readonly batchId: string;
    readonly folderId: string | null;
    readonly understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
    readonly triggerSource: 'WEB_REMOTE' | 'AGENT_CHAT';
  }): { readonly accepted: boolean; readonly errorCode?: string; readonly errorMessage?: string } {
    if (this.running) {
      return { accepted: false, errorCode: 'DESKTOP_SLOT_BUSY', errorMessage: '桌面素材同步正在进行中，请稍后再试' };
    }
    const target = input.folderId
      ? this.deps.whitelistStore.get(input.folderId)
      : this.deps.whitelistStore.getDefaultDropBox();
    if (!target) {
      return { accepted: false, errorCode: 'RESOURCE_NOT_FOUND', errorMessage: '本机未找到对应授权素材目录' };
    }
    void this.runFolderSync({
      folderId: target.folderId,
      batchId: input.batchId,
      executionId: input.executionId,
      triggerSource: input.triggerSource,
      understandMode: input.understandMode,
      onlyRecent30d: false,
    });
    return { accepted: true };
  }

  async runFolderSync(input: FolderSyncInput): Promise<void> {
    const authHeader = this.deps.getAuthHeader();
    const localFolder = this.deps.whitelistStore.get(input.folderId);
    if (!authHeader || !localFolder || this.running) return;

    this.running = true;
    this.cancelled = false;
    this.runAbortController = new AbortController();
    const signal = this.runAbortController.signal;
    let activeBatchId = input.batchId ?? null;
    const stats = { uploaded: 0, dedupSkipped: 0, filterSkipped: 0, quotaBlocked: 0, failed: 0, storedOnly: 0, complianceBlocked: 0 };
    const skipReasons: Array<{ fileName: string; reasonZh: string }> = [];
    const degradedNotices: string[] = [];
    let batchSavedBytes = 0;
    let pendingDecisionCount = 0;
    let stage: DesktopPreprocessStage = 'IDLE';
    let stagePercent: number | null = null;
    let totalInitial = 0;

    const emit = (currentFileName: string | null) => {
      this.snapshot = {
        activeBatchId,
        activeFolderId: input.folderId,
        running: this.running,
        total: totalInitial,
        uploaded: stats.uploaded,
        dedupSkipped: stats.dedupSkipped,
        quotaBlocked: stats.quotaBlocked,
        failed: stats.failed,
        currentFileName,
        stage,
        stagePercent,
        batchSavedBytes,
        degradedNotices: [...degradedNotices],
      };
      this.deps.onQueueChanged(this.snapshot);
    };

    try {
      const candidateTasks = await this.collectStableCandidates(localFolder.realPath, input);
      totalInitial = candidateTasks.length;
      emit(null);

      // Step 1：有界并发计算原片 SHA-256 并通过零写入 preview-dedup 批量核验本地预处理缓存（F-02 / C-05）
      const hashedTasks = await mapWithConcurrency(candidateTasks, SHA256_CONCURRENCY, async (task) => {
        const sourceSha256 = await this.deps.whitelistStore.getOrComputeSha256(
          task.candidate.filePath,
          task.candidate.sizeBytes,
          task.candidate.mtimeMs,
        );
        const cacheKey = buildPreprocessCacheKey(sourceSha256, task.trimSeconds);
        const cached = this.deps.preprocessStore?.lookupCache(cacheKey);
        return { ...task, sourceSha256, cacheKey, cached };
      });

      let latestQuota = this.deps.getAssetQuota?.();
      const cachedFingerprints = [...new Set(hashedTasks.map((t) => t.cached?.processedSha256).filter((x): x is string => Boolean(x)))];
      const verified = cachedFingerprints.length > 0
        ? await this.verifyCachedEntries(authHeader, input.folderId, cachedFingerprints, signal)
        : { existingSet: new Set<string>(), latestQuota: undefined };
      if (verified.latestQuota) latestQuota = verified.latestQuota;

      const remainingTasks: typeof hashedTasks = [];
      for (const item of hashedTasks) {
        if (item.cached && verified.existingSet.has(item.cached.processedSha256)) {
          stats.dedupSkipped += 1;
          if (item.pendingId) await this.deps.preprocessStore?.removePendingById(item.pendingId);
          continue;
        }
        if (item.cached && verified.checkedOk) {
          await this.deps.preprocessStore?.invalidateCache(item.cacheKey);
        }
        remainingTasks.push(item);
      }

      // Step 2：空间满最前置拦截（BR-05）——零转码，直接汇入统一结批尾段（F-06）
      if (remainingTasks.length > 0 && isAssetQuotaFull(latestQuota)) {
        stats.quotaBlocked += remainingTasks.length;
        skipReasons.push({ fileName: remainingTasks[0]!.candidate.fileName, reasonZh: '素材库空间已满，请先清理素材库后再同步' });
      } else {
        // Step 3 + 4：按 PIPELINE_CHUNK_SIZE 流水化执行「单并发预处理 → 分片 precheck → 2 并发流式 PUT → confirm → 删临时文件」（C-05）
        const preparedQueue: PreparedUploadCandidate[] = [];
        const deferredQueue: PreparedUploadCandidate[] = [];
        const batchIdemKey = input.batchId ?? `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        let understoodCount = 0;
        const deferCountMap = new Map<string, number>();
        let itemSeq = 0;

        const flushPreparedChunk = async (queue: PreparedUploadCandidate[]): Promise<void> => {
          while (queue.length > 0 && !this.cancelled) {
            const chunk = queue.splice(0, PRECHECK_CHUNK_SIZE);
            const precheckItems = chunk.map((p) => ({
              clientItemId: `c_${itemSeq++}`,
              sha256: p.uploadSha256,
              fileName: p.uploadFileName,
              mimeType: p.uploadMimeType,
              sizeBytes: p.uploadSizeBytes,
              ...(p.sourceCandidate.subFolderTag ? { subFolderTag: p.sourceCandidate.subFolderTag } : {}),
              _prepared: p,
            }));

            const preRes = await fetch(`${this.deps.apiBaseUrl}/api/v1/public/desktop/asset-sync/precheck`, {
              method: 'POST',
              headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...(activeBatchId ? { batchId: activeBatchId } : {}),
                idempotencyKey: batchIdemKey,
                folderId: input.folderId,
                triggerSource: input.triggerSource,
                understandMode: input.understandMode,
                maxTickets: PRECHECK_CHUNK_SIZE,
                items: precheckItems.map(({ _prepared: _, ...rest }) => rest),
              }),
              signal,
            });
            if (!preRes.ok) {
              stats.failed += chunk.length;
              await Promise.all(chunk.map((p) => cleanupPreparedTempFile(p)));
              continue;
            }
            const preJson = (await preRes.json()) as {
              data?: {
                batchId: string;
                decisions: Array<{ clientItemId: string; action: string; reasonZh?: string; ticket?: UploadTicket }>;
              };
            };
            if (preJson.data?.batchId) activeBatchId = preJson.data.batchId;

            const uploadTasks: Array<{ item: (typeof precheckItems)[number]; ticket: UploadTicket }> = [];
            for (const d of preJson.data?.decisions ?? []) {
              const item = precheckItems.find((p) => p.clientItemId === d.clientItemId);
              if (!item) continue;
              if (d.action === 'DEDUP_SKIPPED') {
                stats.dedupSkipped += 1;
                if (item._prepared.pendingId) await this.deps.preprocessStore?.removePendingById(item._prepared.pendingId);
                await cleanupPreparedTempFile(item._prepared);
              } else if (d.action === 'FILTER_SKIPPED') {
                stats.filterSkipped += 1;
                if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
                if (item._prepared.pendingId) await this.deps.preprocessStore?.removePendingById(item._prepared.pendingId);
                await cleanupPreparedTempFile(item._prepared);
              } else if (d.action === 'QUOTA_BLOCKED') {
                stats.quotaBlocked += 1;
                if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
                await cleanupPreparedTempFile(item._prepared);
              } else if (d.action === 'DEFER_NEXT_CHUNK') {
                const deferredTimes = (deferCountMap.get(item._prepared.uploadFilePath) ?? 0) + 1;
                deferCountMap.set(item._prepared.uploadFilePath, deferredTimes);
                if (deferredTimes <= MAX_DEFER_RETRY_ROUNDS) {
                  deferredQueue.push(item._prepared);
                } else {
                  stats.failed += 1;
                  if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
                  await cleanupPreparedTempFile(item._prepared);
                }
              } else if (d.action === 'UPLOAD' && d.ticket) {
                uploadTasks.push({ item, ticket: d.ticket });
              }
            }

            stage = 'UPLOADING';
            stagePercent = null;
            const cursor = [...uploadTasks];
            const worker = async () => {
              while (cursor.length > 0 && !this.cancelled) {
                const task = cursor.shift()!;
                const prep = task.item._prepared;
                emit(task.item.fileName);
                try {
                  const ok = await this.uploadWithRetry(
                    task.ticket.uploadUrl,
                    task.ticket.headers,
                    prep.uploadFilePath,
                    prep.uploadMimeType,
                    prep.uploadSizeBytes,
                    signal,
                  );
                  if (!ok) {
                    stats.failed += 1;
                    continue;
                  }
                  let reservedUnderstand = false;
                  if (input.understandMode === 'ALL') reservedUnderstand = true;
                  else if (input.understandMode === 'LATEST_20' && understoodCount < 20) {
                    understoodCount += 1;
                    reservedUnderstand = true;
                  }
                  const confRes = await fetch(`${this.deps.apiBaseUrl}/api/v1/public/desktop/asset-sync/confirm`, {
                    method: 'POST',
                    headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      batchId: activeBatchId,
                      presignIdempotencyKey: task.ticket.presignIdempotencyKey,
                      fileId: task.ticket.fileId,
                      ...(task.item.subFolderTag ? { subFolderTag: task.item.subFolderTag } : {}),
                      shouldUnderstand: reservedUnderstand,
                    }),
                    signal,
                  });
                  if (confRes.ok) {
                    stats.uploaded += 1;
                    if (prep.isTempFile && this.deps.preprocessStore) {
                      const saved = Math.max(0, prep.sourceCandidate.sizeBytes - prep.uploadSizeBytes);
                      batchSavedBytes += saved;
                      await this.deps.preprocessStore.recordSuccessMapping(prep.cacheKey, {
                        processedSha256: prep.uploadSha256,
                        processedSizeBytes: prep.uploadSizeBytes,
                        originalSizeBytes: prep.sourceCandidate.sizeBytes,
                        outputFileName: prep.uploadFileName,
                        outputMimeType: prep.uploadMimeType,
                        trimSeconds: prep.trimSeconds,
                        updatedAtMs: Date.now(),
                      });
                    }
                    if (prep.pendingId) await this.deps.preprocessStore?.removePendingById(prep.pendingId);
                    const cJson = (await confRes.json()) as { data?: { analysis?: string } };
                    if (cJson.data?.analysis !== 'QUEUED') {
                      if (input.understandMode === 'LATEST_20' && reservedUnderstand) understoodCount = Math.max(0, understoodCount - 1);
                      stats.storedOnly += 1;
                    }
                  } else {
                    if (input.understandMode === 'LATEST_20' && reservedUnderstand) understoodCount = Math.max(0, understoodCount - 1);
                    stats.failed += 1;
                  }
                } finally {
                  await cleanupPreparedTempFile(prep);
                  emit(task.item.fileName);
                }
              }
            };
            try {
              await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, uploadTasks.length) }, () => worker()));
            } finally {
              // 取消或异常提前退出时，清理 cursor 中尚未上传的临时压缩文件，防止磁盘泄漏（D-09）
              if (cursor.length > 0) {
                const leftover = cursor.splice(0, cursor.length);
                await Promise.all(leftover.map((t) => cleanupPreparedTempFile(t.item._prepared)));
              }
            }
          }
        };

        try {
          for (const task of remainingTasks) {
            if (this.cancelled) break;
            if (this.deps.preprocessStore && this.deps.binaryManager && this.deps.mediaProcessor) {
              const outcome = await preprocessSingleCandidate(
                {
                  folderId: input.folderId,
                  planCode: this.deps.getPlanCode?.(),
                  preprocessStore: this.deps.preprocessStore,
                  binaryManager: this.deps.binaryManager,
                  mediaProcessor: this.deps.mediaProcessor,
                  signal,
                  onStage: (nextStage, fileName, pct) => {
                    stage = nextStage;
                    stagePercent = pct ?? null;
                    emit(fileName);
                  },
                },
                {
                  candidate: task.candidate,
                  sourceSha256: task.sourceSha256,
                  cacheKey: task.cacheKey,
                  trimSeconds: task.trimSeconds,
                  pendingId: task.pendingId,
                },
              );
              if (outcome.kind === 'PENDING_DECISION') {
                pendingDecisionCount += 1;
                continue;
              }
              if (outcome.kind === 'FILTER_SKIPPED') {
                stats.filterSkipped += 1;
                if (skipReasons.length < 20) skipReasons.push({ fileName: task.candidate.fileName, reasonZh: outcome.reasonZh });
                if (task.pendingId) await this.deps.preprocessStore.removePendingById(task.pendingId);
                continue;
              }
              if (outcome.kind === 'FAILED') {
                stats.failed += 1;
                if (skipReasons.length < 20) skipReasons.push({ fileName: task.candidate.fileName, reasonZh: outcome.reasonZh });
                if (task.pendingId) await this.deps.preprocessStore.removePendingById(task.pendingId);
                continue;
              }
              if (outcome.degradedNotice && degradedNotices.length < 5) degradedNotices.push(outcome.degradedNotice);
              preparedQueue.push(outcome.prepared);
            } else {
              preparedQueue.push({
                sourceCandidate: task.candidate,
                sourceSha256: task.sourceSha256,
                cacheKey: task.cacheKey,
                uploadFilePath: task.candidate.filePath,
                uploadFileName: task.candidate.fileName,
                uploadMimeType: task.candidate.mimeType,
                uploadSizeBytes: task.candidate.sizeBytes,
                uploadSha256: task.sourceSha256,
                isTempFile: false,
                trimSeconds: task.trimSeconds,
                pendingId: task.pendingId,
              });
            }

            if (preparedQueue.length >= PIPELINE_CHUNK_SIZE) {
              await flushPreparedChunk(preparedQueue);
            }
          }

          if (pendingDecisionCount > 0) {
            this.deps.onPendingDecisionAdded?.({ triggerSource: input.triggerSource, addedCount: pendingDecisionCount });
          }

          await flushPreparedChunk(preparedQueue);
          while (deferredQueue.length > 0 && !this.cancelled) {
            const retryBatch = deferredQueue.splice(0, PRECHECK_CHUNK_SIZE);
            await flushPreparedChunk(retryBatch);
          }
        } catch (err) {
          // 捕获取消 AbortError 或网络异常，避免跳过 Step 5 结批与 onRemoteResult（D-09）
          if (!this.cancelled && !signal.aborted) {
            stats.failed += 1;
            const msg = err instanceof Error ? err.message : '同步过程发生网络异常';
            if (skipReasons.length < 20) skipReasons.push({ fileName: '同步批次', reasonZh: msg });
          }
        } finally {
          // 若中途取消导致队列中仍有未上传的临时产物，全部清理
          await Promise.all([...preparedQueue, ...deferredQueue].map((p) => cleanupPreparedTempFile(p)));
        }
      }

      // Step 5：统一结批尾段（F-06：确保空间满拦截或全批待确认也能立即终态 complete + hands.result）
      const terminalStatus = this.cancelled
        ? 'CANCELLED'
        : stats.quotaBlocked > 0
          ? 'PARTIAL_BLOCKED'
          : stats.failed > 0 && stats.uploaded === 0 && pendingDecisionCount === 0
            ? 'FAILED'
            : 'COMPLETED';

      if (activeBatchId) {
        await fetch(`${this.deps.apiBaseUrl}/api/v1/public/desktop/asset-sync/batches/${activeBatchId}/complete`, {
          method: 'POST',
          headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: terminalStatus, stats, skipReasons }),
        }).catch(() => undefined);
      }

      if (input.executionId && this.deps.onRemoteResult) {
        const summaryZh =
          pendingDecisionCount > 0
            ? `已入库 ${stats.uploaded} 份素材，另有 ${pendingDecisionCount} 份超长视频或超限大图需桌面端确认`
            : undefined;
        this.deps.onRemoteResult({
          executionId: input.executionId,
          idempotencyKey: `dsync_res:${input.executionId}`,
          status: terminalStatus === 'FAILED' ? 'FAILED' : 'COMPLETED',
          output: JSON.stringify({
            data: {
              batchId: activeBatchId,
              stats,
              ...(pendingDecisionCount > 0 ? { pendingDecisionCount, summaryZh } : {}),
            },
          }),
        });
      }
    } finally {
      this.running = false;
      this.runAbortController = null;
      stage = pendingDecisionCount > 0 ? 'WAITING_DECISION' : 'IDLE';
      stagePercent = null;
      emit(null);
      this.deps.onSyncFinished?.();
    }
  }

  private async collectStableCandidates(folderRealPath: string, input: FolderSyncInput): Promise<CandidateTask[]> {
    if (input.targetedFiles && input.targetedFiles.length > 0) {
      const resolved: CandidateTask[] = [];
      for (const t of input.targetedFiles) {
        const safePath = await assertWithinAuthorizedRoot(folderRealPath, t.filePath);
        if (!safePath) continue;
        const st = await fsp.stat(safePath).catch(() => null);
        if (!st?.isFile() || st.size <= 0) continue;
        const fileName = safePath.split(/[/\\]/).pop() ?? 'media';
        const mimeType = resolveMimeByExtension(fileName);
        if (!mimeType) continue;
        resolved.push({
          candidate: { filePath: safePath, fileName, mimeType, sizeBytes: st.size, mtimeMs: st.mtimeMs },
          trimSeconds: t.trimSeconds ?? null,
          pendingId: t.pendingId,
        });
      }
      return resolved;
    }

    const scan = await scanFolderStageOne(folderRealPath);
    const cutoff30d = Date.now() - 30 * 86_400_000;
    const filtered: ScannedCandidateFile[] = input.onlyRecent30d
      ? scan.allCandidates.filter((c) => c.mtimeMs >= cutoff30d)
      : [...scan.allCandidates];

    const stableIntervalMs = this.deps.stableRetryIntervalMs ?? 1_500;
    const initialStable = await filterStableFilesBatch(
      filtered.map((f) => f.filePath),
      Date.now(),
      stableIntervalMs,
    );
    const stableSet = new Set(initialStable.stable);
    let pendingPaths = [...initialStable.pendingRetry];
    for (let round = 0; round < MAX_STABLE_RETRY_ROUNDS && pendingPaths.length > 0 && !this.cancelled; round++) {
      const recheck = await filterStableFilesBatch(pendingPaths, Date.now(), stableIntervalMs);
      for (const p of recheck.stable) stableSet.add(p);
      pendingPaths = [...recheck.pendingRetry];
    }
    return filtered.filter((f) => stableSet.has(f.filePath)).map((c) => ({ candidate: c, trimSeconds: null }));
  }

  /** 零写入缓存核验（F-02）：复用 preview-dedup 批量核验已入库指纹并刷新实时配额 */
  private async verifyCachedEntries(
    authHeader: string,
    folderId: string,
    cachedFingerprints: readonly string[],
    signal: AbortSignal,
  ): Promise<{
    readonly existingSet: ReadonlySet<string>;
    readonly latestQuota?: { readonly usedBytes: number; readonly quotaBytes: number };
    readonly checkedOk?: boolean;
  }> {
    const folderScope = this.deps.getFolderScope?.(folderId);
    const existing = new Set<string>();
    let latestQuota: { readonly usedBytes: number; readonly quotaBytes: number } | undefined;
    let checkedOk = true;

    for (let i = 0; i < cachedFingerprints.length; i += 2000) {
      try {
        const res = await fetch(`${this.deps.apiBaseUrl}/api/v1/public/desktop/asset-sync/preview-dedup`, {
          method: 'POST',
          headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fingerprints: cachedFingerprints.slice(i, i + 2000),
            ...(folderScope?.scope ? { scope: folderScope.scope } : {}),
            ...(folderScope?.storeId !== undefined ? { storeId: folderScope.storeId } : {}),
          }),
          signal,
        });
        if (!res.ok) {
          checkedOk = false;
          continue;
        }
        const json = (await res.json()) as {
          data?: { existingFingerprints?: string[]; quota?: { usedBytes: number; quotaBytes: number } };
        };
        for (const fp of json.data?.existingFingerprints ?? []) existing.add(fp);
        if (json.data?.quota) latestQuota = json.data.quota;
      } catch {
        checkedOk = false;
      }
    }
    return { existingSet: existing, latestQuota, checkedOk };
  }

  /** 流式 PUT 上传（FR-06 / NFR-01：替代全量 readFile，消除大文件 OOM，重试时重建 ReadStream） */
  private async uploadWithRetry(
    url: string,
    headers: Record<string, string>,
    filePath: string,
    mimeType: string,
    sizeBytes: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) return false;
      const nodeStream = fs.createReadStream(filePath);
      try {
        const webBody = Readable.toWeb(nodeStream) as unknown as BodyInit;
        const res = await fetch(url, {
          method: 'PUT',
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(sizeBytes),
            ...headers,
          },
          body: webBody,
          duplex: 'half',
          signal,
        } as RequestInit);
        if (res.ok) return true;
      } catch {
        // 指数退避重试，每次重建 ReadStream
      } finally {
        nodeStream.destroy();
      }
      if (attempt < 2 && !signal?.aborted) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
    return false;
  }
}
