import fsp from 'node:fs/promises';
import { filterStableFilesBatch } from './path-guard.js';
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
}

export interface DesktopSyncEngineDeps {
  readonly apiBaseUrl: string;
  readonly getAuthHeader: () => string | null;
  readonly whitelistStore: LocalFolderWhitelistStore;
  readonly onQueueChanged: (snapshot: SyncQueueSnapshot) => void;
  readonly onRemoteResult?: (payload: Record<string, unknown>) => void;
  readonly onSyncFinished?: () => void;
  readonly stableRetryIntervalMs?: number;
}

const PRECHECK_CHUNK_SIZE = 10;
const UPLOAD_CONCURRENCY = 2;
const MAX_STABLE_RETRY_ROUNDS = 3;
const MAX_DEFER_RETRY_ROUNDS = 3;

/**
 * 922 桌面端同步执行引擎：
 * - 批量窗口写稳防抖 → 分片预检（≤10 票据）→ 2 并发 COS PUT（退避重试 2 次）→ confirm → batches/:batchId/complete；
 * - 远程 WSS 触发严格先 complete 再发 hands.result（附 batchId），确保云端读到权威终态统计。
 */
export class DesktopSyncEngine {
  private running = false;
  private cancelled = false;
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
  };

  constructor(private readonly deps: DesktopSyncEngineDeps) {}

  getSnapshot(): SyncQueueSnapshot {
    return this.snapshot;
  }

  cancelCurrent(): void {
    this.cancelled = true;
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

  async runFolderSync(input: {
    readonly folderId: string;
    readonly batchId?: string;
    readonly executionId?: string;
    readonly triggerSource: 'MANUAL' | 'AUTO_WATCH' | 'WEB_REMOTE' | 'AGENT_CHAT' | 'DRAG_DROP';
    readonly understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
    readonly onlyRecent30d: boolean;
  }): Promise<void> {
    const authHeader = this.deps.getAuthHeader();
    const localFolder = this.deps.whitelistStore.get(input.folderId);
    if (!authHeader || !localFolder || this.running) return;

    this.running = true;
    this.cancelled = false;
    let activeBatchId = input.batchId ?? null;
    const stats = { uploaded: 0, dedupSkipped: 0, filterSkipped: 0, quotaBlocked: 0, failed: 0, storedOnly: 0, complianceBlocked: 0 };
    const skipReasons: Array<{ fileName: string; reasonZh: string }> = [];

    const emit = (currentFileName: string | null, total: number) => {
      this.snapshot = {
        activeBatchId,
        activeFolderId: input.folderId,
        running: this.running,
        total,
        uploaded: stats.uploaded,
        dedupSkipped: stats.dedupSkipped,
        quotaBlocked: stats.quotaBlocked,
        failed: stats.failed,
        currentFileName,
      };
      this.deps.onQueueChanged(this.snapshot);
    };

    try {
      const scan = await scanFolderStageOne(localFolder.realPath);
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
      // FR-04 / AC-04：写入中文件延后最多 3 轮写稳复核，稳定后并入本批上传队列
      for (let round = 0; round < MAX_STABLE_RETRY_ROUNDS && pendingPaths.length > 0 && !this.cancelled; round++) {
        const recheck = await filterStableFilesBatch(pendingPaths, Date.now(), stableIntervalMs);
        for (const p of recheck.stable) stableSet.add(p);
        pendingPaths = [...recheck.pendingRetry];
      }
      const queue = filtered.filter((f) => stableSet.has(f.filePath));
      const totalInitial = queue.length;
      emit(null, totalInitial);

      const batchIdemKey = input.batchId ?? `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let understoodCount = 0;
      const pendingQueue = [...queue];
      const deferCountMap = new Map<string, number>();
      let itemSeq = 0;

      while (pendingQueue.length > 0 && !this.cancelled) {
        const chunk = pendingQueue.splice(0, PRECHECK_CHUNK_SIZE);
        const precheckItems = await Promise.all(
          chunk.map(async (c) => {
            const seq = itemSeq++;
            return {
              clientItemId: `c_${seq}`,
              sha256: await this.deps.whitelistStore.getOrComputeSha256(c.filePath, c.sizeBytes, c.mtimeMs),
              fileName: c.fileName,
              mimeType: c.mimeType,
              sizeBytes: c.sizeBytes,
              ...(c.subFolderTag ? { subFolderTag: c.subFolderTag } : {}),
              _candidate: c,
            };
          }),
        );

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
            items: precheckItems.map(({ _candidate: _, ...rest }) => rest),
          }),
        });
        if (!preRes.ok) {
          stats.failed += chunk.length;
          continue;
        }
        const preJson = (await preRes.json()) as {
          data?: {
            batchId: string;
            decisions: Array<{
              clientItemId: string;
              action: string;
              reasonZh?: string;
              ticket?: { fileId: string; presignIdempotencyKey: string; uploadUrl: string; headers: Record<string, string> };
            }>;
          };
        };
        if (preJson.data?.batchId) activeBatchId = preJson.data.batchId;

        type UploadTicket = {
          fileId: string;
          presignIdempotencyKey: string;
          uploadUrl: string;
          headers: Record<string, string>;
        };
        const uploadTasks: Array<{ item: (typeof precheckItems)[number]; ticket: UploadTicket }> = [];
        for (const d of preJson.data?.decisions ?? []) {
          const item = precheckItems.find((p) => p.clientItemId === d.clientItemId);
          if (!item) continue;
          if (d.action === 'DEDUP_SKIPPED') stats.dedupSkipped += 1;
          else if (d.action === 'FILTER_SKIPPED') {
            stats.filterSkipped += 1;
            if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
          } else if (d.action === 'QUOTA_BLOCKED') {
            stats.quotaBlocked += 1;
            if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
          } else if (d.action === 'DEFER_NEXT_CHUNK') {
            const deferredTimes = (deferCountMap.get(item._candidate.filePath) ?? 0) + 1;
            deferCountMap.set(item._candidate.filePath, deferredTimes);
            if (deferredTimes <= MAX_DEFER_RETRY_ROUNDS) {
              pendingQueue.push(item._candidate);
            } else {
              stats.failed += 1;
              if (d.reasonZh && skipReasons.length < 20) skipReasons.push({ fileName: item.fileName, reasonZh: d.reasonZh });
            }
          } else if (d.action === 'UPLOAD' && d.ticket) {
            uploadTasks.push({ item, ticket: d.ticket });
          }
        }

        // 温和 2 并发直传 COS + confirm
        const cursor = [...uploadTasks];
        const worker = async () => {
          while (cursor.length > 0 && !this.cancelled) {
            const task = cursor.shift()!;
            emit(task.item.fileName, totalInitial);
            const ok = await this.uploadWithRetry(task.ticket.uploadUrl, task.ticket.headers, task.item._candidate.filePath, task.item.mimeType);
            if (!ok) {
              stats.failed += 1;
              continue;
            }
            // 双并发下同步占位防超 20 份理解名额（失败或未入队时回退）
            let reservedUnderstand = false;
            if (input.understandMode === 'ALL') {
              reservedUnderstand = true;
            } else if (input.understandMode === 'LATEST_20' && understoodCount < 20) {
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
            });
            if (confRes.ok) {
              stats.uploaded += 1;
              const cJson = (await confRes.json()) as { data?: { analysis?: string } };
              if (cJson.data?.analysis !== 'QUEUED') {
                if (input.understandMode === 'LATEST_20' && reservedUnderstand) understoodCount = Math.max(0, understoodCount - 1);
                stats.storedOnly += 1;
              }
            } else {
              if (input.understandMode === 'LATEST_20' && reservedUnderstand) understoodCount = Math.max(0, understoodCount - 1);
              stats.failed += 1;
            }
            emit(task.item.fileName, totalInitial);
          }
        };
        await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, uploadTasks.length) }, () => worker()));
      }

      const terminalStatus = this.cancelled
        ? 'CANCELLED'
        : stats.quotaBlocked > 0
          ? 'PARTIAL_BLOCKED'
          : stats.failed > 0 && stats.uploaded === 0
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
        this.deps.onRemoteResult({
          executionId: input.executionId,
          idempotencyKey: `dsync_res:${input.executionId}`,
          status: terminalStatus === 'FAILED' ? 'FAILED' : 'COMPLETED',
          output: JSON.stringify({ data: { batchId: activeBatchId, stats } }),
        });
      }
    } finally {
      this.running = false;
      emit(null, this.snapshot.total);
      this.deps.onSyncFinished?.();
    }
  }

  private async uploadWithRetry(
    url: string,
    headers: Record<string, string>,
    filePath: string,
    mimeType: string,
  ): Promise<boolean> {
    const buf = await fsp.readFile(filePath).catch(() => null);
    if (!buf) return false;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': mimeType, ...headers },
          body: buf,
        });
        if (res.ok) return true;
      } catch {
        // 指数退避重试
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
    return false;
  }
}
