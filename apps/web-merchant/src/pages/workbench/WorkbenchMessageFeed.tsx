import type {
  A2UIV1Message,
  ComplianceAnnotationItem,
  ProjectedSessionMessage,
} from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  Button,
  ComplianceHighlightedText,
  StatusBadge,
  StepRail,
  Text,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchUserBubble,
  type LiquidActionHostAdapter,
  type StepRailDetailItem,
  type StepRailItem,
} from '@lingshu/ui';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  groupMessagesIntoTurns,
  type GroupedAssistantTurn,
} from './workbench-turn-grouping';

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
  readonly onRetryLast?: (turnId?: string) => void;
}

function summarizeProcessHeader(params: {
  readonly isStreaming: boolean;
  readonly turnStatus?: GroupedAssistantTurn['turnStatus'];
  readonly steps: readonly StepRailItem[];
}): { readonly label: string; readonly tone: 'blue' | 'green' | 'orange' | 'red' | 'gray' } {
  const { isStreaming, turnStatus, steps } = params;
  if (isStreaming) {
    const active = [...steps].reverse().find((s) => s.status === 'current');
    return { label: active?.label || '正在处理', tone: 'blue' };
  }
  if (turnStatus === 'FAILED') {
    return { label: '执行未完成', tone: 'red' };
  }
  if (turnStatus === 'CANCELLED') {
    return { label: '已停止', tone: 'orange' };
  }
  if (turnStatus === 'WAITING') {
    return { label: '等待确认后继续', tone: 'orange' };
  }
  if (turnStatus === 'PAUSED') {
    return { label: '已暂停', tone: 'gray' };
  }
  if (steps.some((step) => step.status === 'blocked')) {
    return { label: steps.some((step) => step.status === 'complete') ? '部分完成，展开查看未完成事项' : '操作未完成', tone: 'orange' };
  }
  const kb = steps.find(step => /^(知识库未找到|检索到相关|已引用知识库|知识库检索失败)/.test(step.label));
  return { label: kb?.label ?? '处理完成', tone: 'green' };
}

/** 单行业务进展胶囊 + 可展开可收起的业务步骤轨（COPY-01 / COPY-02 / FR-06：严禁暴露原始推理文本） */
function TurnProcessDisclosure({
  steps,
  isStreaming,
  turnStatus,
}: {
  readonly steps: readonly StepRailItem[];
  readonly isStreaming: boolean;
  readonly turnStatus?: GroupedAssistantTurn['turnStatus'];
}) {
  const [expanded, setExpanded] = useState(false);
  const hasSteps = steps.length > 0;
  if (!hasSteps && !isStreaming && turnStatus !== 'CANCELLED') return null;

  const summary = summarizeProcessHeader({ isStreaming, turnStatus, steps });

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <StatusBadge tone={summary.tone}>{summary.label}</StatusBadge>
        </div>
        {hasSteps ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? '收起处理过程' : '查看处理过程'}
          </Button>
        ) : null}
      </div>
      {expanded && hasSteps ? (
        <div className="space-y-2">
          <StepRail label="处理过程" steps={steps} />
        </div>
      ) : null}
    </div>
  );
}

const AggregatedAssistantTurnItem = memo(function AggregatedAssistantTurnItem({
  turn,
  mergedStreaming,
  agentCode,
  agentLabel,
  adapter,
  onRetryLast,
}: {
  readonly turn: GroupedAssistantTurn;
  readonly mergedStreaming: StreamingAssistantState | null;
  readonly agentCode: string;
  readonly agentLabel: string;
  readonly adapter: LiquidActionHostAdapter;
  readonly onRetryLast?: (turnId?: string) => void;
}) {
  const combinedSteps: readonly StepRailItem[] = useMemo(() => {
    if (!mergedStreaming?.steps.length) return turn.toolSteps;
    const seen = new Set(turn.toolSteps.map((s) => s.id));
    const extras = mergedStreaming.steps.filter((s) => !seen.has(s.id));
    return [...turn.toolSteps, ...extras];
  }, [turn.toolSteps, mergedStreaming?.steps]);

  const effectiveCopyText = mergedStreaming?.content?.trim() || turn.copyText;
  const failure = mergedStreaming?.errorMessage || (turn.turnStatus === 'FAILED' ? '本轮执行失败' : null);
  const isStreamingActive = Boolean(mergedStreaming && !mergedStreaming.errorMessage);
  const labelWithReconnect =
    mergedStreaming && mergedStreaming.reconnectingAttempt > 0
      ? `${agentLabel} · 正在同步最新进展…`
      : agentLabel;

  return (
    <div
      data-turn-id={turn.turnId ?? undefined}
    >
      <WorkbenchAssistantTurn
        agentCode={agentCode}
        agentLabel={labelWithReconnect}
        copyText={effectiveCopyText || undefined}
        creditSummaryText={isStreamingActive ? null : turn.creditSummaryText}
        failedMessage={failure}
        onRetry={failure && onRetryLast ? () => onRetryLast(turn.turnStatus === 'FAILED' ? turn.turnId ?? undefined : undefined) : undefined}
        retryLabel="重试发送"
      >
        <TurnProcessDisclosure
          steps={combinedSteps}
          isStreaming={isStreamingActive}
          turnStatus={turn.turnStatus}
        />

        {turn.timeline.map((block) => block.kind === 'card' ? (
          <div key={block.key} data-pending-approval={block.pending ? 'true' : undefined}
            tabIndex={block.pending ? -1 : undefined} className="min-w-0 scroll-my-6">
            <A2UISurfaceRenderer frames={block.frames} adapter={adapter} />
          </div>
        ) : (
          <ComplianceHighlightedText
            key={block.key}
            content={block.message.content}
            annotations={block.message.annotations}
          />
        ))}

        {mergedStreaming?.content ? (
          <ComplianceHighlightedText
            content={mergedStreaming.content}
            annotations={mergedStreaming.annotations}
          />
        ) : null}

        {mergedStreaming?.a2uiSurfaces.length ? (
          <A2UISurfaceRenderer frames={mergedStreaming.a2uiSurfaces} adapter={adapter} />
        ) : null}
      </WorkbenchAssistantTurn>
    </div>
  );
});

/** 单轴居中沉浸式对话流：按 turnId 聚合单轮 + 智能粘底滚动 + 实时流式合并 */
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

  const streamingTurn = streaming && !streaming.errorMessage ? streaming.turnId : null;
  const groupedItems = useMemo(
    () => groupMessagesIntoTurns(messages, streamingTurn),
    [messages, streamingTurn],
  );

  // 若实时流所属 turnId 已有已落库助手消息（如审批后恢复续跑），合并入原轮避免双头像
  const streamingMergedIntoTurnId = useMemo(() => {
    if (!streaming?.turnId) return null;
    const matched = groupedItems.some(
      (item) => item.kind === 'assistant_turn' && item.turnId === streaming.turnId,
    );
    return matched ? streaming.turnId : null;
  }, [groupedItems, streaming?.turnId]);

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
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollTo({ top: el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    setSticky(true);
  }

  useEffect(() => {
    if (!sticky) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, streaming?.content, streaming?.a2uiSurfaces.length, sticky]);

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

      {groupedItems.map((item) => {
        if (item.kind === 'user') {
          const msg = item.msg;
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
              key={item.key}
              content={msg.content}
              senderMark={senderMark}
              attachments={mappedAttachments}
              onPreviewAttachment={onPreviewAttachment}
              onRefill={onRefillPrompt}
            />
          );
        }

        const mergedStreaming =
          streaming && streamingMergedIntoTurnId && item.turnId === streamingMergedIntoTurnId
            ? streaming
            : null;
        return (
          <AggregatedAssistantTurnItem
            key={item.key}
            turn={item}
            mergedStreaming={mergedStreaming}
            agentCode={agentCode}
            agentLabel={agentLabel}
            adapter={adapter}
            onRetryLast={item === groupedItems.at(-1) ? onRetryLast : undefined}
          />
        );
      })}

      {streaming && !streamingMergedIntoTurnId ? (
        <WorkbenchAssistantTurn
          agentCode={agentCode}
          agentLabel={
            streaming.reconnectingAttempt > 0
              ? `${agentLabel} · 正在同步最新进展…`
              : agentLabel
          }
          failedMessage={streaming.errorMessage}
          onRetry={streaming.errorMessage && onRetryLast ? () => onRetryLast() : undefined}
          retryLabel="重试发送"
        >
          <TurnProcessDisclosure
            steps={streaming.steps}
            isStreaming={!streaming.errorMessage}
          />
          {streaming.content ? (
            <ComplianceHighlightedText content={streaming.content} annotations={streaming.annotations} />
          ) : !streaming.errorMessage && streaming.steps.length === 0 && !streaming.thinking ? (
            <Text size="label" tone="muted">
              正在处理…
            </Text>
          ) : null}
          {streaming.a2uiSurfaces.length > 0 ? (
            <A2UISurfaceRenderer frames={streaming.a2uiSurfaces} adapter={adapter} />
          ) : null}
        </WorkbenchAssistantTurn>
      ) : null}
    </WorkbenchMessageStream>
  );
}
