import {
  formatAgentToolStepLabel,
  type A2UIV1Message,
  type ComplianceAnnotationItem,
  type ProjectedSessionMessage,
} from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  AiReasoningBlock,
  Button,
  ComplianceHighlightedText,
  StepRail,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchUserBubble,
  type LiquidActionHostAdapter,
  type StepRailDetailItem,
  type StepRailItem,
} from '@lingshu/ui';
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface StreamingAssistantState {
  readonly turnId: string;
  readonly thinking: string;
  readonly content: string;
  readonly steps: readonly {
    readonly id: string;
    readonly label: string;
    readonly status: 'current' | 'complete' | 'blocked';
    readonly details?: readonly StepRailDetailItem[];
  }[];
  readonly a2uiSurfaces: readonly A2UIV1Message[];
  readonly annotations: readonly ComplianceAnnotationItem[];
  readonly reconnectingAttempt: number;
  readonly errorMessage: string | null;
}

export interface WorkbenchMessageFeedProps {
  readonly agentCode?: string;
  readonly agentLabel: string;
  readonly senderMark?: string;
  readonly messages: readonly ProjectedSessionMessage[];
  readonly hasEarlier?: boolean;
  readonly loadingEarlier?: boolean;
  readonly onLoadEarlier?: () => Promise<void> | void;
  readonly streaming: StreamingAssistantState | null;
  readonly adapter: LiquidActionHostAdapter;
  readonly onPreviewAttachment: (fileId: string) => void;
  readonly onRefillPrompt: (content: string) => void;
  readonly onRetryLast?: () => void;
}

/** 判断当前轮次 A2UI 卡片是否包含多步规划白板（用于三轨视觉收口：存在 plan_board 时默认折叠常规 StepRail） */
function hasPlanBoardSurface(surfaces?: readonly A2UIV1Message[]): boolean {
  if (!surfaces?.length) return false;
  return surfaces.some(
    (frame) =>
      'updateComponents' in frame &&
      frame.updateComponents.components.some((c) => c.component === 'plan_board'),
  );
}

const HistoryMessageItem = memo(function HistoryMessageItem({
  msg,
  agentCode,
  agentLabel,
  senderMark,
  adapter,
  onPreviewAttachment,
  onRefillPrompt,
}: {
  readonly msg: ProjectedSessionMessage;
  readonly agentCode: string;
  readonly agentLabel: string;
  readonly senderMark: string;
  readonly adapter: LiquidActionHostAdapter;
  readonly onPreviewAttachment: (fileId: string) => void;
  readonly onRefillPrompt: (content: string) => void;
}) {
  if (msg.role === 'tool') return null;

  if (msg.role === 'user') {
    const mappedAttachments = msg.attachments?.length
      ? msg.attachments.map((att) => ({
          id: att.fileId,
          name: att.fileName,
          isImage: att.modality === 'image',
          modality: att.modality,
          sizeBytes: att.sizeBytes,
          durationSeconds: att.durationSeconds,
          expired: att.expired,
        }))
      : (msg.fileIds ?? []).map((id, idx) => ({ id, name: `附件 ${idx + 1}` }));
    return (
      <WorkbenchUserBubble
        content={msg.content}
        senderMark={senderMark}
        attachments={mappedAttachments}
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
  const hasPlanBoard = hasPlanBoardSurface(msg.a2uiSurfaces);
  const [expandSteps, setExpandSteps] = useState(false);

  return (
    <WorkbenchAssistantTurn
      agentCode={agentCode}
      agentLabel={agentLabel}
      copyText={msg.content || undefined}
      usagePoints={msg.usagePoints}
    >
      {msg.thinking ? <AiReasoningBlock content={msg.thinking} defaultOpen={false} /> : null}
      {toolSteps.length > 0 && (!hasPlanBoard || expandSteps) ? (
        <StepRail label="工具执行步骤" steps={toolSteps} />
      ) : toolSteps.length > 0 && hasPlanBoard ? (
        <div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setExpandSteps(true)}>
            查看底层工具轨迹（{toolSteps.length} 步）
          </Button>
        </div>
      ) : null}
      {msg.content ? <ComplianceHighlightedText content={msg.content} annotations={msg.annotations} /> : null}
      {msg.a2uiSurfaces && msg.a2uiSurfaces.length > 0 ? (
        <A2UISurfaceRenderer frames={msg.a2uiSurfaces} adapter={adapter} />
      ) : null}
    </WorkbenchAssistantTurn>
  );
});

/** 单轴居中沉浸式对话流：历史消息 React.memo 隔离 + 智能粘底滚动 + 实时流式生长 */
export function WorkbenchMessageFeed({
  agentCode = 'orchestrator',
  agentLabel,
  senderMark = '我',
  messages,
  hasEarlier = false,
  loadingEarlier = false,
  onLoadEarlier,
  streaming,
  adapter,
  onPreviewAttachment,
  onRefillPrompt,
  onRetryLast,
}: WorkbenchMessageFeedProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevScrollHeightRef = useRef<number | null>(null);
  const [sticky, setSticky] = useState(true);

  function triggerLoadEarlier() {
    if (!hasEarlier || loadingEarlier || !onLoadEarlier) return;
    const el = scrollRef.current;
    if (el) prevScrollHeightRef.current = el.scrollHeight;
    void onLoadEarlier();
  }

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setSticky(distanceToBottom <= 80);
    if (el.scrollTop <= 40 && hasEarlier && !loadingEarlier) {
      triggerLoadEarlier();
    }
  }

  // 向上分页 prepend 后锁定视口滚动位置，防止跳动（AC-02）
  useLayoutEffect(() => {
    const prevHeight = prevScrollHeightRef.current;
    const el = scrollRef.current;
    if (prevHeight !== null && el) {
      const nextHeight = el.scrollHeight;
      if (nextHeight > prevHeight) {
        el.scrollTop = nextHeight - prevHeight;
      }
      prevScrollHeightRef.current = null;
    }
  }, [messages.length]);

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
      {hasEarlier ? (
        <div className="flex justify-center py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={loadingEarlier}
            disabled={loadingEarlier}
            onClick={triggerLoadEarlier}
          >
            {loadingEarlier ? '正在加载更早消息…' : '加载更早消息'}
          </Button>
        </div>
      ) : null}

      {messages.map((msg) => (
        <HistoryMessageItem
          key={`${msg.seq}_${msg.role}`}
          msg={msg}
          agentCode={agentCode}
          agentLabel={agentLabel}
          senderMark={senderMark}
          adapter={adapter}
          onPreviewAttachment={onPreviewAttachment}
          onRefillPrompt={onRefillPrompt}
        />
      ))}

      {streaming ? (
        <WorkbenchAssistantTurn
          agentCode={agentCode}
          agentLabel={
            streaming.reconnectingAttempt > 0
              ? `${agentLabel} · 正在自动续流（第 ${streaming.reconnectingAttempt} 次）…`
              : agentLabel
          }
          failedMessage={streaming.errorMessage}
          onRetry={onRetryLast}
          retryLabel={streaming.turnId.startsWith('atrn_') ? '重试发送' : '继续生成'}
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
          {streaming.steps.length > 0 && !hasPlanBoardSurface(streaming.a2uiSurfaces) ? (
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
