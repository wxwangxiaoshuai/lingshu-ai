import { redactInviteSecretsInText } from '@lingshu/shared';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentRunRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  capabilityAuthRequestRepository,
  findAssetsByIds,
  hitlApprovalRepository,
  kbDocumentRepository,
  kbRepository,
  modelAsyncJobRepository,
  teamInviteRepository,
  tenantAgentMemoryRepository,
  toLingshuSessionEvent,
  withTenantTransaction,
  type AgentEventRow,
  type AgentLedgerEntryRow,
  type AgentSessionRow,
  type AgentTurnRow,
  type HitlApprovalRow,
  type LingShuDb,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import {
  AGENT_HANDS_BIZ_TYPE,
  isSpilledPayloadRef,
  projectDisplayMessages,
  type LingshuSessionEvent,
} from '@lingshu/agent-runtime';
import {
  AGENT_SSE_INVARIANTS,
  extractInviteTokensFromSurface,
  formatConvergedResolvedState,
  HITL_CONVERGEABLE_CARD_COMPONENTS,
  inferModalityFromMime,
  PLATFORM_TENANT_ID,
  projectInviteSecretsForReader,
  projectInviteSurface,
  type A2UIV1Message,
  type ActiveTurnViewDto,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type AssetId,
  type AsyncInboxItem,
  type CommittedSseFrame,
  type FileId,
  type HitlApprovalId,
  type HitlEditDiff,
  type KbCitationItem,
  type KbCitationsCardProps,
  type KbDocumentId,
  type KbParentChunkId,
  type ProjectedMessageAttachment,
  type ProjectedMessageSelectedAsset,
  type ProjectedSessionMessage,
  type QueuedTurnViewDto,
  type SessionHistoryPageDto,
  type SessionId,
  type SessionSnapshotPayload,
  type TeamInviteId,
  type TenantAgentMemoryId,
  type TenantContext,
  type TurnInputSegment,
} from '@lingshu/shared';
import {
  evaluateCanDecideApproval,
  resolveAgentDisplayNames,
  type AgentDisplayNameLookup,
} from './agent-projection.helpers.js';
import {
  extractChargedPointsFromJob,
  extractMediaOutputAssetsFromJob,
} from './agent-media-cancel.service.js';

/** 判断当前请求用户是否有权操作某条 Turn / 异常核实卡（与 assertTurnOperatorPermission 严格一致） */
export function evaluateCanOperateTurn(input: {
  readonly ctx: TenantContext;
  readonly turnTriggeredBy: string | undefined;
  readonly session: AgentSessionRow;
  readonly personalOnly: boolean;
}): boolean {
  const { ctx, turnTriggeredBy, session, personalOnly } = input;
  const isOwnerOfTurn = Boolean(turnTriggeredBy) && ctx.userId === turnTriggeredBy;
  if (session.visibilityScope === 'PRIVATE' || personalOnly) {
    return isOwnerOfTurn;
  }
  if (isOwnerOfTurn) return true;
  if (ctx.role === 'tenant_owner') return true;
  if (ctx.role === 'store_manager' && session.storeId && ctx.storeId === session.storeId) return true;
  return false;
}

/** 将 agent_turns 排队行投影为前端 QueuedTurnViewDto */
export function toQueuedTurnViewDto(turn: AgentTurnRow, editable: boolean): QueuedTurnViewDto {
  const segments = (turn.inputSegmentsJson ?? []) as readonly TurnInputSegment[];
  const texts: string[] = [];
  const fileSet = new Set<FileId>();
  for (const seg of segments) {
    if (seg.content) texts.push(seg.content);
    for (const fid of seg.fileIds ?? []) fileSet.add(fid);
  }
  const fileIds = [...fileSet];
  const rawAssetIds = (turn.executionOptionsJson as Record<string, unknown> | null)?.selectedAssetIds;
  const selectedAssetIds = Array.isArray(rawAssetIds)
    ? ([...new Set(rawAssetIds.filter((id): id is AssetId => typeof id === 'string'))] as AssetId[])
    : [];
  return {
    turnId: turn.id as AgentTurnId,
    threadId: turn.threadId as AgentThreadId,
    queueOrder: Number(turn.queueOrder),
    text: redactInviteSecretsInText(texts.join('\n')),
    fileCount: fileIds.length,
    fileIds,
    ...(selectedAssetIds.length > 0
      ? { selectedAssetCount: selectedAssetIds.length, selectedAssetIds }
      : {}),
    editable,
    createdAt: turn.createdAt.toISOString(),
  };
}

/** 回放态合并：按 DB 最新终态覆写 connector_auth / hitl_approval / temp_hire_confirm / manual_reconcile */
export function mergeReplayCardStates(input: {
  readonly ctx: TenantContext;
  readonly session: AgentSessionRow;
  readonly rawMessages: readonly ProjectedSessionMessage[];
  readonly authStatusMap: ReadonlyMap<string, string>;
  readonly approvals: readonly HitlApprovalRow[];
  readonly reconcileEntries: readonly AgentLedgerEntryRow[];
  readonly turnTriggeredByMap: ReadonlyMap<string, string>;
  readonly userNames: ReadonlyMap<string, string>;
  readonly personalMemoryDeletedAtMap?: ReadonlyMap<string, string>;
  readonly mediaLedgerById?: ReadonlyMap<string, AgentLedgerEntryRow>;
  readonly mediaJobByBizRef?: ReadonlyMap<string, ModelAsyncJobRow>;
}): ProjectedSessionMessage[] {
  const {
    ctx,
    session,
    rawMessages,
    authStatusMap,
    approvals,
    reconcileEntries,
    turnTriggeredByMap,
    userNames,
    personalMemoryDeletedAtMap,
    mediaLedgerById,
    mediaJobByBizRef,
  } = input;
  const approvalById = new Map(approvals.map((a) => [a.id, a]));
  const reconcileById = new Map(reconcileEntries.map((r) => [r.id, r]));
  const nowMs = Date.now();

  return rawMessages.map((msg) => {
    if (!msg.a2uiSurfaces?.length) return msg;
    const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      const nextComps = surface.updateComponents.components.map((comp) => {
        if (comp.component === 'connector_auth') {
          const reqId = typeof comp.props.authRequestId === 'string' ? comp.props.authRequestId : '';
          const latestStatus = authStatusMap.get(reqId);
          if (!latestStatus || latestStatus === comp.props.status) return comp;
          return { ...comp, props: { ...comp.props, status: latestStatus } };
        }
        if (comp.component === 'personal_memory_notice') {
          const memoryId = typeof comp.props.memoryId === 'string' ? comp.props.memoryId : '';
          const undoneAt = personalMemoryDeletedAtMap?.get(memoryId);
          if (!undoneAt) return comp;
          return {
            ...comp,
            props: {
              ...comp.props,
              resolvedState: { status: 'UNDONE', undoneAt },
            },
          };
        }
        if (HITL_CONVERGEABLE_CARD_COMPONENTS.has(comp.component)) {
          // 回执只用审批编号定位原卡，不再参与审批决策
          if (comp.component === 'system_op_confirm' && comp.props.mode === 'RECEIPT') {
            return comp;
          }
          const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
          const approvalRow = approvalById.get(approvalId);
          if (!approvalRow) return comp;
          const effectiveStatus =
            approvalRow.status === 'PENDING' && approvalRow.expiresAt.getTime() <= nowMs
              ? 'EXPIRED'
              : approvalRow.status;
          const decisionCheck = evaluateCanDecideApproval(ctx, approvalRow, nowMs);
          if (effectiveStatus === 'PENDING') {
            return {
              ...comp,
              props: {
                ...comp.props,
                canDecide: decisionCheck.canDecide,
                ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              },
            };
          }
          const resolvedObj = {
            status: effectiveStatus,
            decidedByName: approvalRow.decidedBy ? (userNames.get(approvalRow.decidedBy) ?? '企业成员') : null,
            decidedAt: approvalRow.decidedAt ? approvalRow.decidedAt.toISOString() : null,
            decisionReason: approvalRow.decisionReason ?? null,
            editDiff: (approvalRow.editDiff as HitlEditDiff | null) ?? null,
          };
          const desktopLifecycleOverride =
            comp.component === 'desktop_execution' &&
            comp.props.lifecycle === 'AWAITING_CONFIRM' &&
            (effectiveStatus === 'REJECTED' || effectiveStatus === 'EXPIRED')
              ? { lifecycle: 'CANCELLED' }
              : {};
          return {
            ...comp,
            props: {
              ...comp.props,
              ...desktopLifecycleOverride,
              canDecide: false,
              ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              resolvedState: formatConvergedResolvedState(comp.component, resolvedObj),
            },
          };
        }
        if (comp.component === 'manual_reconcile') {
          const entryId = typeof comp.props.entryId === 'string' ? comp.props.entryId : '';
          const turnId = typeof comp.props.turnId === 'string' ? comp.props.turnId : '';
          const personalOnly = comp.props.personalOnly === true;
          const canDecide = evaluateCanOperateTurn({
            ctx,
            turnTriggeredBy: turnTriggeredByMap.get(turnId),
            session,
            personalOnly,
          });
          const ledger = reconcileById.get(entryId);
          const resultObj = (ledger?.resultJson ?? null) as Record<string, unknown> | null;
          const decisionRaw = resultObj?.['reconcileDecision'];
          let resolvedState = comp.props.resolvedState as Record<string, unknown> | undefined;
          if (
            decisionRaw === 'CONFIRMED_DONE' ||
            decisionRaw === 'RETRY' ||
            decisionRaw === 'ABORT' ||
            decisionRaw === 'EXPIRED'
          ) {
            const decidedById = typeof resultObj?.['reconcileDecidedBy'] === 'string'
              ? resultObj['reconcileDecidedBy']
              : null;
            const decidedAt =
              typeof resultObj?.['reconcileDecidedAt'] === 'string'
                ? resultObj['reconcileDecidedAt']
                : ledger!.updatedAt.toISOString();
            const note = typeof resultObj?.['reconcileNote'] === 'string' ? resultObj['reconcileNote'] : undefined;
            resolvedState = {
              decision: decisionRaw,
              ...(decidedById ? { decidedByName: userNames.get(decidedById) ?? '企业成员' } : {}),
              decidedAt,
              ...(note ? { note } : {}),
            };
          } else if (ledger && ledger.status !== 'NEEDS_RECONCILE' && !resolvedState) {
            const fallbackDecision =
              ledger.status === 'COMPLETED' ? 'CONFIRMED_DONE' : ledger.status === 'DISPATCHED' ? 'RETRY' : 'ABORT';
            resolvedState = {
              decision: fallbackDecision,
              decidedAt: ledger.updatedAt.toISOString(),
            };
          }
          return {
            ...comp,
            props: {
              ...comp.props,
              canDecide,
              ...(resolvedState ? { resolvedState } : {}),
            },
          };
        }
        if (comp.component === 'media_generation') {
          const execId = typeof comp.props.executionId === 'string' ? comp.props.executionId : '';
          const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
          const job = execId ? mediaJobByBizRef?.get(execId) : undefined;
          if (job) {
            const mappedStatus =
              job.status === 'SUCCEEDED'
                ? 'COMPLETED'
                : job.status === 'CANCELLED'
                  ? 'CANCELLED'
                  : job.status === 'FAILED' || job.status === 'TIMEOUT'
                    ? 'FAILED'
                    : 'GENERATING';
            const outputAssets = extractMediaOutputAssetsFromJob(job);
            const chargedPoints = extractChargedPointsFromJob(job);
            return {
              ...comp,
              props: {
                ...comp.props,
                status: mappedStatus,
                canDecide: false,
                ...(outputAssets.length > 0 ? { outputAssets } : {}),
                ...(chargedPoints !== undefined ? { chargedPoints } : {}),
                ...(mappedStatus === 'FAILED'
                  ? {
                      errorReason:
                        job.errorMessage && /[\u4e00-\u9fa5]/.test(job.errorMessage)
                          ? job.errorMessage.slice(0, 200)
                          : '素材生成未成功完成，未扣除积分，请稍后重试',
                    }
                  : {}),
                ...(job.finishedAt ? { resolvedAt: job.finishedAt.toISOString() } : {}),
              },
            };
          }
          const ledger = execId ? mediaLedgerById?.get(execId) : undefined;
          if (ledger) {
            const mappedLedgerStatus =
              ledger.status === 'COMPLETED'
                ? 'COMPLETED'
                : ledger.status === 'CANCELLED'
                  ? 'CANCELLED'
                  : ledger.status === 'FAILED'
                    ? 'FAILED'
                    : 'GENERATING';
            return {
              ...comp,
              props: {
                ...comp.props,
                status: mappedLedgerStatus,
                canDecide: false,
              },
            };
          }
          const approvalRow = approvalId ? approvalById.get(approvalId) : undefined;
          if (approvalRow) {
            const effectiveStatus =
              approvalRow.status === 'PENDING' && approvalRow.expiresAt.getTime() <= nowMs
                ? 'EXPIRED'
                : approvalRow.status;
            if (effectiveStatus === 'REJECTED' || effectiveStatus === 'EXPIRED') {
              return { ...comp, props: { ...comp.props, status: 'CANCELLED', canDecide: false } };
            }
            // R1 窗口期兜底：审批已通过但 executionId 尚未落盘时，展示 GENERATING 且禁用审批按钮
            if (effectiveStatus === 'APPROVED' || effectiveStatus === 'APPROVED_WITH_EDITS') {
              return { ...comp, props: { ...comp.props, status: 'GENERATING', canDecide: false } };
            }
            const decisionCheck = evaluateCanDecideApproval(ctx, approvalRow, nowMs);
            return {
              ...comp,
              props: {
                ...comp.props,
                canDecide: decisionCheck.canDecide,
                ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              },
            };
          }
          return comp;
        }
        return comp;
      });
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComps },
      };
    });
    return { ...msg, a2uiSurfaces: nextSurfaces };
  });
}

/** 为实时 SSE a2ui.surface 帧中的 manual_reconcile 卡片注入当前连接用户的单卡 canDecide（P0-2） */
function enrichRealtimeA2uiSurface(
  card: A2UIV1Message,
  ctx: TenantContext,
  session: AgentSessionRow,
  turnTriggeredByMap: ReadonlyMap<string, string>,
): A2UIV1Message {
  if (!('updateComponents' in card)) return card;
  let changed = false;
  const nextComps = card.updateComponents.components.map((comp) => {
    if (comp.component !== 'manual_reconcile') return comp;
    changed = true;
    const turnId = typeof comp.props.turnId === 'string' ? comp.props.turnId : '';
    const personalOnly = comp.props.personalOnly === true;
    const canDecide = evaluateCanOperateTurn({
      ctx,
      turnTriggeredBy: turnTriggeredByMap.get(turnId),
      session,
      personalOnly,
    });
    return { ...comp, props: { ...comp.props, canDecide } };
  });
  if (!changed) return card;
  return { ...card, updateComponents: { ...card.updateComponents, components: nextComps } };
}

/** 为实时 SSE plugin:lingshu/hitl-suspended 卡片按当前实时读者重算 canDecide/cannotDecideReason */
function enrichRealtimeHitlCardForReader(
  card: A2UIV1Message,
  ctx: TenantContext,
  approvalById: ReadonlyMap<string, HitlApprovalRow>,
  nowMs: number,
): A2UIV1Message {
  if (!('updateComponents' in card)) return card;
  let changed = false;
  const nextComps = card.updateComponents.components.map((comp) => {
    const approvalId = typeof comp.props['approvalId'] === 'string' ? comp.props['approvalId'] : '';
    const row = approvalId ? approvalById.get(approvalId) : undefined;
    if (!row) return comp;
    changed = true;
    const check = evaluateCanDecideApproval(ctx, row, nowMs);
    return {
      ...comp,
      props: {
        ...comp.props,
        canDecide: check.canDecide,
        ...(check.reason ? { cannotDecideReason: check.reason } : { cannotDecideReason: undefined }),
      },
    };
  });
  if (!changed) return card;
  return { ...card, updateComponents: { ...card.updateComponents, components: nextComps } };
}

interface KbCitationSourceRef {
  readonly documentId: KbDocumentId;
  readonly chunkId?: KbParentChunkId;
  readonly documentTitle?: string;
}

type KbCitationAccessLookup = Awaited<ReturnType<typeof kbDocumentRepository.findCitationAccessStates>>;

/** 从 kb_search 的 tool/result 文本或载荷中抽取 citationKey -> { documentId, chunkId } 映射（严禁暴露给前端卡片） */
function collectKbCitationSourcesFromHits(
  hits: unknown,
  byKey: Map<string, KbCitationSourceRef>,
): void {
  if (!Array.isArray(hits)) return;
  for (const h of hits) {
    if (!h || typeof h !== 'object') continue;
    const rec = h as Record<string, unknown>;
    const documentId = typeof rec['documentId'] === 'string' && rec['documentId'] ? (rec['documentId'] as KbDocumentId) : null;
    if (!documentId) continue;
    const chunkId = typeof rec['chunkId'] === 'string' && rec['chunkId'] ? (rec['chunkId'] as KbParentChunkId) : undefined;
    const documentTitle = typeof rec['documentTitle'] === 'string' ? rec['documentTitle'].trim() : undefined;
    const ref: KbCitationSourceRef = { documentId, ...(chunkId ? { chunkId } : {}), ...(documentTitle ? { documentTitle } : {}) };
    if (typeof rec['citationKey'] === 'string' && rec['citationKey']) {
      byKey.set(rec['citationKey'], ref);
    }
  }
}

function collectKbCitationSourcesFromToolContent(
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
function projectKbCitationsSurfaceForReader(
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
      if (!doc || doc.deletedAt !== null || doc.kbDeletedAt !== null || doc.status !== 'READY' || doc.kbStatus !== 'ACTIVE') {
        unavailableReason = '该资料或片段已删除或不可用';
      } else if (!chunk || chunk.documentId !== doc.id || chunk.docVersion !== doc.activeVersion || chunk.deletedAt !== null || !chunk.isEnabled || (doc.effectiveFrom && doc.effectiveFrom.getTime() > nowMs) || (chunk.effectiveFrom && chunk.effectiveFrom.getTime() > nowMs)) {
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

function isKbCitationsSurface(card: A2UIV1Message): boolean {
  return (
    'updateComponents' in card &&
    card.updateComponents.components.some((c) => c.component === 'kb_citations')
  );
}

/** 将同一 turnId 下多条消息里的 kb_citations 合并去重为单张卡片 */
function mergeKbCitationsAcrossTurnMessages(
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
    const firstIndex = firstMsgIdxByTurn.get(m.turnId) === idx
      ? m.a2uiSurfaces.findIndex(isKbCitationsSurface) : -1;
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

/** 将单条 PG agent_events 行映射为 0..N 条前端消费的事实轨 SSE 帧 */
function mapDurableEventToSseFrames(
  row: AgentEventRow,
  payload: Record<string, unknown>,
  ctx: TenantContext,
  session: AgentSessionRow,
  turnTriggeredByMap: ReadonlyMap<string, string>,
  sessionTokens: readonly string[] = [],
  tokenToInviteId?: ReadonlyMap<string, TeamInviteId>,
  approvalById?: ReadonlyMap<string, HitlApprovalRow>,
  terminalCreditsByTurnId?: ReadonlyMap<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>,
  kbCitationCtx?: {
    readonly byKey: ReadonlyMap<string, KbCitationSourceRef>;
    readonly accessLookup?: KbCitationAccessLookup;
    readonly nowMs: number;
  },
): CommittedSseFrame[] {
  function projectCard(rawCard: A2UIV1Message) {
    let enriched = projectInviteSurface(
      ctx,
      enrichRealtimeA2uiSurface(rawCard, ctx, session, turnTriggeredByMap),
      tokenToInviteId,
    );
    if (isKbCitationsSurface(enriched)) {
      enriched = projectKbCitationsSurfaceForReader(
        ctx,
        enriched,
        kbCitationCtx?.byKey ?? new Map(),
        kbCitationCtx?.accessLookup,
        kbCitationCtx?.nowMs ?? Date.now(),
      );
    }
    return enriched;
  }
  const seq = row.seq;
  const frameTurnId = (row.turnId as AgentTurnId | null) ?? null;
  if (row.eventType === 'user/message' || row.eventType === 'assistant/message') {
    const projected = projectDisplayMessages([
      {
        type: row.eventType as LingshuSessionEvent['type'],
        seq,
        time: row.createdAt.getTime(),
        ...(frameTurnId ? { turnId: frameTurnId } : {}),
        data: payload,
      },
    ]);
    const msg = projected[0];
    if (!msg) return [];
    const redacted = {
      ...projectInviteSecretsForReader(ctx, msg, sessionTokens, tokenToInviteId),
      a2uiSurfaces: msg.a2uiSurfaces?.map(projectCard),
    };
    const creditSummary = frameTurnId ? terminalCreditsByTurnId?.get(frameTurnId) : undefined;
    return [
      {
        seq,
        event: 'message.committed',
        data: creditSummary
          ? {
              ...redacted,
              turnConsumedCredits: creditSummary.consumedCredits,
              turnCreditSettling: creditSummary.hasUnsettledRun,
            }
          : redacted,
      },
    ];
  }
  if (row.eventType === 'a2ui/surface') {
    const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as
      | A2UIV1Message
      | undefined;
    if (!rawCard) return [];
    const enriched = projectCard(rawCard);
    return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
  }
  if (row.eventType === 'plugin:lingshu/hitl-suspended' || row.eventType === 'plugin:lingshu/auth-suspended') {
    const rawCard = payload['a2uiCard'] as A2UIV1Message | undefined;
    if (!rawCard) return [];
    const enriched =
      row.eventType === 'plugin:lingshu/hitl-suspended' && approvalById
        ? enrichRealtimeHitlCardForReader(rawCard, ctx, approvalById, Date.now())
        : rawCard;
    return [{ seq, event: 'a2ui.surface', data: { message: enriched, turnId: frameTurnId } }];
  }
  if (row.eventType === 'plugin:lingshu/compliance-annotate') {
    const annotations = Array.isArray(payload['annotations']) ? payload['annotations'] : [];
    return annotations.length > 0 ? [{ seq, event: 'compliance.annotate', data: { annotations } }] : [];
  }
  if (row.eventType === 'async_inbox/updated') {
    return [{ seq, event: 'async_inbox.updated', data: payload }];
  }
  if (row.eventType === 'turn/state_changed') {
    const tid = typeof payload['turnId'] === 'string' ? payload['turnId'] : frameTurnId;
    const creditSummary = tid ? terminalCreditsByTurnId?.get(tid) : undefined;
    const queued = payload['queuedItem'];
    if (queued && typeof queued === 'object' && 'text' in queued && typeof queued.text === 'string') {
      payload['queuedItem'] = { ...queued, text: redactInviteSecretsInText(queued.text, sessionTokens) };
    }
    const enrichedPayload = creditSummary
      ? {
          ...payload,
          consumedCredits: creditSummary.consumedCredits,
          creditSettling: creditSummary.hasUnsettledRun,
        }
      : payload;
    return [{ seq, event: 'turn.state', data: enrichedPayload }];
  }
  if (row.eventType === 'card/state_updated') {
    return [{ seq, event: 'card.state', data: payload }];
  }
  if (row.eventType === 'turn/error') {
    return [{ seq, event: 'error', data: payload }];
  }
  return [];
}

/** 共享 Session 窗口快照、向上分页与 SSE 事实流投影服务（同时服务 GET /sessions/:id、/messages、/stream） */
export function createAgentSessionSnapshotService(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
}) {
  async function resolveSpilledRows(
    tenantId: TenantContext['tenantId'],
    rows: readonly AgentEventRow[],
  ): Promise<Array<{ readonly row: AgentEventRow; readonly payload: Record<string, unknown> }>> {
    const out: Array<{ readonly row: AgentEventRow; readonly payload: Record<string, unknown> }> = [];
    for (const row of rows) {
      const raw = row.payloadJson ?? {};
      const payload = isSpilledPayloadRef(raw)
        ? (JSON.parse((await deps.fileQueryPort.getObjectBuffer(tenantId, raw.fileId)).buffer.toString('utf8')) as Record<string, unknown>)
        : raw;
      out.push({ row, payload });
    }
    return out;
  }

  async function projectWindowMessages(
    ctx: TenantContext,
    session: AgentSessionRow,
    rows: readonly AgentEventRow[],
  ): Promise<{
    readonly messages: ProjectedSessionMessage[];
    readonly lookup: AgentDisplayNameLookup;
    readonly hasPendingApproval: boolean;
  }> {
    const sessionId = session.id as SessionId;
    const resolved = await resolveSpilledRows(ctx.tenantId, rows);
    const lingshuEvents: LingshuSessionEvent[] = resolved.map(({ row, payload }) => ({
      ...toLingshuSessionEvent(row),
      type: row.eventType as LingshuSessionEvent['type'],
      data: payload,
    }));
    const rawMessages = projectDisplayMessages(
      lingshuEvents.filter((evt) => evt.type !== 'attachment/materialized'),
    );

    // 批量回填历史用户消息附件与直选企业素材的人类可读元信息（各自单次 IN 查询，零 N+1）
    const allFileIds = [
      ...new Set(rawMessages.flatMap((m) => (m.role === 'user' && m.fileIds?.length ? m.fileIds : []))),
    ];
    const allSelectedAssetIds = [
      ...new Set(
        rawMessages.flatMap((m) => (m.role === 'user' && m.selectedAssetIds?.length ? m.selectedAssetIds : [])),
      ),
    ];
    const fileInfoById = new Map<FileId, ProjectedMessageAttachment>();
    if (allFileIds.length > 0 && deps.fileQueryPort) {
      const confirmed = deps.fileQueryPort.getConfirmedFilesBatch
        ? await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, allFileIds, ctx).catch(() => [])
        : (
            await Promise.all(
              allFileIds.map((fid) => deps.fileQueryPort!.getConfirmedFile(ctx.tenantId, fid, {actor:ctx}).catch(() => null)),
            )
          ).filter((x): x is NonNullable<typeof x> => Boolean(x));
      for (const f of confirmed) {
        fileInfoById.set(f.fileId, {
          fileId: f.fileId,
          fileName: f.originalFileName,
          mimeType: f.mimeType,
          modality: inferModalityFromMime(f.mimeType),
          sizeBytes: f.sizeBytes,
        });
      }
    }
    const assetInfoById = new Map<AssetId, ProjectedMessageSelectedAsset>();
    if (allSelectedAssetIds.length > 0) {
      const sessionStoreId = session.storeId ?? null;
      const assetRows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        findAssetsByIds(tx, ctx.tenantId, allSelectedAssetIds),
      ).catch(() => []);
      for (const row of assetRows) {
        const assetId = row.id as AssetId;
        const outOfStore = Boolean(sessionStoreId && row.scope === 'STORE_ONLY' && row.storeId !== sessionStoreId);
        if (outOfStore || row.status !== 'ACTIVE') {
          assetInfoById.set(assetId, {
            assetId,
            title: '已移除素材',
            mediaType: row.mediaType,
            light: 'UNCHECKED',
            unavailableReason: 'DELETED',
          });
        } else if (row.light === 'BLOCKED') {
          assetInfoById.set(assetId, {
            assetId,
            title: '已下线素材',
            mediaType: row.mediaType,
            light: 'BLOCKED',
            unavailableReason: 'BLOCKED',
          });
        } else {
          assetInfoById.set(assetId, {
            assetId,
            title: row.title,
            mediaType: row.mediaType,
            light: row.light,
          });
        }
      }
    }
    const enrichedRawMessages: ProjectedSessionMessage[] =
      allFileIds.length > 0 || allSelectedAssetIds.length > 0
        ? rawMessages.map((m) => {
            if (m.role !== 'user') return m;
            let next = m;
            if (m.fileIds?.length) {
              const attachments: ProjectedMessageAttachment[] = m.fileIds.map(
                (fid) =>
                  fileInfoById.get(fid) ?? {
                    fileId: fid,
                    fileName: '已失效附件',
                    mimeType: 'application/octet-stream',
                    modality: null,
                    sizeBytes: 0,
                    expired: true,
                  },
              );
              next = { ...next, attachments };
            }
            if (m.selectedAssetIds?.length) {
              const selectedAssets: ProjectedMessageSelectedAsset[] = m.selectedAssetIds.map(
                (aid) =>
                  assetInfoById.get(aid) ?? {
                    assetId: aid,
                    title: '已移除素材',
                    mediaType: 'IMAGE',
                    light: 'UNCHECKED',
                    unavailableReason: 'DELETED',
                  },
              );
              next = { ...next, selectedAssets };
            }
            return next;
          })
        : rawMessages;

    const kbCitationByKey = new Map<string, KbCitationSourceRef>();
    const kbCitationDocIds = new Set<KbDocumentId>();
    const kbCitationChunkIds = new Set<KbParentChunkId>();
    for (const m of enrichedRawMessages) {
      if (m.role === 'tool' && m.toolName === 'kb_search') {
        collectKbCitationSourcesFromToolContent(m.content, kbCitationByKey);
      }
    }
    for (const ref of kbCitationByKey.values()) {
      kbCitationDocIds.add(ref.documentId);
      if (ref.chunkId) kbCitationChunkIds.add(ref.chunkId);
    }

    const {
      authRequests,
      sessionApprovals,
      reconcileEntries,
      turnsForCards,
      turnCreditSummaryByTurnId,
      kbCitationAccess,
      mountedPlatformKbIds,
      personalMemoryDeletedAtMap,
      mediaLedgerById,
      mediaJobByBizRef,
      tenantInvites,
    } = await withTenantTransaction(
      deps.db,
      ctx.tenantId,
      async (tx) => {
        const [auths, approvals, reconciles, invites] = await Promise.all([
          capabilityAuthRequestRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          hitlApprovalRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          agentLedgerRepository.listReconcileEntriesBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          teamInviteRepository.listRedactionKeys(tx, ctx.tenantId),
        ]);
        const turnIds = new Set<AgentTurnId>();
        const referencedApprovalIds = new Set<HitlApprovalId>();
        const referencedMemoryIds = new Set<TenantAgentMemoryId>();
        const mediaExecutionIds = new Set<AgentLedgerEntryId>();
        for (const r of reconciles) turnIds.add(r.turnId as AgentTurnId);
        for (const m of rawMessages) {
          if (m.turnId) turnIds.add(m.turnId);
          for (const s of m.a2uiSurfaces ?? []) {
            if (!('updateComponents' in s)) continue;
            for (const c of s.updateComponents.components) {
              if (c.component === 'manual_reconcile' && typeof c.props.turnId === 'string') {
                turnIds.add(c.props.turnId as AgentTurnId);
              }
              if (c.component === 'personal_memory_notice' && typeof c.props.memoryId === 'string' && c.props.memoryId) {
                referencedMemoryIds.add(c.props.memoryId as TenantAgentMemoryId);
              }
              if (c.component === 'media_generation') {
                if (typeof c.props.executionId === 'string' && c.props.executionId) {
                  mediaExecutionIds.add(c.props.executionId as AgentLedgerEntryId);
                }
                if (typeof c.props.approvalId === 'string' && c.props.approvalId.startsWith('hitl_')) {
                  referencedApprovalIds.add(c.props.approvalId as HitlApprovalId);
                }
              }
              if (
                HITL_CONVERGEABLE_CARD_COMPONENTS.has(c.component) &&
                !(c.component === 'system_op_confirm' && c.props.mode === 'RECEIPT') &&
                typeof c.props.approvalId === 'string' &&
                c.props.approvalId.startsWith('hitl_')
              ) {
                referencedApprovalIds.add(c.props.approvalId as HitlApprovalId);
              }
            }
          }
        }
        // F-04：扫描窗口消息中跨会话引用的审批卡（如总管家 sys_approval_list 渲染的他会话待审批单），批量水合最新终态
        const existingApprovalIds = new Set(approvals.map((a) => a.id));
        const extraApprovalIds = [...referencedApprovalIds].filter((id) => !existingApprovalIds.has(id));
        const [turns, turnCreditsSummaryMap, kbAccess, mountedPlatformKbIds, crossSessionApprovals, personalMemories, mediaLedgers, mediaJobs] =
          await Promise.all([
            agentTurnRepository.findByIds(tx, ctx.tenantId, [...turnIds]),
            turnIds.size > 0
              ? agentRunRepository
                  .summarizeCreditsByTurnIds(tx, ctx.tenantId, [...turnIds])
                  .catch(() => new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>())
              : Promise.resolve(new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>()),
            kbCitationDocIds.size > 0
              ? kbDocumentRepository
                  .findCitationAccessStates(tx, ctx.tenantId, [...kbCitationDocIds], [...kbCitationChunkIds])
                  .catch(() => undefined)
              : Promise.resolve(undefined),
            kbCitationDocIds.size > 0
              ? kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId).catch(() => [])
              : Promise.resolve([]),
            extraApprovalIds.length > 0
              ? hitlApprovalRepository.findByIds(tx, ctx.tenantId, extraApprovalIds).catch(() => [])
              : Promise.resolve([]),
            referencedMemoryIds.size > 0
              ? tenantAgentMemoryRepository.listByIdsIncludeDeleted(tx, ctx.tenantId, [...referencedMemoryIds]).catch(() => [])
              : Promise.resolve([]),
            mediaExecutionIds.size > 0
              ? agentLedgerRepository.findByIds(tx, ctx.tenantId, [...mediaExecutionIds]).catch(() => [])
              : Promise.resolve([]),
            mediaExecutionIds.size > 0
              ? modelAsyncJobRepository
                  .findByBizRefs(tx, ctx.tenantId, AGENT_HANDS_BIZ_TYPE, [...mediaExecutionIds])
                  .catch(() => [])
              : Promise.resolve([]),
          ]);
        const deletedMap = new Map<string, string>();
        for (const pm of personalMemories) {
          if (pm.deletedAt) deletedMap.set(pm.id, pm.deletedAt.toISOString());
        }
        const mergedApprovals = [...approvals, ...crossSessionApprovals];
        const ledgerMap = new Map<string, AgentLedgerEntryRow>(mediaLedgers.map((l) => [l.id, l]));
        const jobMap = new Map<string, ModelAsyncJobRow>();
        for (const job of mediaJobs) {
          if (job.bizRefId) jobMap.set(job.bizRefId, job);
          else if (job.idempotencyKey) jobMap.set(job.idempotencyKey, job);
        }
        return {
          authRequests: auths,
          sessionApprovals: mergedApprovals,
          reconcileEntries: reconciles,
          turnsForCards: turns,
          turnCreditSummaryByTurnId: turnCreditsSummaryMap,
          kbCitationAccess: kbAccess,
          mountedPlatformKbIds,
          personalMemoryDeletedAtMap: deletedMap,
          mediaLedgerById: ledgerMap,
          mediaJobByBizRef: jobMap,
          tenantInvites: invites,
        };
      },
    );

    // R2-P1-02：对租户表未命中的 docId，若租户挂载了平台共享知识库，则按 PLATFORM_TENANT_ID 核验挂载文档与切片存活状态
    let resolvedKbCitationAccess: KbCitationAccessLookup | undefined = kbCitationAccess;
    if (kbCitationAccess && mountedPlatformKbIds.length > 0 && kbCitationDocIds.size > 0) {
      const missingDocIds = [...kbCitationDocIds].filter((id) => !kbCitationAccess.documents.has(id));
      if (missingDocIds.length > 0) {
        const mountedSet = new Set<string>(mountedPlatformKbIds);
        const platformAccess = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (ptx) =>
          kbDocumentRepository.findCitationAccessStates(ptx, PLATFORM_TENANT_ID, missingDocIds, [...kbCitationChunkIds]),
        ).catch(() => undefined);
        if (platformAccess) {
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
          resolvedKbCitationAccess = { documents: mergedDocs, chunks: mergedChunks };
        }
      }
    }

    const reconcileActorIds = reconcileEntries
      .map((r) => (r.resultJson as Record<string, unknown> | null)?.['reconcileDecidedBy'])
      .filter((v): v is string => typeof v === 'string' && v.length > 0);

    const lookup = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
        userIds: [session.createdBy, ...sessionApprovals.map((a) => a.decidedBy), ...reconcileActorIds],
        storeIds: [session.storeId],
        agentCodes: [session.agentCode],
      }),
    );

    const authStatusMap = new Map(authRequests.map((r) => [r.id, r.status]));
    const turnTriggeredByMap = new Map(turnsForCards.map((t) => [t.id, t.triggeredBy]));
    const mergedMessages = mergeReplayCardStates({
      ctx,
      session,
      rawMessages: enrichedRawMessages,
      authStatusMap,
      approvals: sessionApprovals,
      reconcileEntries,
      turnTriggeredByMap,
      userNames: lookup.users,
      personalMemoryDeletedAtMap,
      mediaLedgerById,
      mediaJobByBizRef,
    });
    // 读者出口统一脱敏：复用主事务拉取的租户邀请 token 映射与历史 WAL 回执 token，在 mergeReplayCardStates 之后投影
    const tokenToInviteId = new Map<string, TeamInviteId>();
    const tokenSet = new Set<string>();
    for (const { invite } of tenantInvites) {
      if (invite.token) {
        tokenToInviteId.set(invite.token, invite.id as TeamInviteId);
        tokenSet.add(invite.token);
      }
    }
    for (const msg of mergedMessages) {
      for (const surface of msg.a2uiSurfaces ?? []) {
        for (const t of extractInviteTokensFromSurface(surface)) tokenSet.add(t);
      }
    }
    const sessionTokens = [...tokenSet];
    const turnStatusById = new Map(turnsForCards.map((t) => [t.id, t.status]));
    const nowMs = Date.now();
    // 聚合每轮助手回复正文，供 kb_citations 判定 HIT_UNUSED（仅对已完结轮次判断）
    const assistantTextByTurnId = new Map<string, string>();
    for (const m of mergedMessages) {
      if (m.role === 'assistant' && m.turnId && m.content.trim()) {
        const prevText = assistantTextByTurnId.get(m.turnId) ?? '';
        assistantTextByTurnId.set(m.turnId, prevText ? `${prevText}\n${m.content}` : m.content);
      }
    }
    // 只透传业务步骤的执行结果，原始参数、附件和工具输出留在服务端。
    const outcomes = new Map<string, boolean>();
    for (const event of lingshuEvents) {
      if (event.type === 'tool/result' && typeof event.data['ok'] === 'boolean') {
        outcomes.set(`${event.turnId}:${event.data['toolCallId']}`, event.data['ok']);
      }
    }
    const mergedKbMessages = mergeKbCitationsAcrossTurnMessages(mergedMessages);
    const messages = mergedKbMessages.filter((msg) => msg.role !== 'tool').map((msg) => {
      const redacted = projectInviteSecretsForReader(ctx, {
        ...msg,
        toolCalls: msg.toolCalls?.map((call) => ({
          ...call, succeeded: outcomes.get(String(msg.turnId) + ':' + call.toolCallId),
        })),
      }, sessionTokens, tokenToInviteId);
      const turnStatus = redacted.turnId ? turnStatusById.get(redacted.turnId) : undefined;
      const creditSummary = redacted.turnId ? turnCreditSummaryByTurnId.get(redacted.turnId) : undefined;
      const projectedSurfaces = redacted.a2uiSurfaces?.map((s) =>
        isKbCitationsSurface(s)
          ? projectKbCitationsSurfaceForReader(
              ctx,
              s,
              kbCitationByKey,
              resolvedKbCitationAccess,
              nowMs,
              redacted.turnId ? assistantTextByTurnId.get(redacted.turnId) : undefined,
              turnStatus === 'COMPLETED',
            )
          : s,
      );
      return {
        ...redacted,
        ...(projectedSurfaces ? { a2uiSurfaces: projectedSurfaces } : {}),
        ...(turnStatus ? { turnStatus } : {}),
        ...(creditSummary !== undefined ? { turnConsumedCredits: creditSummary.consumedCredits } : {}),
        ...(creditSummary?.hasUnsettledRun ? { turnCreditSettling: true } : {}),
      };
    });
    const hasPendingApproval = sessionApprovals.some(
      (a) => a.status === 'PENDING' && a.expiresAt.getTime() > nowMs,
    );
    return { messages, lookup, hasPendingApproval };
  }

  return {
    async buildSessionSnapshot(
      ctx: TenantContext,
      session: AgentSessionRow,
      opts?: { readonly messageLimit?: number },
    ): Promise<{
      readonly snapshot: SessionSnapshotPayload;
      readonly lookup: AgentDisplayNameLookup;
    }> {
      const sessionId = session.id as SessionId;
      const messageLimit = opts?.messageLimit ?? AGENT_SSE_INVARIANTS.DEFAULT_SNAPSHOT_MESSAGE_LIMIT;

      const { windowRes, primaryThread, activeMeta, queuedRows, snapshotSeq, asyncInboxItems } =
        await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [win, thread, active] = await Promise.all([
            agentEventRepository.listRecentWindowBySession(tx, ctx.tenantId, sessionId, { messageLimit }),
            agentThreadRepository.findPrimaryBySession(tx, ctx.tenantId, sessionId),
            agentTurnRepository.findActiveWithWaitMetaBySession(tx, ctx.tenantId, sessionId),
          ]);
          const [queued, inboxState] = thread
            ? await Promise.all([
                agentTurnRepository.listQueuedByThread(tx, ctx.tenantId, thread.id as AgentThreadId),
                agentThreadStateRepository.getByNamespace(
                  tx,
                  ctx.tenantId,
                  thread.id as AgentThreadId,
                  'async_inbox',
                ),
              ])
            : [[], null];
          const maxWindowSeq = win.events[win.events.length - 1]?.seq ?? 0;
          const rawInbox = Array.isArray(inboxState?.stateJson?.items)
            ? (inboxState.stateJson.items as AsyncInboxItem[])
            : [];
          return {
            windowRes: win,
            primaryThread: thread,
            activeMeta: active,
            queuedRows: queued,
            snapshotSeq: Math.max(session.lastEventSeq, maxWindowSeq),
            asyncInboxItems: rawInbox,
          };
        });

      const { messages, lookup, hasPendingApproval } = await projectWindowMessages(ctx, session, windowRes.events);
      const editable = primaryThread?.intakePolicyJson?.inFlightPolicy === 'SEPARATE_QUEUE';
      const activeTurn: ActiveTurnViewDto | null = activeMeta
        ? {
            turnId: activeMeta.turn.id as AgentTurnId,
            threadId: activeMeta.turn.threadId as AgentThreadId,
            status: activeMeta.turn.status,
            waitKind: activeMeta.waitKind,
            deadlineAt: activeMeta.deadlineAt ? activeMeta.deadlineAt.toISOString() : null,
            pendingSteersCount: Array.isArray(activeMeta.turn.pendingSteersJson)
              ? activeMeta.turn.pendingSteersJson.length
              : 0,
            errorCode: activeMeta.turn.errorCode ?? null,
          }
        : null;

      return {
        snapshot: {
          sessionId,
          primaryThreadId: (primaryThread?.id as AgentThreadId | undefined) ?? null,
          snapshotSeq,
          oldestSeq: windowRes.oldestSeq,
          hasEarlier: windowRes.hasEarlier,
          messages,
          activeTurn,
          queuedTurns: queuedRows.map((q) => toQueuedTurnViewDto(q, editable)),
          hasPendingApproval,
          asyncInboxCount: asyncInboxItems.length,
          asyncInboxItems,
        },
        lookup,
      };
    },

    async listSessionHistoryPage(
      ctx: TenantContext,
      session: AgentSessionRow,
      opts: { readonly beforeSeq: number; readonly limit?: number },
    ): Promise<SessionHistoryPageDto> {
      const sessionId = session.id as SessionId;
      const limit = Math.max(
        1,
        Math.min(
          AGENT_SSE_INVARIANTS.HISTORY_PAGE_MAX_LIMIT,
          opts.limit ?? AGENT_SSE_INVARIANTS.HISTORY_PAGE_DEFAULT_LIMIT,
        ),
      );
      const windowRes = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentEventRepository.listRecentWindowBySession(tx, ctx.tenantId, sessionId, {
          beforeSeq: opts.beforeSeq,
          messageLimit: limit,
        }),
      );
      const { messages } = await projectWindowMessages(ctx, session, windowRes.events);
      return {
        messages,
        oldestSeq: windowRes.oldestSeq,
        hasEarlier: windowRes.hasEarlier,
      };
    },

    async loadCommittedFramesAfterSeq(
      ctx: TenantContext,
      session: AgentSessionRow,
      afterSeq: number,
      limit: number,
    ): Promise<{
      readonly frames: readonly CommittedSseFrame[];
      readonly nextCursor: number;
      readonly hasMore: boolean;
    }> {
      const sessionId = session.id as SessionId;
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentEventRepository.listBySessionAfterSeq(tx, ctx.tenantId, sessionId, afterSeq, limit + 1),
      );
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      if (pageRows.length === 0) {
        return { frames: [], nextCursor: afterSeq, hasMore: false };
      }

      const resolved = await resolveSpilledRows(ctx.tenantId, pageRows);
      const reconcileTurnIds = new Set<AgentTurnId>();
      const suspendedApprovalIds = new Set<HitlApprovalId>();
      const terminalTurnIds = new Set<AgentTurnId>();
      const batchKbByKey = new Map<string, KbCitationSourceRef>();
      const batchKbDocIds = new Set<KbDocumentId>();
      const batchKbChunkIds = new Set<KbParentChunkId>();
      let needsInviteProjection = false;
      let batchHasKbCitationsSurface = false;
      for (const { row, payload } of resolved) {
        if (
          row.eventType === 'user/message' ||
          row.eventType === 'assistant/message' ||
          (row.eventType === 'turn/state_changed' && !!payload['queuedItem']) ||
          row.eventType === 'a2ui/surface'
        ) {
          needsInviteProjection = true;
        }
        if (row.eventType === 'tool/result' && payload['toolName'] === 'kb_search') {
          const dataObj = payload['data'] as Record<string, unknown> | undefined;
          if (dataObj && typeof dataObj === 'object') {
            collectKbCitationSourcesFromHits(dataObj['hits'], batchKbByKey);
          } else if (typeof payload['output'] === 'string') {
            collectKbCitationSourcesFromToolContent(payload['output'], batchKbByKey);
          } else if (typeof payload['content'] === 'string') {
            collectKbCitationSourcesFromToolContent(payload['content'], batchKbByKey);
          }
        }
        if (row.eventType === 'assistant/message' && Array.isArray(payload['a2uiSurfaces']) &&
            payload['a2uiSurfaces'].some(isKbCitationsSurface)) batchHasKbCitationsSurface = true;
        if (row.eventType === 'a2ui/surface') {
          if (typeof payload['turnId'] === 'string') {
            reconcileTurnIds.add(payload['turnId'] as AgentTurnId);
          }
          const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as A2UIV1Message | undefined;
          if (rawCard && isKbCitationsSurface(rawCard)) {
            batchHasKbCitationsSurface = true;
          }
        }
        if (row.eventType === 'plugin:lingshu/hitl-suspended' && typeof payload['approvalId'] === 'string') {
          suspendedApprovalIds.add(payload['approvalId'] as HitlApprovalId);
        }
        if (
          row.eventType === 'turn/state_changed' &&
          (payload['status'] === 'COMPLETED' || payload['status'] === 'CANCELLED' || payload['status'] === 'FAILED')
        ) {
          const tid = (typeof payload['turnId'] === 'string' ? payload['turnId'] : row.turnId) as AgentTurnId | null;
          if (tid) terminalTurnIds.add(tid);
        }
      }
      for (const ref of batchKbByKey.values()) {
        batchKbDocIds.add(ref.documentId);
        if (ref.chunkId) batchKbChunkIds.add(ref.chunkId);
      }
      const needsLookupTx =
        reconcileTurnIds.size > 0 ||
        needsInviteProjection ||
        suspendedApprovalIds.size > 0 ||
        terminalTurnIds.size > 0 ||
        batchKbDocIds.size > 0 ||
        batchHasKbCitationsSurface;
      const {
        turnTriggeredByMap,
        tokenToInviteId,
        sessionTokens,
        approvalById,
        terminalCreditsByTurnId,
        batchKbAccess,
        batchMountedPlatformKbIds,
      } = needsLookupTx
        ? await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
            // R2-P1-01：若 SSE 分页将 tool/result 与 kb_citations a2ui/surface 截断在不同批次，补扫近期窗口取回溯源映射
            if (batchHasKbCitationsSurface && batchKbByKey.size === 0) {
              const recent = await agentEventRepository
                .listRecentWindowBySession(tx, ctx.tenantId, sessionId, { messageLimit: 20 })
                .catch(() => ({ events: [] }));
              for (const ev of recent.events) {
                if (ev.eventType !== 'tool/result') continue;
                const p = (ev.payloadJson ?? {}) as Record<string, unknown>;
                if (p['toolName'] !== 'kb_search') continue;
                if (typeof p['output'] === 'string') {
                  collectKbCitationSourcesFromToolContent(p['output'], batchKbByKey);
                } else if (typeof p['content'] === 'string') {
                  collectKbCitationSourcesFromToolContent(p['content'], batchKbByKey);
                }
              }
              for (const ref of batchKbByKey.values()) {
                batchKbDocIds.add(ref.documentId);
                if (ref.chunkId) batchKbChunkIds.add(ref.chunkId);
              }
            }
            const [turns, invites, approvals, terminalCredits, kbAccess, mountedPlatformIds] = await Promise.all([
              reconcileTurnIds.size > 0
                ? agentTurnRepository.findByIds(tx, ctx.tenantId, [...reconcileTurnIds])
                : Promise.resolve([]),
              needsInviteProjection
                ? teamInviteRepository.listRedactionKeys(tx, ctx.tenantId)
                : Promise.resolve([]),
              suspendedApprovalIds.size > 0
                ? hitlApprovalRepository.findByIds(tx, ctx.tenantId, [...suspendedApprovalIds]).catch(() => [])
                : Promise.resolve([]),
              terminalTurnIds.size > 0
                ? agentRunRepository
                    .summarizeCreditsByTurnIds(tx, ctx.tenantId, [...terminalTurnIds])
                    .catch(() => new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>())
                : Promise.resolve(new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>()),
              batchKbDocIds.size > 0
                ? kbDocumentRepository
                    .findCitationAccessStates(tx, ctx.tenantId, [...batchKbDocIds], [...batchKbChunkIds])
                    .catch(() => undefined)
                : Promise.resolve(undefined),
              batchKbDocIds.size > 0
                ? kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId).catch(() => [])
                : Promise.resolve([]),
            ]);
            const tMap = new Map<string, string>();
            for (const t of turns) tMap.set(t.id, t.triggeredBy);
            const tokMap = new Map<string, TeamInviteId>();
            const tokSet = new Set<string>();
            for (const { invite } of invites) {
              if (invite.token) {
                tokMap.set(invite.token, invite.id as TeamInviteId);
                tokSet.add(invite.token);
              }
            }
            const appMap = new Map<string, HitlApprovalRow>(approvals.map((a) => [a.id, a]));
            return {
              turnTriggeredByMap: tMap,
              tokenToInviteId: tokMap,
              sessionTokens: [...tokSet],
              approvalById: appMap,
              terminalCreditsByTurnId: terminalCredits,
              batchKbAccess: kbAccess,
              batchMountedPlatformKbIds: mountedPlatformIds,
            };
          })
        : {
            turnTriggeredByMap: new Map<string, string>(),
            tokenToInviteId: new Map<string, TeamInviteId>(),
            sessionTokens: [] as string[],
            approvalById: new Map<string, HitlApprovalRow>(),
            terminalCreditsByTurnId: new Map<string, { readonly consumedCredits: number; readonly hasUnsettledRun: boolean }>(),
            batchKbAccess: undefined,
            batchMountedPlatformKbIds: [] as string[],
          };

      let resolvedBatchKbAccess: KbCitationAccessLookup | undefined = batchKbAccess;
      if (batchKbAccess && batchMountedPlatformKbIds.length > 0 && batchKbDocIds.size > 0) {
        const missingDocIds = [...batchKbDocIds].filter((id) => !batchKbAccess.documents.has(id));
        if (missingDocIds.length > 0) {
          const mountedSet = new Set<string>(batchMountedPlatformKbIds);
          const platformAccess = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (ptx) =>
            kbDocumentRepository.findCitationAccessStates(ptx, PLATFORM_TENANT_ID, missingDocIds, [...batchKbChunkIds]),
          ).catch(() => undefined);
          if (platformAccess) {
            const mergedDocs = new Map(batchKbAccess.documents);
            for (const [docId, docState] of platformAccess.documents.entries()) {
              if (mountedSet.has(docState.kbId)) {
                mergedDocs.set(docId, { ...docState, storeId: null });
              }
            }
            const mergedChunks = new Map(batchKbAccess.chunks);
            for (const [chunkId, chunkState] of platformAccess.chunks.entries()) {
              mergedChunks.set(chunkId, chunkState);
            }
            resolvedBatchKbAccess = { documents: mergedDocs, chunks: mergedChunks };
          }
        }
      }

      const kbCitationCtx = {
        byKey: batchKbByKey,
        accessLookup: resolvedBatchKbAccess,
        nowMs: Date.now(),
      };
      const frames: CommittedSseFrame[] = [];
      for (const { row, payload } of resolved) {
        frames.push(
          ...mapDurableEventToSseFrames(
            row,
            payload,
            ctx,
            session,
            turnTriggeredByMap,
            sessionTokens,
            tokenToInviteId,
            approvalById,
            terminalCreditsByTurnId,
            kbCitationCtx,
          ),
        );
      }
      const nextCursor = pageRows[pageRows.length - 1]!.seq;
      return { frames, nextCursor, hasMore };
    },
  };
}
