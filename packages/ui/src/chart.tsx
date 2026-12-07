import { useId, useState } from 'react';
import { cn } from './utils/cn.js';

export type ChartColorIndex = 1 | 2 | 3 | 4 | 5 | 6;

const DATAVIZ_VAR: Record<ChartColorIndex, string> = {
  1: 'var(--color-dataviz-1)',
  2: 'var(--color-dataviz-2)',
  3: 'var(--color-dataviz-3)',
  4: 'var(--color-dataviz-4)',
  5: 'var(--color-dataviz-5)',
  6: 'var(--color-dataviz-6)',
};

export interface ChartTrendSeries<T extends Record<string, unknown>> {
  readonly key: keyof T & string;
  readonly label: string;
  readonly colorIndex?: ChartColorIndex;
  readonly dashed?: boolean;
}

export interface ChartTrendProps<T extends Record<string, unknown>> {
  readonly data: readonly T[];
  readonly xKey: keyof T & string;
  readonly series: readonly ChartTrendSeries<T>[];
  readonly height?: number;
  readonly ariaLabel?: string;
  readonly emptyText?: string;
  readonly valueFormatter?: (value: number) => string;
  readonly xFormatter?: (label: string) => string;
  readonly className?: string;
}

/** L2 趋势折线图：纯 SVG + 语义色板（dataviz-1..6），支持键盘与鼠标聚焦提示 */
export function ChartTrend<T extends Record<string, unknown>>({
  data,
  xKey,
  series,
  height = 176,
  ariaLabel = '趋势图',
  emptyText = '暂无趋势数据',
  valueFormatter = (v) => v.toLocaleString(),
  xFormatter = (s) => (s.length >= 10 ? s.slice(5) : s),
  className,
}: ChartTrendProps<T>) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const descId = useId();

  const hasAnyValue =
    data.length > 0 &&
    series.some((s) => data.some((row) => Number(row[s.key] ?? 0) > 0));

  if (!hasAnyValue) {
    return (
      <div
        role="status"
        className={cn(
          'flex items-center justify-center rounded-lg border border-hairline bg-surface-subtle/60 px-4 text-body text-content-muted',
          className,
        )}
        style={{ minHeight: height }}
      >
        {emptyText}
      </div>
    );
  }

  const width = 560;
  const padX = 36;
  const padTop = 18;
  const padBottom = 26;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;

  let maxVal = 1;
  for (const row of data) {
    for (const s of series) {
      const n = Number(row[s.key] ?? 0);
      if (n > maxVal) maxVal = n;
    }
  }

  const xStep = data.length > 1 ? plotW / (data.length - 1) : 0;
  const xAt = (idx: number) => (data.length === 1 ? padX + plotW / 2 : padX + idx * xStep);
  const yAt = (val: number) => padTop + plotH - (Math.max(0, val) / maxVal) * plotH;
  const labelStride = data.length > 10 ? Math.ceil(data.length / 7) : 1;
  const hitWidth = data.length > 1 ? Math.max(24, xStep) : plotW;

  const activeRow = activeIndex !== null ? data[activeIndex] : null;
  const tooltipLeftPct = activeIndex !== null ? (xAt(activeIndex) / width) * 100 : 0;
  const alignRight = tooltipLeftPct > 68;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="relative" onMouseLeave={() => setActiveIndex(null)}>
        <svg
          role="img"
          aria-label={ariaLabel}
          aria-describedby={descId}
          viewBox={`0 0 ${width} ${height}`}
          className="block w-full overflow-visible"
        >
          <desc id={descId}>
            {`${ariaLabel}，共 ${data.length} 个时间点，包含 ${series.map((s) => s.label).join('、')}`}
          </desc>

          {[0, 0.5, 1].map((ratio) => {
            const y = padTop + plotH * ratio;
            const tickVal = Math.round(maxVal * (1 - ratio));
            return (
              <g key={ratio}>
                <line
                  x1={padX}
                  y1={y}
                  x2={width - padX}
                  y2={y}
                  stroke="var(--color-hairline)"
                  strokeDasharray={ratio === 1 ? undefined : '3 3'}
                />
                <text
                  x={padX - 6}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--color-content-subtle)"
                  className="font-mono tabular-nums"
                >
                  {tickVal >= 1000 ? `${(tickVal / 1000).toFixed(tickVal >= 10000 ? 0 : 1)}k` : tickVal}
                </text>
              </g>
            );
          })}

          {activeIndex !== null ? (
            <line
              x1={xAt(activeIndex)}
              y1={padTop}
              x2={xAt(activeIndex)}
              y2={padTop + plotH}
              stroke="var(--color-outline)"
              strokeDasharray="3 3"
            />
          ) : null}

          {series.map((s, sIdx) => {
            const colorVar = DATAVIZ_VAR[s.colorIndex ?? (((sIdx % 6) + 1) as ChartColorIndex)];
            const pts = data
              .map((row, idx) => `${xAt(idx)},${yAt(Number(row[s.key] ?? 0))}`)
              .join(' ');
            return (
              <g key={s.key}>
                <polyline
                  fill="none"
                  stroke={colorVar}
                  strokeWidth="2"
                  strokeDasharray={s.dashed ? '5 4' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={pts}
                />
                {data.map((row, idx) => {
                  const val = Number(row[s.key] ?? 0);
                  const cx = xAt(idx);
                  const cy = yAt(val);
                  const isActive = activeIndex === idx;
                  return (
                    <circle
                      key={`${s.key}-${idx}`}
                      cx={cx}
                      cy={cy}
                      r={isActive ? 5 : 3}
                      fill={colorVar}
                      stroke="var(--color-surface)"
                      strokeWidth="1.5"
                      tabIndex={sIdx === 0 ? 0 : -1}
                      role={sIdx === 0 ? 'button' : undefined}
                      aria-label={
                        sIdx === 0
                          ? `${String(row[xKey] ?? '')}：${series
                              .map((it) => `${it.label} ${valueFormatter(Number(row[it.key] ?? 0))}`)
                              .join('，')}`
                          : undefined
                      }
                      onFocus={() => setActiveIndex(idx)}
                      onBlur={() => setActiveIndex(null)}
                      className="cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                    />
                  );
                })}
              </g>
            );
          })}

          {/* 全高透明交互热区：鼠标滑过任意日期纵列即触发悬浮提示，无需精准瞄准 3px 圆点 */}
          {data.map((_row, idx) => (
            <rect
              key={`hit-${idx}`}
              x={xAt(idx) - hitWidth / 2}
              y={padTop}
              width={hitWidth}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setActiveIndex(idx)}
              className="cursor-pointer"
            />
          ))}

          {data.map((row, idx) => {
            if (idx !== 0 && idx !== data.length - 1 && idx % labelStride !== 0) return null;
            return (
              <text
                key={`x-${idx}`}
                x={xAt(idx)}
                y={height - 6}
                textAnchor="middle"
                fontSize="10"
                fill="var(--color-content-muted)"
                className="font-mono tabular-nums"
              >
                {xFormatter(String(row[xKey] ?? ''))}
              </text>
            );
          })}
        </svg>

        {activeRow ? (
          <div
            role="status"
            aria-live="polite"
            style={
              alignRight
                ? { right: `${Math.max(2, 100 - tooltipLeftPct + 2)}%` }
                : { left: `${Math.min(72, tooltipLeftPct + 2)}%` }
            }
            className="pointer-events-none absolute top-2 z-10 min-w-36 space-y-1 rounded-md border border-outline bg-surface px-3 py-2 text-label shadow-overlay"
          >
            <div className="font-mono font-semibold text-content">{String(activeRow[xKey] ?? '')}</div>
            {series.map((s, sIdx) => {
              const colorVar = DATAVIZ_VAR[s.colorIndex ?? (((sIdx % 6) + 1) as ChartColorIndex)];
              return (
                <div key={s.key} className="flex items-center justify-between gap-3 text-content-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: colorVar }}
                    />
                    <span>{s.label}</span>
                  </span>
                  <span className="font-mono font-medium text-content tabular-nums">
                    {valueFormatter(Number(activeRow[s.key] ?? 0))}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-content-muted">
        {series.map((s, sIdx) => {
          const colorVar = DATAVIZ_VAR[s.colorIndex ?? (((sIdx % 6) + 1) as ChartColorIndex)];
          return (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-2 w-3 rounded-xs"
                style={{
                  backgroundColor: s.dashed ? 'transparent' : colorVar,
                  borderTop: s.dashed ? `2px dashed ${colorVar}` : undefined,
                }}
              />
              <span>{s.label}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

export interface ChartDistributionSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly colorIndex?: ChartColorIndex;
}

export interface ChartDistributionBarProps {
  readonly segments: readonly ChartDistributionSegment[];
  readonly emptyText?: string;
  readonly unit?: string;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** L2 水平分段占比条：支持图例与等宽百分比，颜色非唯一信息通道 */
export function ChartDistributionBar({
  segments,
  emptyText = '暂无分布数据',
  unit = '',
  ariaLabel = '占比分布图',
  className,
}: ChartDistributionBarProps) {
  const positive = segments.filter((s) => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);

  if (total <= 0) {
    return (
      <div
        role="status"
        className={cn(
          'flex min-h-24 items-center justify-center rounded-lg border border-hairline bg-surface-subtle/60 px-4 text-body text-content-muted',
          className,
        )}
      >
        {emptyText}
      </div>
    );
  }

  return (
    <div className={cn('space-y-3', className)} role="region" aria-label={ariaLabel}>
      <div className="flex h-2.5 w-full gap-0.5 overflow-hidden rounded-full bg-surface-subtle">
        {positive.map((seg, idx) => {
          const pct = (seg.value / total) * 100;
          const colorVar = DATAVIZ_VAR[seg.colorIndex ?? (((idx % 6) + 1) as ChartColorIndex)];
          return (
            <div
              key={seg.key}
              title={`${seg.label}：${seg.value.toLocaleString()}${unit}（${pct.toFixed(1)}%）`}
              style={{ width: `${pct}%`, backgroundColor: colorVar }}
              className="h-full first:rounded-l-full last:rounded-r-full"
            />
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {positive.map((seg, idx) => {
          const pct = (seg.value / total) * 100;
          const colorVar = DATAVIZ_VAR[seg.colorIndex ?? (((idx % 6) + 1) as ChartColorIndex)];
          return (
            <div key={seg.key} className="flex items-center justify-between gap-2 text-label">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-content-muted">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: colorVar }}
                />
                <span className="truncate">{seg.label}</span>
              </span>
              <span className="shrink-0 font-mono text-content tabular-nums">
                {seg.value.toLocaleString()}
                {unit} ({pct.toFixed(1)}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface ChartDonutSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly colorIndex?: ChartColorIndex;
}

export interface ChartDonutProps {
  readonly segments: readonly ChartDonutSegment[];
  readonly centerLabel?: string;
  readonly centerValue?: string;
  readonly size?: number;
  readonly unit?: string;
  readonly ariaLabel?: string;
  readonly emptyText?: string;
  readonly valueFormatter?: (value: number) => string;
  readonly className?: string;
}

/** L2 环形占比图：纯 SVG + 语义色板（dataviz-1..6），支持中心汇总值、鼠标与键盘焦点交互 */
export function ChartDonut({
  segments,
  centerLabel = '总计',
  centerValue,
  size = 160,
  unit = '',
  ariaLabel = '占比分布图',
  emptyText = '暂无分布数据',
  valueFormatter = (v) => `${v.toLocaleString()}${unit}`,
  className,
}: ChartDonutProps) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const descId = useId();
  const positive = segments.filter((s) => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);

  if (total <= 0) {
    return (
      <div
        role="status"
        className={cn(
          'flex min-h-36 items-center justify-center rounded-lg border border-hairline bg-surface-subtle/60 px-4 text-body text-content-muted',
          className,
        )}
      >
        {emptyText}
      </div>
    );
  }

  const radius = 58;
  const strokeWidth = 18;
  const circumference = 2 * Math.PI * radius;
  let accumulated = 0;

  const activeSegment = activeKey ? positive.find((s) => s.key === activeKey) ?? null : null;
  const displayCenterLabel = activeSegment ? activeSegment.label : centerLabel;
  const displayCenterValue = activeSegment
    ? valueFormatter(activeSegment.value)
    : (centerValue ?? valueFormatter(total));

  return (
    <div className={cn('flex flex-col items-center gap-4 sm:flex-row sm:items-center', className)}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          role="img"
          aria-label={ariaLabel}
          aria-describedby={descId}
          viewBox="0 0 160 160"
          className="h-full w-full -rotate-90"
        >
          <desc id={descId}>
            {`${ariaLabel}，共 ${positive.length} 项，总计 ${valueFormatter(total)}`}
          </desc>
          <circle
            cx="80"
            cy="80"
            r={radius}
            fill="none"
            stroke="var(--color-surface-subtle)"
            strokeWidth={strokeWidth}
          />
          {positive.map((seg, idx) => {
            const ratio = seg.value / total;
            const dash = ratio * circumference;
            const offset = -accumulated * circumference;
            accumulated += ratio;
            const colorVar = DATAVIZ_VAR[seg.colorIndex ?? (((idx % 6) + 1) as ChartColorIndex)];
            const isActive = activeKey === seg.key;
            return (
              <circle
                key={seg.key}
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke={colorVar}
                strokeWidth={isActive ? strokeWidth + 3 : strokeWidth}
                strokeDasharray={`${dash} ${circumference}`}
                strokeDashoffset={offset}
                tabIndex={0}
                role="button"
                aria-label={`${seg.label}：${valueFormatter(seg.value)}（${(ratio * 100).toFixed(1)}%）`}
                className="cursor-pointer transition-[stroke-width] duration-fast focus-visible:outline-2 focus-visible:outline-brand motion-reduce:transition-none"
                onMouseEnter={() => setActiveKey(seg.key)}
                onMouseLeave={() => setActiveKey(null)}
                onFocus={() => setActiveKey(seg.key)}
                onBlur={() => setActiveKey(null)}
              />
            );
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center">
          <span className="max-w-full truncate text-caption text-content-muted">{displayCenterLabel}</span>
          <span className="max-w-full truncate font-mono text-body font-semibold text-content tabular-nums">
            {displayCenterValue}
          </span>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-2">
        {positive.map((seg, idx) => {
          const pct = (seg.value / total) * 100;
          const colorVar = DATAVIZ_VAR[seg.colorIndex ?? (((idx % 6) + 1) as ChartColorIndex)];
          const isActive = activeKey === seg.key;
          return (
            <div
              key={seg.key}
              className={cn(
                'flex items-center justify-between gap-2 rounded-sm px-2 py-1 text-label transition-colors duration-fast',
                isActive ? 'bg-surface-hover' : '',
              )}
              onMouseEnter={() => setActiveKey(seg.key)}
              onMouseLeave={() => setActiveKey(null)}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 text-content-muted">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: colorVar }}
                />
                <span className="truncate">{seg.label}</span>
              </span>
              <span className="shrink-0 font-mono text-content tabular-nums">
                {valueFormatter(seg.value)} ({pct.toFixed(1)}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
