import {
  formatAgentToolStepLabel,
  type A2UIV1Message,
  type ComplianceAnnotationItem,
  type ProjectedSessionMessage,
} from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  AiReasoningBlock,
  ComplianceHighlightedText,
  StepRail,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchUserBubble,
  type LiquidActionHostAdapter,
  type StepRailItem,
} from '@lingshu/ui';
import { memo, useEffect, useRef, useState } from 'react';

export interface StreamingAssistantState {
  readonly runId: string;
  readonly thinking: string;
  readonly content: string;
  readonly steps: readonly { readonly id: string; readonly label: string; readonly status: 'current' | 'complete' }[];
  readonly a2uiSurfaces: readonly A2UIV1Message[];
  readonly annotations: readonly ComplianceAnnotationItem[];
  readonly reconnectingAttempt: number;
  readonly errorMessage: string | null;
}

export interface WorkbenchMessageFeedProps {
  readonly agentLabel: string;
  readonly messages: readonly ProjectedSessionMessage[];
  readonly streaming: StreamingAssistantState | null;
  readonly adapter: LiquidActionHostAdapter;
  readonly onPreviewAttachment: (fileId: string) => void;
  readonly onRefillPrompt: (content: string) => void;
  readonly onRetryLast?: () => void;
}

const HistoryMessageItem = memo(function HistoryMessageItem({
  msg,
  agentLabel,
  adapter,
  onPreviewAttachment,
  onRefillPrompt,
}: {
  readonly msg: ProjectedSessionMessage;
  readonly agentLabel: string;
  readonly adapter: LiquidActionHostAdapter;
  readonly onPreviewAttachment: (fileId: string) => void;
  readonly onRefillPrompt: (content: string) => void;
}) {
  if (msg.role === 'tool') return null;

  if (msg.role === 'user') {
    return (
      <WorkbenchUserBubble
        content={msg.content}
        skillTags={msg.selectedSkillCodes}
        attachments={(msg.fileIds ?? []).map((id, idx) => ({ id, name: `附件 ${idx + 1}` }))}
        onPreviewAttachment={onPreviewAttachment}
        onRefill={onRefillPrompt}
      />
    );
  }

  const toolSteps: StepRailItem[] = (msg.toolCalls ?? []).map((tc) => ({
    id: tc.toolCallId,
    label: formatAgentToolStepLabel(tc.toolName),
    status: 'complete',
  }));

  return (
    <WorkbenchAssistantTurn agentLabel={agentLabel} copyText={msg.content || undefined} usagePoints={msg.usagePoints}>
      {msg.thinking ? <AiReasoningBlock content={msg.thinking} defaultOpen={false} /> : null}
      {toolSteps.length > 0 ? <StepRail label="工具执行步骤" steps={toolSteps} /> : null}
      {msg.content ? <ComplianceHighlightedText content={msg.content} annotations={msg.annotations} /> : null}
      {msg.a2uiSurfaces && msg.a2uiSurfaces.length > 0 ? (
        <A2UISurfaceRenderer frames={msg.a2uiSurfaces} adapter={adapter} />
      ) : null}
    </WorkbenchAssistantTurn>
  );
});

/** 单轴居中沉浸式对话流：历史消息 React.memo 隔离 + 智能粘底滚动 + 实时流式生长 */
export function WorkbenchMessageFeed({
  agentLabel,
  messages,
  streaming,
  adapter,
  onPreviewAttachment,
  onRefillPrompt,
  onRetryLast,
}: WorkbenchMessageFeedProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [sticky, setSticky] = useState(true);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setSticky(distanceToBottom <= 80);
  }

  function scrollToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setSticky(true);
  }

  useEffect(() => {
    if (!sticky) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streaming?.content, streaming?.thinking, streaming?.a2uiSurfaces.length, sticky]);

  return (
    <WorkbenchMessageStream
      containerRef={scrollRef}
      onScroll={handleScroll}
      showScrollToBottom={!sticky}
      onScrollToBottom={scrollToBottom}
    >
      {messages.map((msg) => (
        <HistoryMessageItem
          key={`${msg.seq}_${msg.role}`}
          msg={msg}
          agentLabel={agentLabel}
          adapter={adapter}
          onPreviewAttachment={onPreviewAttachment}
          onRefillPrompt={onRefillPrompt}
        />
      ))}

      {streaming ? (
        <WorkbenchAssistantTurn
          agentLabel={
            streaming.reconnectingAttempt > 0
              ? `${agentLabel} · 正在自动续流（第 ${streaming.reconnectingAttempt} 次）…`
              : agentLabel
          }
          failedMessage={streaming.errorMessage}
          onRetry={onRetryLast}
          statusHint={
            !streaming.errorMessage &&
            !streaming.thinking &&
            !streaming.content &&
            streaming.steps.length === 0 &&
            streaming.a2uiSurfaces.length === 0
              ? '正在调度数字员工…'
              : null
          }
        >
          {streaming.thinking ? (
            <AiReasoningBlock content={streaming.thinking} streaming={!streaming.content} defaultOpen />
          ) : null}
          {streaming.steps.length > 0 ? (
            <StepRail
              label="当前执行进度"
              steps={streaming.steps.map((s) => ({
                id: s.id,
                label: s.label,
                status: s.status,
              }))}
            />
          ) : null}
          {streaming.content ? (
            <ComplianceHighlightedText
              content={streaming.content}
              annotations={streaming.annotations}
              streaming={!streaming.errorMessage}
            />
          ) : null}
          {streaming.a2uiSurfaces.length > 0 ? (
            <A2UISurfaceRenderer frames={streaming.a2uiSurfaces} adapter={adapter} />
          ) : null}
        </WorkbenchAssistantTurn>
      ) : null}
    </WorkbenchMessageStream>
  );
}
