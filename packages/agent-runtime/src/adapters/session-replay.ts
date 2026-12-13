import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  hitlApprovalRepository,
  toLingshuSessionEvent,
  withPlatformAdminTransaction,
  type AgentRunRow,
  type AgentSessionRow,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  type SessionId,
  type TenantId,
} from '@lingshu/shared';
import { isSpilledPayloadRef } from '../core/durable-types.js';
import type { LingshuSessionEvent, LingshuSessionHeader } from '../core/types.js';

const MOBILE_RE = /\b(1[3-9]\d)\d{4}(\d{4})\b/g;
const ID_CARD_RE = /\b([1-9]\d{5})\d{8}(\d{3}[\dXx])\b/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+|sk-|ls_live_|ls_test_)[A-Za-z0-9_\-.]{8,}\b/gi;
const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'secret',
  'authorization',
  'apikey',
  'accesskey',
  'mobile',
  'phone',
  'idcard',
]);

/** 递归脱敏手机号、身份证号、密钥 Token 与敏感键名（回放只读安全底线） */
export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]')
      .replace(MOBILE_RE, '$1****$2')
      .replace(ID_CARD_RE, '$1********$2');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactSensitiveData(v, depth + 1);
    }
    return out;
  }
  return value;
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
    readonly createdAt: string;
  }[];
  readonly approvals: readonly {
    readonly id: string;
    readonly runId: string;
    readonly resumeRunId: string | null;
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
  readonly runs: readonly AgentRunRow[];
  readonly approvals: readonly HitlApprovalRow[];
  readonly header: LingshuSessionHeader | null;
  readonly inheritedEventCount: number;
  readonly events: readonly LingshuSessionEvent[];
}

export interface SessionReplayQueryPort {
  getRawSnapshot(tenantId: TenantId, sessionId: SessionId): Promise<RawSessionReplaySnapshot>;
  getReplayTimeline(tenantId: TenantId, sessionId: SessionId): Promise<SessionReplayTimeline>;
}

/** 只读会话回放查询适配器（D5：基于 PlatformTx 直读 PG agent_events，按需从 993 回读 Spill 载荷并脱敏） */
export function createSessionReplayQueryAdapter(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
}): SessionReplayQueryPort {
  async function getRawSnapshot(tenantId: TenantId, sessionId: SessionId): Promise<RawSessionReplaySnapshot> {
    const { session, runs, approvals, eventRows } = await withPlatformAdminTransaction(deps.db, async (tx) => {
      const s = await agentSessionRepository.findByIdPlatform(tx, tenantId, sessionId);
      if (!s) {
        throw AppError.of({
          code: 'AGENT_SESSION_NOT_FOUND',
          httpStatus: 404,
          message: '目标会话不存在',
        });
      }
      const [r, a, evts] = await Promise.all([
        agentRunRepository.listBySessionPlatform(tx, tenantId, sessionId, 200),
        hitlApprovalRepository.listBySessionPlatform(tx, tenantId, sessionId),
        agentEventRepository.listBySessionPlatform(tx, tenantId, sessionId, 0),
      ]);
      return { session: s, runs: r, approvals: a, eventRows: evts };
    });

    const events: LingshuSessionEvent[] = [];
    for (const row of eventRows) {
      const view = toLingshuSessionEvent(row);
      const data = isSpilledPayloadRef(view.data)
        ? (JSON.parse((await deps.fileQueryPort.getObjectBuffer(tenantId, view.data.fileId)).buffer.toString('utf8')) as Record<string, unknown>)
        : view.data;
      events.push({ ...view, type: view.type as LingshuSessionEvent['type'], data });
    }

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
      runs,
      approvals,
      header,
      inheritedEventCount: session.inheritedEventCount,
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
          createdAt: r.createdAt.toISOString(),
        })),
        approvals: snap.approvals.map((a) => ({
          id: a.id,
          runId: a.runId,
          resumeRunId: a.resumeRunId,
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
