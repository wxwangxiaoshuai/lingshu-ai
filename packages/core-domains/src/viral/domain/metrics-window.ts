export type AutoMetricsWindow = '24H' | '72H' | '168H';

const WINDOWS: ReadonlyArray<{
  readonly key: AutoMetricsWindow;
  readonly dueHours: number;
  readonly graceEndHours: number;
}> = [
  { key: '24H', dueHours: 24, graceEndHours: 48 },
  { key: '72H', dueHours: 72, graceEndHours: 96 },
  { key: '168H', dueHours: 168, graceEndHours: 192 },
];

/**
 * BR-17 / AC-32：衰减窗口离线恢复积压合并（24h/72h/168h 各宽限 24h 左闭右开）
 * 仅派发最新到期且仍在宽限内的 1 个窗口，更早过期或已超 192h 的标为 SKIPPED。
 */
export function resolveRecoveryWindows(
  publishedAtMs: number,
  nowMs: number,
  completedOrSkipped: ReadonlySet<AutoMetricsWindow>,
): {
  readonly toCollect: AutoMetricsWindow | null;
  readonly toSkip: readonly AutoMetricsWindow[];
  readonly nextDueWindow: AutoMetricsWindow | null;
  readonly nextDueAtMs: number | null;
} {
  const elapsedHours = (nowMs - publishedAtMs) / 3_600_000;
  const dueInGrace: AutoMetricsWindow[] = [];
  const toSkip: AutoMetricsWindow[] = [];
  let nextDueWindow: AutoMetricsWindow | null = null;
  let nextDueAtMs: number | null = null;

  for (const w of WINDOWS) {
    if (completedOrSkipped.has(w.key)) continue;
    if (elapsedHours >= w.graceEndHours) {
      toSkip.push(w.key);
    } else if (elapsedHours >= w.dueHours && elapsedHours < w.graceEndHours) {
      dueInGrace.push(w.key);
    } else if (!nextDueWindow) {
      nextDueWindow = w.key;
      nextDueAtMs = publishedAtMs + w.dueHours * 3_600_000;
    }
  }

  if (dueInGrace.length === 0) {
    return { toCollect: null, toSkip, nextDueWindow, nextDueAtMs };
  }
  const latest = dueInGrace[dueInGrace.length - 1]!;
  for (const older of dueInGrace.slice(0, -1)) {
    toSkip.push(older);
  }
  return { toCollect: latest, toSkip, nextDueWindow, nextDueAtMs };
}

/**
 * BR-11 / AC-20：合并跨窗口累计互动指标
 * - 仅接受 collectedAtMs >= latestCollectedAtMs 且（同时间）revision > latestRevision 的更新（迟到旧窗口仅补历史轨迹不回退当前值）
 * - null/undefined 表示缺失不覆盖旧值；0 为有效值允许归零冲正
 */
export interface ViralWorkMetrics {
  readonly impressions: number | null;
  readonly plays: number | null;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly shares: number | null;
  readonly collectedAtMs: number;
  readonly revision: number;
}

export function mergeLatestMetricsSnapshot(
  current: ViralWorkMetrics | null,
  incoming: ViralWorkMetrics,
): { readonly effective: ViralWorkMetrics; readonly updated: boolean } {
  if (
    current &&
    (incoming.collectedAtMs < current.collectedAtMs ||
      (incoming.collectedAtMs === current.collectedAtMs && incoming.revision <= current.revision))
  ) {
    return { effective: current, updated: false };
  }
  const pick = (nextVal: number | null, prevVal: number | null): number | null =>
    nextVal === null || nextVal === undefined ? prevVal : Math.max(0, Math.trunc(nextVal));
  return {
    updated: true,
    effective: {
      impressions: pick(incoming.impressions, current?.impressions ?? null),
      plays: pick(incoming.plays, current?.plays ?? null),
      likes: pick(incoming.likes, current?.likes ?? null),
      collects: pick(incoming.collects, current?.collects ?? null),
      comments: pick(incoming.comments, current?.comments ?? null),
      shares: pick(incoming.shares, current?.shares ?? null),
      collectedAtMs: incoming.collectedAtMs,
      revision: incoming.revision,
    },
  };
}
