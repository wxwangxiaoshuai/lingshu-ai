import { useEffect, useMemo, useState } from 'react';
import { hasPermission } from '@lingshu/shared';
import { Surface, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmHostingContext } from './ScrmHostingContext';
import { ScrmHostingRail } from './ScrmHostingRail';
import { ScrmHostingThread } from './ScrmHostingThread';
import { sourceChannelLabel, type SessionFilter } from './scrm-labels';
import { scrmApi, type ScrmConnectionSummaryDto, type ScrmSessionDetailDto, type ScrmSessionItemDto } from './scrm.api';

interface ScrmHostingTabProps {
  readonly initialSessionId?: string | null;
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

/** Tab 1：三栏实时托管台（280 / 对话 / 264），零 Drawer */
export function ScrmHostingTab({ initialSessionId, storeId, connection }: ScrmHostingTabProps) {
  const { user, stores } = useMerchantSession();
  const canFollow = Boolean(user && hasPermission(user.role, 'lead.follow'));
  const [filter, setFilter] = useState<SessionFilter>('ALL');
  const [query, setQuery] = useState('');
  const [sessions, setSessions] = useState<ScrmSessionItemDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSessionId ?? null);
  const [detail, setDetail] = useState<ScrmSessionDetailDto | null>(null);
  const [acting, setActing] = useState(false);

  const loadList = async () => {
    try {
      const res = await scrmApi.listSessions(filter, storeId);
      setSessions(res.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话列表失败');
    }
  };

  const loadDetail = async (id: string) => {
    try {
      setDetail(await scrmApi.getSessionDetail(id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话详情失败');
    }
  };

  useEffect(() => {
    void loadList();
  }, [filter, storeId]);

  const visibleSessions = useMemo(() => {
    const filtered = sessions.filter((session) => matchesQuery(session, query));
    return [...filtered].sort((a, b) => Number(b.hostState === 'PENDING_HUMAN') - Number(a.hostState === 'PENDING_HUMAN'));
  }, [sessions, query]);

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
  }, [selectedId]);

  const handleTakeover = async () => {
    if (!selectedId) return;
    setActing(true);
    try {
      await scrmApi.takeoverSession(selectedId);
      toast.success('已暂停 AI 并转人工');
      await Promise.all([loadList(), loadDetail(selectedId)]);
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
      toast.success('已交回 AI 托管');
      await Promise.all([loadList(), loadDetail(selectedId)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '交回失败');
    } finally {
      setActing(false);
    }
  };

  const storeName = stores.find((s) => s.id === (detail?.session.storeId ?? storeId))?.name ?? '当前门店';
  const advisorName =
    connection?.members.find((member) => member.wecomUserId === detail?.session.assignedServicerWecomUserId)?.name ??
    '接待人';

  return (
    <Surface tone="plain" border="hairline" radius="lg" padding="none">
      <div className="grid min-h-[560px] grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)_264px]">
        <ScrmHostingRail
          query={query}
          filter={filter}
          sessions={visibleSessions}
          selectedId={selectedId}
          onQueryChange={setQuery}
          onFilterChange={setFilter}
          onSelect={setSelectedId}
          onClear={() => {
            setQuery('');
            setFilter('ALL');
          }}
        />
        <Surface tone="subtle" border="hairline" padding="none" className="min-w-0">
          <ScrmHostingThread
            detail={detail}
            acting={acting}
            canFollow={canFollow}
            advisorName={advisorName}
            onTakeover={() => void handleTakeover()}
            onHandback={() => void handleHandback()}
          />
        </Surface>
        <ScrmHostingContext
          detail={detail}
          storeName={storeName}
          onCopySuggested={async (text) => {
            await navigator.clipboard?.writeText(text).catch(() => undefined);
            toast.success('已复制建议回复，可直接粘贴到企业微信发送');
          }}
        />
      </div>
    </Surface>
  );
}
