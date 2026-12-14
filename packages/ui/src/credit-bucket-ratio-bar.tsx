import { cn } from './utils/cn.js';

export interface CreditBucketSegment {
  readonly key: string;
  readonly label: string;
  readonly points: number;
  readonly hue: 'blue' | 'turquoise' | 'wathet' | 'orange';
}

export interface CreditBucketRatioBarProps {
  readonly totalPoints: number;
  readonly segments: readonly CreditBucketSegment[];
  readonly unitLabel?: string;
  readonly ariaLabel?: string;
  /** 隐藏顶部「标题 + 总点数」行，由外层自管标题（管理端运营详情） */
  readonly hideHeader?: boolean;
  readonly className?: string;
}

const SEGMENT_HUE_CLS: Readonly<Record<CreditBucketSegment['hue'], string>> = {
  blue: 'bg-hue-blue',
  turquoise: 'bg-hue-turquoise',
  wathet: 'bg-hue-wathet',
  orange: 'bg-hue-orange',
};

/**
 * 订阅/租户算力积分多桶活跃占比条：
 * - 总点数为 0 时渲染中性空槽与等宽 0，严格避免 NaN% 宽度
 * - 分段占比与图例数字均使用 font-mono tabular-nums 对齐
 */
export function CreditBucketRatioBar({
  totalPoints,
  segments,
  unitLabel = '积分',
  ariaLabel = '算力积分桶占比',
  hideHeader = false,
  className,
}: CreditBucketRatioBarProps) {
  const safeTotal = Number.isFinite(totalPoints) && totalPoints > 0 ? totalPoints : 0;
  const activeSegments = segments.filter((seg) => Number.isFinite(seg.points) && seg.points > 0);
  const sumPositive = activeSegments.reduce((acc, seg) => acc + seg.points, 0);
  const denominator = safeTotal > 0 ? Math.max(safeTotal, sumPositive) : 0;

  return (
    <div className={cn('space-y-2.5', className)}>
      {hideHeader ? null : (
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-label font-medium text-content-muted">{ariaLabel}</span>
          <span className="font-mono text-body font-semibold text-content tabular-nums">
            {safeTotal.toLocaleString()} {unitLabel}
          </span>
        </div>
      )}

      <div
        role="img"
        aria-label={
          denominator > 0
            ? `${ariaLabel}：共 ${safeTotal.toLocaleString()} ${unitLabel}`
            : `${ariaLabel}：暂无可用${unitLabel}`
        }
        className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-hover"
      >
        {denominator > 0
          ? activeSegments.map((seg) => {
              const pct = Math.max(0, Math.min(100, (seg.points / denominator) * 100));
              return (
                <div
                  key={seg.key}
                  style={{ width: `${pct.toFixed(2)}%` }}
                  className={cn('h-full transition-[width] duration-200', SEGMENT_HUE_CLS[seg.hue])}
                />
              );
            })
          : null}
      </div>

      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-label text-content-muted">
        {segments.map((seg) => {
          const safePoints = Number.isFinite(seg.points) && seg.points > 0 ? seg.points : 0;
          const pctLabel = denominator > 0 ? `${Math.round((safePoints / denominator) * 100)}%` : '0%';
          return (
            <li key={seg.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={cn('h-2 w-2 shrink-0 rounded-full', SEGMENT_HUE_CLS[seg.hue])}
              />
              <span>{seg.label}</span>
              <span className="font-mono font-medium text-content tabular-nums">
                {safePoints.toLocaleString()}
              </span>
              <span className="font-mono text-content-subtle tabular-nums">({pctLabel})</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
