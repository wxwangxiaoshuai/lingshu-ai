import { Film, Image as ImageIcon, Play, Sparkles, TrendingUp } from 'lucide-react';
import { ViralButton } from './viral-controls.js';
import { cn } from '../utils/cn.js';

export interface ViralRadarCardProps {
  readonly platformLabel: string;
  readonly mediaBadge: string;
  readonly mediaKind?: 'video' | 'image';
  readonly coverUrl?: string | null;
  readonly evidenceText: string;
  readonly metricText: string;
  readonly title: string;
  readonly sourceMeta: string;
  readonly insightText: string;
  readonly formatLabel: string;
  readonly isHighPotential?: boolean;
  readonly isIgnored?: boolean;
  readonly chaseLoading?: boolean;
  readonly onInspect: () => void;
  readonly onIgnore: () => void;
  readonly onStartChase: () => void;
  readonly chaseDisabled?: boolean;
}

/** 爆款雷达封面卡：封面点开拆解，底部忽略 / 一键追爆 */
export function ViralRadarCard(props: ViralRadarCardProps) {
  const MediaIcon = props.mediaKind === 'image' ? ImageIcon : Play;
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-outline bg-surface p-4 transition-colors duration-fast hover:border-brand/40">
      <button
        type="button"
        aria-label={`查看拆解 · ${props.title}`}
        onClick={props.onInspect}
        className="relative -mx-4 -mt-4 mb-1 flex h-[180px] items-start justify-between overflow-hidden bg-surface-subtle px-3.5 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50"
      >
        {props.coverUrl ? (
          <img
            src={props.coverUrl}
            alt=""
            width={640}
            height={360}
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <Film className="absolute inset-0 m-auto h-8 w-8 text-content-subtle" aria-hidden="true" />
        )}
        <span className="viral-cover-shade pointer-events-none absolute inset-0" aria-hidden="true" />
        <span className="relative rounded-md bg-viral-cover-chip px-2 py-1 text-caption text-surface backdrop-blur-sm">
          {props.platformLabel}
        </span>
        <span className="relative mt-auto inline-flex items-center gap-1 self-end rounded-md bg-viral-cover-chip px-2 py-1 text-caption text-surface backdrop-blur-sm">
          <MediaIcon className="h-3 w-3" aria-hidden="true" />
          {props.mediaBadge}
        </span>
      </button>

      <div className="mt-2 flex items-center gap-1.5 text-caption text-brand-action">
        <TrendingUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{props.evidenceText}</span>
        <span className="ml-auto shrink-0 text-content-muted">{props.metricText}</span>
      </div>
      <h3 className="mt-2 line-clamp-2 text-pretty text-section font-semibold text-content">{props.title}</h3>
      <p className="mt-1 truncate text-caption text-content-subtle">{props.sourceMeta}</p>
      <div className="mt-2 flex items-start gap-1.5 rounded-md bg-workspace px-3 py-2.5 text-auth-note leading-relaxed text-content-muted">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
        <span className="line-clamp-3">{props.insightText}</span>
      </div>
      <div className={cn('mt-auto flex flex-wrap items-center justify-between gap-2 pt-3.5 text-caption text-content-muted')}>
        <span>{props.formatLabel}</span>
        <div className="flex items-center gap-1.5">
          <ViralButton size="card" variant="ghost" disabled={props.chaseLoading} onClick={props.onIgnore}>
            {props.isIgnored ? '恢复推荐' : '忽略'}
          </ViralButton>
          <ViralButton
            size="card"
            variant="primary"
            loading={props.chaseLoading}
            disabled={props.chaseDisabled}
            onClick={props.onStartChase}
          >
            {props.chaseLoading ? '正在生成…' : '一键追爆'}
          </ViralButton>
        </div>
      </div>
    </article>
  );
}
