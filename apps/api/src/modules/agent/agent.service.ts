import type { CreditQueryPort } from '@lingshu/core-domains/credit';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentRunRepository,
  agentSessionRepository,
  canReadAgentSession,
  canWriteAgentSession,
  withTenantTransaction,
  type AgentRunRow,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  createRedisAgentCoordinator,
  decodeSessionArchiveZstd,
  projectDisplayMessages,
  type ProjectedSessionMessage,
  type RedisAgentCoordinator,
} from '@lingshu/dsh-plugins';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  RedisKeys,
  resolveHarnessRunPolicy,
  type AgentRunId,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type AgentThinkingMode,
  type FileId,
  type Logger,
  type SessionId,
  type SessionQueuePolicy,
  type TenantContext,
} from '@lingshu/shared';
import type { AgentWorkerClient } from './agent-worker.client.js';

export interface AgentSessionDto {
  readonly id: SessionId;
  readonly storeId: string | null;
  readonly createdBy: string;
  readonly agentCode: string;
  readonly title: string;
  readonly titleSource: string;
  readonly status: AgentSessionStatus;
  readonly visibilityScope: AgentSessionVisibility;
  readonly spawnSource: string;
  readonly eventCount: number;
  readonly archiveVersion: number;
  readonly lastRunId: string | null;
  readonly lastActiveAt: string;
  readonly archivedAt: string | null;
  readonly createdAt: string;
}

export interface AgentSessionDetailDto extends AgentSessionDto {
  readonly messages: readonly ProjectedSessionMessage[];
}

export type SendMessageReceiptDto =
  | { readonly mode: 'DISPATCHED'; readonly runId: AgentRunId }
  | { readonly mode: 'QUEUED'; readonly activeRunId: AgentRunId; readonly queuePosition: number };

function toSessionDto(row: AgentSessionRow): AgentSessionDto {
  return {
    id: row.id as SessionId,
    storeId: row.storeId,
    createdBy: row.createdBy,
    agentCode: row.agentCode,
    title: row.title,
    titleSource: row.titleSource,
    status: row.status,
    visibilityScope: row.visibilityScope,
    spawnSource: row.spawnSource,
    eventCount: row.eventCount,
    archiveVersion: row.archiveVersion,
    lastRunId: row.lastRunId,
    lastActiveAt: row.lastActiveAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function encodeCursor(row: AgentSessionRow): string {
  return Buffer.from(`${row.lastActiveAt.toISOString()}|${row.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw?: string): { readonly lastActiveAt: Date; readonly id: SessionId } | undefined {
  if (!raw) return undefined;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const [iso, id] = decoded.split('|');
    if (!iso || !id) return undefined;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return undefined;
    return { lastActiveAt: d, id: id as SessionId };
  } catch {
    return undefined;
  }
}

export interface MerchantAgentServiceDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly creditQueryPort: CreditQueryPort;
  readonly workerClient: AgentWorkerClient;
  readonly logger: Logger;
}

/** 商家端 Agent 会话控制面、入口预检与并发调度服务 */
export function createMerchantAgentService(deps: MerchantAgentServiceDeps) {
  const coordinator: RedisAgentCoordinator = createRedisAgentCoordinator(deps.redis);

  function actorOf(ctx: TenantContext) {
    return { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
  }

  async function requireReadableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentSessionRepository.findById(tx, ctx.tenantId, sessionId),
    );
    if (!row) {
      throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
    }
    if (!canReadAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您无权查看该会话');
    }
    return row;
  }

  async function requireWritableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await requireReadableSession(ctx, sessionId);
    if (!canWriteAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您仅对该会话具有只读权限');
    }
    return row;
  }

  return {
    async createSession(
      ctx: TenantContext,
      input: {
        readonly title?: string;
        readonly visibilityScope?: AgentSessionVisibility;
        readonly agentCode?: string;
      },
    ): Promise<AgentSessionDto> {
      const sessionId = IdFactory.session();
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.create(tx, ctx.tenantId, {
          id: sessionId,
          storeId: ctx.storeId ?? null,
          createdBy: ctx.userId,
          agentCode: input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE,
          title: input.title ? buildImmediateSessionTitle(input.title) : '新对话',
          titleSource: input.title ? 'USER_RENAMED' : 'TRUNCATED',
          visibilityScope: input.visibilityScope ?? 'PRIVATE',
          spawnSource: 'USER_CHAT',
        }),
      );
      return toSessionDto(row);
    },

    async listSessions(
      ctx: TenantContext,
      filter: {
        readonly cursor?: string;
        readonly limit?: number;
        readonly status?: AgentSessionStatus;
        readonly includeStoreShared?: boolean;
      },
    ): Promise<{ readonly items: AgentSessionDto[]; readonly nextCursor: string | null; readonly hasMore: boolean }> {
      const limit = Math.max(1, Math.min(50, filter.limit ?? 20));
      const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.listVisible(tx, ctx.tenantId, {
          ...actorOf(ctx),
          status: filter.status,
          includeStoreShared: filter.includeStoreShared,
          cursor: decodeCursor(filter.cursor),
          limit: limit + 1,
        }),
      );
      const hasMore = rows.length > limit;
      const sliced = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore && sliced.length > 0 ? encodeCursor(sliced[sliced.length - 1]!) : null;
      return {
        items: sliced.map(toSessionDto),
        nextCursor,
        hasMore,
      };
    },

    async getSessionDetail(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDetailDto> {
      const row = await requireReadableSession(ctx, sessionId);
      let messages: ProjectedSessionMessage[] = [];

      if (row.archiveFileId) {
        const { buffer } = await deps.fileQueryPort.getObjectBuffer(
          ctx.tenantId,
          row.archiveFileId as FileId,
        );
        const decoded = await decodeSessionArchiveZstd(buffer);
        messages = projectDisplayMessages(decoded.events);
      }

      return {
        ...toSessionDto(row),
        messages,
      };
    },

    async updateSession(
      ctx: TenantContext,
      sessionId: SessionId,
      patch: { readonly title?: string; readonly visibilityScope?: AgentSessionVisibility },
    ): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateMetadata(tx, ctx.tenantId, sessionId, patch),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async archiveSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateArchiveStatus(tx, ctx.tenantId, sessionId),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async deleteSession(ctx: TenantContext, sessionId: SessionId): Promise<{ readonly deleted: true }> {
      await requireWritableSession(ctx, sessionId);
      const activeRun = await deps.redis.get(RedisKeys.agentSessionActive(ctx.tenantId, sessionId));
      if (activeRun) {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '当前会话有运行中的任务，请先中止后再删除',
        });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.softDelete(tx, ctx.tenantId, sessionId),
      );
      return { deleted: true };
    },

    async sendMessage(
      ctx: TenantContext,
      sessionId: SessionId,
      input: {
        readonly content: string;
        readonly fileIds?: readonly FileId[];
        readonly thinkingMode?: AgentThinkingMode;
        readonly sessionQueuePolicy?: SessionQueuePolicy;
        readonly idempotencyKey: string;
      },
    ): Promise<SendMessageReceiptDto> {
      const session = await requireWritableSession(ctx, sessionId);
      if (session.status === 'ARCHIVED') {
        throw AppError.of({
          code: 'AGENT_SESSION_ARCHIVED',
          httpStatus: 409,
          message: '该会话已归档，仅支持只读查看',
        });
      }

      // 幂等重放检查：已创建过同 idempotencyKey 的 Run 直接返回
      const existingRun = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if (existingRun) {
        return { mode: 'DISPATCHED', runId: existingRun.id as AgentRunId };
      }

      // 入口快速只读积分预检（不预扣，仅拦截冻结账户与净可用余额 <= 0）
      const balance = await deps.creditQueryPort.getAccountSummary(ctx);
      if (balance.status === 'FROZEN') {
        throw AppError.of({
          code: 'CREDIT_ACCOUNT_FROZEN',
          httpStatus: 403,
          message: '积分账户已冻结，暂无法发起对话',
        });
      }
      if (balance.signedNetAvailablePoints <= 0) {
        throw AppError.insufficientCredits('算力积分不足，请先充值后再发起对话');
      }

      // 校验所有引用 993 fileIds 归属本租户且为 CONFIRMED
      const fileIds = input.fileIds ?? [];
      for (const fid of fileIds) {
        await deps.fileQueryPort.getConfirmedFile(ctx.tenantId, fid);
      }

      // 若为默认“新对话”占位标题，首条消息立刻截断更新标题（保持 titleSource='TRUNCATED' 供异步语义标题升级）
      if (session.title === '新对话' && session.titleSource === 'TRUNCATED') {
        const immediateTitle = buildImmediateSessionTitle(input.content);
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentSessionRepository.updateImmediateTitleIfDefault(tx, ctx.tenantId, sessionId, immediateTitle),
        );
      }

      const policy = resolveHarnessRunPolicy({
        thinkingMode: input.thinkingMode ?? 'AUTO',
        sessionQueuePolicy: input.sessionQueuePolicy ?? 'QUEUE_COALESCE',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
      });
      const candidateRunId = IdFactory.agentRun();

      const acquireRes = await coordinator.acquireOrEnqueue({
        tenantId: ctx.tenantId,
        sessionId,
        candidateRunId,
        policy: policy.sessionQueuePolicy,
        payload: {
          idempotencyKey: input.idempotencyKey,
          triggeredBy: ctx.userId,
          traceId: ctx.traceId,
          content: input.content,
          fileIds,
          thinkingMode: policy.thinkingMode,
          enqueuedAtIso: new Date().toISOString(),
        },
      });

      if (acquireRes.outcome === 'QUEUED' || acquireRes.outcome === 'QUEUED_DUPLICATE') {
        return {
          mode: 'QUEUED',
          activeRunId: acquireRes.activeRunId,
          queuePosition: acquireRes.queuePosition,
        };
      }
      if (acquireRes.outcome === 'BUSY') {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '当前会话正在处理上一条消息，请稍候',
        });
      }
      if (acquireRes.outcome === 'QUEUE_FULL') {
        throw AppError.of({
          code: 'AGENT_SESSION_QUEUE_FULL',
          httpStatus: 429,
          message: '当前会话排队消息已达上限（5 条），请等待当前回复完成',
          retryable: true,
        });
      }

      // DISPATCH 分支：申请租户 ZSET 并发槽（F-05 透传套餐 cloudConcurrencyLimit）
      const concLimit =
        ctx.entitlements?.cloudConcurrencyLimit ?? AGENT_KERNEL_INVARIANTS.DEFAULT_CONCURRENCY_FALLBACK;
      const slotAcquired = await coordinator.acquireConcurrencySlot({
        tenantId: ctx.tenantId,
        runId: candidateRunId,
        limit: concLimit,
      });
      if (!slotAcquired) {
        // 立刻回滚刚刚占住的会话写锁，防止 30s 空锁残留
        await coordinator.finishOrDequeue({
          tenantId: ctx.tenantId,
          sessionId,
          currentRunId: candidateRunId,
          nextRunId: IdFactory.agentRun(),
          skipDequeue: true,
        });
        throw AppError.of({
          code: 'AGENT_CONCURRENCY_LIMITED',
          httpStatus: 429,
          message: `当前企业同时运行的 AI 对话已达套餐并发上限（${concLimit}），请稍候或升级套餐`,
          retryable: true,
          action: 'UPGRADE_PLAN',
        });
      }

      // 落库 RUNNING 记录并派发至 agent-worker
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.create(tx, ctx.tenantId, {
          id: candidateRunId,
          sessionId,
          storeId: ctx.storeId ?? null,
          triggeredBy: ctx.userId,
          traceId: ctx.traceId,
          idempotencyKey: input.idempotencyKey,
          agentCode: session.agentCode,
          thinkingMode: policy.thinkingMode,
          outputComplianceMode: policy.outputComplianceMode,
          maxSteps: policy.maxSteps,
          maxRunCredits: policy.maxRunCredits,
        }),
      );

      try {
        await deps.workerClient.dispatchRun({
          runId: candidateRunId,
          sessionId,
          tenantId: ctx.tenantId,
          storeId: ctx.storeId,
          userId: ctx.userId,
          role: ctx.role,
          traceId: ctx.traceId,
          agentCode: session.agentCode,
          userText: input.content,
          fileIds,
          policy: {
            maxSteps: policy.maxSteps,
            maxRunCredits: policy.maxRunCredits,
            maxRunDurationMs: policy.maxRunDurationMs,
            sessionQueuePolicy: policy.sessionQueuePolicy,
            outputComplianceMode: policy.outputComplianceMode,
            thinkingMode: policy.thinkingMode,
          },
        });
      } catch (err) {
        // 派发失败立即回滚并发槽、会话锁与 Run 状态
        await coordinator.releaseConcurrencySlot(ctx.tenantId, candidateRunId).catch(() => {});
        await coordinator
          .finishOrDequeue({
            tenantId: ctx.tenantId,
            sessionId,
            currentRunId: candidateRunId,
            nextRunId: IdFactory.agentRun(),
            skipDequeue: true,
          })
          .catch(() => {});
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          agentRunRepository.completeRun(tx, ctx.tenantId, candidateRunId, {
            status: 'FAILED',
            turnEndReason: 'INTERNAL_ERROR',
            stepCount: 0,
            totalDurationMs: 0,
            toolCallCount: 0,
            toolSuccessCount: 0,
            toolErrorCount: 0,
            toolTotalMs: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheHitTokens: 0,
            cacheHitRateBps: 0,
            consumedCredits: 0,
            wastedCredits: 0,
            wastedCreditRatioBps: 0,
            errorCode: 'AGENT_WORKER_UNAVAILABLE',
          }),
        ).catch(() => {});
        throw err;
      }

      return { mode: 'DISPATCHED', runId: candidateRunId };
    },

    async getRunForStream(ctx: TenantContext, runId: AgentRunId): Promise<{ readonly run: AgentRunRow; readonly session: AgentSessionRow }> {
      const run = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findById(tx, ctx.tenantId, runId),
      );
      if (!run) {
        throw AppError.of({ code: 'AGENT_RUN_NOT_FOUND', httpStatus: 404, message: '运行记录不存在' });
      }
      const session = await requireReadableSession(ctx, run.sessionId as SessionId);
      return { run, session };
    },

    async markClientDisconnected(ctx: TenantContext, runId: AgentRunId): Promise<void> {
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.markClientDisconnected(tx, ctx.tenantId, runId),
      );
    },

    async cancelRun(ctx: TenantContext, runId: AgentRunId): Promise<{ readonly runId: AgentRunId; readonly status: string }> {
      const run = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentRunRepository.findById(tx, ctx.tenantId, runId),
      );
      if (!run) {
        throw AppError.of({ code: 'AGENT_RUN_NOT_FOUND', httpStatus: 404, message: '运行记录不存在' });
      }
      await requireWritableSession(ctx, run.sessionId as SessionId);

      if (run.status !== 'RUNNING') {
        return { runId, status: run.status };
      }

      await coordinator.requestCancel({
        tenantId: ctx.tenantId,
        sessionId: run.sessionId as SessionId,
        runId,
      });
      return { runId, status: 'ABORTING' };
    },
  };
}

export type MerchantAgentService = ReturnType<typeof createMerchantAgentService>;
