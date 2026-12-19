import { describe, expect, it } from 'vitest';
import {
  accountCursorAdvanced,
  asPgTimestamptz,
  bucketCursorAdvanced,
  clampBatchSize,
  comparePgTimestamptz,
  pgTimestamptzFromScopeDate,
} from './pg-timestamptz.js';
import { unfinishedAfterThrow, walkFrozenBatches, type WalkProgress } from './batch-walk.js';

type Item = { readonly id: string; readonly n: number };

function cursorOf(item: Item) {
  return item.n;
}

function advanced(prev: number | null, next: number) {
  return prev === null || next > prev;
}

describe('pg-timestamptz 原文比较', () => {
  it('同毫秒不同微秒按字典序区分，Date 毫秒 ISO 不能代替原文', () => {
    const a = asPgTimestamptz('2026-12-19 01:00:05.123800+00');
    const b = asPgTimestamptz('2026-12-19 01:00:05.123900+00');
    expect(comparePgTimestamptz(a, b)).toBeLessThan(0);
    expect(accountCursorAdvanced({ createdAt: a, tenantId: 'tn_b' }, { createdAt: a, tenantId: 'tn_c' })).toBe(true);
    expect(accountCursorAdvanced(null, { createdAt: a, tenantId: 'tn_a' })).toBe(true);
    expect(bucketCursorAdvanced({ expiresAt: a, id: 'bkt_2' }, { expiresAt: a, id: 'bkt_1' })).toBe(false);
  });

  it('JobScope.now 只补毫秒末三位 0，clampBatchSize 夹紧到 1～500', () => {
    const stamped = pgTimestamptzFromScopeDate(new Date('2026-12-19T01:00:05.123Z'));
    expect(stamped).toBe('2026-12-19T01:00:05.123000Z');
    expect(clampBatchSize(undefined, 200)).toBe(200);
    expect(clampBatchSize(0, 200)).toBe(200);
    expect(clampBatchSize(10, 200)).toBe(10);
    expect(clampBatchSize(800, 200)).toBe(500);
  });
});

describe('walkFrozenBatches', () => {
  it('空集直接完成，首批 prev === null 视为前进', async () => {
    const progress: WalkProgress<number> = { scanned: 0, success: 0, failed: 0, after: null };
    const empty = await walkFrozenBatches({
      batchSize: 2,
      progress,
      fetchBatch: async () => [],
      cursorOf,
      isCursorAdvanced: advanced,
      countRemaining: async () => 0,
      beforeItem: async () => true,
      processItem: async () => 'success',
    });
    expect(empty).toMatchObject({ scanned: 0, unfinished: 0, completed: true, stalled: false });
  });

  it('两页走完并隔离单条失败', async () => {
    const items: Item[] = [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
      { id: 'c', n: 3 },
    ];
    const progress: WalkProgress<number> = { scanned: 0, success: 0, failed: 0, after: null };
    const stats = await walkFrozenBatches({
      batchSize: 2,
      progress,
      fetchBatch: async (after, limit) => items.filter((i) => after === null || i.n > after).slice(0, limit),
      cursorOf,
      isCursorAdvanced: advanced,
      countRemaining: async (after) => items.filter((i) => after === null || i.n > after).length,
      beforeItem: async () => true,
      processItem: async (item) => (item.id === 'a' ? 'failed' : 'success'),
    });
    expect(stats).toMatchObject({ scanned: 3, success: 2, failed: 1, unfinished: 0, completed: true });
  });

  it('游标停滞时有界退出并报告未完成', async () => {
    const page: Item[] = [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
    ];
    const progress: WalkProgress<number> = { scanned: 0, success: 0, failed: 0, after: null };
    let fetches = 0;
    const stats = await walkFrozenBatches({
      batchSize: 2,
      progress,
      fetchBatch: async () => {
        fetches += 1;
        return page;
      },
      cursorOf,
      isCursorAdvanced: advanced,
      countRemaining: async () => 2,
      beforeItem: async () => true,
      processItem: async () => 'success',
    });
    expect(fetches).toBe(2);
    expect(stats).toMatchObject({ scanned: 2, unfinished: 2, completed: false, stalled: true });
  });

  it('失锁发生在处理当前条之前，当前条不计入 scanned', async () => {
    const items: Item[] = [
      { id: 'a', n: 1 },
      { id: 'b', n: 2 },
    ];
    const progress: WalkProgress<number> = { scanned: 0, success: 0, failed: 0, after: null };
    let seen = 0;
    const stats = await walkFrozenBatches({
      batchSize: 2,
      progress,
      fetchBatch: async (after, limit) => items.filter((i) => after === null || i.n > after).slice(0, limit),
      cursorOf,
      isCursorAdvanced: advanced,
      countRemaining: async (after) => items.filter((i) => after === null || i.n > after).length,
      beforeItem: async () => {
        seen += 1;
        return seen === 1;
      },
      processItem: async () => 'success',
    });
    expect(stats).toMatchObject({ scanned: 1, unfinished: 1, lostLock: true, completed: false });
  });

  it('中断后 progress 仍保留已扫描数，计数失败时未完成至少为 1', async () => {
    const progress: WalkProgress<number> = { scanned: 0, success: 0, failed: 0, after: null };
    await expect(
      walkFrozenBatches({
        batchSize: 2,
        progress,
        fetchBatch: async (after) => {
          if (after !== null) throw new Error('injected');
          return [
            { id: 'a', n: 1 },
            { id: 'b', n: 2 },
          ];
        },
        cursorOf,
        isCursorAdvanced: advanced,
        countRemaining: async () => 1,
        beforeItem: async () => true,
        processItem: async () => 'success',
      }),
    ).rejects.toThrow('injected');
    expect(progress.scanned).toBe(2);
    const stats = await unfinishedAfterThrow(async () => {
      throw new Error('count failed');
    }, progress);
    expect(stats).toMatchObject({ scanned: 2, unfinished: 1, completed: false });
  });
});
