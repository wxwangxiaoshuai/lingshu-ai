import {
  useCallback,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { ShieldCheck } from 'lucide-react';
import { cn } from './utils/cn.js';

export interface ComplianceGuideProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly details?: ReactNode;
  readonly detailsSummary?: string;
  readonly className?: string;
}

/** 白名单引导条，对齐 compliance.html `.guide` */
export function ComplianceGuide({
  title,
  children,
  details,
  detailsSummary = '哪些情况不用加白？',
  className,
}: ComplianceGuideProps) {
  return (
    <div className={cn('compliance-guide', className)} role="note">
      <ShieldCheck className="size-4" strokeWidth={1.8} aria-hidden="true" />
      <div>
        <b>{title}</b>
        {typeof children === 'string' ? <p>{children}</p> : children}
        {details ? (
          <details>
            <summary>{detailsSummary}</summary>
            {details}
          </details>
        ) : null}
      </div>
    </div>
  );
}

function formatMinuteLabel(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export interface ReachTimeTrackProps {
  readonly startMinute: number;
  readonly endMinute: number;
  readonly stepMinutes?: number;
  readonly legalStartMinute: number;
  readonly legalEndMinute: number;
  readonly onChange: (next: { startMinute: number; endMinute: number }) => void;
  readonly className?: string;
}

/** 双握柄触达时段轨：拖动两端或平移中间，对齐 `.track` */
export function ReachTimeTrack({
  startMinute,
  endMinute,
  stepMinutes = 15,
  legalStartMinute,
  legalEndMinute,
  onChange,
  className,
}: ReachTimeTrackProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const steps = Math.floor(24 * 60 / stepMinutes);
  const startIdx = Math.round(startMinute / stepMinutes);
  const endIdx = Math.round(endMinute / stepMinutes);
  const invalid =
    startMinute < legalStartMinute ||
    endMinute > legalEndMinute ||
    startMinute >= endMinute;
  const tight = endIdx - startIdx <= 8;

  const clampMove = useCallback(
    (kind: 0 | 1 | 2, delta: number, origin: { start: number; end: number }) => {
      let nextStart = origin.start;
      let nextEnd = origin.end;
      if (kind === 0) {
        nextStart = Math.max(0, Math.min(Math.max(0, nextEnd - 1), nextStart + delta));
      } else if (kind === 1) {
        nextEnd = Math.max(Math.min(steps - 1, nextStart + 1), Math.min(steps - 1, nextEnd + delta));
      } else {
        if (nextStart >= nextEnd) return;
        const shift = Math.max(-nextStart, Math.min(steps - 1 - nextEnd, delta));
        nextStart += shift;
        nextEnd += shift;
      }
      onChange({
        startMinute: nextStart * stepMinutes,
        endMinute: nextEnd * stepMinutes,
      });
    },
    [onChange, stepMinutes, steps],
  );

  const onPointerDown = (kind: 0 | 1 | 2) => (event: ReactPointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    const rail = railRef.current;
    if (!rail) return;
    const origin = { start: startIdx, end: endIdx };
    const startX = event.clientX;
    const width = rail.clientWidth;
    if (width <= 0) return;
    rail.setPointerCapture(event.pointerId);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== event.pointerId) return;
      const delta = Math.round(((ev.clientX - startX) * steps) / width);
      clampMove(kind, delta, origin);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== event.pointerId) return;
      if (rail.hasPointerCapture(event.pointerId)) {
        rail.releasePointerCapture(event.pointerId);
      }
      rail.removeEventListener('pointermove', move);
      rail.removeEventListener('pointerup', up);
      rail.removeEventListener('pointercancel', up);
    };
    rail.addEventListener('pointermove', move);
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
  };

  const onKeyDown = (kind: 0 | 1) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const map: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowDown: -1,
      Home: -steps,
      End: steps,
    };
    const delta = map[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    clampMove(kind, delta, { start: startIdx, end: endIdx });
  };

  const leftPct = (startIdx / steps) * 100;
  const widthPct = Math.max(0, ((endIdx - startIdx) / steps) * 100);

  return (
    <div>
      <div
        ref={railRef}
        className={cn('compliance-track', className)}
        data-tight={tight ? '' : undefined}
      >
        <i
          className="compliance-track-fill"
          data-invalid={invalid ? 'true' : undefined}
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
          onPointerDown={onPointerDown(2)}
          aria-hidden="true"
        />
        <button
          type="button"
          className="compliance-grip"
          style={{ left: `${leftPct}%` }}
          role="slider"
          aria-label="开始时间"
          aria-valuemin={0}
          aria-valuemax={endMinute - stepMinutes}
          aria-valuenow={startMinute}
          aria-valuetext={formatMinuteLabel(startMinute)}
          onPointerDown={onPointerDown(0)}
          onKeyDown={onKeyDown(0)}
        >
          <b>{formatMinuteLabel(startMinute)}</b>
        </button>
        <button
          type="button"
          className="compliance-grip"
          data-end=""
          style={{ left: `${(endIdx / steps) * 100}%` }}
          role="slider"
          aria-label="结束时间"
          aria-valuemin={startMinute + stepMinutes}
          aria-valuemax={23 * 60 + 45}
          aria-valuenow={endMinute}
          aria-valuetext={formatMinuteLabel(endMinute)}
          onPointerDown={onPointerDown(1)}
          onKeyDown={onKeyDown(1)}
        >
          <b>{formatMinuteLabel(endMinute)}</b>
        </button>
      </div>
      <div className="compliance-ticks" aria-hidden="true">
        <span>00:00</span>
        <span>06:00</span>
        <span>12:00</span>
        <span>18:00</span>
        <span>24:00</span>
      </div>
    </div>
  );
}

export function ComplianceNormRow(props: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="compliance-norm">
      <b>{props.title}</b>
      <span>{props.children}</span>
    </div>
  );
}

export function ComplianceSplit(props: {
  readonly left: ReactNode;
  readonly right: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn('compliance-split', props.className)}>
      <div className="compliance-pane">{props.left}</div>
      <div className="compliance-pane">{props.right}</div>
    </div>
  );
}

export function ComplianceQuote(props: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <div className={cn('compliance-quote', props.className)}>{props.children}</div>;
}
