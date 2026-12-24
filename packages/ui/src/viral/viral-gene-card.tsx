import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { ViralButton } from './viral-controls.js';
import { Tag } from '../tag.js';

export interface ViralGeneArtProps {
  readonly steps: readonly [string, string, string];
}

/** 爆款基因库 3 帧节奏串联图 */
export function ViralGeneArt({ steps }: ViralGeneArtProps) {
  return (
    <div className="flex h-[106px] items-center justify-around rounded-lg bg-surface-selected px-3">
      {steps.map((label, idx) => (
        <div key={label} className="flex min-w-0 items-center gap-1.5">
          <span className="flex aspect-[1.15] w-[30%] min-w-[64px] flex-col items-center justify-center gap-1 rounded-lg bg-workspace px-2 text-center text-caption font-medium text-content">
            <span className="num font-mono text-brand-action">{idx + 1}</span>
            {label}
          </span>
          {idx < 2 ? <ArrowRight className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" /> : null}
        </div>
      ))}
    </div>
  );
}

export interface ViralGeneCardProps {
  readonly name: string;
  readonly scopeLabel: string;
  readonly hookType: string;
  readonly formatLabel: string;
  readonly steps: readonly [string, string, string];
  readonly reuseCount: number;
  readonly leadsCount: number;
  readonly dealsCount: number;
  readonly lastReusedLabel?: string;
  readonly onReuse: () => void;
  readonly extraActions?: ReactNode;
}

/** 爆款基因库卡片：三帧结构 + 复用/线索摘要 */
export function ViralGeneCard(props: ViralGeneCardProps) {
  const avgLeads = props.reuseCount > 0 ? (props.leadsCount / props.reuseCount).toFixed(1) : '0.0';
  return (
    <article className="flex flex-col gap-4 rounded-xl border border-outline bg-surface p-4">
      <ViralGeneArt steps={props.steps} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="min-w-0 text-pretty text-section font-semibold text-content">{props.name}</h3>
        <Tag tone={props.scopeLabel.includes('共享') ? 'green' : 'blue'}>{props.scopeLabel}</Tag>
      </div>
      <div className="flex flex-wrap gap-2.5 text-caption text-content-subtle">
        <span>钩子：{props.hookType}</span>
        <span>适用：{props.formatLabel}</span>
      </div>
      <div className="rounded-md border border-hairline bg-workspace px-2.5 py-2 text-caption text-content">
        历史复用 <strong className="num font-mono">{props.reuseCount}</strong> 次 · 平均带来{' '}
        <strong className="num font-mono">{avgLeads}</strong> 条线索 · 累计成交{' '}
        <strong className="num font-mono">{props.dealsCount}</strong> 单
      </div>
      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <span className="text-caption text-content-muted">{props.lastReusedLabel ?? '尚未复用'}</span>
        <div className="flex items-center gap-2">
          {props.extraActions}
          <ViralButton size="card" variant="primary" onClick={props.onReuse}>
            复用此基因创作
          </ViralButton>
        </div>
      </div>
    </article>
  );
}
