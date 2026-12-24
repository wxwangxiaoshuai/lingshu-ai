import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import { Button, EmptyState, Heading, InlineCallout, StatusBadge, Surface, Tag, Text, toast } from '@lingshu/ui';
import { HOST_STATE_LABEL, formatClock } from './scrm-labels';
import type { ScrmSessionDetailDto } from './scrm.api';

interface ScrmHostingThreadProps {
  readonly detail: ScrmSessionDetailDto | null;
  readonly acting: boolean;
  readonly canFollow: boolean;
  readonly advisorName: string;
  readonly onTakeover: () => void;
  readonly onHandback: () => void;
}

function originLabel(origin: number): string {
  if (origin === 3) return '微信客户';
  if (origin === 5) return '门店顾问（企微原生）';
  return 'AI 企微客服';
}

function welcomeLatencyLabel(detail: ScrmSessionDetailDto): string {
  const outbound = detail.messages.find((message) => message.direction === 'OUTBOUND');
  if (!outbound) return '欢迎语已送达 · 0 积分';
  const inbound = detail.messages.find((message) => message.direction === 'INBOUND');
  const start = Date.parse(inbound?.sentAt ?? detail.session.lastMessageAt);
  const end = Date.parse(outbound.sentAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '欢迎语已送达 · 0 积分';
  const seconds = Math.max(0.1, (end - start) / 1000);
  return `欢迎语已送达 · ${seconds.toFixed(1)} 秒 · 0 积分`;
}

function tagSyncLabel(detail: ScrmSessionDetailDto): string | null {
  const badges = detail.messages.flatMap((message) => message.syncBadgesJson ?? []);
  if (badges.length > 0) return badges[badges.length - 1] ?? null;
  if (detail.leadSummary) return '已更新线索 · 待添加企微好友';
  return null;
}

function WelcomeReceipt({ detail, advisorName }: { readonly detail: ScrmSessionDetailDto; readonly advisorName: string }) {
  const welcomeText = detail.messages.find((m) => m.direction === 'OUTBOUND')?.contentText ?? detail.session.lastMessagePreview;
  return (
    <>
      <InlineCallout tone="info">{welcomeLatencyLabel(detail)}</InlineCallout>
      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <Text as="p" size="body" className="break-words whitespace-pre-wrap">{welcomeText}</Text>
      </Surface>
      <Text size="label" tone="muted">接洽顾问 · {advisorName}</Text>
      <Text size="label" tone="muted">加好友后的 1v1 私聊请在企业微信原生端进行。</Text>
    </>
  );
}

/** 中栏：对话流、欢迎语回执、静音与窗口上限提示 */
export function ScrmHostingThread({
  detail,
  acting,
  canFollow,
  advisorName,
  onTakeover,
  onHandback,
}: ScrmHostingThreadProps) {
  if (!detail) {
    return (
      <div className="flex min-h-64 items-center justify-center p-6">
        <EmptyState title="没有匹配的会话" description="调整左侧筛选或搜索条件后重试。" />
      </div>
    );
  }

  const session = detail.session;
  const badge = HOST_STATE_LABEL[session.hostState];
  const displayId = session.externalUserDisplayId ?? detail.identity?.kfExternalUserId ?? detail.identity?.contactExternalUserId;
  const remainingMuteMin = session.mutedUntil
    ? Math.max(0, Math.ceil((Date.parse(session.mutedUntil) - Date.now()) / 60_000))
    : 0;
  const canToggle = canFollow && session.sessionKind === 'KF_CHAT' && session.hostState !== 'CLOSED';
  const tagStatus = tagSyncLabel(detail);

  const copyId = async () => {
    if (!displayId) return;
    await navigator.clipboard?.writeText(displayId).catch(() => undefined);
    toast.success('已复制客户外部标识');
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-col">
      <Surface tone="plain" border="bottom-hairline" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Heading level={2} size="section">
                {detail.identity?.nickname ?? session.customerNickname}
              </Heading>
              <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            </div>
            {displayId ? (
              <Button variant="link" size="sm" onClick={() => void copyId()}>
                <Text size="label" mono>{displayId}</Text>
              </Button>
            ) : null}
          </div>
          {canToggle ? (
            <Button
              variant="primary"
              size="sm"
              loading={acting}
              onClick={session.hostState === 'AI_HOSTED' ? onTakeover : onHandback}
            >
              {session.hostState === 'AI_HOSTED' ? '暂停 AI 人工接管' : '交回 AI 托管'}
            </Button>
          ) : null}
        </div>
      </Surface>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4">
        {session.sessionKind === 'CONTACT_WELCOME' ? (
          <WelcomeReceipt detail={detail} advisorName={advisorName} />
        ) : (
          detail.messages.map((message) => {
            const outbound = message.origin !== 3;
            return (
              <div key={message.id} className={`flex min-w-0 flex-col gap-1 ${outbound ? 'items-end' : 'items-start'}`}>
                <Text size="label" tone="muted">
                  {originLabel(message.origin)}　{formatClock(message.sentAt)}
                </Text>
                <Surface
                  tone={outbound ? 'selected' : 'plain'}
                  border="hairline"
                  radius="lg"
                  padding="sm"
                  className="max-w-[88%]"
                >
                  <Text as="p" size="body" className="break-words whitespace-pre-wrap">{message.contentText}</Text>
                  {message.syncBadgesJson && message.syncBadgesJson.length > 0 ? (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {message.syncBadgesJson.map((badgeText) => (
                        <Tag key={badgeText} tone="blue">{badgeText}</Tag>
                      ))}
                    </div>
                  ) : null}
                </Surface>
              </div>
            );
          })
        )}

        {session.sessionKind === 'KF_CHAT' && tagStatus ? (
          <div className="flex justify-end">
            <Text size="label" tone="muted">{tagStatus}</Text>
          </div>
        ) : null}

        {remainingMuteMin > 0 ? (
          <InlineCallout tone="warn">
            <Text size="body" weight="medium">
              人工接管静音中 · 剩余 <Text mono>{Math.max(1, remainingMuteMin)}</Text> 分钟
            </Text>
            <Text size="label">
              {session.muteReason ? `${session.muteReason}，` : ''}已通知{advisorName}。在微信客服回复可顺延 2 小时。
            </Text>
          </InlineCallout>
        ) : null}
        {session.windowSentCount >= 5 ? (
          <InlineCallout tone="info">{WECOM_STANDARD_COPY.COPY_04_WINDOW_LIMIT}</InlineCallout>
        ) : null}
      </div>
    </div>
  );
}
