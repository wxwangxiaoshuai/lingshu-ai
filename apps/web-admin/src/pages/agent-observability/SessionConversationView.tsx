import { Button, EmptyState, StatusBadge, Surface, Text } from '@lingshu/ui';
import { AlertTriangle, Bot, Info, LayoutGrid, User, Wrench } from 'lucide-react';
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

/** 会话排障默认首屏：将脱敏事件流还原为可读对话流，点击工具胶囊联动右侧步骤体检 */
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
    <div className="space-y-2.5 [overflow-wrap:anywhere]">
      {items.map((item) => {
        const isTool = item.kind === 'tool_call' || item.kind === 'tool_result';
        const isSelected = Boolean(isTool && item.toolCallId && activeToolCallId === item.toolCallId);
        const surfaceTone =
          item.kind === 'user'
            ? 'selected'
            : item.kind === 'error'
              ? 'danger'
              : isSelected
                ? 'selected'
                : 'plain';

        return (
          <Surface key={item.seq} tone={surfaceTone} border="hairline" padding="sm">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {item.kind === 'user' ? (
                    <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : item.kind === 'assistant' ? (
                    <Bot className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : isTool ? (
                    <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : item.kind === 'error' ? (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : item.kind === 'card' ? (
                    <LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <Text size="label" weight="semibold">
                    {item.title}
                  </Text>
                  {item.attachmentCount && item.attachmentCount > 0 ? (
                    <StatusBadge tone="wathet">附件 {item.attachmentCount}</StatusBadge>
                  ) : null}
                  {item.kind === 'error' ? <StatusBadge tone="red">异常</StatusBadge> : null}
                </div>
                <Text size="label" tone="muted" className="tabular-nums">
                  #{item.seq} · {formatEventTime(item.time)}
                </Text>
              </div>

              <div className="whitespace-pre-wrap">
                <Text size="body" tone={item.kind === 'tool_call' || item.kind === 'tool_result' ? 'muted' : 'default'}>
                  {item.body}
                </Text>
              </div>

              {isTool ? (
                <div className="pt-0.5">
                  <Button
                    variant={isSelected ? 'secondary' : 'ghost'}
                    size="sm"
                    aria-pressed={isSelected}
                    aria-label={`查看 ${item.toolName ?? '工具'} 步骤体检`}
                    onClick={() => onSelectToolEvent(item)}
                  >
                    {isSelected ? '当前体检中' : '查看步骤体检'}
                  </Button>
                </div>
              ) : null}
            </div>
          </Surface>
        );
      })}
    </div>
  );
}
