import type {
  A2UIV1Message,
  ActiveTurnViewDto,
  AgentSessionDetailDto,
  AsyncInboxUpdatedEventPayload,
  CardStateEventPayload,
  ComplianceAnnotationItem,
  ProjectedSessionMessage,
  SessionSnapshotPayload,
  TurnStateEventPayload,
} from '@lingshu/shared';

function extractReconcileComponentId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const comp = frame.updateComponents.components.find((c) => c.component === 'manual_reconcile');
  return comp?.id ?? null;
}

/** 应用 snapshot.reset：全量替换窗口消息与活跃/排队 Turn 状态 */
export function applySnapshotReset(
  prev: AgentSessionDetailDto,
  snap: SessionSnapshotPayload,
): AgentSessionDetailDto {
  return {
    ...prev,
    primaryThreadId: snap.primaryThreadId,
    snapshotSeq: snap.snapshotSeq,
    oldestSeq: snap.oldestSeq,
    hasEarlier: snap.hasEarlier,
    messages: [...snap.messages],
    activeTurn: snap.activeTurn,
    queuedTurns: [...snap.queuedTurns],
    asyncInboxItems: snap.asyncInboxItems ?? [],
    asyncInboxCount: snap.asyncInboxItems?.length ?? 0,
    hasPendingApproval: snap.hasPendingApproval,
    hasActiveRun: Boolean(snap.activeTurn || snap.queuedTurns.length > 0),
  };
}

export function messageHasCreditInsufficientCard(msg: ProjectedSessionMessage): boolean {
  return (msg.a2uiSurfaces ?? []).some(
    (frame) =>
      'updateComponents' in frame &&
      frame.updateComponents.components.some((component) => component.component === 'credit_insufficient'),
  );
}

function sameFileIdSet(a?: readonly string[], b?: readonly string[]): boolean {
  const listA = [...(a ?? [])].sort();
  const listB = [...(b ?? [])].sort();
  if (listA.length !== listB.length) return false;
  return listA.every((id, i) => id === listB[i]);
}

/** 应用 message.committed：替换同文本与附件集合的乐观用户消息或按 seq 幂等追加（防纯附件消息去重碰撞） */
export function applyCommittedMessage(
  prev: AgentSessionDetailDto,
  msg: ProjectedSessionMessage,
): AgentSessionDetailDto {
  if (prev.messages.some((m) => m.seq === msg.seq && m.role === msg.role)) {
    return prev;
  }
  const nextMessages = [...prev.messages];
  if (msg.role === 'user') {
    const optIdx = nextMessages.findIndex(
      (m) =>
        m.role === 'user' &&
        m.seq > 1_000_000_000_000 &&
        m.content === msg.content &&
        sameFileIdSet(m.fileIds, msg.fileIds),
    );
    if (optIdx >= 0) {
      nextMessages[optIdx] = msg;
      return { ...prev, messages: nextMessages };
    }
  }
  if (msg.role === 'assistant' && messageHasCreditInsufficientCard(msg)) {
    const optIdx = nextMessages.findIndex(
      (m) => m.role === 'assistant' && m.seq > 1_000_000_000_000 && messageHasCreditInsufficientCard(m),
    );
    if (optIdx >= 0) {
      nextMessages[optIdx] = msg;
      return { ...prev, messages: nextMessages };
    }
  }
  nextMessages.push(msg);
  return { ...prev, messages: nextMessages };
}

/** 提取 web_sources 业务卡的 surfaceId，确保同 Turn 多次搜索原位覆盖去重（防堆叠多胶囊） */
function extractWebSourcesSurfaceId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const hasWebSources = frame.updateComponents.components.some((c) => c.component === 'web_sources');
  return hasWebSources ? frame.updateComponents.surfaceId : null;
}

/** 应用 a2ui.surface：挂载至最近 assistant 消息，并对 manual_reconcile / web_sources 原位覆盖去重 */
export function applyA2uiSurfaceEvent(
  prev: AgentSessionDetailDto,
  seq: number,
  card: A2UIV1Message,
): AgentSessionDetailDto {
  const nextMessages = [...prev.messages];
  const reconcileCompId = extractReconcileComponentId(card);
  if (reconcileCompId) {
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const surfaces = nextMessages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractReconcileComponentId(s) === reconcileCompId);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        nextMessages[i] = { ...nextMessages[i]!, a2uiSurfaces: nextSurfaces };
        return { ...prev, messages: nextMessages };
      }
    }
  }

  const webSourcesSid = extractWebSourcesSurfaceId(card);
  if (webSourcesSid) {
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const surfaces = nextMessages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractWebSourcesSurfaceId(s) === webSourcesSid);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        nextMessages[i] = { ...nextMessages[i]!, a2uiSurfaces: nextSurfaces };
        return { ...prev, messages: nextMessages };
      }
    }
  }

  for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
    if (nextMessages[i]!.role === 'assistant') {
      const target = nextMessages[i]!;
      nextMessages[i] = { ...target, a2uiSurfaces: [...(target.a2uiSurfaces ?? []), card] };
      return { ...prev, messages: nextMessages };
    }
  }
  nextMessages.push({
    seq,
    role: 'assistant',
    content: '',
    a2uiSurfaces: [card],
    createdAt: new Date().toISOString(),
  });
  return { ...prev, messages: nextMessages };
}

/** 应用 compliance.annotate：挂载到最近 assistant 消息 */
export function applyComplianceAnnotateEvent(
  prev: AgentSessionDetailDto,
  annotations: readonly ComplianceAnnotationItem[],
): AgentSessionDetailDto {
  if (annotations.length === 0) return prev;
  const nextMessages = [...prev.messages];
  for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
    if (nextMessages[i]!.role === 'assistant') {
      nextMessages[i] = { ...nextMessages[i]!, annotations };
      return { ...prev, messages: nextMessages };
    }
  }
  return prev;
}

/** 应用 turn.state：实时更新 activeTurn 与 queuedTurns */
export function applyTurnStateEvent(
  prev: AgentSessionDetailDto,
  payload: TurnStateEventPayload,
): AgentSessionDetailDto {
  let nextQueued = [...prev.queuedTurns];
  if (payload.removedFromQueue) {
    nextQueued = nextQueued.filter((q) => q.turnId !== payload.turnId);
  }
  if (payload.status === 'QUEUED' && payload.queuedItem) {
    const idx = nextQueued.findIndex((q) => q.turnId === payload.turnId);
    if (idx >= 0) {
      nextQueued[idx] = payload.queuedItem;
    } else {
      nextQueued.push(payload.queuedItem);
      nextQueued.sort((a, b) => a.queueOrder - b.queueOrder);
    }
  } else if (payload.status !== 'QUEUED') {
    nextQueued = nextQueued.filter((q) => q.turnId !== payload.turnId);
  }

  let nextActive: ActiveTurnViewDto | null = prev.activeTurn;
  if (
    payload.status === 'RUNNING' ||
    payload.status === 'WAITING' ||
    payload.status === 'PAUSED' ||
    payload.status === 'CANCELLING'
  ) {
    const sameTurn = prev.activeTurn?.turnId === payload.turnId;
    nextActive = {
      turnId: payload.turnId,
      threadId: payload.threadId,
      status: payload.status,
      waitKind: payload.waitKind !== undefined ? payload.waitKind : sameTurn ? prev.activeTurn!.waitKind : null,
      deadlineAt:
        payload.deadlineAt !== undefined ? payload.deadlineAt : sameTurn ? prev.activeTurn!.deadlineAt : null,
      pendingSteersCount:
        payload.pendingSteersCount !== undefined
          ? payload.pendingSteersCount
          : sameTurn
            ? prev.activeTurn!.pendingSteersCount
            : 0,
      errorCode: payload.errorCode ?? null,
    };
  } else if (
    (payload.status === 'COMPLETED' || payload.status === 'CANCELLED' || payload.status === 'FAILED') &&
    prev.activeTurn?.turnId === payload.turnId
  ) {
    nextActive = null;
  }

  return {
    ...prev,
    activeTurn: nextActive,
    queuedTurns: nextQueued,
    hasActiveRun: Boolean(nextActive || nextQueued.length > 0),
  };
}

/** 应用 card.state：原地收敛对应卡片终态（多端 100% 同步） */
export function applyCardStateEvent(
  prev: AgentSessionDetailDto,
  payload: CardStateEventPayload,
): AgentSessionDetailDto {
  let changed = false;
  const nextMessages = prev.messages.map((msg) => {
    if (!msg.a2uiSurfaces?.length) return msg;
    const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      let surfaceChanged = false;
      const nextComps = surface.updateComponents.components.map((comp) => {
        if (
          payload.cardKind === 'connector_auth' &&
          comp.component === 'connector_auth' &&
          comp.props.authRequestId === payload.refId
        ) {
          surfaceChanged = true;
          return { ...comp, props: { ...comp.props, status: payload.status } };
        }
        if (
          payload.cardKind === 'media_generation' &&
          comp.component === 'media_generation' &&
          payload.mediaPatch &&
          (comp.props.executionId === payload.refId || comp.props.approvalId === payload.refId)
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...payload.mediaPatch,
              ...(payload.mediaPatch.status !== 'AWAITING_CONFIRM' ? { canDecide: false } : {}),
            },
          };
        }
        if (
          payload.cardKind === 'lead_handoff' &&
          comp.component === 'lead_handoff' &&
          payload.leadHandoffPatch &&
          (comp.props.cardRefId === payload.refId || comp.props.handoffId === payload.refId)
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...payload.leadHandoffPatch,
              ...(payload.leadHandoffPatch.status !== 'DEGRADED' ? { canRetry: false } : {}),
            },
          };
        }
        if (
          payload.cardKind === 'desktop_execution' &&
          comp.component === 'desktop_execution' &&
          payload.desktopPatch &&
          (comp.props.executionId === payload.refId || comp.props.approvalId === payload.refId)
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...payload.desktopPatch,
              ...(payload.desktopPatch.lifecycle && payload.desktopPatch.lifecycle !== 'AWAITING_CONFIRM'
                ? { canDecide: false }
                : {}),
            },
          };
        }
        // 兜底：审批超时清扫等路径发出 cardKind='hitl_approval' 时，将匹配 approvalId 的桌面端确认卡原地收敛
        if (
          payload.cardKind === 'hitl_approval' &&
          comp.component === 'desktop_execution' &&
          comp.props.approvalId === payload.refId
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              lifecycle: payload.status === 'EXPIRED' ? 'CANCELLED' : comp.props.lifecycle,
              canDecide: false,
              ...(payload.resolvedState ? { resolvedState: payload.resolvedState } : {}),
            },
          };
        }
        // 兜底：审批超时清扫等路径发出 cardKind='hitl_approval' 时，将匹配 approvalId 的媒资确认卡原地收敛
        if (
          payload.cardKind === 'hitl_approval' &&
          comp.component === 'media_generation' &&
          comp.props.approvalId === payload.refId
        ) {
          if (payload.status === 'REJECTED' || payload.status === 'EXPIRED') {
            surfaceChanged = true;
            return {
              ...comp,
              props: {
                ...comp.props,
                status: 'CANCELLED' as const,
                canDecide: false,
                chargedPoints: 0,
                ...(typeof payload.resolvedState?.['decidedAt'] === 'string'
                  ? { resolvedAt: payload.resolvedState['decidedAt'] }
                  : {}),
              },
            };
          }
          if (payload.status === 'APPROVED' || payload.status === 'APPROVED_WITH_EDITS') {
            surfaceChanged = true;
            return {
              ...comp,
              props: {
                ...comp.props,
                status: 'GENERATING' as const,
                canDecide: false,
              },
            };
          }
        }
        if (
          (payload.cardKind === 'hitl_approval' ||
            payload.cardKind === 'temp_hire_confirm' ||
            payload.cardKind === 'kb_chunk_edit_confirm' ||
            payload.cardKind === 'system_op_confirm' ||
            payload.cardKind === 'business_profile_update') &&
          comp.component === payload.cardKind &&
          comp.props.approvalId === payload.refId &&
          payload.resolvedState
        ) {
          surfaceChanged = true;
          return { ...comp, props: { ...comp.props, resolvedState: payload.resolvedState } };
        }
        if (
          payload.cardKind === 'manual_reconcile' &&
          comp.component === 'manual_reconcile' &&
          comp.props.entryId === payload.refId &&
          payload.resolvedState
        ) {
          surfaceChanged = true;
          return { ...comp, props: { ...comp.props, resolvedState: payload.resolvedState } };
        }
        return comp;
      });
      if (!surfaceChanged) return surface;
      changed = true;
      return { ...surface, updateComponents: { ...surface.updateComponents, components: nextComps } };
    });
    return { ...msg, a2uiSurfaces: nextSurfaces };
  });

  return changed ? { ...prev, messages: nextMessages } : prev;
}

/** 应用 async_inbox.updated：仅当事件归属主线程时同步待汇总收件箱 */
export function applyAsyncInboxUpdatedEvent(
  prev: AgentSessionDetailDto,
  payload: AsyncInboxUpdatedEventPayload,
): AgentSessionDetailDto {
  if (prev.primaryThreadId && payload.threadId !== prev.primaryThreadId) {
    return prev;
  }
  const items = [...payload.items];
  return {
    ...prev,
    asyncInboxItems: items,
    asyncInboxCount: items.length,
  };
}
