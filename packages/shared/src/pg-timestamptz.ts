/** PostgreSQL timestamptz 原文。冻结、列举和游标绑定共用，禁止收成 Date 再写回 SQL。 */
export type PgTimestamptz = string & { readonly __brand: 'PgTimestamptz' };

export function asPgTimestamptz(raw: string): PgTimestamptz {
  if (!raw) throw new Error('timestamptz 原文为空');
  return raw as PgTimestamptz;
}

/** 仅用于 JobScope.now：Date 只有毫秒，末三位微秒补 0。生产冻结不得走这条路径。 */
export function pgTimestamptzFromScopeDate(now: Date): PgTimestamptz {
  const iso = now.toISOString();
  return asPgTimestamptz(`${iso.slice(0, 23)}000Z`);
}

export function comparePgTimestamptz(a: PgTimestamptz, b: PgTimestamptz): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function accountCursorAdvanced(
  prev: { readonly createdAt: PgTimestamptz; readonly tenantId: string } | null,
  next: { readonly createdAt: PgTimestamptz; readonly tenantId: string },
): boolean {
  if (prev === null) return true;
  const byTime = comparePgTimestamptz(next.createdAt, prev.createdAt);
  if (byTime !== 0) return byTime > 0;
  return next.tenantId > prev.tenantId;
}

export function bucketCursorAdvanced(
  prev: { readonly expiresAt: PgTimestamptz; readonly id: string } | null,
  next: { readonly expiresAt: PgTimestamptz; readonly id: string },
): boolean {
  if (prev === null) return true;
  const byTime = comparePgTimestamptz(next.expiresAt, prev.expiresAt);
  if (byTime !== 0) return byTime > 0;
  return next.id > prev.id;
}

export function clampBatchSize(raw: number | undefined, fallback: number): number {
  if (raw === undefined || !Number.isInteger(raw) || raw < 1) return fallback;
  return Math.min(raw, 500);
}

export interface BatchCoverageStats {
  readonly skipped: boolean;
  readonly scanned: number;
  readonly success: number;
  readonly failed: number;
  readonly unfinished: number;
  readonly completed: boolean;
  readonly lostLock: boolean;
  readonly stalled: boolean;
}

export function skippedCoverage(): BatchCoverageStats {
  return {
    skipped: true,
    scanned: 0,
    success: 0,
    failed: 0,
    unfinished: 0,
    completed: false,
    lostLock: false,
    stalled: false,
  };
}

export function emptyCompleted(): BatchCoverageStats {
  return { ...skippedCoverage(), skipped: false, completed: true };
}

export function lostLockCoverage(): BatchCoverageStats {
  return { ...skippedCoverage(), skipped: false, unfinished: 1, lostLock: true };
}

export class LostLockError extends Error {
  constructor(message = '失去执行权', options?: ErrorOptions) {
    super(message, options);
    this.name = 'LostLockError';
  }
}

export class CursorStalledError extends Error {
  constructor(message = '游标停滞') {
    super(message);
    this.name = 'CursorStalledError';
  }
}
