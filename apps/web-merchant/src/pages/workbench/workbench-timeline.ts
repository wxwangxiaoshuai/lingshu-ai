import { reduceA2UISurfaces } from '@lingshu/ui';
import { HITL_CONVERGEABLE_CARD_COMPONENTS } from '@lingshu/shared';
import type { A2UIV1Message, ProjectedSessionMessage } from '@lingshu/shared';

type CardSlot = { kind: 'card'; key: string; frames: A2UIV1Message[]; pending: boolean };
type TimelineBlock = CardSlot | { kind: 'text'; key: string; message: ProjectedSessionMessage };

function surfaceKey(frame: A2UIV1Message) {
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

function resolveCards(cards: CardSlot[]) {
  const approvals = new Map<string, CardSlot | null>();
  const receipts = new Map<string, CardSlot | null>();
  for (const card of cards) {
    const state = reduceA2UISurfaces(card.frames)[0];
    if (!state || state.fallbackText || !state.rootComponentId) continue;
    card.pending = [...state.components.values()].some(node =>
      HITL_CONVERGEABLE_CARD_COMPONENTS.has(node.component) &&
      node.props['mode'] !== 'RECEIPT' && !node.props['resolvedState']);
    const root = state.components.get(state.rootComponentId);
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
