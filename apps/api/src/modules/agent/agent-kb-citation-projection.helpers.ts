import {
  kbDocumentRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  PLATFORM_TENANT_ID,
  type A2UIV1Message,
  type KbCitationItem,
  type KbCitationsCardProps,
  type KbDocumentId,
  type KbParentChunkId,
  type ProjectedSessionMessage,
  type TenantContext,
} from '@lingshu/shared';

export interface KbCitationSourceRef {
  readonly documentId: KbDocumentId;
  readonly chunkId?: KbParentChunkId;
  readonly documentTitle?: string;
}

export type KbCitationAccessLookup = Awaited<ReturnType<typeof kbDocumentRepository.findCitationAccessStates>>;

/** 从 kb_search 的 hits 载荷中抽取 citationKey -> { documentId, chunkId } 映射（严禁暴露给前端卡片） */
export function collectKbCitationSourcesFromHits(
  hits: unknown,
  byKey: Map<string, KbCitationSourceRef>,
): void {
  if (!Array.isArray(hits)) return;
  for (const h of hits) {
    if (!h || typeof h !== 'object') continue;
    const rec = h as Record<string, unknown>;
    const documentId =
      typeof rec['documentId'] === 'string' && rec['documentId'] ? (rec['documentId'] as KbDocumentId) : null;
    if (!documentId) continue;
    const chunkId =
      typeof rec['chunkId'] === 'string' && rec['chunkId'] ? (rec['chunkId'] as KbParentChunkId) : undefined;
    const documentTitle = typeof rec['documentTitle'] === 'string' ? rec['documentTitle'].trim() : undefined;
    const ref: KbCitationSourceRef = {
      documentId,
      ...(chunkId ? { chunkId } : {}),
      ...(documentTitle ? { documentTitle } : {}),
    };
    if (typeof rec['citationKey'] === 'string' && rec['citationKey']) {
      byKey.set(rec['citationKey'], ref);
    }
  }
}

/** 从 kb_search 的工具输出 JSON 文本中抽取引用溯源映射 */
export function collectKbCitationSourcesFromToolContent(
  content: string,
  byKey: Map<string, KbCitationSourceRef>,
): void {
  if (!content || !content.includes('"documentId"')) return;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    collectKbCitationSourcesFromHits(parsed['hits'], byKey);
  } catch {
    // 非 JSON 工具输出直接忽略
  }
}

/** 从 tool/result 事件载荷中抽取 kb_search 的引用溯源映射 */
export function collectKbCitationSourcesFromEventPayload(
  payload: Record<string, unknown>,
  byKey: Map<string, KbCitationSourceRef>,
): void {
  const dataObj = payload['data'] as Record<string, unknown> | undefined;
  if (dataObj && typeof dataObj === 'object') {
    collectKbCitationSourcesFromHits(dataObj['hits'], byKey);
  } else if (typeof payload['output'] === 'string') {
    collectKbCitationSourcesFromToolContent(payload['output'], byKey);
  } else if (typeof payload['content'] === 'string') {
    collectKbCitationSourcesFromToolContent(payload['content'], byKey);
  }
}

/** 从投影消息集合中汇总 kb_search 引用溯源映射及关联文档/切片 ID */
export function extractKbCitationRefsFromMessages(messages: readonly ProjectedSessionMessage[]): {
  readonly byKey: Map<string, KbCitationSourceRef>;
  readonly docIds: Set<KbDocumentId>;
  readonly chunkIds: Set<KbParentChunkId>;
} {
  const byKey = new Map<string, KbCitationSourceRef>();
  const docIds = new Set<KbDocumentId>();
  const chunkIds = new Set<KbParentChunkId>();
  for (const m of messages) {
    if (m.role === 'tool' && m.toolName === 'kb_search') {
      collectKbCitationSourcesFromToolContent(m.content, byKey);
    }
  }
  for (const ref of byKey.values()) {
    docIds.add(ref.documentId);
    if (ref.chunkId) chunkIds.add(ref.chunkId);
  }
  return { byKey, docIds, chunkIds };
}

function checkAssistantCitedItem(assistantText: string, item: KbCitationItem): boolean {
  const text = assistantText.trim();
  if (!text) return true;
  if (typeof item.refIndex === 'number' && text.includes(`[kb:${item.refIndex}]`)) {
    return true;
  }
  const title = item.documentTitle.trim();
  if (title.length >= 2 && text.includes(title)) return true;
  const stem = title.replace(/\.(pdf|docx?|xlsx?|pptx?|md|txt|csv)$/i, '').trim();
  if (stem.length >= 2 && text.includes(stem)) return true;
  for (const seg of item.sectionPath ?? []) {
    const s = seg.trim();
    if (s.length >= 2 && text.includes(s)) return true;
  }
  const snippet = (item.snippet ?? '').replace(/\s+/g, '');
  if (snippet.length >= 6) {
    const probeLen = Math.min(8, snippet.length);
    for (let i = 0; i + probeLen <= Math.min(snippet.length, 48); i += probeLen) {
      if (text.replace(/\s+/g, '').includes(snippet.slice(i, i + probeLen))) return true;
    }
  }
  return false;
}

/** 读路径按当前读者权限与文档/切片存活重投影 kb_citations，无权/删除/过期剥离原文并填原因，同时区分 HIT_UNUSED */
export function projectKbCitationsSurfaceForReader(
  ctx: TenantContext,
  card: A2UIV1Message,
  byKey: ReadonlyMap<string, KbCitationSourceRef>,
  accessLookup: KbCitationAccessLookup | undefined,
  nowMs: number,
  assistantTextForTurn?: string,
  turnCompleted?: boolean,
): A2UIV1Message {
  if (!('updateComponents' in card)) return card;
  let changed = false;
  const isStoreScopedRole = ctx.role === 'store_manager' || ctx.role === 'store_operator';
  const nextComps = card.updateComponents.components.map((comp) => {
    if (comp.component !== 'kb_citations') return comp;
    const props = comp.props as unknown as KbCitationsCardProps;
    const rawItems = Array.isArray(props.items) ? props.items : [];
    let nextStatus = props.status;
    if (
      nextStatus === 'CITED' &&
      rawItems.length > 0 &&
      turnCompleted &&
      assistantTextForTurn &&
      assistantTextForTurn.trim().length > 0
    ) {
      const anyUsed = rawItems.some((item) => checkAssistantCitedItem(assistantTextForTurn, item));
      if (!anyUsed) {
        nextStatus = 'HIT_UNUSED';
        changed = true;
      }
    }
    const nextItems: KbCitationItem[] = rawItems.map((item) => {
      const src = byKey.get(item.citationKey);
      if (!src || !accessLookup || (src.documentTitle && src.documentTitle !== item.documentTitle.trim())) {
        // R2-P1-01：Fail-Closed，缺溯源映射或权限查询异常时绝不透出原文 snippet
        if (!item.snippet) return item;
        changed = true;
        const { snippet: _omitted, ...rest } = item;
        return {
          ...rest,
          excerptUnavailableReason: '暂无法核验该资料访问权限，请刷新后重试',
        };
      }
      const doc = accessLookup.documents.get(src.documentId);
      const chunk = src.chunkId ? accessLookup.chunks.get(src.chunkId) : undefined;
      let unavailableReason: string | undefined;
      if (
        !doc ||
        doc.deletedAt !== null ||
        doc.kbDeletedAt !== null ||
        doc.status !== 'READY' ||
        doc.kbStatus !== 'ACTIVE'
      ) {
        unavailableReason = '该资料或片段已删除或不可用';
      } else if (
        !chunk ||
        chunk.documentId !== doc.id ||
        chunk.docVersion !== doc.activeVersion ||
        chunk.deletedAt !== null ||
        !chunk.isEnabled ||
        (doc.effectiveFrom && doc.effectiveFrom.getTime() > nowMs) ||
        (chunk.effectiveFrom && chunk.effectiveFrom.getTime() > nowMs)
      ) {
        unavailableReason = '该资料或片段已删除或不可用';
      } else if (
        (doc.expiresAt && doc.expiresAt.getTime() <= nowMs) ||
        (chunk?.expiresAt && chunk.expiresAt.getTime() <= nowMs)
      ) {
        unavailableReason = '该资料片段已过期';
      } else if (doc.storeId !== null && isStoreScopedRole && ctx.storeId !== doc.storeId) {
        unavailableReason = '当前账号无权查看该门店专属资料原文';
      }
      if (!unavailableReason) return item;
      changed = true;
      const { snippet: _omitted, ...rest } = item;
      return {
        ...rest,
        excerptUnavailableReason: unavailableReason,
      };
    });
    if (!changed) return comp;
    return {
      ...comp,
      props: {
        ...props,
        status: nextStatus,
        items: nextItems,
      },
    };
  });
  if (!changed) return card;
  return { ...card, updateComponents: { ...card.updateComponents, components: nextComps } };
}

/** 合并同轮多次 kb_search 产出的 kb_citations 卡片，避免后一次空结果或报错覆盖前一次有效命中 */
function mergeTwoKbCitationsSurfaces(prev: A2UIV1Message, next: A2UIV1Message): A2UIV1Message {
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

export function isKbCitationsSurface(card: A2UIV1Message): boolean {
  return (
    'updateComponents' in card &&
    card.updateComponents.components.some((c) => c.component === 'kb_citations')
  );
}

/** 将同一 turnId 下多条消息里的 kb_citations 合并去重为单张卡片 */
export function mergeKbCitationsAcrossTurnMessages(
  messages: readonly ProjectedSessionMessage[],
): ProjectedSessionMessage[] {
  const mergedByTurn = new Map<string, A2UIV1Message>();
  const firstMsgIdxByTurn = new Map<string, number>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (!m.turnId || !m.a2uiSurfaces?.length) continue;
    for (const s of m.a2uiSurfaces) {
      if (!isKbCitationsSurface(s)) continue;
      const existing = mergedByTurn.get(m.turnId);
      mergedByTurn.set(m.turnId, existing ? mergeTwoKbCitationsSurfaces(existing, s) : s);
      if (!existing) firstMsgIdxByTurn.set(m.turnId, i);
    }
  }
  if (mergedByTurn.size === 0) return [...messages];
  return messages.map((m, idx) => {
    if (!m.turnId || !m.a2uiSurfaces?.length || !mergedByTurn.has(m.turnId)) return m;
    // 与实时轨一致，保留首次命中位置，不把合并后的资料移动到回答末尾。
    const firstIndex =
      firstMsgIdxByTurn.get(m.turnId) === idx ? m.a2uiSurfaces.findIndex(isKbCitationsSurface) : -1;
    const merged = mergedByTurn.get(m.turnId)!;
    const nextSurfaces = m.a2uiSurfaces.flatMap((surface, index) => {
      if (!isKbCitationsSurface(surface)) return [surface];
      return index === firstIndex ? [merged] : [];
    });
    return {
      ...m,
      a2uiSurfaces: nextSurfaces,
    };
  });
}

/** R2-P1-02：对租户表未命中的 docId，若租户挂载了平台共享知识库，则按 PLATFORM_TENANT_ID 补查挂载文档与切片存活状态 */
export async function resolveKbCitationAccessWithPlatformFallback(
  db: LingShuDb,
  kbCitationAccess: KbCitationAccessLookup | undefined,
  mountedPlatformKbIds: readonly string[],
  kbCitationDocIds: ReadonlySet<KbDocumentId>,
  kbCitationChunkIds: ReadonlySet<KbParentChunkId>,
): Promise<KbCitationAccessLookup | undefined> {
  if (!kbCitationAccess || mountedPlatformKbIds.length === 0 || kbCitationDocIds.size === 0) {
    return kbCitationAccess;
  }
  const missingDocIds = [...kbCitationDocIds].filter((id) => !kbCitationAccess.documents.has(id));
  if (missingDocIds.length === 0) {
    return kbCitationAccess;
  }
  const mountedSet = new Set<string>(mountedPlatformKbIds);
  const platformAccess = await withTenantTransaction(db, PLATFORM_TENANT_ID, (ptx) =>
    kbDocumentRepository.findCitationAccessStates(ptx, PLATFORM_TENANT_ID, missingDocIds, [
      ...kbCitationChunkIds,
    ]),
  ).catch(() => undefined);
  if (!platformAccess) {
    return kbCitationAccess;
  }
  const mergedDocs = new Map(kbCitationAccess.documents);
  for (const [docId, docState] of platformAccess.documents.entries()) {
    if (mountedSet.has(docState.kbId)) {
      mergedDocs.set(docId, { ...docState, storeId: null });
    }
  }
  const mergedChunks = new Map(kbCitationAccess.chunks);
  for (const [chunkId, chunkState] of platformAccess.chunks.entries()) {
    mergedChunks.set(chunkId, chunkState);
  }
  return { documents: mergedDocs, chunks: mergedChunks };
}
