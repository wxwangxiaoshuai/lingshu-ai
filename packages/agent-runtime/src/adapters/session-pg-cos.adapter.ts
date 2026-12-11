import { Readable } from 'node:stream';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  agentSessionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { FileId, Logger, SessionId, TenantId } from '@lingshu/shared';
import type { RedisAgentCoordinator } from '../coordination/redis-coordinator.js';
import { decodeSessionArchiveZstd, encodeSessionArchiveZstd } from '../core/session-format.js';
import type { ArchiveStorePort, LoadedSessionArchive } from '../core/types.js';

export interface SessionPgCosStoreDeps {
  readonly db: LingShuDb;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly coordinator: RedisAgentCoordinator;
  readonly logger: Logger;
}

/**
 * session-pg-cos 混合持久化适配器（实现 ArchiveStorePort）：
 * - PG agent_sessions 存索引、可见性、归档文件指针与乐观版本号；
 * - 993 COS agent/session_archive 存异步 Zstd 压缩的全量 JSONL 事件流；
 * - H-13：成功推进 archiveVersion 后异步标记被覆盖的旧中间检查点删除（由 993 孤儿清扫任务回收物理对象，失败静默告警）。
 */
export function createSessionPgCosStore(deps: SessionPgCosStoreDeps): ArchiveStorePort {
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
      try {
        const { buffer } = await deps.fileQueryPort.getObjectBuffer(tenantId, fileId);
        const decoded = await decodeSessionArchiveZstd(buffer);
        return {
          header: decoded.header,
          inheritedEventCount: decoded.inheritedEventCount,
          events: [...decoded.events],
          archiveVersion: session.archiveVersion,
          archiveFileId: fileId,
        };
      } catch (err) {
        // COS 读超时/不可用时不得阻断本轮对话：降级为空事件流，保留归档指针供后续成功写入覆盖
        deps.logger.error(
          {
            err,
            tenantId,
            sessionId,
            archiveFileId: fileId,
            archiveVersion: session.archiveVersion,
          },
          '会话归档读取失败，已降级为空事件流继续本轮',
        );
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
          archiveFileId: fileId,
        };
      }
    },

    async saveSessionCheckpoint(ctx, input) {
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
      try {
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

        // H-13：版本推进成功后异步清理被覆盖的旧版本归档对象（失败仅告警，绝不影响主流程）
        const prevFileId = input.previousArchiveFileId;
        if (prevFileId && prevFileId !== ingested.fileId) {
          void deps.fileQueryPort.markFileDeleted(ctx.tenantId, prevFileId).catch((err) => {
            deps.logger.warn(
              { err, traceId: ctx.traceId, tenantId: ctx.tenantId, sessionId: input.sessionId, prevFileId },
              '异步清理旧会话检查点归档文件失败（已静默忽略）',
            );
          });
        }

        return { saved: true, nextVersion, archiveFileId: ingested.fileId };
      } catch (err) {
        // 归档失败不得阻断对话主链路：用户已看到的流式内容优先保留，下一轮会以空/旧归档继续
        deps.logger.error(
          {
            err,
            traceId: ctx.traceId,
            tenantId: ctx.tenantId,
            sessionId: input.sessionId,
            runId: input.runId,
            expectedVersion: input.expectedVersion,
          },
          '会话检查点归档写入失败，已降级跳过本次归档',
        );
        return { saved: false, nextVersion: input.expectedVersion };
      }
    },
  };
}

export type SessionPgCosStore = ReturnType<typeof createSessionPgCosStore>;
