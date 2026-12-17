import {
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import { IdFactory, type SessionId } from '@lingshu/shared';
import type { CustomRoutineTurnDispatchPort } from './proactive-routine.executor.js';

export interface PgCustomRoutineTurnDispatchDeps {
  readonly db: LingShuDb;
  /** 发送 Redis Turn Wake 唤醒通知（丢失时由 agent-worker 2.5s PG 轮询兜底） */
  readonly publishTurnWake?: (turnId: string) => Promise<void>;
}

/**
 * 方案 A 跨进程 Durable Turn 派发适配器：
 * 为 CUSTOM_ROUTINE 创建 PRIVATE/SCHEDULED_JOB 独立会话与带 unattendedReadOnlyMode=true 的 Durable Turn，
 * 交由 apps/agent-worker 按租户并发槽位排队执行并在终态同事务回写 proactive_routine_runs 与播报。
 */
export function createPgCustomRoutineTurnDispatchAdapter(
  deps: PgCustomRoutineTurnDispatchDeps,
): CustomRoutineTurnDispatchPort {
  return {
    async dispatchReadOnlyTurn(input) {
      const sessionId = IdFactory.session();
      const userPrompt = [
        `【主动托管定时任务】${input.routine.name}`,
        input.routine.instructionText?.trim() || '请按商家设定输出精简中文播报与可执行建议。',
        '',
        '要求：仅使用只读工具采集事实，输出简洁清晰的中文要点（3~5 条），禁止执行任何写操作或发起审批。',
      ].join('\n');

      const { turnId } = await withTenantTransaction(deps.db, input.ctx.tenantId, async (tx) => {
        await agentSessionRepository.create(tx, input.ctx.tenantId, {
          id: sessionId,
          storeId: input.routine.storeId ?? input.ctx.storeId ?? null,
          createdBy: input.ctx.userId,
          agentCode: 'orchestrator',
          title: `[主动托管] ${input.routine.name}`.slice(0, 80),
          titleSource: 'TRUNCATED',
          visibilityScope: 'PRIVATE',
          spawnSource: 'SCHEDULED_JOB',
        });

        const thread = await agentThreadRepository.createPrimaryIfAbsent(tx, input.ctx.tenantId, {
          sessionId,
          agentCode: 'orchestrator',
        });

        const intake = await agentTurnRepository.intakeMessage(tx, input.ctx.tenantId, {
          sessionId,
          thread,
          triggeredBy: input.ctx.userId,
          actorRole: input.ctx.role,
          storeId: input.routine.storeId ?? input.ctx.storeId ?? null,
          traceId: input.ctx.traceId,
          clientRequestId: `prtn_run_${input.runId}`,
          content: userPrompt,
          fileIds: [],
          executionOptions: {
            unattendedReadOnlyMode: true,
            proactiveRoutineRun: {
              routineId: input.routine.id,
              runId: input.runId,
              triggerMode: input.triggerMode,
              recipientUserIds: [...input.recipientUserIds],
            },
          },
        });

        return { turnId: intake.turnId };
      });

      if (deps.publishTurnWake) {
        await deps.publishTurnWake(turnId).catch(() => {});
      }

      return { turnId, sessionId: sessionId as SessionId };
    },
  };
}
