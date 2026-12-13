import { asc, eq } from 'drizzle-orm';
import {
  AppError,
  IdFactory,
  type AgentThreadId,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentThreadStates, type AgentThreadStateRow } from '../schema/agent-durable.js';

export type { AgentThreadStateRow };

export interface UpsertThreadStateCasInput {
  readonly threadId: AgentThreadId;
  readonly namespace: string;
  readonly schemaVersion?: number;
  /** 0 表示期望新建（若已存在则触发冲突）；>= 1 表示乐观锁期望当前 revision */
  readonly expectedRevision: number;
  readonly stateJson: Record<string, unknown>;
  readonly now?: Date;
}

export const agentThreadStateRepository = {
  async getByNamespace(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    namespace: string,
  ): Promise<AgentThreadStateRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        agentThreadStates,
        eq(agentThreadStates.threadId, threadId),
        eq(agentThreadStates.namespace, namespace),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listByThread(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
  ): Promise<AgentThreadStateRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentThreadStates, eq(agentThreadStates.threadId, threadId))
      .orderBy(asc(agentThreadStates.namespace));
  },

  /**
   * CAS 乐观锁更新业务进度白板：
   * - expectedRevision === 0：新建 revision = 1，若该 namespace 已存在则抛 AGENT_THREAD_STATE_CONFLICT；
   * - expectedRevision >= 1：仅当 revision = expectedRevision 时更新为 expectedRevision + 1，0 行抛冲突。
   */
  async upsertCas(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertThreadStateCasInput,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();

    if (input.expectedRevision === 0) {
      const inserted = await scope.tx
        .insert(agentThreadStates)
        .values({
          id: IdFactory.agentThreadState(),
          tenantId,
          threadId: input.threadId,
          namespace: input.namespace,
          schemaVersion: input.schemaVersion ?? 1,
          revision: 1,
          stateJson: input.stateJson,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ revision: agentThreadStates.revision });

      if (!inserted[0]) {
        throw AppError.of({
          code: 'AGENT_THREAD_STATE_CONFLICT',
          httpStatus: 409,
          message: `Thread 白板状态命名空间 "${input.namespace}" 已存在，CAS 新建冲突`,
        });
      }
      return inserted[0].revision;
    }

    const nextRevision = input.expectedRevision + 1;
    const updated = await scope
      .update(
        agentThreadStates,
        {
          schemaVersion: input.schemaVersion ?? 1,
          revision: nextRevision,
          stateJson: input.stateJson,
          updatedAt: now,
        },
        eq(agentThreadStates.threadId, input.threadId),
        eq(agentThreadStates.namespace, input.namespace),
        eq(agentThreadStates.revision, input.expectedRevision),
      )
      .returning({ revision: agentThreadStates.revision });

    if (!updated[0]) {
      throw AppError.of({
        code: 'AGENT_THREAD_STATE_CONFLICT',
        httpStatus: 409,
        message: `Thread 白板状态 "${input.namespace}" 版本冲突（期望 revision=${input.expectedRevision}）`,
      });
    }
    return updated[0].revision;
  },
};
