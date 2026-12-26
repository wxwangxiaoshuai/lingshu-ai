import {
  formatAgentToolStepLabel,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  type A2UIV1Message,
  type AgentTurnStatus,
  type ComplianceAnnotationItem,
  type ProjectedSessionMessage,
} from '@lingshu/shared';
import {
  buildTurnTimeline,
  deduplicateSessionTimelineInPlace,
} from './workbench-timeline.js';
import type { StepRailItem } from '@lingshu/ui';

export interface GroupedUserItem {
  readonly kind: 'user';
  readonly key: string;
  readonly msg: ProjectedSessionMessage;
}

export interface GroupedAssistantTurn {
  readonly kind: 'assistant_turn';
  readonly key: string;
  readonly turnId: string | null;
  readonly turnStatus?: AgentTurnStatus;
  readonly timeline: ReturnType<typeof buildTurnTimeline>;
  readonly thinkingBlocks: readonly string[];
  readonly toolSteps: readonly StepRailItem[];
  readonly contentBlocks: readonly {
    readonly seq: number;
    readonly content: string;
    readonly annotations?: readonly ComplianceAnnotationItem[];
  }[];
  readonly a2uiSurfaces: readonly A2UIV1Message[];
  readonly copyText: string;
  readonly creditSummaryText: string | null;
  readonly hasPendingApprovalCard: boolean;
}

export type GroupedFeedItem = GroupedUserItem | GroupedAssistantTurn;

/** 判断单张 A2UI 卡片是否为尚未收敛的待审批卡（用于「查看待确认」锚点定位） */
export function isSurfacePendingApproval(frame: A2UIV1Message): boolean {
  if (!frame || !('updateComponents' in frame) || !Array.isArray(frame.updateComponents?.components)) return false;
  return frame.updateComponents.components.some((comp) => {
    if (!HITL_CONVERGEABLE_CARD_COMPONENTS.has(comp.component)) return false;
    if (comp.component === 'system_op_confirm' && comp.props.mode === 'RECEIPT') return false;
    return !comp.props.resolvedState;
  });
}

/** 根据轮次真实终态推导历史步骤状态，不再一律写死 complete */
function resolveStepStatus(
  turnStatus: AgentTurnStatus | undefined,
  isLastStep: boolean,
): 'current' | 'complete' | 'blocked' {
  if (!turnStatus || turnStatus === 'COMPLETED') return 'complete';
  if (turnStatus === 'FAILED' || turnStatus === 'CANCELLED') {
    return isLastStep ? 'blocked' : 'complete';
  }
  if (turnStatus === 'RUNNING' || turnStatus === 'WAITING' || turnStatus === 'PAUSED' || turnStatus === 'CANCELLING') {
    return isLastStep ? 'current' : 'complete';
  }
  return 'complete';
}

/** 计算单轮唯一底部权威费用文案（FR-07 / AC-07 / COPY-09） */
export function resolveTurnCreditSummaryText(params: {
  readonly turnStatus?: AgentTurnStatus;
  readonly turnConsumedCredits?: number;
  readonly turnCreditSettling?: boolean;
  readonly fallbackUsagePoints?: number;
  readonly isStreamingActive?: boolean;
}): string | null {
  const { turnStatus, turnConsumedCredits, turnCreditSettling, fallbackUsagePoints, isStreamingActive } = params;
  // 执行中、暂停、待审批、取消中不提前显示最终费用
  if (
    isStreamingActive ||
    turnStatus === 'QUEUED' ||
    turnStatus === 'RUNNING' ||
    turnStatus === 'WAITING' ||
    turnStatus === 'PAUSED' ||
    turnStatus === 'CANCELLING'
  ) {
    return null;
  }

  const authoritativeCredits =
    typeof turnConsumedCredits === 'number' && Number.isFinite(turnConsumedCredits)
      ? turnConsumedCredits
      : undefined;
  const fallbackCredits =
    typeof fallbackUsagePoints === 'number' && Number.isFinite(fallbackUsagePoints)
      ? fallbackUsagePoints
      : undefined;

  if (turnStatus === 'CANCELLED') {
    if (turnCreditSettling) {
      return '已停止，费用待核算';
    }
    if (authoritativeCredits === 0) return '已停止，未扣费';
    const known = authoritativeCredits !== undefined ? authoritativeCredits : fallbackCredits;
    if (known !== undefined && known > 0) {
      return `已停止 · 本轮消耗 ${known} 积分`;
    }
    return '已停止，费用待核算';
  }

  if (turnCreditSettling) {
    return '费用结算中…';
  }

  // B2-P1-05：权威账本值已落盘时（含 0 积分免费轮次），绝不被非权威 fallbackUsagePoints 反向覆盖
  if (authoritativeCredits !== undefined) {
    return authoritativeCredits > 0 ? `本轮消耗 ${authoritativeCredits} 积分` : null;
  }

  if (fallbackCredits !== undefined && fallbackCredits > 0) {
    return `本轮消耗 ${fallbackCredits} 积分`;
  }

  return null;
}

/** 按 turnId 聚合展示消息：同一 turnId 的多条助手消息共用一次管家身份；无 turnId 的旧消息不跨轮合并 */
export function groupMessagesIntoTurns(
  messages: readonly ProjectedSessionMessage[],
  activeStreamingTurnId?: string | null,
): GroupedFeedItem[] {
  const items: GroupedFeedItem[] = [];
  const assistantBuckets: ProjectedSessionMessage[][] = [];
  const bucketIndexByTurnId = new Map<string, number>();

  const flushAssistantBucket = (bucket: readonly ProjectedSessionMessage[]) => {
    const first = bucket[0]!;
    const turnId = first.turnId ?? null;
    let turnStatus: AgentTurnStatus | undefined;
    let turnConsumedCredits: number | undefined;
    let turnCreditSettling = false;
    let fallbackUsagePoints = 0;
    let hasFallbackUsage = false;
    const thinkingBlocks: string[] = [];
    const seenToolIds = new Set<string>();
    const rawToolCalls: Array<{ readonly id: string; readonly name: string; readonly succeeded?: boolean }> = [];
    const contentBlocks: Array<{
      readonly seq: number;
      readonly content: string;
      readonly annotations?: readonly ComplianceAnnotationItem[];
    }> = [];
    const a2uiSurfaces: A2UIV1Message[] = [];

    for (const m of bucket) {
      if (m.turnStatus) turnStatus = m.turnStatus;
      if (typeof m.turnConsumedCredits === 'number') {
        turnConsumedCredits = m.turnConsumedCredits;
      }
      if (m.turnCreditSettling) {
        turnCreditSettling = true;
      }
      if (typeof m.usagePoints === 'number') {
        hasFallbackUsage = true;
        fallbackUsagePoints += m.usagePoints;
      }
      if (m.thinking?.trim()) {
        thinkingBlocks.push(m.thinking.trim());
      }
      for (const tc of m.toolCalls ?? []) {
        if (seenToolIds.has(tc.toolCallId)) continue;
        seenToolIds.add(tc.toolCallId);
        rawToolCalls.push({ id: tc.toolCallId, name: tc.toolName, succeeded: tc.succeeded });
      }
      if (m.content.trim().length > 0) {
        contentBlocks.push({
          seq: m.seq,
          content: m.content,
          ...(m.annotations?.length ? { annotations: m.annotations } : {}),
        });
      }
      if (m.a2uiSurfaces?.length) {
        a2uiSurfaces.push(...m.a2uiSurfaces);
      }
    }

    const citation = a2uiSurfaces.flatMap((surface) =>
      surface && 'updateComponents' in surface ? surface.updateComponents?.components ?? [] : []
    ).find((c) => c.component === 'kb_citations')?.props;
    const kbLabel = citation?.['status'] === 'ZERO_HIT' ? '知识库未找到相关资料'
      : citation?.['status'] === 'HIT_UNUSED' ? '检索到相关资料，本次未引用'
      : citation?.['status'] === 'SEARCH_ERROR' ? '知识库检索失败'
      : citation?.['status'] === 'CITED' ? '已引用知识库资料' : null;
    const toolSteps: StepRailItem[] = rawToolCalls.map((tc, idx) => ({
      id: tc.id,
      label: tc.name === 'kb_search' && kbLabel ? kbLabel : formatAgentToolStepLabel(tc.name),
      status: tc.succeeded === true ? 'complete' : tc.succeeded === false ? 'blocked' : resolveStepStatus(turnStatus, idx === rawToolCalls.length - 1),
    }));
    const copyText = contentBlocks.at(-1)?.content.trim() ?? '';
    const isStreamingActive = Boolean(turnId && activeStreamingTurnId && turnId === activeStreamingTurnId);
    const creditSummaryText = resolveTurnCreditSummaryText({
      turnStatus,
      turnConsumedCredits,
      turnCreditSettling,
      fallbackUsagePoints: hasFallbackUsage ? fallbackUsagePoints : undefined,
      isStreamingActive,
    });
    const timeline = buildTurnTimeline(bucket);
    const hasPendingApprovalCard = timeline.some((block) =>
      block.kind === 'card' && block.pending);

    return {
      kind: 'assistant_turn' as const,
      key: turnId ? `turn_${turnId}` : `msg_${first.seq}`,
      turnId,
      turnStatus,
      timeline,
      thinkingBlocks,
      toolSteps,
      contentBlocks,
      a2uiSurfaces,
      copyText,
      creditSummaryText,
      hasPendingApprovalCard,
    };
  };

  for (const msg of messages) {
    if (msg.role === 'tool') continue;
    if (msg.role === 'user') {
      items.push({
        kind: 'user',
        key: `${msg.seq}_user`,
        msg,
      });
      continue;
    }

    const tid = msg.turnId ?? null;
    if (tid && bucketIndexByTurnId.has(tid)) {
      const idx = bucketIndexByTurnId.get(tid)!;
      assistantBuckets[idx]!.push(msg);
      continue;
    }

    const bucketIdx = assistantBuckets.length;
    assistantBuckets.push([msg]);
    if (tid) {
      bucketIndexByTurnId.set(tid, bucketIdx);
    }
    // 先占位，等循环结束后再统一构建聚合结果（保证同一 turnId 的后续消息并入原位）
    items.push({
      kind: 'assistant_turn',
      key: `__bucket_${bucketIdx}`,
      turnId: tid,
      timeline: [],
      thinkingBlocks: [],
      toolSteps: [],
      contentBlocks: [],
      a2uiSurfaces: [],
      copyText: '',
      creditSummaryText: null,
      hasPendingApprovalCard: false,
    });
  }

  const resolvedItems = items.map((item) => {
    if (item.kind === 'user') return item;
    if (item.key.startsWith('__bucket_')) {
      const idx = Number(item.key.slice('__bucket_'.length));
      return flushAssistantBucket(assistantBuckets[idx]!);
    }
    return item;
  });

  // B2-P1-05：首条助手消息落盘前即被停止（0 助手消息 CANCELLED 轮次），补齐停止状态与 COPY-09
  const withCancelledFallback: GroupedFeedItem[] = [];
  for (const item of resolvedItems) {
    withCancelledFallback.push(item);
    if (
      item.kind === 'user' &&
      item.msg.turnId &&
      (item.msg.turnStatus === 'CANCELLED' || item.msg.turnStatus === 'FAILED') &&
      !bucketIndexByTurnId.has(item.msg.turnId)
    ) {
      const tid = item.msg.turnId;
      withCancelledFallback.push({
        kind: 'assistant_turn',
        key: `turn_${tid}`,
        turnId: tid,
        turnStatus: item.msg.turnStatus,
        timeline: [],
      thinkingBlocks: [],
        toolSteps: [],
        contentBlocks: [],
        a2uiSurfaces: [],
        copyText: '',
        creditSummaryText: resolveTurnCreditSummaryText({
          turnStatus: item.msg.turnStatus,
          turnConsumedCredits: item.msg.turnConsumedCredits,
          turnCreditSettling: item.msg.turnCreditSettling,
        }),
        hasPendingApprovalCard: false,
      });
    }
  }
  return deduplicateSessionTimelineInPlace(withCancelledFallback);
}
