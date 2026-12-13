import { Readable } from 'node:stream';
import {
  encodeSessionArchiveZstd,
  type LingshuSessionEvent,
  type LingshuSessionHeader,
} from '@lingshu/agent-runtime';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentSessionRepository,
  toLingshuSessionEvent,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_DURABLE_INVARIANTS,
  IdFactory,
  type FileId,
  type Logger,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';

export interface AgentColdArchiveDeps {
  readonly db: LingShuDb;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly logger: Logger;
}

export interface AgentColdArchiveResult {
  readonly scanned: number;
  readonly archived: number;
  readonly failed: number;
}

function buildSessionHeader(session: AgentSessionRow): LingshuSessionHeader {
  return {
    version: 4,
    id: session.id as SessionId,
    createdAt: session.createdAt.getTime(),
    isSeeded: session.inheritedEventCount > 0,
    ...(session.parentSessionId ? { parentSession: session.parentSessionId as SessionId } : {}),
    ...(session.rootSessionId ? { rootSession: session.rootSessionId as SessionId } : {}),
    agentPreset: session.agentCode,
  };
}

function buildSystemTenantContext(tenantId: TenantId): TenantContext {
  return {
    traceId: IdFactory.trace(),
    tenantId,
    userId: 'usr_system_archive' as UserId,
    role: 'platform_admin',
  };
}

/**
 * FR-08 / BR-07：COS 纯异步冷归档周期守护任务（每 10 分钟运行）：
 * - 扫描已归档或静默 >= 30 分钟且无活跃 Turn、且 last_event_seq > cold_archived_seq 的会话；
 * - 统一经 toLingshuSessionEvent() 映射为 Session Format v4 并 Zstd 压缩上传 993 COS；
 * - >64KB Spill 指针原样保留，不二次展开；
 * - COS 故障仅记录告警并跳过当前会话，绝不抛出未捕获异常或影响任何在线热状态。
 */
export function createAgentColdArchiveJob(deps: AgentColdArchiveDeps) {
  return {
    async runOnce(opts?: {
      readonly batchSize?: number;
      readonly idleThresholdMs?: number;
    }): Promise<AgentColdArchiveResult> {
      const batchSize = opts?.batchSize ?? 50;
      const idleBefore = new Date(
        Date.now() - (opts?.idleThresholdMs ?? AGENT_DURABLE_INVARIANTS.COLD_ARCHIVE_IDLE_MS),
      );

      const candidates = await withPlatformAdminTransaction(deps.db, (tx) =>
        agentSessionRepository.findColdArchiveCandidatesPlatform(tx, idleBefore, batchSize),
      );

      let archived = 0;
      let failed = 0;

      for (const session of candidates) {
        try {
          const tenantId = session.tenantId as TenantId;
          const sessionId = session.id as SessionId;
          const eventRows = await withTenantTransaction(deps.db, tenantId, (tx) =>
            agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0),
          );
          const events: LingshuSessionEvent[] = eventRows.map((row) => {
            const view = toLingshuSessionEvent(row);
            return { ...view, type: view.type as LingshuSessionEvent['type'] };
          });
          const maxSeq = eventRows[eventRows.length - 1]?.seq ?? session.lastEventSeq;
          const compressed = await encodeSessionArchiveZstd(
            buildSessionHeader(session),
            session.inheritedEventCount,
            events,
          );

          const ingested = await deps.fileService.ingestServerStream(buildSystemTenantContext(tenantId), {
            bizDomain: 'agent',
            bizScene: 'session_archive',
            fileName: `${sessionId}-seq${maxSeq}.jsonl.zst`,
            mimeType: 'application/zstd',
            contentLength: compressed.byteLength,
            idempotencyKey: `cold_archive:${sessionId}:seq:${maxSeq}`,
            stream: Readable.from([compressed]),
          });

          const advanced = await withPlatformAdminTransaction(deps.db, (tx) =>
            agentSessionRepository.advanceColdArchivePointerPlatform(tx, {
              tenantId,
              sessionId,
              expectedArchivedSeq: session.coldArchivedSeq,
              nextArchivedSeq: maxSeq,
              coldArchiveFileId: ingested.fileId,
            }),
          );
          if (advanced) {
            archived += 1;
            if (session.coldArchiveFileId && session.coldArchiveFileId !== ingested.fileId) {
              void deps.fileQueryPort
                .markFileDeleted(tenantId, session.coldArchiveFileId as FileId)
                .catch(() => {});
            }
          }
        } catch (err) {
          failed += 1;
          deps.logger.warn(
            {
              err,
              tenantId: session.tenantId,
              sessionId: session.id,
              lastEventSeq: session.lastEventSeq,
            },
            '会话 COS 异步冷归档失败，将在下个周期自动重试',
          );
        }
      }

      return { scanned: candidates.length, archived, failed };
    },
  };
}
