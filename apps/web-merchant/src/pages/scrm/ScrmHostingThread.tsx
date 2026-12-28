import { useState } from 'react';
import { Copy } from 'lucide-react';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import { AlertDialog, Button, EmptyState, Heading, InlineCallout, StatusBadge, Surface, Tag, Text, toast } from '@lingshu/ui';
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

/** 中栏：独立滚动对话流、欢迎语回执、清晰去企微回复引导与交回 AI 二次确认 */
export function ScrmHostingThread({
  detail,
  acting,
  canFollow,
  advisorName,
  onTakeover,
  onHandback,
}: ScrmHostingThreadProps) {
  const [confirmHandbackOpen, setConfirmHandbackOpen] = useState(false);

  if (!detail) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState title="请选择左侧会话" description="选中客户后即可查看完整对话、转人工状态与线索档案。" />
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
  const isAiHosted = session.hostState === 'AI_HOSTED';
  const isHumanHandling = session.hostState === 'PENDING_HUMAN' || session.hostState === 'HUMAN_ACTIVE' || remainingMuteMin > 0;
  const tagStatus = tagSyncLabel(detail);

  const copyId = async () => {
    if (!displayId) return;
    await navigator.clipboard?.writeText(displayId).catch(() => undefined);
    toast.success('已复制客户外部标识');
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <Surface tone="plain" border="bottom-hairline" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Heading level={2} size="section" className="truncate">
              {detail.identity?.nickname ?? session.customerNickname}
            </Heading>
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            {displayId ? (
              <Button variant="ghost" size="sm" aria-label="复制客户外部标识" onClick={() => void copyId()}>
                <Copy className="size-3.5" />
                复制标识
              </Button>
            ) : null}
          </div>
          {canToggle ? (
            isAiHosted ? (
              <Button variant="primary" size="sm" loading={acting} onClick={onTakeover}>
                暂停 AI 人工接管
              </Button>
            ) : (
              <Button variant="secondary" size="sm" loading={acting} onClick={() => setConfirmHandbackOpen(true)}>
                交回 AI 托管
              </Button>
            )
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

        {isHumanHandling && session.sessionKind === 'KF_CHAT' ? (
          <InlineCallout tone="warn">
            <div className="flex flex-col gap-1">
              <Text size="body" weight="medium">
                {remainingMuteMin > 0 ? (
                  <>
                    AI 已静音等待人工处理 · 剩余 <Text mono>{Math.max(1, remainingMuteMin)}</Text> 分钟
                  </>
                ) : (
                  '当前为人工接待状态'
                )}
              </Text>
              <Text size="label">
                {session.muteReason ? `触发原因：${session.muteReason}。` : ''}
                请前往手机或电脑「企业微信 → 微信客服」直接回复客户（已通知 {advisorName}）；顾问回复后静音将自动顺延 2 小时。
              </Text>
            </div>
          </InlineCallout>
        ) : null}

        {session.windowSentCount >= 5 ? (
          <InlineCallout tone="info">{WECOM_STANDARD_COPY.COPY_04_WINDOW_LIMIT}</InlineCallout>
        ) : null}
      </div>

      <AlertDialog
        open={confirmHandbackOpen}
        onOpenChange={(open) => {
          if (!open && !acting) setConfirmHandbackOpen(false);
        }}
        title="确认交回 AI 自动托管？"
        description="交回后，客户下一次发来消息时将由 AI 客服自动恢复回复。"
        confirmLabel="确认交回 AI"
        loading={acting}
        onConfirm={() => {
          setConfirmHandbackOpen(false);
          onHandback();
        }}
      />
    </div>
  );
}
