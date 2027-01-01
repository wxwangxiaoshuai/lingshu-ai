import type {
  A2UIV1Message,
  AssetId,
  ComplianceAnnotationItem,
  KbCitationItem,
  ProjectedSessionMessage,
  WebSourceItem,
} from '@lingshu/shared';
import {
  A2UISurfaceRenderer,
  Button,
  ComplianceHighlightedText,
  StatusBadge,
  StepRail,
  stripAllInlineCitationMarkers,
  Text,
  WorkbenchAssistantTurn,
  WorkbenchMessageStream,
  WorkbenchTracePill,
  WorkbenchUserBubble,
  type InlineCitationEntry,
  type InlineCitationIndex,
  type LiquidActionHostAdapter,
  type OffscreenTaskSummary,
  type StepRailDetailItem,
  type StepRailItem,
} from '@lingshu/ui';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildAssetPreviewThumbUrl } from './WorkbenchAssetPickerModal';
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
  readonly onPreviewAsset?: (assetId: AssetId) => void;
  readonly onRefillPrompt: (content: string) => void;
  readonly onRetryLast?: (turnId?: string) => void;
  /** FR-17：离屏待确认审批 / 执行中计划摘要上报（仅原卡离开视口时触发） */
  readonly onOffscreenTaskChange?: (task: OffscreenTaskSummary | null) => void;
  /** FR-17：暴露滚动容器引用供居中审阅 Modal 打开前记录并关闭后恢复 scrollTop */
  readonly scrollContainerRef?: React.MutableRefObject<HTMLDivElement | null>;
}

/** 清洗历史重试/跳过计划步骤消息中的内部技术标识（如 p_xxx、stepId=s2），新消息已从源头去除 */
function formatReadableUserBubbleContent(raw: string): string {
  return raw
    .replace(/任务计划（p_[a-zA-Z0-9_-]+）中的/g, '')
    .replace(/（stepId=[a-zA-Z0-9_-]+）/g, '');
}

/** 截断句内引用泡泡短标（≤ 10 字，保持阅读节奏） */
function formatShortCitationLabel(raw: string): string {
  const cleaned = raw.replace(/\.(pdf|docx?|xlsx?|pptx?|md|txt|csv)$/i, '').trim();
  if (!cleaned) return '资料';
  return cleaned.length > 10 ? `${cleaned.slice(0, 10)}…` : cleaned;
}

/** 从当轮 A2UI 业务卡聚合 [kb:N] / [web:N] 句内引用索引 */
function buildTurnCitationIndex(surfaces: readonly A2UIV1Message[]): {
  readonly index: InlineCitationIndex;
  readonly totalSources: number;
} {
  const kb = new Map<number, InlineCitationEntry>();
  const web = new Map<number, InlineCitationEntry>();

  for (const frame of surfaces) {
    if (!('updateComponents' in frame)) continue;
    for (const comp of frame.updateComponents.components) {
      if (comp.component === 'kb_citations') {
        const items = Array.isArray(comp.props['items']) ? (comp.props['items'] as readonly KbCitationItem[]) : [];
        items.forEach((item, idx) => {
          const refNo = typeof item.refIndex === 'number' ? item.refIndex : idx + 1;
          const metaParts: string[] = [];
          if (item.pageNo) metaParts.push(`第 ${item.pageNo} 页`);
          if (item.sectionPath?.length) metaParts.push(item.sectionPath.join(' / '));
          kb.set(refNo, {
            kind: 'kb',
            index: refNo,
            key: item.citationKey,
            shortLabel: formatShortCitationLabel(item.documentTitle),
            title: item.documentTitle,
            meta: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
            snippet: item.excerptUnavailableReason ? undefined : item.snippet,
            unavailableReason: item.excerptUnavailableReason,
          });
        });
      } else if (comp.component === 'web_sources') {
        const items = Array.isArray(comp.props['items']) ? (comp.props['items'] as readonly WebSourceItem[]) : [];
        items.forEach((item, idx) => {
          const refNo = idx + 1;
          const metaParts = [item.siteName, item.publishedAt].filter(Boolean) as string[];
          web.set(refNo, {
            kind: 'web',
            index: refNo,
            key: item.sourceKey ?? `web_${refNo}`,
            shortLabel: formatShortCitationLabel(item.siteName || item.title),
            title: item.title,
            meta: metaParts.length > 0 ? metaParts.join(' · ') : undefined,
            snippet: item.snippet,
            url: item.url,
          });
        });
      }
    }
  }

  return {
    index: { kb, web },
    totalSources: kb.size + web.size,
  };
}

function summarizeProcessHeader(params: {
  readonly isStreaming: boolean;
  readonly turnStatus?: GroupedAssistantTurn['turnStatus'];
  readonly steps: readonly StepRailItem[];
}): { readonly label: string; readonly tone: 'blue' | 'green' | 'orange' | 'red' | 'gray' } {
  const { isStreaming, turnStatus, steps } = params;
  if (isStreaming) {
    return { label: '正在思考与规划', tone: 'blue' };
  }
  if (turnStatus === 'FAILED') {
    return { label: '执行未完成', tone: 'red' };
  }
  if (turnStatus === 'CANCELLED') {
    return { label: '已停止', tone: 'orange' };
  }
  if (turnStatus === 'WAITING') {
    return { label: '等待确认', tone: 'orange' };
  }
  if (turnStatus === 'PAUSED') {
    return { label: '已暂停', tone: 'gray' };
  }
  if (steps.some((step) => step.status === 'blocked')) {
    return { label: steps.some((step) => step.status === 'complete') ? '部分完成，展开查看未完成事项' : '操作未完成', tone: 'orange' };
  }
  return { label: `已完成 ${Math.max(steps.length, 1)} 步`, tone: 'green' };
}

/** 轻量思考摘要胶囊与左侧细竖线展开态（严禁暴露原始推理文本或思考字数） */
function useProcessDisclosureState(params: {
  readonly steps: readonly StepRailItem[];
  readonly isStreaming: boolean;
  readonly turnStatus?: GroupedAssistantTurn['turnStatus'];
}) {
  const [expanded, setExpanded] = useState(false);
  const hasSteps = params.steps.length > 0;
  const visible = hasSteps || params.isStreaming || params.turnStatus === 'CANCELLED';
  const summary = summarizeProcessHeader(params);

  const headerSlot = visible ? (
    <WorkbenchTracePill
      label={summary.label}
      expandable={hasSteps}
      expanded={expanded}
      onToggle={hasSteps ? () => setExpanded((prev) => !prev) : undefined}
    />
  ) : null;

  const detailPanel =
    expanded && hasSteps ? (
      <div className="workbench-trace-rail pl-3">
        <StepRail label="处理过程" steps={params.steps} />
      </div>
    ) : null;

  return { headerSlot, detailPanel };
}

const PROCESS_ONLY_COMPONENTS = new Set([
  'step_rail',
  'plan_board',
  'delegation_task_graph',
  'kb_citations',
  'web_sources',
  'personal_memory_notice',
]);

function hasFinalResultCardInSurfaces(surfaces: readonly A2UIV1Message[]): boolean {
  for (const frame of surfaces) {
    if (!('updateComponents' in frame)) continue;
    for (const comp of frame.updateComponents.components) {
      if (!PROCESS_ONLY_COMPONENTS.has(comp.component)) return true;
    }
  }
  return false;
}

const AggregatedAssistantTurnItem = memo(function AggregatedAssistantTurnItem({
  turn,
  mergedStreaming,
  agentCode,
  agentLabel,
  adapter,
  isBeforeLatestUserTurn,
  onRetryLast,
}: {
  readonly turn: GroupedAssistantTurn;
  readonly mergedStreaming: StreamingAssistantState | null;
  readonly agentCode: string;
  readonly agentLabel: string;
  readonly adapter: LiquidActionHostAdapter;
  readonly isBeforeLatestUserTurn: boolean;
  readonly onRetryLast?: (turnId?: string) => void;
}) {
  const combinedSteps: readonly StepRailItem[] = useMemo(() => {
    if (!mergedStreaming?.steps.length) return turn.toolSteps;
    const seen = new Set(turn.toolSteps.map((s) => s.id));
    const extras = mergedStreaming.steps.filter((s) => !seen.has(s.id));
    return [...turn.toolSteps, ...extras];
  }, [turn.toolSteps, mergedStreaming?.steps]);

  const effectiveCopyText = stripAllInlineCitationMarkers(mergedStreaming?.content?.trim() || turn.copyText);
  const isStreamingActive = Boolean(mergedStreaming && !mergedStreaming.errorMessage);
  const failure = isStreamingActive
    ? null
    : mergedStreaming?.errorMessage || (turn.turnStatus === 'FAILED' ? '本轮执行失败' : null);
  const labelWithReconnect =
    mergedStreaming && mergedStreaming.reconnectingAttempt > 0
      ? `${agentLabel} · 正在同步最新进展…`
      : agentLabel;

  const allTurnSurfaces = useMemo(() => {
    const timelineFrames = turn.timeline.flatMap((b) => (b.kind === 'card' ? b.frames : []));
    return [...timelineFrames, ...(mergedStreaming?.a2uiSurfaces ?? [])];
  }, [turn.timeline, mergedStreaming?.a2uiSurfaces]);

  const hasFinalOutcomeCard = useMemo(
    () => hasFinalResultCardInSurfaces(allTurnSurfaces),
    [allTurnSurfaces],
  );

  const turnAdapter = useMemo<LiquidActionHostAdapter>(
    () => ({
      ...adapter,
      ...(isBeforeLatestUserTurn ? { collapsedInviteReceipt: true } : {}),
      ...(hasFinalOutcomeCard ? { collapseProcessCards: true } : {}),
    }),
    [adapter, isBeforeLatestUserTurn, hasFinalOutcomeCard],
  );

  const { index: citationIndex, totalSources } = useMemo(
    () => buildTurnCitationIndex(allTurnSurfaces),
    [allTurnSurfaces],
  );

  const citationText = turn.timeline.map((block) => block.kind === 'card' ? '' : block.message.content)
    .concat(mergedStreaming?.content ?? '').join('\n');

  const sourcesSummarySlot =
    totalSources > 0 ? (
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge tone="gray">共 {totalSources} 处来源</StatusBadge>
      </div>
    ) : null;

  const handleInspectKbCitation = (citationKey: string) => {
    adapter.onInspectModal?.({ modalKind: 'kb_citation_snippet', refId: citationKey });
  };

  const { headerSlot, detailPanel } = useProcessDisclosureState({
    steps: combinedSteps,
    isStreaming: isStreamingActive,
    turnStatus: turn.turnStatus,
  });

  return (
    <div
      data-turn-id={turn.turnId ?? undefined}
    >
      <WorkbenchAssistantTurn
        agentCode={agentCode}
        agentLabel={labelWithReconnect}
        isStreaming={isStreamingActive}
        traceHeaderSlot={headerSlot}
        sourcesSummarySlot={sourcesSummarySlot}
        copyText={effectiveCopyText || undefined}
        creditSummaryText={isStreamingActive ? null : turn.creditSummaryText}
        failedMessage={failure}
        onRetry={failure && onRetryLast ? () => onRetryLast(turn.turnStatus === 'FAILED' ? turn.turnId ?? undefined : undefined) : undefined}
        retryLabel="重试发送"
      >
        {detailPanel}

        {turn.timeline.map((block) => block.kind === 'card' ? (
          <div
            key={block.key}
            data-surface-id={block.key}
            data-pending-approval={block.pending ? 'true' : undefined}
            data-approval-id={block.approvalId}
            data-approval-title={block.summaryTitle}
            data-active-plan={block.activePlan ? 'true' : undefined}
            data-plan-id={block.activePlan?.planId}
            data-plan-title={block.activePlan?.goal}
            data-plan-subtitle={block.activePlan?.subtitle}
            data-plan-state={block.activePlan?.planState}
            tabIndex={block.pending ? -1 : undefined}
            className="min-w-0 scroll-my-6"
          >
            <A2UISurfaceRenderer frames={block.frames} citationText={citationText} adapter={turnAdapter} isStreaming={isStreamingActive} />
          </div>
        ) : (
          <ComplianceHighlightedText
            key={block.key}
            content={block.message.content}
            annotations={block.message.annotations}
            citationIndex={citationIndex}
            onInspectKbCitation={handleInspectKbCitation}
          />
        ))}

        {mergedStreaming?.content ? (
          <ComplianceHighlightedText
            content={mergedStreaming.content}
            annotations={mergedStreaming.annotations}
            streaming={isStreamingActive}
            citationIndex={citationIndex}
            onInspectKbCitation={handleInspectKbCitation}
          />
        ) : null}

        {mergedStreaming?.a2uiSurfaces.length ? (
          <A2UISurfaceRenderer frames={mergedStreaming.a2uiSurfaces} citationText={citationText} adapter={turnAdapter} />
        ) : null}
      </WorkbenchAssistantTurn>
    </div>
  );
});

/** 单轴居中沉浸式对话流：按 turnId 聚合单轮 + 智能粘底滚动 + 实时流式合并 + FR-17 离屏检测 */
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
  onPreviewAsset,
  onRefillPrompt,
  onRetryLast,
  onOffscreenTaskChange,
  scrollContainerRef,
}: WorkbenchMessageFeedProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevScrollHeightRef = useRef<number | null>(null);
  const [sticky, setSticky] = useState(true);

  useEffect(() => {
    if (scrollContainerRef) {
      scrollContainerRef.current = scrollRef.current;
    }
  });

  const streamingTurn = streaming && !streaming.errorMessage ? streaming.turnId : null;
  const groupedItems = useMemo(
    () => groupMessagesIntoTurns(messages, streamingTurn),
    [messages, streamingTurn],
  );

  // FR-17：找出最后一条用户消息索引，位于其之前的邀请回执自动收起
  // 通过 turnId 精确关联，历史分页缺少对应输入时保留卡片自身的角色提示。
  const byTurn = useMemo(() => {
    const result = new Map<string, LiquidActionHostAdapter>();
    for (const msg of messages) {
      if (msg.role !== 'user' || !msg.turnId) continue;
      const image = msg.attachments?.find(file => file.modality === 'image' && !file.expired);
      result.set(msg.turnId, {
        ...adapter,
        collaborationBrief: {
          text: formatReadableUserBubbleContent(msg.content).trim(),
          ...(image ? { imageId: image.fileId } : {}),
        },
      });
    }
    return result;
  }, [messages, adapter]);
  const lastUserItemIndex = useMemo(() => {
    for (let i = groupedItems.length - 1; i >= 0; i -= 1) {
      if (groupedItems[i]?.kind === 'user') return i;
    }
    return -1;
  }, [groupedItems]);

  // FR-17：IntersectionObserver 监听待确认审批卡与执行中计划卡，显现 120ms 防抖且跳过 loadingEarlier，消失 0ms 即时清除
  useEffect(() => {
    if (!onOffscreenTaskChange) return;
    const root = scrollRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') {
      onOffscreenTaskChange(null);
      return;
    }
    const targets = Array.from(
      root.querySelectorAll<HTMLElement>('[data-pending-approval="true"], [data-active-plan="true"]'),
    );
    if (targets.length === 0) {
      onOffscreenTaskChange(null);
      return;
    }

    const visibilityMap = new Map<HTMLElement, boolean>();
    let showTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

    const computeNext = (): OffscreenTaskSummary | null => {
      const pendingTargets = targets.filter((el) => el.dataset.pendingApproval === 'true');
      const offscreenPending = pendingTargets.find((el) => visibilityMap.get(el) === false);
      if (offscreenPending) {
        return {
          kind: 'pending_approval',
          surfaceId: offscreenPending.dataset.surfaceId ?? '',
          title: offscreenPending.dataset.approvalTitle || '待确认操作',
          remainingCount: pendingTargets.length,
          approvalId: offscreenPending.dataset.approvalId,
        };
      }
      const offscreenPlan = targets.find(
        (el) => el.dataset.activePlan === 'true' && visibilityMap.get(el) === false,
      );
      if (offscreenPlan) {
        const rawPlanState = offscreenPlan.dataset.planState;
        const planState =
          rawPlanState === 'waiting_approval' || rawPlanState === 'failed' || rawPlanState === 'idle'
            ? rawPlanState
            : undefined;
        return {
          kind: 'active_plan',
          surfaceId: offscreenPlan.dataset.surfaceId ?? '',
          title: offscreenPlan.dataset.planTitle || '多步任务计划',
          subtitle: offscreenPlan.dataset.planSubtitle,
          planId: offscreenPlan.dataset.planId,
          planState,
        };
      }
      return null;
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          visibilityMap.set(entry.target as HTMLElement, entry.isIntersecting);
        }
        if (showTimer !== null) {
          globalThis.clearTimeout(showTimer);
          showTimer = null;
        }
        const next = computeNext();
        if (!next) {
          // 消失 0ms 即时清除
          onOffscreenTaskChange(null);
          return;
        }
        if (loadingEarlier) return;
        showTimer = globalThis.setTimeout(() => {
          showTimer = null;
          onOffscreenTaskChange(computeNext());
        }, 120);
      },
      { root, threshold: 0.05 },
    );

    targets.forEach((el) => observer.observe(el));

    return () => {
      if (showTimer !== null) globalThis.clearTimeout(showTimer);
      observer.disconnect();
    };
  }, [groupedItems, loadingEarlier, onOffscreenTaskChange]);

  // 若实时流所属 turnId 已有已落库助手消息（如审批后恢复续跑），合并入原轮避免双头像
  const streamingMergedIntoTurnId = useMemo(() => {
    if (!streaming?.turnId) return null;
    const matched = groupedItems.some(
      (item) => item.kind === 'assistant_turn' && item.turnId === streaming.turnId,
    );
    return matched ? streaming.turnId : null;
  }, [groupedItems, streaming?.turnId]);

  const standaloneStreamingCitations = useMemo(
    () => buildTurnCitationIndex(streaming?.a2uiSurfaces ?? []),
    [streaming?.a2uiSurfaces],
  );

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
  }, [messages, streaming?.content, streaming?.a2uiSurfaces.length, streaming?.errorMessage, sticky]);

  // 粘底态下监听滚动视口与内容高度变化（如底部输入区弹出「执行中计划」条或失败恢复卡渲染），避免最末消息被遮挡截断
  useEffect(() => {
    if (!sticky || typeof ResizeObserver === 'undefined') return;
    const el = scrollRef.current;
    if (!el) return;
    const pinToBottom = () => {
      el.scrollTop = el.scrollHeight;
    };
    const observer = new ResizeObserver(pinToBottom);
    observer.observe(el);
    if (el.firstElementChild) {
      observer.observe(el.firstElementChild);
    }
    return () => observer.disconnect();
  }, [sticky]);

  const standaloneStreamingDisclosure = useProcessDisclosureState({
    steps: streaming?.steps ?? [],
    isStreaming: Boolean(streaming && !streaming.errorMessage),
  });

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

      {groupedItems.map((item, idx) => {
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
            : (msg.fileIds ?? []).map((id, attIdx) => ({ id, name: `附件 ${attIdx + 1}` }));
          const mappedSelectedAssets = msg.selectedAssets?.length
            ? msg.selectedAssets.map((asset) => ({
                assetId: asset.assetId,
                title: asset.title,
                mediaType: asset.mediaType,
                light: asset.light,
                thumbUrl: asset.unavailableReason
                  ? undefined
                  : buildAssetPreviewThumbUrl(asset.assetId, asset.mediaType),
                unavailableReason: asset.unavailableReason,
              }))
            : undefined;
          return (
            <WorkbenchUserBubble
              key={item.key}
              content={formatReadableUserBubbleContent(msg.content)}
              senderMark={senderMark}
              attachments={mappedAttachments}
              selectedAssets={mappedSelectedAssets}
              onPreviewAttachment={onPreviewAttachment}
              onPreviewAsset={
                onPreviewAsset ? (assetId) => onPreviewAsset(assetId as AssetId) : undefined
              }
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
            adapter={byTurn.get(item.turnId ?? '') ?? adapter}
            isBeforeLatestUserTurn={lastUserItemIndex >= 0 && idx < lastUserItemIndex}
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
          isStreaming={!streaming.errorMessage}
          traceHeaderSlot={standaloneStreamingDisclosure.headerSlot}
          failedMessage={streaming.errorMessage}
          onRetry={streaming.errorMessage && onRetryLast ? () => onRetryLast() : undefined}
          retryLabel="重试发送"
        >
          {standaloneStreamingDisclosure.detailPanel}
          {streaming.content ? (
            <ComplianceHighlightedText
              content={streaming.content}
              annotations={streaming.annotations}
              streaming={!streaming.errorMessage}
              citationIndex={standaloneStreamingCitations.index}
              onInspectKbCitation={(key) =>
                adapter.onInspectModal?.({ modalKind: 'kb_citation_snippet', refId: key })
              }
            />
          ) : !streaming.errorMessage && streaming.steps.length === 0 && !streaming.thinking ? (
            <Text size="label" tone="muted">
              正在处理…
            </Text>
          ) : null}
          {streaming.a2uiSurfaces.length > 0 ? (
            <A2UISurfaceRenderer frames={streaming.a2uiSurfaces} citationText={streaming.content ?? ''} adapter={byTurn.get(streaming.turnId ?? '') ?? adapter} isStreaming={!streaming.errorMessage} />
          ) : null}
        </WorkbenchAssistantTurn>
      ) : null}
    </WorkbenchMessageStream>
  );
}
