import { Readable } from 'node:stream';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  agentSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type {
  AgentRunId,
  FileId,
  Logger,
  SessionId,
  TenantContext,
  TenantId,
} from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-agent-coordinator.js';
import {
  decodeSessionArchiveZstd,
  encodeSessionArchiveZstd,
  type LingshuSessionEvent,
  type LingshuSessionHeader,
} from './session-archive-codec.js';

export interface LoadedSessionArchive {
  readonly header: LingshuSessionHeader;
  readonly inheritedEventCount: number;
  readonly events: LingshuSessionEvent[];
  readonly archiveVersion: number;
  readonly archiveFileId: FileId | null;
}

export interface SessionPgCosStoreDeps {
  readonly db: LingShuDb;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly coordinator: RedisAgentCoordinator;
  readonly logger: Logger;
}

/**
 * session-pg-cos 混合持久化器：
 * - PG agent_sessions 存索引、可见性、归档文件指针与乐观版本号；
 * - 真实 993 COS agent/session_archive 存异步 Zstd 压缩的全量 JSONL 事件流；
 * - 写入前强制校验 Redis 会话写锁归属 + PG archive_version 乐观推进，杜绝双 Worker 乱序覆盖。
 */
export function createSessionPgCosStore(deps: SessionPgCosStoreDeps) {
  return {
    async loadSessionArchive(tenantId: TenantId, sessionId: SessionId): Promise<LoadedSessionArchive> {
      const session = await withTenantTransaction(deps.db, tenantId, (tx) =>
        agentSessionRepository.findById(tx, tenantId, sessionId),
      );
      if (!session) {
        throw new Error(`会话不存在：${sessionId}`);
      }

      if (!session.archiveFileId) {
        return {
          header: {
            version: 4,
            id: sessionId,
            createdAt: session.createdAt.getTime(),
            isSeeded: session.inheritedEventCount > 0,
            ...(session.parentSessionId ? { parentSession: session.parentSessionId as SessionId } : {}),
            ...(session.rootSessionId ? { rootSession: session.rootSessionId as SessionId } : {}),
            agentPreset: session.agentCode,
          },
          inheritedEventCount: session.inheritedEventCount,
          events: [],
          archiveVersion: session.archiveVersion,
          archiveFileId: null,
        };
      }

      const fileId = session.archiveFileId as FileId;
      const { buffer } = await deps.fileQueryPort.getObjectBuffer(tenantId, fileId);
      const decoded = await decodeSessionArchiveZstd(buffer);
      return {
        header: decoded.header,
        inheritedEventCount: decoded.inheritedEventCount,
        events: [...decoded.events],
        archiveVersion: session.archiveVersion,
        archiveFileId: fileId,
      };
    },

    async saveSessionCheckpoint(
      ctx: TenantContext,
      input: {
        readonly sessionId: SessionId;
        readonly runId: AgentRunId;
        readonly header: LingshuSessionHeader;
        readonly inheritedEventCount: number;
        readonly events: readonly LingshuSessionEvent[];
        readonly expectedVersion: number;
        readonly skipLockCheck?: boolean;
      },
    ): Promise<{ readonly saved: boolean; readonly nextVersion: number; readonly archiveFileId?: FileId }> {
      if (!input.skipLockCheck) {
        const ownsLock = await deps.coordinator.verifySessionLockOwner(
          ctx.tenantId,
          input.sessionId,
          input.runId,
        );
        if (!ownsLock) {
          deps.logger.warn(
            { traceId: ctx.traceId, tenantId: ctx.tenantId, sessionId: input.sessionId, runId: input.runId },
            '会话写锁已易主，放弃过期的检查点归档写入',
          );
          return { saved: false, nextVersion: input.expectedVersion };
        }
      }

      const nextVersion = input.expectedVersion + 1;
      const compressed = await encodeSessionArchiveZstd(
        input.header,
        input.inheritedEventCount,
        input.events,
      );

      const ingested = await deps.fileService.ingestServerStream(ctx, {
        bizDomain: 'agent',
        bizScene: 'session_archive',
        fileName: `${input.sessionId}-v${nextVersion}.jsonl.zst`,
        mimeType: 'application/zstd',
        contentLength: compressed.byteLength,
        idempotencyKey: `archive:${input.sessionId}:v${nextVersion}`,
        stream: Readable.from([compressed]),
      });

      const advanced = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.advanceArchivePointer(tx, ctx.tenantId, {
          sessionId: input.sessionId,
          expectedVersion: input.expectedVersion,
          archiveFileId: ingested.fileId,
          eventCount: input.events.length,
          lastRunId: input.runId,
        }),
      );

      if (!advanced) {
        deps.logger.warn(
          {
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            sessionId: input.sessionId,
            expectedVersion: input.expectedVersion,
          },
          '归档乐观版本号冲突，已忽略过时归档指针更新',
        );
        return { saved: false, nextVersion: input.expectedVersion };
      }

      return { saved: true, nextVersion, archiveFileId: ingested.fileId };
    },
  };
}

export type SessionPgCosStore = ReturnType<typeof createSessionPgCosStore>;
