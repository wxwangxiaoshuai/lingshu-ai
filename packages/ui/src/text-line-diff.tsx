import { useMemo } from 'react';
import { cn } from './utils/cn.js';

export interface TextLineDiffProps {
  readonly beforeText: string;
  readonly afterText: string;
  readonly beforeLabel?: string;
  readonly afterLabel?: string;
  readonly onlyChanges?: boolean;
  readonly emptyText?: string;
  readonly className?: string;
}

interface DiffLine {
  readonly kind: 'same' | 'added' | 'removed';
  readonly beforeLineNo: number | null;
  readonly afterLineNo: number | null;
  readonly text: string;
}

/** 轻量 LCS 行级 Diff 纯函数（适用于系统提示词等文本对比，超过 400 行时退化为逐行比对防 O(n²) 卡顿） */
function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText === '' ? [] : beforeText.split('\n');
  const b = afterText === '' ? [] : afterText.split('\n');
  const m = a.length;
  const n = b.length;

  if (m * n > 160_000) {
    const out: DiffLine[] = [];
    const maxLen = Math.max(m, n);
    for (let i = 0; i < maxLen; i += 1) {
      const av = a[i];
      const bv = b[i];
      if (av === bv && av !== undefined) {
        out.push({ kind: 'same', beforeLineNo: i + 1, afterLineNo: i + 1, text: av });
      } else {
        if (av !== undefined) out.push({ kind: 'removed', beforeLineNo: i + 1, afterLineNo: null, text: av });
        if (bv !== undefined) out.push({ kind: 'added', beforeLineNo: null, afterLineNo: i + 1, text: bv });
      }
    }
    return out;
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', beforeLineNo: i + 1, afterLineNo: j + 1, text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ kind: 'removed', beforeLineNo: i + 1, afterLineNo: null, text: a[i]! });
      i += 1;
    } else {
      lines.push({ kind: 'added', beforeLineNo: null, afterLineNo: j + 1, text: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    lines.push({ kind: 'removed', beforeLineNo: i + 1, afterLineNo: null, text: a[i]! });
    i += 1;
  }
  while (j < n) {
    lines.push({ kind: 'added', beforeLineNo: null, afterLineNo: j + 1, text: b[j]! });
    j += 1;
  }
  return lines;
}

/** 行级文本差异对比组件（用于数字员工系统提示词版本 Diff，全语义 Token 零硬编码色值） */
export function TextLineDiff({
  beforeText,
  afterText,
  beforeLabel = '变更前',
  afterLabel = '变更后',
  onlyChanges = false,
  emptyText = '两版本提示词内容完全一致',
  className,
}: TextLineDiffProps) {
  const { lines, addedCount, removedCount } = useMemo(() => {
    const all = computeLineDiff(beforeText, afterText);
    let added = 0;
    let removed = 0;
    for (const line of all) {
      if (line.kind === 'added') added += 1;
      if (line.kind === 'removed') removed += 1;
    }
    const visible = onlyChanges ? all.filter((l) => l.kind !== 'same') : all;
    return { lines: visible, addedCount: added, removedCount: removed };
  }, [beforeText, afterText, onlyChanges]);

  const hasDiff = addedCount > 0 || removedCount > 0;

  return (
    <div
      className={cn('rounded-lg border border-hairline bg-surface overflow-hidden', className)}
      role="region"
      aria-label="提示词行级差异对比"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface-subtle/60 px-3 py-2 text-caption text-content-muted">
        <span>
          {beforeLabel} → {afterLabel}
        </span>
        <div className="flex items-center gap-3 font-mono tabular-nums">
          <span className="text-success">+{addedCount} 行</span>
          <span className="text-danger">-{removedCount} 行</span>
        </div>
      </div>

      {!hasDiff && onlyChanges ? (
        <div className="px-4 py-6 text-center text-label text-content-muted">{emptyText}</div>
      ) : lines.length === 0 ? (
        <div className="px-4 py-6 text-center text-label text-content-muted">{emptyText}</div>
      ) : (
        <div className="max-h-96 overflow-auto font-mono text-caption leading-6">
          {lines.map((line, idx) => (
            <div
              key={`${line.kind}_${line.beforeLineNo ?? 'x'}_${line.afterLineNo ?? 'y'}_${idx}`}
              className={cn(
                'grid grid-cols-[3rem_3rem_1.5rem_1fr] border-b border-hairline/40 last:border-b-0',
                line.kind === 'added' && 'bg-success-soft/50 text-content',
                line.kind === 'removed' && 'bg-danger-soft/50 text-content',
                line.kind === 'same' && 'bg-surface text-content-muted',
              )}
            >
              <span className="select-none border-r border-hairline/40 px-2 text-right tabular-nums text-content-subtle">
                {line.beforeLineNo ?? ''}
              </span>
              <span className="select-none border-r border-hairline/40 px-2 text-right tabular-nums text-content-subtle">
                {line.afterLineNo ?? ''}
              </span>
              <span
                className={cn(
                  'select-none text-center font-semibold',
                  line.kind === 'added' && 'text-success',
                  line.kind === 'removed' && 'text-danger',
                )}
                aria-hidden="true"
              >
                {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
              </span>
              <span className="whitespace-pre-wrap break-words px-2">{line.text || ' '}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
