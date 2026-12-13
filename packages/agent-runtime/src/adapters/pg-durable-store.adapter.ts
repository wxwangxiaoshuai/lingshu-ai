import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FileQueryPort, FileService } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentLedgerRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  toLingshuSessionEvent,
  withTenantTransaction,
  type AgentLedgerEntryRow,
  type AgentThreadStateRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  AGENT_DURABLE_INVARIANTS,
  AppError,
  type AgentThreadId,
  type AgentTurnId,
  type FileId,
  type Logger,
  type SessionId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import {
  isSpilledPayloadRef,
  type DurableCommitPort,
  type DurableMilestoneCommitInput,
  type DurableMilestoneCommitResult,
  type LoadedPgContext,
  type SpilledPayloadRef,
} from '../core/durable-types.js';
import type { ArchiveStorePort, LingshuSessionEvent, LoadedSessionArchive } from '../core/types.js';

export interface PgDurableStoreDeps {
  readonly db: LingShuDb;
  readonly fileService: FileService;
  readonly fileQueryPort: FileQueryPort;
  readonly logger: Logger;
  /** 仅用于测试覆盖 64KB 默认阈值 */
  readonly spillThresholdBytes?: number;
  /** 事务提交成功后统一回调发布 Session :committed 唤醒信号 */
  readonly onEventsCommitted?: (tenantId: TenantId, sessionId: SessionId, lastSeq: number) => Promise<void>;
}

/** 事务外检查并执行 64KB COS Spill：失败显式抛错，严禁静默降级（BR-07） */
async function maybeSpillPayloadOutsideTx(
  deps: PgDurableStoreDeps,
  ctx: TenantContext,
  scopeTag: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const threshold = deps.spillThresholdBytes ?? AGENT_DURABLE_INVARIANTS.PAYLOAD_SPILL_THRESHOLD_BYTES;
  const serialized = JSON.stringify(payload);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength <= threshold) return payload;

  const digest = createHash('sha256').update(serialized).digest('hex').slice(0, 16);
  const ingested = await deps.fileService.ingestServerStream(ctx, {
    bizDomain: 'agent',
    bizScene: 'payload_spill',
    fileName: `${scopeTag}.json`,
    mimeType: 'application/json',
    contentLength: byteLength,
    idempotencyKey: `spill:${scopeTag}:${digest}`,
    stream: Readable.from([Buffer.from(serialized, 'utf8')]),
  });

  const ref: SpilledPayloadRef = {
    __spilled: true,
    fileId: ingested.fileId,
    byteLength,
    preview: serialized.slice(0, 512),
  };
  return ref as unknown as Record<string, unknown>;
}

/** 回读 COS Spill 正文：失败显式抛错，绝不静默降级为空（BR-07） */
async function resolveSpilledPayload(
  deps: PgDurableStoreDeps,
  tenantId: TenantId,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!isSpilledPayloadRef(payload)) return payload;
  const { buffer } = await deps.fileQueryPort.getObjectBuffer(tenantId, payload.fileId);
  return JSON.parse(buffer.toString('utf8')) as Record<string, unknown>;
}

/**
 * PG 唯一热真源持久化适配器（取代 session-pg-cos.adapter.ts）：
 * - 事务外执行 >64KB 大载荷 COS Spill；
 * - 单租户事务内原子执行 Fencing 校验 + agent_events + agent_ledger_entries + agent_thread_states CAS；
 * - 在线读取 100% 走 PG agent_events，遇 __spilled 指针按需从 993 回读。
 */
export function createPgDurableStore(deps: PgDurableStoreDeps): DurableCommitPort {
  const resolveSpill = (tenantId: TenantId, payload: Record<string, unknown>) =>
    resolveSpilledPayload(deps, tenantId, payload);

  return {
    resolveSpilledPayload: resolveSpill,

    async commitMilestone(
      ctx: TenantContext,
      input: DurableMilestoneCommitInput,
    ): Promise<DurableMilestoneCommitResult> {
      // 1. 严格在 PG 事务外完成所有 >64KB 载荷的 COS Spill（失败直接向上抛错，零 PG 写入）
      const preparedEvents = await Promise.all(
        input.events.map(async (evt, idx) => ({
          eventType: evt.type,
          payloadJson: await maybeSpillPayloadOutsideTx(
            deps,
            ctx,
            `${input.turnId}-evt-${idx}`,
            evt.payload,
          ),
          ignorable: evt.ignorable ?? false,
          surfaceOpJson:
            evt.surfaceOp && typeof evt.surfaceOp === 'object'
              ? (evt.surfaceOp as unknown as Record<string, unknown>)
              : null,
        })),
      );

      const preparedLedgers = await Promise.all(
        input.ledgerMutations.map(async (m, idx) => ({
          ...m,
          resultJson:
            m.resultJson !== undefined && m.resultJson !== null
              ? await maybeSpillPayloadOutsideTx(deps, ctx, `${m.entryId}-res-${idx}`, m.resultJson)
              : m.resultJson,
        })),
      );

      // 2. 单 PG 租户事务原子提交：Fencing -> Events -> Ledger -> ThreadState CAS
      const commitRes = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const fencedOk = await agentTurnRepository.assertFencingToken(tx, ctx.tenantId, {
          turnId: input.turnId,
          fencingToken: input.fencingToken,
        });
        if (!fencedOk) {
          throw AppError.of({
            code: 'AGENT_TURN_FENCING_LOST',
            httpStatus: 409,
            message: 'Turn 租约已被其他实例接管，当前写入已拒绝',
          });
        }

        const assignedSeqs =
          preparedEvents.length > 0
            ? await agentEventRepository.appendEventsAtomic(tx, ctx.tenantId, {
                sessionId: input.sessionId,
                threadId: input.threadId,
                turnId: input.turnId,
                runId: input.runId,
                events: preparedEvents,
              })
            : [];
        const lastAssignedSeq = assignedSeqs[assignedSeqs.length - 1] ?? null;

        for (const p of input.eventPayloadPatches ?? []) {
          await agentEventRepository.patchEventPayload(tx, ctx.tenantId, {
            sessionId: input.sessionId,
            seq: p.seq,
            patch: p.patch,
          });
        }

        for (const mut of preparedLedgers) {
          const appliedAtEventSeq =
            mut.explicitAppliedAtEventSeq !== undefined
              ? mut.explicitAppliedAtEventSeq
              : mut.bindAppliedToEventIndex !== undefined
                ? (assignedSeqs[mut.bindAppliedToEventIndex] ?? lastAssignedSeq)
                : undefined;

          if (mut.create) {
            await agentLedgerRepository.createPlannedOrDispatched(tx, ctx.tenantId, {
              id: mut.entryId,
              sessionId: input.sessionId,
              threadId: input.threadId,
              turnId: input.turnId,
              originRunId: input.runId,
              stepSeq: mut.create.stepSeq,
              entryKind: mut.create.entryKind,
              idempotencyKey: mut.create.idempotencyKey,
              status: mut.status
                ? (mut.status as 'PLANNED' | 'DISPATCHED' | 'WAITING' | 'COMPLETED')
                : mut.create.status,
              recoveryPolicy: mut.create.recoveryPolicy ?? null,
              billingHoldId: mut.billingHoldId !== undefined ? mut.billingHoldId : (mut.create.billingHoldId ?? null),
              toolCallId: mut.create.toolCallId ?? null,
              toolName: mut.create.toolName ?? null,
              waitKind: mut.waitKind !== undefined ? mut.waitKind : (mut.create.waitKind ?? null),
              signalKey: mut.signalKey !== undefined ? mut.signalKey : (mut.create.signalKey ?? null),
              deadlineAt: mut.deadlineAt !== undefined ? mut.deadlineAt : (mut.create.deadlineAt ?? null),
              inputHash: mut.create.inputHash ?? null,
              inputJson: mut.create.inputJson ?? null,
              resultJson: mut.resultJson ?? null,
              evidenceRefsJson:
                mut.evidenceRefsJson !== undefined ? mut.evidenceRefsJson : (mut.create.evidenceRefsJson ?? null),
              appliedAtEventSeq: appliedAtEventSeq ?? null,
            });
          } else {
            await agentLedgerRepository.applyMutation(tx, ctx.tenantId, {
              entryId: mut.entryId,
              ...(mut.status !== undefined ? { status: mut.status } : {}),
              ...(mut.billingHoldId !== undefined ? { billingHoldId: mut.billingHoldId } : {}),
              ...(mut.waitKind !== undefined ? { waitKind: mut.waitKind } : {}),
              ...(mut.signalKey !== undefined ? { signalKey: mut.signalKey } : {}),
              ...(mut.deadlineAt !== undefined ? { deadlineAt: mut.deadlineAt } : {}),
              ...(mut.resultJson !== undefined ? { resultJson: mut.resultJson } : {}),
              ...(mut.evidenceRefsJson !== undefined ? { evidenceRefsJson: mut.evidenceRefsJson } : {}),
              ...(appliedAtEventSeq !== undefined ? { appliedAtEventSeq } : {}),
            });
          }
        }

        const updatedRevisions: Record<string, number> = {};
        for (const st of input.threadStateMutations ?? []) {
          const nextRev = await agentThreadStateRepository.upsertCas(tx, ctx.tenantId, {
            threadId: input.threadId,
            namespace: st.namespace,
            schemaVersion: st.schemaVersion,
            expectedRevision: st.expectedRevision,
            stateJson: st.stateJson,
          });
          updatedRevisions[st.namespace] = nextRev;
        }

        return { assignedSeqs, updatedRevisions };
      });

      // 3. 事务提交成功后发布 Session :committed 唤醒（失败仅记录日志，15s keepalive 兜底扫 PG）
      const lastSeq = commitRes.assignedSeqs[commitRes.assignedSeqs.length - 1];
      if (lastSeq !== undefined && deps.onEventsCommitted) {
        await deps.onEventsCommitted(ctx.tenantId, input.sessionId, lastSeq).catch((err) => {
          deps.logger.warn(
            { err, traceId: ctx.traceId, tenantId: ctx.tenantId, sessionId: input.sessionId, lastSeq },
            '发布 Session :committed 唤醒信号失败（将由网关兜底补读）',
          );
        });
      }

      return commitRes;
    },

    async loadContextFromPg(
      ctx: TenantContext,
      input: { readonly sessionId: SessionId; readonly threadId: AgentThreadId },
    ): Promise<LoadedPgContext> {
      const { compactionEvent, coveredUntilSeq, events, threadStates } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const comp = await agentEventRepository.listSinceLastCompaction(
            tx,
            ctx.tenantId,
            input.sessionId,
          );
          const states = await agentThreadStateRepository.listByThread(tx, ctx.tenantId, input.threadId);
          return { ...comp, threadStates: states };
        },
      );

      // 事务外按需回读 __spilled 载荷（失败显式抛错，严禁静默降级）
      const resolvedEvents: LingshuSessionEvent[] = [];
      for (const row of events) {
        const view = toLingshuSessionEvent(row);
        const data = await resolveSpill(ctx.tenantId, view.data);
        resolvedEvents.push({
          ...view,
          type: view.type as LingshuSessionEvent['type'],
          data,
        });
      }

      let compactionSummaryText: string | null = null;
      if (compactionEvent) {
        const compPayload = await resolveSpill(ctx.tenantId, compactionEvent.payloadJson ?? {});
        if (typeof compPayload['summary'] === 'string') {
          compactionSummaryText = compPayload['summary'];
        }
      }

      return {
        coveredUntilSeq,
        compactionSummaryText,
        events: resolvedEvents,
        threadStates,
      };
    },

    async listTurnLedgerEntries(
      tenantId: TenantId,
      turnId: AgentTurnId,
    ): Promise<readonly AgentLedgerEntryRow[]> {
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        agentLedgerRepository.findByTurnId(tx, tenantId, turnId),
      );
    },

    async hasTurnEventType(
      tenantId: TenantId,
      turnId: AgentTurnId,
      eventType: string,
    ): Promise<boolean> {
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        agentEventRepository.hasTurnEventType(tx, tenantId, turnId, eventType),
      );
    },

    async hasChildThreadForDelegation(tenantId: TenantId, delegationId: string): Promise<boolean> {
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        agentThreadRepository.existsByDelegationId(tx, tenantId, delegationId),
      );
    },

    async getThreadState(
      tenantId: TenantId,
      threadId: AgentThreadId,
      namespace: string,
    ): Promise<AgentThreadStateRow | null> {
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        agentThreadStateRepository.getByNamespace(tx, tenantId, threadId, namespace),
      );
    },

    async listThreadStates(
      tenantId: TenantId,
      threadId: AgentThreadId,
    ): Promise<readonly AgentThreadStateRow[]> {
      return withTenantTransaction(deps.db, tenantId, (tx) =>
        agentThreadStateRepository.listByThread(tx, tenantId, threadId),
      );
    },

    async checkTurnControlAndConsumeSteers(ctx, input) {
      const snap = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentTurnRepository.consumePendingSteersFenced(tx, ctx.tenantId, input),
      );
      if (!snap) {
        throw AppError.of({
          code: 'AGENT_TURN_FENCING_LOST',
          httpStatus: 409,
          message: 'Turn 租约已失效，停止继续推进',
        });
      }
      return snap;
    },
  };
}

/**
 * 面向既有 ArchiveStorePort 的纯 PG 热读取适配器（不走在线 COS 读写）：
 * 供未切换 DurableCommitPort 的只读或轻量路径直读 PG agent_events，saveSessionCheckpoint 为纯 no-op（里程碑已由 DurableCommitPort 原子落盘）。
 */
export function createPgReadOnlyArchiveStore(deps: {
  readonly db: LingShuDb;
  readonly fileQueryPort: FileQueryPort;
}): ArchiveStorePort {
  return {
    async loadSessionArchive(tenantId: TenantId, sessionId: SessionId): Promise<LoadedSessionArchive> {
      const { session, eventRows } = await withTenantTransaction(deps.db, tenantId, async (tx) => {
        const s = await agentSessionRepository.findById(tx, tenantId, sessionId);
        if (!s) throw new Error(`会话不存在：${sessionId}`);
        const rows = await agentEventRepository.listBySessionAfterSeq(tx, tenantId, sessionId, 0);
        return { session: s, eventRows: rows };
      });

      const events: LingshuSessionEvent[] = [];
      for (const row of eventRows) {
        const view = toLingshuSessionEvent(row);
        const data = isSpilledPayloadRef(view.data)
          ? (JSON.parse((await deps.fileQueryPort.getObjectBuffer(tenantId, view.data.fileId)).buffer.toString('utf8')) as Record<string, unknown>)
          : view.data;
        events.push({ ...view, type: view.type as LingshuSessionEvent['type'], data });
      }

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
        events,
        archiveVersion: session.lastEventSeq,
        archiveFileId: null,
      };
    },

    async saveSessionCheckpoint(_ctx, input) {
      // L1+L2 里程碑已通过 PG DurableCommitPort 实时落盘，COS 冷备份交由 job-worker 异步执行
      return { saved: true, nextVersion: input.expectedVersion };
    },
  };
}
