import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { hasPermission } from '@lingshu/shared';
import { Button, Surface, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmHostingContext } from './ScrmHostingContext';
import { ScrmHostingRail } from './ScrmHostingRail';
import { ScrmHostingThread } from './ScrmHostingThread';
import { sourceChannelLabel, type SessionFilter } from './scrm-labels';
import { scrmApi, type ScrmConnectionSummaryDto, type ScrmSessionDetailDto, type ScrmSessionItemDto } from './scrm.api';

interface ScrmHostingTabProps {
  readonly initialSessionId?: string | null;
  readonly initialFilter?: SessionFilter | null;
  readonly refreshNonce?: number;
  readonly storeId?: string;
  readonly connection: ScrmConnectionSummaryDto | null;
}

function matchesQuery(session: ScrmSessionItemDto, query: string): boolean {
  const haystack = [
    session.customerNickname,
    session.lastMessagePreview,
    session.channelEntryName ?? '',
    sourceChannelLabel(session.sourceChannel),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(query.trim().toLowerCase());
}

/** Tab 1：锁视口高三栏实时接待台（280 / 对话 / 264），支持 30 秒静默轮询与独立滚动 */
export function ScrmHostingTab({
  initialSessionId,
  initialFilter,
  refreshNonce = 0,
  storeId,
  connection,
}: ScrmHostingTabProps) {
  const { user, stores } = useMerchantSession();
  const canFollow = Boolean(user && hasPermission(user.role, 'lead.follow'));
  const [filter, setFilter] = useState<SessionFilter>(initialFilter ?? 'ALL');
  const [query, setQuery] = useState('');
  const [sessions, setSessions] = useState<ScrmSessionItemDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSessionId ?? null);
  const [detail, setDetail] = useState<ScrmSessionDetailDto | null>(null);
  const [acting, setActing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (initialFilter) setFilter(initialFilter);
  }, [initialFilter]);

  const loadList = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await scrmApi.listSessions(filter, storeId);
        setSessions(res.items);
      } catch (err) {
        if (!silent) toast.error(err instanceof Error ? err.message : '加载会话列表失败');
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [filter, storeId],
  );

  const loadDetail = useCallback(async (id: string, silent = false) => {
    try {
      setDetail(await scrmApi.getSessionDetail(id));
    } catch (err) {
      if (!silent) toast.error(err instanceof Error ? err.message : '加载会话详情失败');
    }
  }, []);

  useEffect(() => {
    void loadList(false);
  }, [loadList, refreshNonce]);

  // 30 秒静默轮询，页面不可见时自动暂停（NFR-02）
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadList(true);
      if (selectedId) void loadDetail(selectedId, true);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [loadList, loadDetail, selectedId]);

  const visibleSessions = useMemo(() => {
    const filtered = sessions.filter((session) => matchesQuery(session, query));
    return [...filtered].sort((a, b) => Number(b.hostState === 'PENDING_HUMAN') - Number(a.hostState === 'PENDING_HUMAN'));
  }, [sessions, query]);

  const statusCounts = useMemo(() => {
    const counts: Partial<Record<SessionFilter, number>> = { ALL: sessions.length };
    for (const s of sessions) {
      if (s.sessionKind === 'CONTACT_WELCOME') {
        counts.CONTACT_WELCOME = (counts.CONTACT_WELCOME ?? 0) + 1;
      } else {
        counts[s.hostState] = (counts[s.hostState] ?? 0) + 1;
      }
    }
    return counts;
  }, [sessions]);

  useEffect(() => {
    if (visibleSessions.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleSessions.some((s) => s.id === selectedId)) {
      setSelectedId(visibleSessions[0]!.id);
    }
  }, [visibleSessions, selectedId]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  const handleTakeover = async () => {
    if (!selectedId) return;
    setActing(true);
    try {
      await scrmApi.takeoverSession(selectedId);
      toast.success('已暂停 AI 托管，请前往企业微信回复客户');
      await Promise.all([loadList(true), loadDetail(selectedId, true)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '接管失败');
    } finally {
      setActing(false);
    }
  };

  const handleHandback = async () => {
    if (!selectedId) return;
    setActing(true);
    try {
      await scrmApi.handbackSession(selectedId);
      toast.success('已交回 AI 自动托管');
      await Promise.all([loadList(true), loadDetail(selectedId, true)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '交回失败');
    } finally {
      setActing(false);
    }
  };

  const storeName = stores.find((s) => s.id === (detail?.session.storeId ?? storeId))?.name ?? '当前门店';
  const advisorName =
    connection?.members.find((member) => member.wecomUserId === detail?.session.assignedServicerWecomUserId)?.name ??
    '接待顾问';

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="none">
      <div className="grid grid-cols-1 lg:h-[calc(100vh-300px)] lg:min-h-[540px] lg:grid-cols-[280px_minmax(0,1fr)_264px] lg:overflow-hidden">
        <ScrmHostingRail
          query={query}
          filter={filter}
          sessions={visibleSessions}
          counts={statusCounts}
          selectedId={selectedId}
          refreshAction={
            <Button
              variant="ghost"
              size="sm"
              loading={refreshing}
              aria-label="刷新会话列表"
              onClick={() => {
                void loadList(false);
                if (selectedId) void loadDetail(selectedId, false);
              }}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
            </Button>
          }
          onQueryChange={setQuery}
          onFilterChange={setFilter}
          onSelect={setSelectedId}
          onClear={() => {
            setQuery('');
            setFilter('ALL');
          }}
        />
        <Surface tone="subtle" border="hairline" padding="none" className="min-h-0 min-w-0">
          <ScrmHostingThread
            detail={detail}
            acting={acting}
            canFollow={canFollow}
            advisorName={advisorName}
            onTakeover={() => void handleTakeover()}
            onHandback={() => void handleHandback()}
          />
        </Surface>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <ScrmHostingContext
            detail={detail}
            storeName={storeName}
            onCopySuggested={async (text) => {
              await navigator.clipboard?.writeText(text).catch(() => undefined);
              toast.success('已复制建议回复，可直接粘贴到企业微信发送');
            }}
          />
        </div>
      </div>
    </Surface>
  );
}
