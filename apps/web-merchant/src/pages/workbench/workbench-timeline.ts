import { reduceA2UISurfaces } from '@lingshu/ui';
import { HITL_CONVERGEABLE_CARD_COMPONENTS } from '@lingshu/shared';
import type { A2UIV1Message, PlanBoardStep, ProjectedSessionMessage } from '@lingshu/shared';

export type CardSlot = {
  kind: 'card';
  key: string;
  frames: A2UIV1Message[];
  pending: boolean;
  /** FR-17：待确认审批 ID 与可读标题（用于离屏摘要条直接审阅） */
  approvalId?: string;
  /** FR-17：进行中的多步计划元数据（用于离屏计划摘要条） */
  activePlan?: {
    readonly planId: string;
    readonly goal: string;
    readonly subtitle: string;
    readonly planState: 'waiting_approval' | 'failed' | 'idle';
  };
  /** FR-17：摘要标题 */
  summaryTitle?: string;
};

export type TimelineBlock = CardSlot | { kind: 'text'; key: string; message: ProjectedSessionMessage };

export function surfaceKey(frame: A2UIV1Message): string | undefined {
  const value = frame as unknown as Record<string, { surfaceId?: string }>;
  return value?.createSurface?.surfaceId ?? value?.updateComponents?.surfaceId ??
    value?.updateDataModel?.surfaceId ?? value?.deleteSurface?.surfaceId;
}

// 旧回执只有标题。严格限定为已通过、门店与角色完全相同且唯一的邀请。
function legacyKey(props: Record<string, unknown>) {
  const title = String(props['operationTitle']);
  if (props['mode'] === 'RECEIPT') return /^已生成「(.+)」邀请链接$/.exec(title)?.[1];
  if (title !== '生成团队邀请链接') return;
  const status = (props['resolvedState'] as { status?: string } | undefined)?.status;
  if (status === 'APPROVED' || status === 'APPROVED_WITH_EDITS') return props['targetDisplayName'];
}

function summarizeActivePlan(props: Record<string, unknown>): CardSlot['activePlan'] {
  const status = typeof props['status'] === 'string' ? props['status'] : undefined;
  if (status === 'CANCELLED' || status === 'COMPLETED') return undefined;
  const planId = typeof props['planId'] === 'string' ? props['planId'] : '';
  const goal = typeof props['goal'] === 'string' ? props['goal'] : '';
  const steps = Array.isArray(props['steps']) ? (props['steps'] as PlanBoardStep[]) : [];
  if (!planId || !goal || steps.length === 0) return undefined;
  const doneCount = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  if (doneCount >= steps.length) return undefined;
  const hasWaiting = steps.some((s) => s.status === 'waiting_approval');
  const hasFailed = steps.some((s) => s.status === 'failed');
  const planState: 'waiting_approval' | 'failed' | 'idle' = hasWaiting
    ? 'waiting_approval'
    : hasFailed
      ? 'failed'
      : 'idle';
  const focus =
    steps.find((s) => s.status === 'waiting_approval') ??
    steps.find((s) => s.status === 'failed') ??
    steps.find((s) => s.status === 'in_progress') ??
    steps.find((s) => s.status === 'pending');
  const subtitle = focus ? `${doneCount}/${steps.length} · ${focus.title}` : `${doneCount}/${steps.length}`;
  return { planId, goal, subtitle, planState };
}

/** 归并同一集合内的审批与回执槽位，并计算 pending / approvalId / activePlan 元数据 */
export function resolveCards(cards: CardSlot[]): Set<CardSlot> {
  const approvals = new Map<string, CardSlot | null>();
  const receipts = new Map<string, CardSlot | null>();
  for (const card of cards) {
    card.pending = false;
    card.approvalId = undefined;
    card.activePlan = undefined;
    card.summaryTitle = undefined;
    const state = reduceA2UISurfaces(card.frames)[0];
    if (!state || state.fallbackText || !state.rootComponentId) continue;
    const nodes = [...state.components.values()];
    const pendingNode = nodes.find(
      (node) =>
        HITL_CONVERGEABLE_CARD_COMPONENTS.has(node.component) &&
        node.props['mode'] !== 'RECEIPT' &&
        !node.props['resolvedState'],
    );
    if (pendingNode) {
      card.pending = true;
      if (typeof pendingNode.props['approvalId'] === 'string') {
        card.approvalId = pendingNode.props['approvalId'];
      }
      const rawTitle =
        pendingNode.props['operationTitle'] ??
        pendingNode.props['title'] ??
        pendingNode.props['taskTitle'] ??
        pendingNode.props['actionLabel'];
      card.summaryTitle = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : '待确认操作';
    }
    const root = state.components.get(state.rootComponentId);
    if (root?.component === 'plan_board') {
      card.activePlan = summarizeActivePlan(root.props);
    }
    if (root?.component !== 'system_op_confirm') continue;
    const props = root.props;
    const receipt = props['mode'] === 'RECEIPT';
    const index = receipt ? receipts : approvals;
    const id = props['approvalId'];
    const legacy = legacyKey(props);
    const keys = [id, ...(!receipt || !id ? [legacy && 'legacy:' + legacy] : [])];
    for (const key of keys) {
      if (typeof key === 'string' && key) index.set(key, index.has(key) ? null : card);
    }
  }
  const consumed = new Set<CardSlot>();
  for (const [id, receipt] of receipts) {
    const origin = approvals.get(id);
    if (!receipt || !origin || consumed.has(origin)) continue;
    origin.frames = receipt.frames;
    origin.pending = false;
    origin.approvalId = undefined;
    origin.summaryTitle = undefined;
    consumed.add(receipt);
  }
  return consumed;
}

/** 正文与卡片共用事件顺序，同一画布的增量归回首次出现的位置，保留完整协议供渲染器归并。 */
export function buildTurnTimeline(messages: readonly ProjectedSessionMessage[]): TimelineBlock[] {
  const blocks: TimelineBlock[] = [];
  const slots = new Map<string, CardSlot>();
  const cards: CardSlot[] = [];
  for (const message of messages) {
    if (message.content.trim()) blocks.push({ kind: 'text', key: 'text_' + message.seq, message });
    for (const frame of message.a2uiSurfaces ?? []) {
      const key = surfaceKey(frame) ?? 'invalid_' + blocks.length;
      const known = slots.get(key);
      if (known) {
        known.frames.push(frame);
        continue;
      }
      const slot: CardSlot = { kind: 'card', key, frames: [frame], pending: false };
      slots.set(key, slot);
      cards.push(slot);
      blocks.push(slot);
    }
  }
  // 先归并所有协议帧再匹配回执，迟到的审批更新不能让旧按钮复活。
  const consumed = resolveCards(cards);
  return blocks.filter(block => block.kind === 'text' || !consumed.has(block));
}

/**
 * FR-16：会话级跨轮同画布原位归并（直接作用于实际渲染的 turn.timeline）：
 * - 同一 surfaceId 跨轮更新、加载早期消息前插（hasEarlier）或刷新回放后，
 *   全部协议帧按出现顺序追加到首次出现的 CardSlot.frames，剔除后续重复槽位；
 * - 会话级执行 resolveCards 处理跨轮 system_op_confirm 审批卡与回执卡替换，并重算 pending。
 */
export function deduplicateSessionTimelineInPlace<
  T extends { readonly kind: 'user' } | { readonly kind: 'assistant_turn'; readonly timeline: readonly TimelineBlock[]; readonly hasPendingApprovalCard: boolean },
>(items: readonly T[]): T[] {
  const firstSlotByKey = new Map<string, CardSlot>();
  const clonedTimelines = new Map<number, TimelineBlock[]>();
  const allCards: CardSlot[] = [];

  items.forEach((item, idx) => {
    if (item.kind !== 'assistant_turn') return;
    const kept: TimelineBlock[] = [];
    for (const block of item.timeline) {
      if (block.kind === 'text') {
        kept.push(block);
        continue;
      }
      const existing = !block.key.startsWith('invalid_') ? firstSlotByKey.get(block.key) : undefined;
      if (existing) {
        existing.frames.push(...block.frames);
        continue;
      }
      const cloned: CardSlot = { ...block, frames: [...block.frames] };
      if (!block.key.startsWith('invalid_')) {
        firstSlotByKey.set(block.key, cloned);
      }
      allCards.push(cloned);
      kept.push(cloned);
    }
    clonedTimelines.set(idx, kept);
  });

  const consumed = resolveCards(allCards);

  return items.map((item, idx) => {
    if (item.kind !== 'assistant_turn') return item;
    const nextTimeline = (clonedTimelines.get(idx) ?? []).filter(
      (b) => b.kind === 'text' || !consumed.has(b),
    );
    const hasPendingApprovalCard = nextTimeline.some((b) => b.kind === 'card' && b.pending);
    return {
      ...item,
      timeline: nextTimeline,
      hasPendingApprovalCard,
    };
  });
}
