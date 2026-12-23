import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import {
  Button,
  buttonVariants,
  EmptyState,
  Heading,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { scrmApi, type ScrmSessionDetailDto, type ScrmSessionItemDto } from './scrm.api';

interface ScrmHostingTabProps {
  readonly initialSessionId?: string | null;
  readonly storeId?: string;
}

const HOST_STATE_LABEL: Record<ScrmSessionItemDto['hostState'], { label: string; tone: 'blue' | 'orange' | 'green' | 'gray' }> = {
  AI_HOSTED: { label: 'AI 接待中', tone: 'blue' },
  PENDING_HUMAN: { label: '待人工接管', tone: 'orange' },
  HUMAN_ACTIVE: { label: '人工跟进中', tone: 'green' },
  WINDOW_LIMITED: { label: '窗口达上限', tone: 'gray' },
  CLOSED: { label: '已结束', tone: 'gray' },
};

const LEAD_STATUS_LABEL: Readonly<Record<string, string>> = {
  NEW: '待跟进',
  CONTACTED: '已联系',
  QUALIFIED: '高意向',
  WON: '已成交',
  LOST: '已流失',
  INVALID: '无效线索',
};

/** Tab 1：私域实时托管台（左列表 + 中对话流 + 右线索只读上下文，零 Drawer） */
export function ScrmHostingTab({ initialSessionId, storeId }: ScrmHostingTabProps) {
  const [filter, setFilter] = useState('ALL');
  const [sessions, setSessions] = useState<ScrmSessionItemDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialSessionId ?? null);
  const [detail, setDetail] = useState<ScrmSessionDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);

  const loadList = async () => {
    setLoading(true);
    try {
      const res = await scrmApi.listSessions(filter, storeId);
      setSessions(res.items);
      if (!selectedId && res.items[0]) {
        setSelectedId(res.items[0].id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话列表失败');
    } finally {
      setLoading(false);
    }
  };

  const loadDetail = async (id: string) => {
    try {
      const res = await scrmApi.getSessionDetail(id);
      setDetail(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话详情失败');
    }
  };

  useEffect(() => {
    void loadList();
  }, [filter, storeId]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId]);

  const handleTakeover = async () => {
    if (!selectedId) return;
    setActing(true);
    try {
      await scrmApi.takeoverSession(selectedId);
      toast.success('已暂停 AI 并同步转人工（AI 静音 2 小时）');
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
      toast.success('已交回 AI 自动托管');
      await Promise.all([loadList(), loadDetail(selectedId)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '交回失败');
    } finally {
      setActing(false);
    }
  };

  const handleCopySuggested = async (text: string) => {
    await navigator.clipboard?.writeText(text).catch(() => undefined);
    toast.success('已复制建议回复，可直接粘贴到企业微信发送');
  };

  const remainingMuteMin = detail?.session.mutedUntil
    ? Math.max(0, Math.ceil((Date.parse(detail.session.mutedUntil) - Date.now()) / 60_000))
    : 0;
  const remainingWindowMsgs = detail ? Math.max(0, 5 - detail.session.windowSentCount) : 5;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="flex min-w-0 flex-col gap-3 lg:col-span-3">
        <SelectInput
          aria-label="会话筛选"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: 'ALL', label: '全部私域会话' },
            { value: 'PENDING_HUMAN', label: '待人工接管' },
            { value: 'AI_HOSTED', label: 'AI 接待中' },
            { value: 'HUMAN_ACTIVE', label: '人工跟进中' },
            { value: 'CONTACT_WELCOME', label: '好友欢迎语（只读）' },
          ]}
        />

        {sessions.length === 0 && !loading ? (
          <EmptyState
            title="暂无私域会话"
            description="配置企微活码或微信客服入口后，客户咨询将实时呈现在此。"
          />
        ) : (
          <div className="flex min-w-0 flex-col gap-2">
            {sessions.map((s) => {
              const badge = HOST_STATE_LABEL[s.hostState];
              const active = s.id === selectedId;
              return (
                <Button
                  key={s.id}
                  variant={active ? 'secondary' : 'ghost'}
                  aria-pressed={active}
                  className="h-auto w-full justify-start p-2.5 text-left"
                  onClick={() => setSelectedId(s.id)}
                >
                  <div className="flex w-full min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <Text size="body" weight="medium" truncate>{s.customerNickname}</Text>
                      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
                    </div>
                    <Text size="label" tone="muted" truncate>
                      {s.lastMessagePreview || '暂无消息摘要'}
                    </Text>
                  </div>
                </Button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-3 lg:col-span-6">
        {!detail ? (
          <Surface tone="plain" border="outline" radius="lg" padding="lg">
            <EmptyState title="请选择左侧会话" description="查看 7×24 微信客服实时对话、静音状态与归因详情。" />
          </Surface>
        ) : (
          <Surface tone="plain" border="outline" radius="lg" padding="md">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-col">
                  <Heading level={2} size="section">
                    {detail.identity?.nickname ?? detail.session.customerNickname}
                  </Heading>
                  <div className="flex flex-wrap items-center gap-2">
                    {detail.identity?.kfExternalUserId && (
                      <Text size="label" tone="muted" mono>
                        {detail.identity.kfExternalUserId}
                      </Text>
                    )}
                    {detail.session.sessionKind === 'KF_CHAT' && (
                      <StatusBadge tone={remainingWindowMsgs === 0 ? 'orange' : 'gray'}>
                        48 小时窗口余量 {remainingWindowMsgs}/5 条
                      </StatusBadge>
                    )}
                  </div>
                </div>
                {detail.session.sessionKind === 'KF_CHAT' && (
                  <div className="flex items-center gap-2">
                    {detail.session.hostState === 'AI_HOSTED' ? (
                      <Button variant="secondary" size="sm" loading={acting} onClick={handleTakeover}>
                        暂停 AI 人工接管
                      </Button>
                    ) : (
                      <Button variant="primary" size="sm" loading={acting} onClick={handleHandback}>
                        一键交回 AI 托管
                      </Button>
                    )}
                  </div>
                )}
              </div>

              {detail.session.sessionKind === 'CONTACT_WELCOME' && (
                <InlineCallout tone="info">
                  企微好友欢迎语仅支持新客加好友后 20 秒内一次性下发，日常一对一沟通请在企业微信客户端完成。
                </InlineCallout>
              )}

              {remainingMuteMin > 0 && (
                <InlineCallout tone="warn">
                  {WECOM_STANDARD_COPY.COPY_02_MUTE_BANNER(remainingMuteMin)}
                </InlineCallout>
              )}

              {detail.session.windowSentCount >= 5 && (
                <InlineCallout tone="info">
                  {WECOM_STANDARD_COPY.COPY_04_WINDOW_LIMIT}
                </InlineCallout>
              )}

              <div className="flex max-h-[420px] flex-col gap-2 overflow-y-auto overscroll-contain py-2">
                {detail.messages.map((m) => (
                  <Surface
                    key={m.id}
                    tone={m.origin === 3 ? 'subtle' : 'plain'}
                    border="hairline"
                    radius="md"
                    padding="sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Text size="label" tone="muted">
                        {m.origin === 3 ? '微信客户' : m.origin === 5 ? '门店顾问（企微原生）' : '灵枢 AI 接待'}
                      </Text>
                      <Text size="label" tone="muted" mono>
                        {new Date(m.sentAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                      </Text>
                    </div>
                    <Text as="p" size="body" className="break-words whitespace-pre-wrap">
                      {m.contentText}
                    </Text>
                    {m.syncBadgesJson && m.syncBadgesJson.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {m.syncBadgesJson.map((b) => (
                          <StatusBadge key={b} tone="blue">{b}</StatusBadge>
                        ))}
                      </div>
                    )}
                  </Surface>
                ))}
              </div>
            </div>
          </Surface>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-3 lg:col-span-3">
        <Surface tone="plain" border="outline" radius="lg" padding="md">
          <div className="flex flex-col gap-3">
            <Heading level={2} size="section">线索上下文</Heading>
            {detail?.leadSummary ? (
              <>
                <div className="flex flex-col gap-1">
                  <Text size="body" weight="medium">{detail.leadSummary.customerName}</Text>
                  <Text size="label" tone="muted">
                    意向等级：{detail.leadSummary.intentLevel} · 状态：
                    {LEAD_STATUS_LABEL[detail.leadSummary.status] ?? '跟进中'}
                  </Text>
                  {detail.leadSummary.lastTouchIntentTag && (
                    <Text size="label" tone="muted">意图标签：{detail.leadSummary.lastTouchIntentTag}</Text>
                  )}
                </div>
                <Link
                  to={`/crm?leadId=${encodeURIComponent(detail.leadSummary.id)}`}
                  className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                >
                  在线索中心查看
                </Link>
              </>
            ) : (
              <Text size="label" tone="muted">选中会话后展示归因线索摘要。</Text>
            )}

            {detail?.session.suggestedReplyText && (
              <Surface tone="subtle" radius="md" padding="sm">
                <div className="flex flex-col gap-2">
                  <Text size="label" tone="muted">AI 建议回复（一键复制至企微发送）</Text>
                  <Text as="p" size="label" className="break-words whitespace-pre-wrap">
                    {detail.session.suggestedReplyText}
                  </Text>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleCopySuggested(detail.session.suggestedReplyText!)}
                  >
                    复制建议回复
                  </Button>
                </div>
              </Surface>
            )}
          </div>
        </Surface>
      </div>
    </div>
  );
}
