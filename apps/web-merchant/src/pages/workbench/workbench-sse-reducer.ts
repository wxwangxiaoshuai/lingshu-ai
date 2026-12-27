import {
  formatConvergedResolvedState,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  type A2UIV1Message,
  type ActiveTurnViewDto,
  type AgentSessionDetailDto,
  type AgentTurnId,
  type AsyncInboxUpdatedEventPayload,
  type CardStateEventPayload,
  type ComplianceAnnotationItem,
  type HitlApprovalResolvedState,
  type KbCitationItem,
  type KbCitationsCardProps,
  type ProjectedSessionMessage,
  type SessionSnapshotPayload,
  type TurnStateEventPayload,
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

/** 提取 web_sources 业务卡的 surfaceId，确保同 Turn 多次联网原位覆盖去重 */
function extractReplaceableSurfaceId(frame: A2UIV1Message): string | null {
  if (!('updateComponents' in frame)) return null;
  const replaceable = frame.updateComponents.components.some((c) => c.component === 'web_sources');
  return replaceable ? frame.updateComponents.surfaceId : null;
}

function isKbCitationsSurface(frame: A2UIV1Message): boolean {
  return (
    'updateComponents' in frame &&
    frame.updateComponents.components.some((c) => c.component === 'kb_citations')
  );
}

/** B2-P1-04：同轮多次 kb_search 合并去重（保留有效命中，不被后续零命中/故障覆盖） */
function mergeKbCitationsSurfaces(prev: A2UIV1Message, next: A2UIV1Message): A2UIV1Message {
  if (!('updateComponents' in prev) || !('updateComponents' in next)) return next;
  const prevComp = prev.updateComponents.components.find((c) => c.component === 'kb_citations');
  const nextComp = next.updateComponents.components.find((c) => c.component === 'kb_citations');
  if (!prevComp || !nextComp) return next;
  const p = prevComp.props as unknown as KbCitationsCardProps;
  const n = nextComp.props as unknown as KbCitationsCardProps;
  const prevItems = Array.isArray(p.items) ? p.items : [];
  const nextItems = Array.isArray(n.items) ? n.items : [];
  const deduped: KbCitationItem[] = [];
  const seen = new Set<string>();
  for (const item of [...prevItems, ...nextItems]) {
    const sig = `${item.documentTitle}::${item.pageNo ?? ''}::${(item.sectionPath ?? []).join('/')}::${(item.snippet ?? item.excerptUnavailableReason ?? '').slice(0, 80)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    deduped.push(item);
    if (deduped.length >= 10) break;
  }
  const mergedQuery =
    p.querySummary && n.querySummary && p.querySummary !== n.querySummary
      ? `${p.querySummary}；${n.querySummary}`.slice(0, 120)
      : (n.querySummary ?? p.querySummary);
  let mergedStatus: KbCitationsCardProps['status'];
  if (deduped.length > 0) {
    mergedStatus = p.status === 'CITED' || n.status === 'CITED' ? 'CITED' : 'HIT_UNUSED';
  } else if (p.status === 'SEARCH_ERROR' || n.status === 'SEARCH_ERROR') {
    mergedStatus = 'SEARCH_ERROR';
  } else if (p.status === 'ZERO_HIT' || n.status === 'ZERO_HIT') {
    mergedStatus = 'ZERO_HIT';
  } else {
    mergedStatus = n.status;
  }
  const mergedProps: KbCitationsCardProps = {
    status: mergedStatus,
    ...(mergedQuery ? { querySummary: mergedQuery } : {}),
    ...(deduped.length === 0 && (n.statusMessage ?? p.statusMessage)
      ? { statusMessage: n.statusMessage ?? p.statusMessage }
      : {}),
    items: deduped,
  };
  return {
    ...prev,
    updateComponents: {
      ...prev.updateComponents,
      components: prev.updateComponents.components.map((c) =>
        c.component === 'kb_citations' ? { ...c, props: mergedProps } : c,
      ),
    },
  };
}

export type A2uiSurfaceFramePayload =
  | A2UIV1Message
  | { readonly message: A2UIV1Message; readonly turnId?: AgentTurnId | null };

/** 应用 a2ui.surface：解包 { message, turnId } 信封（兼容历史裸消息），同 turnId 挂载，并对 manual_reconcile / web_sources 去重、kb_citations 累积合并 */
export function applyA2uiSurfaceEvent(
  prev: AgentSessionDetailDto,
  seq: number,
  rawData: A2uiSurfaceFramePayload,
): AgentSessionDetailDto {
  const envelope =
    rawData && typeof rawData === 'object' && 'message' in rawData
      ? (rawData as { readonly message: A2UIV1Message; readonly turnId?: AgentTurnId | null })
      : { message: rawData as A2UIV1Message, turnId: null };
  const card = envelope.message;
  const frameTurnId = envelope.turnId ?? null;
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

  if (isKbCitationsSurface(card)) {
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const candidate = nextMessages[i]!;
      if (frameTurnId && candidate.turnId !== frameTurnId) continue;
      const surfaces = candidate.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex(isKbCitationsSurface);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = mergeKbCitationsSurfaces(surfaces[hitIdx]!, card);
        nextMessages[i] = { ...candidate, a2uiSurfaces: nextSurfaces };
        return { ...prev, messages: nextMessages };
      }
    }
  }

  const replaceableSid = extractReplaceableSurfaceId(card);
  if (replaceableSid) {
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const surfaces = nextMessages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      const hitIdx = surfaces.findIndex((s) => extractReplaceableSurfaceId(s) === replaceableSid);
      if (hitIdx >= 0) {
        const nextSurfaces = [...surfaces];
        nextSurfaces[hitIdx] = card;
        nextMessages[i] = { ...nextMessages[i]!, a2uiSurfaces: nextSurfaces };
        return { ...prev, messages: nextMessages };
      }
    }
  }

  // FR-16：通用同 surfaceId 原位更新（仅新旧均为 updateComponents 时替换；createSurface/updateDataModel 保留并追加以保全多帧协议）
  const genericSid =
    'updateComponents' in card
      ? card.updateComponents.surfaceId
      : 'updateDataModel' in card
        ? card.updateDataModel.surfaceId
        : null;
  if (genericSid) {
    for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
      const surfaces = nextMessages[i]!.a2uiSurfaces;
      if (!surfaces) continue;
      let lastMatchIdx = -1;
      for (let j = surfaces.length - 1; j >= 0; j -= 1) {
        const s = surfaces[j]!;
        const sid =
          'updateComponents' in s
            ? s.updateComponents.surfaceId
            : 'createSurface' in s
              ? s.createSurface.surfaceId
              : 'updateDataModel' in s
                ? s.updateDataModel.surfaceId
                : null;
        if (sid === genericSid) {
          lastMatchIdx = j;
          break;
        }
      }
      if (lastMatchIdx >= 0) {
        const nextSurfaces = [...surfaces];
        const prevFrame = nextSurfaces[lastMatchIdx]!;
        if ('updateComponents' in card && 'updateComponents' in prevFrame) {
          nextSurfaces[lastMatchIdx] = card;
        } else {
          nextSurfaces.push(card);
        }
        nextMessages[i] = { ...nextMessages[i]!, a2uiSurfaces: nextSurfaces };
        return { ...prev, messages: nextMessages };
      }
    }
  }

  for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
    const candidate = nextMessages[i]!;
    if (candidate.role !== 'assistant') continue;
    if (frameTurnId && candidate.turnId !== frameTurnId) continue;
    nextMessages[i] = { ...candidate, a2uiSurfaces: [...(candidate.a2uiSurfaces ?? []), card] };
    return { ...prev, messages: nextMessages };
  }
  nextMessages.push({
    seq,
    role: 'assistant',
    ...(frameTurnId ? { turnId: frameTurnId } : {}),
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
  if (payload.status === 'QUEUED' && prev.activeTurn?.turnId === payload.turnId) {
    // 审批/信号唤醒后同轮回到 QUEUED，立即清除 WAITING 态避免界面残留「等待审批」
    nextActive = {
      ...prev.activeTurn,
      status: 'QUEUED',
      waitKind: null,
      deadlineAt: null,
    };
  } else if (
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

  const hasCreditPatch =
    typeof payload.consumedCredits === 'number' || typeof payload.creditSettling === 'boolean';
  const nextMessages = prev.messages.some(
    (m) =>
      m.turnId === payload.turnId &&
      (m.turnStatus !== payload.status || hasCreditPatch),
  )
    ? prev.messages.map((m) =>
        m.turnId === payload.turnId
          ? {
              ...m,
              turnStatus: payload.status,
              ...(typeof payload.consumedCredits === 'number'
                ? { turnConsumedCredits: payload.consumedCredits }
                : {}),
              ...(typeof payload.creditSettling === 'boolean'
                ? { turnCreditSettling: payload.creditSettling }
                : {}),
            }
          : m,
      )
    : prev.messages;

  return {
    ...prev,
    messages: nextMessages,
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
        // R2-P1-2：合并 map_lead_radar 入池终态补丁（刷新/实时多端同步不复活）
        if (
          payload.cardKind === 'map_lead_radar' &&
          comp.component === 'map_lead_radar' &&
          payload.mapLeadRadarPatch &&
          comp.props.batchId === payload.refId
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              importedPoiKeys: payload.mapLeadRadarPatch.importedPoiKeys,
            },
          };
        }
        // 922：合并 desktop_asset_sync_card 桌面素材同步终态补丁
        if (
          payload.cardKind === 'desktop_asset_sync' &&
          comp.component === 'desktop_asset_sync_card' &&
          payload.desktopAssetSyncPatch &&
          (comp.props.executionId === payload.refId || comp.props.batchId === payload.refId)
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...payload.desktopAssetSyncPatch,
            },
          };
        }
        // R2-P1-2：合并 map_poi_competitor_radar 桌面端异步增强补丁
        if (
          payload.cardKind === 'map_poi_competitor_radar' &&
          comp.component === 'map_poi_competitor_radar' &&
          payload.mapPoiRadarPatch &&
          comp.props.snapshotId === payload.refId
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              ...payload.mapPoiRadarPatch,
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
          HITL_CONVERGEABLE_CARD_COMPONENTS.has(comp.component) &&
          !(comp.component === 'system_op_confirm' && comp.props.mode === 'RECEIPT') &&
          (payload.cardKind === comp.component || payload.cardKind === 'hitl_approval') &&
          comp.props.approvalId === payload.refId &&
          payload.resolvedState
        ) {
          surfaceChanged = true;
          return {
            ...comp,
            props: {
              ...comp.props,
              canDecide: false,
              resolvedState: formatConvergedResolvedState(
                comp.component,
                payload.resolvedState as unknown as HitlApprovalResolvedState,
              ),
            },
          };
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
