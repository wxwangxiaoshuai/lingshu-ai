import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentHandoffRepository,
  agentRunRepository,
  agentSessionRepository,
  agentTaskGraphRepository,
  hitlApprovalRepository,
  toLingshuSessionEvent,
  withPlatformAdminTransaction,
  type AgentEventRow,
  type AgentHandoffRow,
  type AgentLedgerEntryRow,
  type AgentRunRow,
  type AgentSessionRow,
  type AgentThreadRow,
  type AgentTurnRow,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  type AgentTurnId,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';
import { isSpilledPayloadRef, type SpilledPayloadRef } from '../core/durable-types.js';
import { redactSensitiveData } from '../core/redaction.js';
import type { LingshuSessionEvent, LingshuSessionHeader } from '../core/types.js';

export { redactSensitiveData };

const SPILL_FETCH_CONCURRENCY = 5;
const MAX_SPILL_FETCH_PER_REPLAY = 50;

/** 精确判定会话是否已被冷归档且热表事件已清理（热期内已备份 COS 但 PG 事件尚在时不误报 422） */
export function isSessionColdArchivedPurged(
  session: Pick<AgentSessionRow, 'eventCount' | 'coldArchiveFileId'>,
  eventRowsCount: number,
): boolean {
  return session.eventCount > 0 && eventRowsCount === 0 && Boolean(session.coldArchiveFileId);
}

/** 轻量有界并发执行器（遵循铁律 11，避免长会话 Spill 回读串行拖慢） */
export async function runWithConcurrencyLimit<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const runners = Array.from({ length: limit }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
}

async function hydrateSpilledEventsBounded(
  fileQueryPort: FileQueryPort,
  tenantId: TenantId,
  eventRows: readonly AgentEventRow[],
): Promise<LingshuSessionEvent[]> {
  const views = eventRows.map((row) => {
    const view = toLingshuSessionEvent(row);
    return {
      ...view,
      threadId: row.threadId,
      turnId: (row.turnId as AgentTurnId | null) ?? null,
      type: view.type as LingshuSessionEvent['type'],
    };
  });
  const spillIndices = views
    .map((v, idx) => (isSpilledPayloadRef(v.data) ? idx : -1))
    .filter((idx) => idx >= 0);

  const fetchTargets = spillIndices.slice(0, MAX_SPILL_FETCH_PER_REPLAY);
  await runWithConcurrencyLimit(fetchTargets, SPILL_FETCH_CONCURRENCY, async (idx) => {
    const ref = views[idx]!.data as unknown as SpilledPayloadRef;
    const obj = await fileQueryPort.getObjectBuffer(tenantId, ref.fileId);
    views[idx] = {
      ...views[idx]!,
      data: JSON.parse(obj.buffer.toString('utf8')) as Record<string, unknown>,
    };
  });

  for (const idx of spillIndices.slice(MAX_SPILL_FETCH_PER_REPLAY)) {
    const ref = views[idx]!.data as unknown as SpilledPayloadRef;
    views[idx] = {
      ...views[idx]!,
      data: { spilledTruncated: true, fileId: ref.fileId },
    };
  }
  return views;
}

export interface SessionReplayTimeline {
  readonly session: {
    readonly id: SessionId;
    readonly tenantId: TenantId;
    readonly storeId: string | null;
    readonly agentCode: string;
    readonly presetVersion: number | null;
    readonly title: string;
    readonly status: string;
    readonly lastEventSeq: number;
    readonly eventCount: number;
    readonly coldArchived: boolean;
    readonly createdAt: string;
  };
  readonly runs: readonly {
    readonly id: string;
    readonly agentCode: string;
    readonly presetVersion: number | null;
    readonly resumedFromApprovalId: string | null;
    readonly status: string;
    readonly turnEndReason: string | null;
    readonly stepCount: number;
    readonly ttftMs: number | null;
    readonly totalDurationMs: number | null;
    readonly consumedCredits: number;
    readonly wastedCredits: number;
    readonly errorCode: string | null;
    readonly traceId: string;
    readonly createdAt: string;
  }[];
  readonly approvals: readonly {
    readonly id: string;
    readonly runId: string;
    readonly turnId: string | null;
    readonly actionType: string;
    readonly toolName: string;
    readonly level: string;
    readonly status: string;
    readonly requestedBy: string;
    readonly decidedBy: string | null;
    readonly decidedByRole: string | null;
    readonly editDiff: unknown;
    readonly editDistanceBps: number | null;
    readonly createdAt: string;
    readonly decidedAt: string | null;
  }[];
  readonly header: LingshuSessionHeader | null;
  readonly events: readonly LingshuSessionEvent[];
}

export interface RawSessionReplaySnapshot {
  readonly session: AgentSessionRow;
  readonly threads: readonly AgentThreadRow[];
  readonly turns: readonly AgentTurnRow[];
  readonly runs: readonly AgentRunRow[];
  readonly ledgerEntries: readonly AgentLedgerEntryRow[];
  readonly handoffs: readonly AgentHandoffRow[];
  readonly approvals: readonly HitlApprovalRow[];
  readonly header: LingshuSessionHeader | null;
  readonly inheritedEventCount: number;
  readonly coldArchivedPurged: boolean;
  readonly events: readonly LingshuSessionEvent[];
}

export interface SessionReplayQueryPort {
  getRawSnapshot(tenantId: TenantId, sessionId: SessionId): Promise<RawSessionReplaySnapshot>;
  getReplayTimeline(tenantId: TenantId, sessionId: SessionId): Promise<SessionReplayTimeline>;
}

/** 只读会话回放查询适配器（基于 PlatformTx 直读 PG agent_events，有界并发回读 Spill 载荷并脱敏） */
export function createSessionReplayQueryAdapter(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
}): SessionReplayQueryPort {
  async function getRawSnapshot(tenantId: TenantId, sessionId: SessionId): Promise<RawSessionReplaySnapshot> {
    const { session, runs, approvals, eventRows, bundle, lineageHandoffs } = await withPlatformAdminTransaction(
      deps.db,
      async (tx) => {
        const s = await agentSessionRepository.findByIdPlatform(tx, tenantId, sessionId);
        if (!s) {
          throw AppError.of({
            code: 'AGENT_SESSION_NOT_FOUND',
            httpStatus: 404,
            message: '目标会话不存在',
          });
        }
        const [r, a, evts, rawBundle, hndChain] = await Promise.all([
          agentRunRepository.listBySessionPlatform(tx, tenantId, sessionId, 200),
          hitlApprovalRepository.listBySessionPlatform(tx, tenantId, sessionId),
          agentEventRepository.listBySessionPlatform(tx, tenantId, sessionId, 0),
          agentTaskGraphRepository.querySessionTaskGraphsPlatform(tx, tenantId, sessionId),
          agentHandoffRepository.listBySessionLineagePlatform(
            tx,
            tenantId,
            sessionId,
            (s.rootSessionId as SessionId | null) ?? null,
          ),
        ]);
        return { session: s, runs: r, approvals: a, eventRows: evts, bundle: rawBundle, lineageHandoffs: hndChain };
      },
    );

    const coldArchivedPurged = isSessionColdArchivedPurged(session, eventRows.length);
    const events = await hydrateSpilledEventsBounded(deps.fileQueryPort, tenantId, eventRows);

    const header: LingshuSessionHeader = {
      version: 4,
      id: sessionId,
      createdAt: session.createdAt.getTime(),
      isSeeded: session.inheritedEventCount > 0,
      ...(session.parentSessionId ? { parentSession: session.parentSessionId as SessionId } : {}),
      ...(session.rootSessionId ? { rootSession: session.rootSessionId as SessionId } : {}),
      agentPreset: session.agentCode,
    };

    return {
      session,
      threads: bundle.threads,
      turns: bundle.turns,
      runs,
      ledgerEntries: bundle.ledgerEntries,
      handoffs: lineageHandoffs,
      approvals,
      header,
      inheritedEventCount: session.inheritedEventCount,
      coldArchivedPurged,
      events,
    };
  }

  return {
    getRawSnapshot,

    async getReplayTimeline(tenantId, sessionId) {
      const snap = await getRawSnapshot(tenantId, sessionId);
      const redactedEvents = snap.events.map((evt) => ({
        ...evt,
        data: redactSensitiveData(evt.data) as Record<string, unknown>,
      }));

      return {
        session: {
          id: snap.session.id as SessionId,
          tenantId: snap.session.tenantId as TenantId,
          storeId: snap.session.storeId,
          agentCode: snap.session.agentCode,
          presetVersion: snap.session.presetVersion,
          title: String(redactSensitiveData(snap.session.title)),
          status: snap.session.status,
          lastEventSeq: snap.session.lastEventSeq,
          eventCount: snap.session.eventCount,
          coldArchived: snap.coldArchivedPurged,
          createdAt: snap.session.createdAt.toISOString(),
        },
        runs: snap.runs.map((r) => ({
          id: r.id,
          agentCode: r.agentCode,
          presetVersion: r.presetVersion,
          resumedFromApprovalId: r.resumedFromApprovalId,
          status: r.status,
          turnEndReason: r.turnEndReason,
          stepCount: r.stepCount,
          ttftMs: r.ttftMs,
          totalDurationMs: r.totalDurationMs,
          consumedCredits: r.consumedCredits,
          wastedCredits: r.wastedCredits,
          errorCode: r.errorCode,
          traceId: r.traceId,
          createdAt: r.createdAt.toISOString(),
        })),
        approvals: snap.approvals.map((a) => ({
          id: a.id,
          runId: a.runId,
          turnId: a.turnId,
          actionType: a.actionType,
          toolName: a.toolName,
          level: a.level,
          status: a.status,
          requestedBy: a.requestedBy,
          decidedBy: a.decidedBy,
          decidedByRole: a.decidedByRole,
          editDiff: redactSensitiveData(a.editDiff),
          editDistanceBps: a.editDistanceBps,
          createdAt: a.createdAt.toISOString(),
          decidedAt: a.decidedAt ? a.decidedAt.toISOString() : null,
        })),
        header: snap.header,
        events: redactedEvents,
      };
    },
  };
}
