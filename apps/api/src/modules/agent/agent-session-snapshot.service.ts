import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  capabilityAuthRequestRepository,
  hitlApprovalRepository,
  modelAsyncJobRepository,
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
  inferModalityFromMime,
  type A2UIV1Message,
  type ActiveTurnViewDto,
  type AgentLedgerEntryId,
  type AgentThreadId,
  type AgentTurnId,
  type AsyncInboxItem,
  type CommittedSseFrame,
  type FileId,
  type HitlApprovalId,
  type HitlEditDiff,
  type ProjectedMessageAttachment,
  type ProjectedSessionMessage,
  type QueuedTurnViewDto,
  type SessionHistoryPageDto,
  type SessionId,
  type SessionSnapshotPayload,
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
  return {
    turnId: turn.id as AgentTurnId,
    threadId: turn.threadId as AgentThreadId,
    queueOrder: Number(turn.queueOrder),
    text: texts.join('\n'),
    fileCount: fileIds.length,
    fileIds,
    editable,
    createdAt: turn.createdAt.toISOString(),
  };
}

/** 回放态合并：按 DB 最新终态覆写 connector_auth / hitl_approval / temp_hire_confirm / manual_reconcile */
function mergeReplayCardStates(input: {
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
        if (
          comp.component === 'hitl_approval' ||
          comp.component === 'temp_hire_confirm' ||
          comp.component === 'kb_chunk_edit_confirm' ||
          comp.component === 'system_op_confirm' ||
          comp.component === 'business_profile_update'
        ) {
          // system_op_confirm 的 RECEIPT 执行回执模式无审批单，保持原样直出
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
          const decisionCheck =
            comp.component === 'hitl_approval' ||
            comp.component === 'system_op_confirm' ||
            comp.component === 'business_profile_update'
              ? evaluateCanDecideApproval(ctx, approvalRow, nowMs)
              : null;
          if (effectiveStatus === 'PENDING') {
            if (!decisionCheck) return comp;
            return {
              ...comp,
              props: {
                ...comp.props,
                canDecide: decisionCheck.canDecide,
                ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
              },
            };
          }
          return {
            ...comp,
            props: {
              ...comp.props,
              ...(decisionCheck
                ? {
                    canDecide: false,
                    ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
                  }
                : {}),
              resolvedState: {
                status: effectiveStatus,
                decidedByName: approvalRow.decidedBy ? (userNames.get(approvalRow.decidedBy) ?? '企业成员') : null,
                decidedAt: approvalRow.decidedAt ? approvalRow.decidedAt.toISOString() : null,
                decisionReason: approvalRow.decisionReason ?? null,
                editDiff: (approvalRow.editDiff as HitlEditDiff | null) ?? null,
              },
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

/** 将单条 PG agent_events 行映射为 0..N 条前端消费的事实轨 SSE 帧 */
function mapDurableEventToSseFrames(
  row: AgentEventRow,
  payload: Record<string, unknown>,
  ctx: TenantContext,
  session: AgentSessionRow,
  turnTriggeredByMap: ReadonlyMap<string, string>,
): CommittedSseFrame[] {
  const seq = row.seq;
  if (row.eventType === 'user/message' || row.eventType === 'assistant/message' || row.eventType === 'tool/result') {
    const projected = projectDisplayMessages([
      {
        type: row.eventType as LingshuSessionEvent['type'],
        seq,
        time: row.createdAt.getTime(),
        data: payload,
      },
    ]);
    const msg = projected[0];
    return msg ? [{ seq, event: 'message.committed', data: msg }] : [];
  }
  if (row.eventType === 'a2ui/surface') {
    const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as
      | A2UIV1Message
      | undefined;
    if (!rawCard) return [];
    const enriched = enrichRealtimeA2uiSurface(rawCard, ctx, session, turnTriggeredByMap);
    return [{ seq, event: 'a2ui.surface', data: enriched }];
  }
  if (row.eventType === 'plugin:lingshu/hitl-suspended' || row.eventType === 'plugin:lingshu/auth-suspended') {
    const card = payload['a2uiCard'] as A2UIV1Message | undefined;
    return card ? [{ seq, event: 'a2ui.surface', data: card }] : [];
  }
  if (row.eventType === 'plugin:lingshu/compliance-annotate') {
    const annotations = Array.isArray(payload['annotations']) ? payload['annotations'] : [];
    return annotations.length > 0 ? [{ seq, event: 'compliance.annotate', data: { annotations } }] : [];
  }
  if (row.eventType === 'async_inbox/updated') {
    return [{ seq, event: 'async_inbox.updated', data: payload }];
  }
  if (row.eventType === 'turn/state_changed') {
    return [{ seq, event: 'turn.state', data: payload }];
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

    // 批量回填历史用户消息附件的人类可读元信息（单次 IN 查询，防 N+1）
    const allFileIds = [
      ...new Set(rawMessages.flatMap((m) => (m.role === 'user' && m.fileIds?.length ? m.fileIds : []))),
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
    const enrichedRawMessages: ProjectedSessionMessage[] =
      allFileIds.length > 0
        ? rawMessages.map((m) => {
            if (m.role !== 'user' || !m.fileIds?.length) return m;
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
            return { ...m, attachments };
          })
        : rawMessages;

    const {
      authRequests,
      sessionApprovals,
      reconcileEntries,
      turnsForCards,
      personalMemoryDeletedAtMap,
      mediaLedgerById,
      mediaJobByBizRef,
    } = await withTenantTransaction(
      deps.db,
      ctx.tenantId,
      async (tx) => {
        const [auths, approvals, reconciles] = await Promise.all([
          capabilityAuthRequestRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          hitlApprovalRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          agentLedgerRepository.listReconcileEntriesBySession(tx, ctx.tenantId, sessionId).catch(() => []),
        ]);
        const turnIds = new Set<AgentTurnId>();
        const referencedApprovalIds = new Set<HitlApprovalId>();
        const referencedMemoryIds = new Set<TenantAgentMemoryId>();
        const mediaExecutionIds = new Set<AgentLedgerEntryId>();
        for (const r of reconciles) turnIds.add(r.turnId as AgentTurnId);
        for (const m of rawMessages) {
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
                (c.component === 'hitl_approval' ||
                  c.component === 'temp_hire_confirm' ||
                  c.component === 'kb_chunk_edit_confirm' ||
                  c.component === 'system_op_confirm' ||
                  c.component === 'business_profile_update') &&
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
        const [turns, crossSessionApprovals, personalMemories, mediaLedgers, mediaJobs] = await Promise.all([
          agentTurnRepository.findByIds(tx, ctx.tenantId, [...turnIds]),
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
          personalMemoryDeletedAtMap: deletedMap,
          mediaLedgerById: ledgerMap,
          mediaJobByBizRef: jobMap,
        };
      },
    );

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
    const messages = mergeReplayCardStates({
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
    const nowMs = Date.now();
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
      for (const { row, payload } of resolved) {
        if (row.eventType === 'a2ui/surface' && typeof payload['turnId'] === 'string') {
          reconcileTurnIds.add(payload['turnId'] as AgentTurnId);
        }
      }
      const turnTriggeredByMap = new Map<string, string>();
      if (reconcileTurnIds.size > 0) {
        const turns = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentTurnRepository.findByIds(tx, ctx.tenantId, [...reconcileTurnIds]),
        );
        for (const t of turns) turnTriggeredByMap.set(t.id, t.triggeredBy);
      }

      const frames: CommittedSseFrame[] = [];
      for (const { row, payload } of resolved) {
        frames.push(...mapDurableEventToSseFrames(row, payload, ctx, session, turnTriggeredByMap));
      }
      const nextCursor = pageRows[pageRows.length - 1]!.seq;
      return { frames, nextCursor, hasMore };
    },
  };
}
