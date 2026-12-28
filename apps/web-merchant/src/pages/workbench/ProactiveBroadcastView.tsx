import type {
  ProactiveBroadcastItemDto,
  ProactiveBroadcastSummaryDto,
} from '@lingshu/shared';
import {
  Button,
  Divider,
  EmptyState,
  Heading,
  LiquidActionProvider,
  ProactiveBriefCard,
  ScrollArea,
  StatusBadge,
  Text,
  WorkbenchBroadcastInbox,
  type LiquidActionHostAdapter,
  type WorkbenchBroadcastInboxItem,
} from '@lingshu/ui';
import { Bell, PanelLeft, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';

export interface ProactiveBroadcastViewProps {
  readonly summary: ProactiveBroadcastSummaryDto | null;
  readonly adapter: LiquidActionHostAdapter;
  /** 嵌入居中 Modal 时隐藏重复的「管家播报」大标题，只保留运行摘要与托管入口 */
  readonly embedded?: boolean;
  readonly onOpenSidebar?: () => void;
  readonly onOpenManageRoutines: () => void;
  readonly onAskOrchestratorSetup: () => void;
  readonly onSummaryRefresh: () => void;
}

/** 纯净「管家播报」只读时间线收件箱（UI-01：顶部运行摘要 + 无底部自由聊天输入框） */
export function ProactiveBroadcastView({
  summary,
  adapter,
  embedded = false,
  onOpenSidebar,
  onOpenManageRoutines,
  onAskOrchestratorSetup,
  onSummaryRefresh,
}: ProactiveBroadcastViewProps) {
  const [items, setItems] = useState<ProactiveBroadcastItemDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    try {
      const page = await merchantAgentApi.listBroadcasts({ limit: 20 });
      setItems(page.items);
      setSelectedId((prev) => prev ?? page.items[0]?.id ?? null);
      setNextCursor(page.nextCursor);
      await merchantAgentApi.markBroadcastsRead();
      onSummaryRefresh();
    } finally {
      setLoading(false);
    }
  }, [onSummaryRefresh]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  async function handleLoadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await merchantAgentApi.listBroadcasts({ cursor: nextCursor, limit: 20 });
      setItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  }

  const activeCount = summary?.activeRoutineCount ?? 0;
  const pausedAttentionCount = summary?.pausedAttentionCount ?? 0;
  const windowStart = summary?.reachWindow.startHm ?? '08:30';
  const windowEnd = summary?.reachWindow.endHm ?? '20:00';

  const toInboxItem = (item: ProactiveBroadcastItemDto): WorkbenchBroadcastInboxItem => {
    const payload = item.cardPayload;
    const pending = item.broadcastKind !== 'BRIEF';
    return {
      id: item.id,
      title: payload.title,
      timeLabel: payload.timestampLabel,
      summary: payload.summaryText ?? payload.bullets?.[0] ?? payload.metaHint ?? payload.title,
      actionLabel: payload.primaryNavLabel ?? payload.draftChatLabel ?? (pending ? '去处理' : '看分析'),
      tone: pending ? 'warning' : 'brand',
      kind: item.broadcastKind === 'BRIEF' ? 'brief' : pending && item.broadcastKind !== 'MORNING_DIGEST' ? 'compliance' : 'approval',
    };
  };

  const openInboxItem = (id: string) => {
    const item = items.find((entry) => entry.id === id);
    if (!item) return;
    const payload = item.cardPayload;
    if (payload.primaryNavPath) {
      adapter.onSafeNavigate?.(payload.primaryNavPath);
      return;
    }
    if (payload.allowDraftChat) {
      adapter.onDraftChat?.({
        broadcastId: item.id,
        briefTitle: payload.title,
        briefSummary: (payload.summaryText ?? payload.bullets?.slice(0, 3).join('；') ?? payload.title).slice(0, 900),
        ...(payload.routineId ? { routineId: payload.routineId } : {}),
        ...(payload.draftPrompt ? { draftPrompt: payload.draftPrompt } : {}),
      });
    }
  };

  const emptyState = (
    <EmptyState
      title="还没有管家播报"
      description="开启周期经营简报或积分阈值巡检后，总管家会按时段向这里投递待办与经营动态。"
      action={
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="primary" size="sm" onClick={onOpenManageRoutines}>
            新建托管任务
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={onAskOrchestratorSetup}>
            让总管家帮我建一个
          </Button>
        </div>
      }
    />
  );

  if (embedded) {
    const pending = items.filter((item) => item.broadcastKind !== 'BRIEF').map(toInboxItem);
    const updates = items.filter((item) => item.broadcastKind === 'BRIEF').map(toInboxItem);
    const selectedItem = items.find((entry) => entry.id === selectedId) ?? items[0] ?? null;

    if (!loading && items.length === 0) {
      return (
        <div className="flex min-h-0 flex-1 flex-col justify-center py-6">
          {emptyState}
        </div>
      );
    }

    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <Text size="label" tone="muted">
            运行中 <Text size="label" mono>{activeCount}</Text> 项自动值守 · 推送时段{' '}
            <Text size="label" mono>
              {windowStart}–{windowEnd}
            </Text>
          </Text>
          {pausedAttentionCount > 0 ? (
            <StatusBadge tone="orange">{pausedAttentionCount} 项需关注</StatusBadge>
          ) : null}
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 md:grid-cols-[268px_minmax(0,1fr)]">
          <ScrollArea ariaLabel="管家播报列表" className="min-h-0 max-h-[54vh] md:pr-2">
            <div className="py-1">
              <WorkbenchBroadcastInbox
                pending={pending}
                updates={updates}
                loading={loading}
                empty={emptyState}
                onOpen={(id) => setSelectedId(id)}
              />
              {nextCursor ? (
                <div className="pt-2 text-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {loadingMore ? '加载中…' : '加载更早播报'}
                  </Button>
                </div>
              ) : null}
            </div>
          </ScrollArea>

          <ScrollArea ariaLabel="播报详情" className="min-h-0 max-h-[54vh]">
            {selectedItem ? (
              <div className="py-1">
                <LiquidActionProvider
                  key={selectedItem.id}
                  surfaceId={`sfc_broadcast_${selectedItem.id}`}
                  catalogId="lingshu.business"
                  adapter={adapter}
                >
                  <ProactiveBriefCard {...selectedItem.cardPayload} broadcastId={selectedItem.id} />
                </LiquidActionProvider>
              </div>
            ) : loading ? (
              <div className="py-10 text-center">
                <Text size="label" tone="muted">正在加载管家播报…</Text>
              </div>
            ) : null}
          </ScrollArea>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {onOpenSidebar ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="展开左侧会话与播报栏"
              onClick={onOpenSidebar}
              className="sm:hidden"
            >
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
          ) : null}
          {!embedded ? <Bell className="h-4 w-4 shrink-0" aria-hidden="true" /> : null}
          <div className="min-w-0">
            {!embedded ? (
              <Heading level={2} size="section">
                管家播报
              </Heading>
            ) : null}
            <Text size="label" tone="muted">
              运行中 <Text size="label" mono>{activeCount}</Text> 项 · 触达时段{' '}
              <Text size="label" mono>
                {windowStart}–{windowEnd}
              </Text>
            </Text>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {pausedAttentionCount > 0 ? (
            <StatusBadge tone="orange">{pausedAttentionCount} 项需关注</StatusBadge>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={onOpenManageRoutines}>
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            管理托管
          </Button>
        </div>
      </div>

      <Divider />

      <ScrollArea ariaLabel="管家播报时间线" className="min-h-0 flex-1">
        <div className="mx-auto max-w-[760px] space-y-4 px-5 py-6">
          {loading ? (
            <div className="py-12 text-center">
              <Text size="body" tone="muted">
                正在加载管家播报…
              </Text>
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              title="还没有管家播报"
              description="开启周期经营简报或 0 积分阈值巡检后，总管家会按东八区触达时段自动向这里投递结构化简报与预警。"
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button type="button" variant="primary" size="sm" onClick={onOpenManageRoutines}>
                    新建托管任务
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={onAskOrchestratorSetup}>
                    让总管家帮我建一个
                  </Button>
                </div>
              }
            />
          ) : (
            <>
              {items.map((item) => (
                <LiquidActionProvider
                  key={item.id}
                  surfaceId={`sfc_broadcast_${item.id}`}
                  catalogId="lingshu.business"
                  adapter={adapter}
                >
                  <ProactiveBriefCard {...item.cardPayload} broadcastId={item.id} />
                </LiquidActionProvider>
              ))}

              {nextCursor ? (
                <div className="pt-2 text-center">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                  >
                    {loadingMore ? '加载中…' : '加载更早播报'}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
