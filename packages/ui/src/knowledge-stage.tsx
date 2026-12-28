import { Fragment, type ReactNode } from 'react';
import { LayoutGrid, List } from 'lucide-react';
import { cn } from './utils/cn.js';
import { Button } from './button.js';
import { Text } from './primitives.js';
import { resolveKnowledgeHue } from './asset-icon.js';

export type KnowledgeViewMode = 'grid' | 'list';

/** 知识库书架卡片（带左上角书本主色径向光晕与悬停轻抬；interactive=true 配合 kb-shelf-trigger 铺满整卡热区） */
export function KnowledgeShelfCard(props: {
  readonly iconValue?: string | null;
  readonly interactive?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const hue = resolveKnowledgeHue(props.iconValue);
  return (
    <article
      className={cn('kb-shelf-card', props.className)}
      data-hue={hue}
      data-interactive={props.interactive ? 'true' : undefined}
    >
      {props.children}
    </article>
  );
}

/** 知识库书架列表视图容器与行 */
export function KnowledgeShelfList(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn('overflow-hidden rounded-lg border border-hairline bg-surface', props.className)}>
      {props.children}
    </div>
  );
}

export function KnowledgeShelfRow(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <div className={cn('kb-shelf-row', props.className)}>{props.children}</div>;
}

/** 卡片 / 列表双视图切换器 */
export function KnowledgeViewToggle(props: {
  readonly value: KnowledgeViewMode;
  readonly onChange: (next: KnowledgeViewMode) => void;
  readonly ariaLabel?: string;
}) {
  return (
    <div
      role="group"
      aria-label={props.ariaLabel ?? '切换展示视图'}
      className="inline-flex items-center gap-1 rounded-md bg-surface p-1"
    >
      <Button
        type="button"
        variant={props.value === 'grid' ? 'secondary' : 'text'}
        size="sm"
        aria-pressed={props.value === 'grid'}
        onClick={() => props.onChange('grid')}
      >
        <LayoutGrid className="size-3.5" aria-hidden="true" />
        卡片
      </Button>
      <Button
        type="button"
        variant={props.value === 'list' ? 'secondary' : 'text'}
        size="sm"
        aria-pressed={props.value === 'list'}
        onClick={() => props.onChange('list')}
      >
        <List className="size-3.5" aria-hidden="true" />
        列表
      </Button>
    </div>
  );
}

/** 无外框轻列表容器与行（文档列表 / 标准问答 / 洞察榜） */
export function KnowledgeLightList(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <div className={cn('kb-light-list', props.className)}>{props.children}</div>;
}

export function KnowledgeLightRow(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <div className={cn('kb-light-row', props.className)}>{props.children}</div>;
}

/** 分片抽屉顶部蓝青渐变汇总条 */
export function KnowledgeChunkSummary(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <div className={cn('kb-chunk-summary', props.className)}>{props.children}</div>;
}

/** 分片抽屉轻列表项（停用态降灰） */
export function KnowledgeChunkItem(props: {
  readonly disabled?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn('kb-chunk-item', props.className)} data-disabled={props.disabled ? 'true' : undefined}>
      {props.children}
    </div>
  );
}

/** 抽屉内原件纸张对照容器 */
export function KnowledgeSourcePaper(props: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return <article className={cn('kb-source-paper space-y-4', props.className)}>{props.children}</article>;
}

/** 检索命中 / 原件对照青绿高亮文本 */
export function KnowledgeHighlightText(props: {
  readonly text: string;
  readonly query?: string;
  readonly highlightAll?: boolean;
  readonly className?: string;
}) {
  if (props.highlightAll) {
    return (
      <p className={cn('whitespace-pre-wrap text-body leading-relaxed text-content', props.className)}>
        <mark className="kb-mark">{props.text}</mark>
      </p>
    );
  }
  const tokens = (props.query ?? '')
    .trim()
    .split(/[\s，。？！、,?!]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .slice(0, 6);

  if (tokens.length === 0) {
    return <p className={cn('whitespace-pre-wrap text-body leading-relaxed text-content', props.className)}>{props.text}</p>;
  }

  const escaped = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = props.text.split(regex);

  return (
    <p className={cn('whitespace-pre-wrap text-body leading-relaxed text-content', props.className)}>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark key={idx} className="kb-mark">
            {part}
          </mark>
        ) : (
          <Fragment key={idx}>{part}</Fragment>
        ),
      )}
    </p>
  );
}

export interface KnowledgeMetricItem {
  readonly key: string;
  readonly label: string;
  readonly value: string;
}

/** 效果洞察：无边框 4 联扁平指标带 */
export function KnowledgeMetricBar(props: {
  readonly items: readonly KnowledgeMetricItem[];
  readonly className?: string;
}) {
  return (
    <div className={cn('kb-metric-bar', props.className)} role="group" aria-label="检索核心指标">
      {props.items.map((item) => (
        <div key={item.key} className="kb-metric-cell">
          <Text size="label" tone="muted">
            {item.label}
          </Text>
          <span className="kb-metric-value">{item.value}</span>
        </div>
      ))}
    </div>
  );
}

/** 效果洞察：高频命中文档蓝青渐变占比进度条 */
export function KnowledgeRankTrack(props: {
  readonly ratio: number;
  readonly label?: string;
}) {
  const pct = Math.max(4, Math.min(100, Math.round(props.ratio * 100)));
  return (
    <div
      className="kb-rank-track"
      role="progressbar"
      aria-label={props.label ?? '相对命中占比'}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <i className="kb-rank-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** 紧凑无外框导入记录表外壳 */
export function KnowledgeImportTable(props: {
  readonly ariaLabel?: string;
  readonly headers: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="kb-import-table" aria-label={props.ariaLabel ?? '导入记录'}>
        <thead>
          <tr>
            {props.headers.map((h, i) => (
              <th key={h} className={i === props.headers.length - 1 ? 'text-right' : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{props.children}</tbody>
      </table>
    </div>
  );
}
