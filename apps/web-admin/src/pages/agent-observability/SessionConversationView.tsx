import { AiMarkdown, Button, EmptyState, Icon, StatusBadge, Surface, Text } from '@lingshu/ui';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronRight,
  Clock,
  LayoutGrid,
  ShieldCheck,
  User,
  Wrench,
} from 'lucide-react';
import { useMemo } from 'react';
import type { AdminReplayEventDto } from '../../api/agent-observability-api';
import { projectConversationItems, type ConversationEntry } from './observability-helpers';

export interface SessionConversationViewProps {
  readonly events: readonly AdminReplayEventDto[];
  readonly activeToolCallId?: string | null;
  readonly onSelectToolEvent: (entry: ConversationEntry) => void;
  readonly onSwitchToTimeline: () => void;
}

function formatEventTime(ts: number): string {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 精装修对话流还原：用户右气泡 + AI Markdown 回复 + 轻盈过程步骤条（零裸 JSON 糊脸） */
export function SessionConversationView({
  events,
  activeToolCallId,
  onSelectToolEvent,
  onSwitchToTimeline,
}: SessionConversationViewProps) {
  const items = useMemo(() => projectConversationItems(events), [events]);

  if (items.length === 0) {
    return (
      <EmptyState
        title="暂无可还原的对话流"
        description="该会话可能已冷归档或尚未产生对话事件，可切换至「执行时间线」查看结构化步骤。"
        action={
          <Button variant="secondary" size="sm" onClick={onSwitchToTimeline}>
            查看执行时间线
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-3 [overflow-wrap:anywhere]">
      {items.map((item) => {
        if (item.kind === 'user') {
          return (
            <div key={item.seq} className="flex justify-end">
              <div className="max-w-[88%] space-y-1">
                <div className="flex items-center justify-end gap-1.5">
                  <Text size="label" tone="muted" className="tabular-nums">
                    {formatEventTime(item.time)}
                  </Text>
                  <Icon tone="brand">
                    <User className="h-3.5 w-3.5" aria-hidden="true" />
                  </Icon>
                  <Text size="label" weight="medium" tone="muted">
                    {item.title}
                  </Text>
                </div>
                <Surface tone="selected" radius="lg" padding="sm">
                  <div className="space-y-1.5">
                    <div className="whitespace-pre-wrap">
                      <Text size="body">{item.body}</Text>
                    </div>
                    {item.attachmentCount && item.attachmentCount > 0 ? (
                      <div>
                        <StatusBadge tone="wathet">含 {item.attachmentCount} 个附件</StatusBadge>
                      </div>
                    ) : null}
                  </div>
                </Surface>
              </div>
            </div>
          );
        }

        if (item.kind === 'assistant') {
          return (
            <div key={item.seq} className="flex justify-start">
              <div className="max-w-[94%] space-y-1">
                <div className="flex items-center gap-1.5">
                  <Icon tone="brand">
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  </Icon>
                  <Text size="label" weight="medium" tone="muted">
                    {item.title}
                  </Text>
                  <Text size="label" tone="subtle" className="tabular-nums">
                    {formatEventTime(item.time)}
                  </Text>
                </div>
                <Surface tone="plain" border="hairline" radius="lg" padding="sm">
                  <AiMarkdown content={item.body} />
                </Surface>
              </div>
            </div>
          );
        }

        const isTool = item.kind === 'tool';
        const isSelected = Boolean(isTool && item.toolCallId && activeToolCallId === item.toolCallId);
        const isError = item.kind === 'error' || item.status === 'error';

        return (
          <div key={item.seq} className="pl-2">
            <Surface
              tone={isError ? 'danger' : isSelected ? 'selected' : 'subtle'}
              border={isSelected || isError ? 'hairline' : 'none'}
              radius="md"
              padding="sm"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2">
                  <Icon
                    tone={isError ? 'danger' : item.status === 'ok' ? 'success' : 'brand'}
                    className="mt-0.5"
                  >
                    {isError ? (
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : isTool && item.status === 'ok' ? (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : isTool ? (
                      <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : item.kind === 'card' ? (
                      <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : item.title.includes('审批') || item.title.includes('确认') ? (
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </Icon>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Text size="label" weight="semibold">
                        {item.title}
                      </Text>
                      {item.toolName ? (
                        <Text size="label" tone="subtle" mono>
                          {item.toolName}
                        </Text>
                      ) : null}
                    </div>
                    <div>
                      <Text size="label" tone={isError ? 'danger' : 'muted'}>
                        {item.body}
                      </Text>
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <Text size="label" tone="subtle" className="tabular-nums">
                    {formatEventTime(item.time)}
                  </Text>
                  {isTool ? (
                    <Button
                      variant={isSelected ? 'secondary' : 'ghost'}
                      size="sm"
                      aria-pressed={isSelected}
                      aria-label={`查看 ${item.toolName ?? '工具'} 步骤体检`}
                      onClick={() => onSelectToolEvent(item)}
                    >
                      {isSelected ? '体检中' : '详情'}
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </div>
            </Surface>
          </div>
        );
      })}
    </div>
  );
}
