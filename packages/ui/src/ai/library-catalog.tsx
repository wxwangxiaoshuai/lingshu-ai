import { Children, useState, type ReactNode } from 'react';
import { ArrowUpRight, CircleAlert, LayoutGrid, List, Link2, Search, Sparkles } from 'lucide-react';
import { EmptyState } from '../state-views.js';
import { SegmentedControl } from '../segmented-control.js';
import { TextInput } from '../form-field.js';

export type LibraryLayout = 'cards' | 'rows';
export type LibraryStampHue = 'blue' | 'turquoise' | 'wathet' | 'orange' | 'green';
export type LibraryActionKind = 'quiet' | 'danger' | 'use' | 'manage' | 'off';

export interface LibraryFilterOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count?: number;
}

export interface LibraryActionItem {
  readonly key: string;
  readonly label: string;
  readonly kind: LibraryActionKind;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
}

export interface LibraryEntryProps {
  readonly variant: 'skill' | 'connector';
  readonly hue: LibraryStampHue;
  readonly icon: ReactNode;
  readonly title: string;
  readonly origin: string;
  readonly description: string;
  readonly memo: string;
  readonly memoTone?: 'neutral' | 'good' | 'bad';
  readonly memoNote?: string;
  readonly actions: readonly LibraryActionItem[];
}

function MemoIcon({ tone }: { readonly tone: 'neutral' | 'good' | 'bad' }) {
  if (tone === 'good') return <Link2 aria-hidden="true" />;
  if (tone === 'bad') return <CircleAlert aria-hidden="true" />;
  return <Sparkles aria-hidden="true" />;
}

/** 技能叠页章 / 连接器方章目录卡，操作行收在底部 */
export function LibraryEntry({
  variant,
  hue,
  icon,
  title,
  origin,
  description,
  memo,
  memoTone = 'neutral',
  memoNote,
  actions,
}: LibraryEntryProps) {
  const connector = variant === 'connector';
  return (
    <article className={connector ? 'team-entry team-entry-connector' : 'team-entry'} data-hue={hue}>
      <div className="team-entry-head">
        <span className={connector ? 'team-stamp' : 'team-stamp team-stamp-skill'} aria-hidden="true">{icon}</span>
        <div className="min-w-0">
          <h3>{title}</h3>
          <div className="team-entry-origin">{origin}</div>
        </div>
      </div>
      <p className="team-entry-desc">{description}</p>
      <div className={`team-memo${connector ? ' team-memo-status' : ''} is-${memoTone}`}>
        {connector ? null : <MemoIcon tone={memoTone} />}
        <span>{memo}</span>
        {memoNote ? <small className="team-memo-note">{memoNote}</small> : null}
      </div>
      <div className="team-entry-actions">
        {actions.map((action) => (
          <button
            key={action.key}
            type="button"
            className={`team-act team-act-${action.kind}`}
            disabled={action.disabled || action.kind === 'off'}
            onClick={action.onClick}
          >
            {action.label}
            {action.kind === 'use' ? <ArrowUpRight aria-hidden="true" /> : null}
          </button>
        ))}
      </div>
    </article>
  );
}

export interface LibraryBoardProps<T extends string> {
  readonly layout?: LibraryLayout;
  readonly onLayoutChange?: (value: LibraryLayout) => void;
  readonly filterLabel: string;
  readonly filters: readonly LibraryFilterOption<T>[];
  readonly filter: T;
  readonly onFilter: (next: T) => void;
  readonly keyword: string;
  readonly onKeyword: (next: string) => void;
  readonly searchPlaceholder: string;
  readonly searchLabel: string;
  /** 视觉上由页签承担，读屏需要 h1 与卡片 h3 之间的章节标题 */
  readonly sectionTitle: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly emptyAction?: ReactNode;
  readonly children: ReactNode;
}

/** 技能库与连接器共用的筛选条、搜索与 1–4 列紧凑卡片阵 */
export function LibraryBoard<T extends string>({
  layout: selectedLayout,
  onLayoutChange,
  filterLabel,
  filters,
  filter,
  onFilter,
  keyword,
  onKeyword,
  searchPlaceholder,
  searchLabel,
  sectionTitle,
  emptyTitle,
  emptyDescription,
  emptyAction,
  children,
}: LibraryBoardProps<T>) {
  const [localLayout, setLayout] = useState<LibraryLayout>('cards');
  const layout = selectedLayout ?? localLayout;
  const items = Children.toArray(children).filter(Boolean);
  return (
    <div className="team-library">
      <h2 className="team-sr">{sectionTitle}</h2>
      <div className="team-library-tools">
        <SegmentedControl
          aria-label={filterLabel}
          variant="catalog"
          value={filter}
          onValueChange={onFilter}
          options={filters.map((item) => ({
            value: item.value,
            label: (
              <>
                {item.label}
                {item.count === undefined ? null : (
                  <span className="team-filter-count" aria-hidden="true">{item.count}</span>
                )}
              </>
            ),
          }))}
        />
        <div className="team-view-tools">
          <TextInput
            className="team-search"
            controlSize="md"
            value={keyword}
            onChange={(e) => onKeyword(e.target.value)}
            name="keyword"
            autoComplete="off"
            placeholder={searchPlaceholder}
            aria-label={searchLabel}
            prefixIcon={<Search aria-hidden="true" />}
          />
          <SegmentedControl
            className="team-layout"
            aria-label={sectionTitle + '展示方式'}
            variant="catalog"
            value={layout}
            onValueChange={onLayoutChange ?? setLayout}
            options={[
              { value: 'cards', label: <><LayoutGrid aria-hidden="true" /><span className="team-sr">紧凑卡片</span></> },
              { value: 'rows', label: <><List aria-hidden="true" /><span className="team-sr">紧凑清单</span></> },
            ]}
          />
        </div>
      </div>
      {items.length > 0 ? (
        <div className="team-library-grid" data-layout={layout}>{items}</div>
      ) : (
        <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
      )}
    </div>
  );
}
