import { cn } from './utils/cn.js';

export type SegmentedMeterTone = 'brand' | 'accent' | 'muted';

export interface SegmentedMeterSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly tone: SegmentedMeterTone;
}

export interface SegmentedMeterProps {
  readonly segments: readonly SegmentedMeterSegment[];
  readonly budget: number;
  readonly totalLabel: string;
  readonly 'aria-label': string;
}

const TONE_DOT: Record<SegmentedMeterTone, string> = {
  brand: 'bg-brand',
  accent: 'bg-accent',
  muted: 'bg-content-muted',
};

const TONE_BAR: Record<SegmentedMeterTone, string> = {
  brand: 'bg-brand',
  accent: 'bg-accent',
  muted: 'bg-content-muted',
};

const NUMBER_FORMATTER = new Intl.NumberFormat('zh-CN');

/** 紧凑单行分段容量条：图例圆点 + 细进度，用于记忆注入等分项占用 */
export function SegmentedMeter({
  segments,
  budget,
  totalLabel,
  'aria-label': ariaLabel,
}: SegmentedMeterProps) {
  const safeBudget = Math.max(budget, 1);
  const used = segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {segments.map((seg) => (
            <span key={seg.key} className="inline-flex items-center gap-1 text-label text-content-muted">
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', TONE_DOT[seg.tone])} />
              {seg.label}{' '}
              <span className="num font-mono text-content">{NUMBER_FORMATTER.format(seg.value)}</span>
            </span>
          ))}
        </div>
        <span className="num font-mono text-label text-content">{totalLabel}</span>
      </div>
      <div
        role="meter"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={safeBudget}
        aria-valuenow={Math.min(used, safeBudget)}
        className="flex h-1.5 overflow-hidden rounded-full bg-surface-subtle"
      >
        {segments.map((seg) => {
          const pct = Math.min(100, (Math.max(0, seg.value) / safeBudget) * 100);
          if (pct <= 0) return null;
          return (
            <div
              key={seg.key}
              className={cn('h-full', TONE_BAR[seg.tone])}
              style={{ width: `${pct}%` }}
            />
          );
        })}
      </div>
    </div>
  );
}
