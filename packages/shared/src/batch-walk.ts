import type { BatchCoverageStats } from './pg-timestamptz.js';

export interface WalkProgress<TCursor> {
  scanned: number;
  success: number;
  failed: number;
  after: TCursor | null;
}

export interface WalkFrozenBatchesInput<TItem, TCursor> {
  readonly batchSize: number;
  readonly fetchBatch: (after: TCursor | null, limit: number) => Promise<readonly TItem[]>;
  readonly cursorOf: (item: TItem) => TCursor;
  readonly isCursorAdvanced: (prev: TCursor | null, next: TCursor) => boolean;
  readonly countRemaining: (after: TCursor | null) => Promise<number>;
  readonly beforeItem: () => Promise<boolean>;
  readonly processItem: (item: TItem) => Promise<'success' | 'failed' | 'skipped' | 'lostLock'>;
  readonly progress: WalkProgress<TCursor>;
}

function finish(partial: Omit<BatchCoverageStats, 'skipped' | 'completed'>): BatchCoverageStats {
  return {
    skipped: false,
    completed: partial.unfinished === 0 && !partial.lostLock && !partial.stalled,
    ...partial,
  };
}

function snapshot(progress: WalkProgress<unknown>, unfinished: number, lostLock: boolean, stalled: boolean) {
  return finish({
    scanned: progress.scanned,
    success: progress.success,
    failed: progress.failed,
    unfinished,
    lostLock,
    stalled,
  });
}

async function processBatch<TItem, TCursor>(
  input: WalkFrozenBatchesInput<TItem, TCursor>,
  batch: readonly TItem[],
): Promise<BatchCoverageStats | null> {
  const progress = input.progress;
  for (const item of batch) {
    const held = await input.beforeItem();
    if (!held) {
      const unfinished = await input.countRemaining(progress.after);
      return snapshot(progress, unfinished, true, false);
    }
    const outcome = await input.processItem(item);
    if (outcome === 'lostLock') {
      const unfinished = await input.countRemaining(progress.after);
      return snapshot(progress, unfinished, true, false);
    }
    progress.scanned += 1;
    if (outcome === 'failed') progress.failed += 1;
    else progress.success += 1;
    progress.after = input.cursorOf(item);
  }
  return null;
}

/**
 * 按冻结名单分批走完。只负责取页、推进游标和汇总数量，不访问数据库、不加锁。
 * 单条失败由 processItem 吞掉并返回 failed；列举/计数/续期抛错交给任务层。
 */
export async function walkFrozenBatches<TItem, TCursor>(
  input: WalkFrozenBatchesInput<TItem, TCursor>,
): Promise<BatchCoverageStats> {
  const progress = input.progress;
  progress.after = null;
  progress.scanned = 0;
  progress.success = 0;
  progress.failed = 0;

  while (true) {
    const batch = await input.fetchBatch(progress.after, input.batchSize);
    if (batch.length === 0) return snapshot(progress, 0, false, false);

    const batchEnd = input.cursorOf(batch[batch.length - 1]!);
    // 本批结束位置必须严格越过上一批，否则立即停，禁止空转重读同一页
    if (!input.isCursorAdvanced(progress.after, batchEnd)) {
      const unfinished = await input.countRemaining(progress.after);
      return snapshot(progress, unfinished, false, true);
    }

    const stopped = await processBatch(input, batch);
    if (stopped) return stopped;
  }
}

/** 列举或续期抛错后，按当前已确认游标填未完成；计数也失败时至少记 1。 */
export async function unfinishedAfterThrow<TCursor>(
  countRemaining: (after: TCursor | null) => Promise<number>,
  progress: WalkProgress<TCursor>,
): Promise<BatchCoverageStats> {
  const unfinished = await countRemaining(progress.after).catch(() => 1);
  return snapshot(progress, Math.max(unfinished, 1), false, false);
}
