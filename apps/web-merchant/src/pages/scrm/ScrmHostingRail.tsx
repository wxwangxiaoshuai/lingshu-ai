import type { ReactNode } from 'react';
import { Button, EmptyState, Surface, Tag, Text, TextInput } from '@lingshu/ui';
import { HOST_STATE_LABEL, SESSION_FILTERS, formatClock, sourceChannelLabel, type SessionFilter } from './scrm-labels';
import type { ScrmSessionItemDto } from './scrm.api';

interface ScrmHostingRailProps {
  readonly query: string;
  readonly filter: SessionFilter;
  readonly sessions: readonly ScrmSessionItemDto[];
  readonly counts: Partial<Record<SessionFilter, number>>;
  readonly selectedId: string | null;
  readonly refreshAction?: ReactNode;
  readonly onQueryChange: (value: string) => void;
  readonly onFilterChange: (value: SessionFilter) => void;
  readonly onSelect: (id: string) => void;
  readonly onClear: () => void;
}

/** 左栏：搜索、带计数状态芯片与独立滚动会话列表（待人工置顶） */
export function ScrmHostingRail({
  query,
  filter,
  sessions,
  counts,
  selectedId,
  refreshAction,
  onQueryChange,
  onFilterChange,
  onSelect,
  onClear,
}: ScrmHostingRailProps) {
  const hasFilter = filter !== 'ALL' || query.trim().length > 0;
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 p-3">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <TextInput
            type="search"
            name="customer"
            autoComplete="off"
            aria-label="搜索客户或渠道"
            placeholder="搜索客户或渠道…"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>
        {refreshAction}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="会话状态筛选">
        {SESSION_FILTERS.map((item) => {
          const count = counts[item.value];
          const showCount = typeof count === 'number' && count > 0 && (item.value === 'ALL' || item.value === 'PENDING_HUMAN' || item.value === 'AI_HOSTED');
          return (
            <Surface key={item.value} tone={filter === item.value ? 'selected' : 'none'} radius="sm" padding="none">
              <Button
                variant={filter === item.value ? 'text' : 'ghost'}
                size="sm"
                aria-pressed={filter === item.value}
                onClick={() => onFilterChange(item.value)}
              >
                {showCount ? `${item.label} ${count}` : item.label}
              </Button>
            </Surface>
          );
        })}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain">
        {sessions.length === 0 ? (
          <EmptyState
            title={hasFilter ? '没有匹配的会话' : '暂无客户接待记录'}
            description={hasFilter ? '可清除筛选条件查看全部会话。' : '客户扫码或咨询微信客服后将自动出现在这里。'}
            action={hasFilter ? <Button variant="link" onClick={onClear}>清除筛选</Button> : undefined}
          />
        ) : (
          sessions.map((session) => {
            const badge = HOST_STATE_LABEL[session.hostState];
            const selected = session.id === selectedId;
            const kindLabel = session.sessionKind === 'CONTACT_WELCOME' ? '好友活码' : '微信客服';
            return (
              <Surface key={session.id} tone={selected ? 'selected' : 'none'} radius="md" padding="none">
                <Button
                  variant="ghost"
                  aria-pressed={selected}
                  className="h-auto w-full justify-start p-2.5 text-left"
                  onClick={() => onSelect(session.id)}
                >
                  <div className="flex w-full min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <Text size="body" weight="medium" truncate>{session.customerNickname}</Text>
                      <Text size="label" tone="muted" mono>{formatClock(session.lastMessageAt)}</Text>
                    </div>
                    <Text size="label" tone="muted" truncate>
                      {session.lastMessagePreview || '暂无消息摘要'}
                    </Text>
                    <div className="flex min-w-0 items-center gap-1">
                      <Tag tone={session.sessionKind === 'CONTACT_WELCOME' ? 'gray' : badge.tone} dot>
                        {session.sessionKind === 'CONTACT_WELCOME' ? '只读' : badge.label}
                      </Tag>
                      <Text size="label" tone="muted" truncate>
                        · {kindLabel} · {sourceChannelLabel(session.sourceChannel)}
                      </Text>
                    </div>
                  </div>
                </Button>
              </Surface>
            );
          })
        )}
      </div>
    </div>
  );
}
