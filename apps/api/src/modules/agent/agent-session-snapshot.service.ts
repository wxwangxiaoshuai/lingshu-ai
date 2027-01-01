import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentRunRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  capabilityAuthRequestRepository,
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
  type HitlApprovalRow,
  type LingShuDb,
  type ModelAsyncJobRow,
} from '@lingshu/db';
import {
  AGENT_HANDS_BIZ_TYPE,
  projectDisplayMessages,
  type LingshuSessionEvent,
} from '@lingshu/agent-runtime';
import {
  AGENT_SSE_INVARIANTS,
  extractInviteTokensFromSurface,
  projectInviteSecretsForReader,
  type A2UIV1Message,
  type ActiveTurnViewDto,
  type AgentThreadId,
  type AgentTurnId,
  type AsyncInboxItem,
  type CommittedSseFrame,
  type HitlApprovalId,
  type KbDocumentId,
  type KbParentChunkId,
  type ProjectedSessionMessage,
  type SessionHistoryPageDto,
  type SessionId,
  type SessionSnapshotPayload,
  type TeamInviteId,
  type TenantContext,
} from '@lingshu/shared';
import {
  resolveAgentDisplayNames,
  type AgentDisplayNameLookup,
} from './agent-projection.helpers.js';
import {
  collectCardReferenceIdsFromMessages,
  evaluateCanOperateTurn,
  mergeReplayCardStates,
  toQueuedTurnViewDto,
} from './agent-card-state-projection.helpers.js';
import {
  collectKbCitationSourcesFromEventPayload,
  collectKbCitationSourcesFromToolContent,
  isKbCitationsSurface,
  mergeKbCitationsAcrossTurnMessages,
  projectKbCitationsSurfaceForReader,
  resolveKbCitationAccessWithPlatformFallback,
  type KbCitationSourceRef,
} from './agent-kb-citation-projection.helpers.js';
import { mapDurableEventToSseFrames } from './agent-sse-frame-mapper.helpers.js';
import {
  hydrateWindowAttachmentsAndSelectedAssets,
  resolveSpilledRows,
} from './agent-window-attachments.helpers.js';

export { evaluateCanOperateTurn, mergeReplayCardStates, toQueuedTurnViewDto };

export function createAgentSessionSnapshotService(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
}) {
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
    const resolved = await resolveSpilledRows(deps.fileQueryPort, ctx.tenantId, rows);
    const lingshuEvents: LingshuSessionEvent[] = resolved.map(({ row, payload }) => ({
      ...toLingshuSessionEvent(row),
      type: row.eventType as LingshuSessionEvent['type'],
      data: payload,
    }));
    const rawMessages = projectDisplayMessages(
      lingshuEvents.filter((evt) => evt.type !== 'attachment/materialized'),
    );

    const enrichedRawMessages = await hydrateWindowAttachmentsAndSelectedAssets(
      deps,
      ctx,
      session,
      rawMessages,
    );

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
    } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const [auths, approvals, reconciles, invites] = await Promise.all([
        capabilityAuthRequestRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
        hitlApprovalRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
        agentLedgerRepository.listReconcileEntriesBySession(tx, ctx.tenantId, sessionId).catch(() => []),
        teamInviteRepository.listRedactionKeys(tx, ctx.tenantId),
      ]);
      const { turnIds, referencedApprovalIds, referencedMemoryIds, mediaExecutionIds } =
        collectCardReferenceIdsFromMessages(rawMessages, reconciles);
      const existingApprovalIds = new Set(approvals.map((a) => a.id));
      const extraApprovalIds = [...referencedApprovalIds].filter((id) => !existingApprovalIds.has(id));

      const [
        turns,
        turnCreditsSummaryMap,
        kbAccess,
        mountedPlatformIds,
        crossSessionApprovals,
        personalMemories,
        mediaLedgers,
        mediaJobs,
      ] = await Promise.all([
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
      const ledgerMap = new Map<string, AgentLedgerEntryRow>(mediaLedgers.map((l) => [l.id, l]));
      const jobMap = new Map<string, ModelAsyncJobRow>();
      for (const job of mediaJobs) {
        if (job.bizRefId) jobMap.set(job.bizRefId, job);
        else if (job.idempotencyKey) jobMap.set(job.idempotencyKey, job);
      }
      return {
        authRequests: auths,
        sessionApprovals: [...approvals, ...crossSessionApprovals],
        reconcileEntries: reconciles,
        turnsForCards: turns,
        turnCreditSummaryByTurnId: turnCreditsSummaryMap,
        kbCitationAccess: kbAccess,
        mountedPlatformKbIds: mountedPlatformIds,
        personalMemoryDeletedAtMap: deletedMap,
        mediaLedgerById: ledgerMap,
        mediaJobByBizRef: jobMap,
        tenantInvites: invites,
      };
    });

    const resolvedKbCitationAccess = await resolveKbCitationAccessWithPlatformFallback(
      deps.db,
      kbCitationAccess,
      mountedPlatformKbIds,
      kbCitationDocIds,
      kbCitationChunkIds,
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
    const assistantTextByTurnId = new Map<string, string>();
    for (const m of mergedMessages) {
      if (m.role === 'assistant' && m.turnId && m.content.trim()) {
        const prevText = assistantTextByTurnId.get(m.turnId) ?? '';
        assistantTextByTurnId.set(m.turnId, prevText ? `${prevText}\n${m.content}` : m.content);
      }
    }
    const outcomes = new Map<string, boolean>();
    for (const event of lingshuEvents) {
      if (event.type === 'tool/result' && typeof event.data['ok'] === 'boolean') {
        outcomes.set(`${event.turnId}:${event.data['toolCallId']}`, event.data['ok']);
      }
    }

    const mergedKbMessages = mergeKbCitationsAcrossTurnMessages(mergedMessages);
    const messages = mergedKbMessages
      .filter((msg) => msg.role !== 'tool')
      .map((msg) => {
        const redacted = projectInviteSecretsForReader(
          ctx,
          {
            ...msg,
            toolCalls: msg.toolCalls?.map((call) => ({
              ...call,
              succeeded: outcomes.get(String(msg.turnId) + ':' + call.toolCallId),
            })),
          },
          sessionTokens,
          tokenToInviteId,
        );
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

      const resolved = await resolveSpilledRows(deps.fileQueryPort, ctx.tenantId, pageRows);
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
          collectKbCitationSourcesFromEventPayload(payload, batchKbByKey);
        }
        if (
          row.eventType === 'assistant/message' &&
          Array.isArray(payload['a2uiSurfaces']) &&
          payload['a2uiSurfaces'].some(isKbCitationsSurface)
        ) {
          batchHasKbCitationsSurface = true;
        }
        if (row.eventType === 'a2ui/surface') {
          if (typeof payload['turnId'] === 'string') {
            reconcileTurnIds.add(payload['turnId'] as AgentTurnId);
          }
          const rawCard = (payload['message'] ?? payload['a2uiMessage'] ?? payload['a2uiCard']) as
            | A2UIV1Message
            | undefined;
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
            if (batchHasKbCitationsSurface && batchKbByKey.size === 0) {
              const recent = await agentEventRepository
                .listRecentWindowBySession(tx, ctx.tenantId, sessionId, { messageLimit: 20 })
                .catch(() => ({ events: [] }));
              for (const ev of recent.events) {
                if (ev.eventType !== 'tool/result') continue;
                const p = (ev.payloadJson ?? {}) as Record<string, unknown>;
                if (p['toolName'] !== 'kb_search') continue;
                collectKbCitationSourcesFromEventPayload(p, batchKbByKey);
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

      const resolvedBatchKbAccess = await resolveKbCitationAccessWithPlatformFallback(
        deps.db,
        batchKbAccess,
        batchMountedPlatformKbIds,
        batchKbDocIds,
        batchKbChunkIds,
      );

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
