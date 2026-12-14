import { and, eq, isNull } from 'drizzle-orm';
import {
  IdFactory,
  WORKBENCH_DEFAULT_INTAKE_POLICY,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantId,
  type ThreadIntakePolicy,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentThreads, type AgentThreadRow } from '../schema/agent-durable.js';

export type { AgentThreadRow };

export interface CreatePrimaryThreadInput {
  readonly id?: AgentThreadId;
  readonly sessionId: SessionId;
  readonly agentCode: string;
  readonly presetVersion?: number | null;
  readonly stateSchemaVersion?: number;
  readonly intakePolicy?: ThreadIntakePolicy;
}

export const agentThreadRepository = {
  /** 为会话幂等创建主 Thread（parent_thread_id IS NULL，部分唯一索引兜底） */
  async createPrimaryIfAbsent(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreatePrimaryThreadInput,
  ): Promise<AgentThreadRow> {
    const existing = await this.findPrimaryBySession(tx, tenantId, input.sessionId);
    if (existing) return existing;

    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const id = input.id ?? IdFactory.agentThread();
    const rows = await scope.tx
      .insert(agentThreads)
      .values({
        id,
        tenantId,
        sessionId: input.sessionId,
        parentThreadId: null,
        delegationId: null,
        depth: 0,
        agentCode: input.agentCode,
        presetVersion: input.presetVersion ?? null,
        stateSchemaVersion: input.stateSchemaVersion ?? 1,
        intakePolicyJson: input.intakePolicy ?? WORKBENCH_DEFAULT_INTAKE_POLICY,
        activeTurnId: null,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();

    if (rows[0]) return rows[0];
    const reloaded = await this.findPrimaryBySession(tx, tenantId, input.sessionId);
    if (!reloaded) {
      throw new Error(`主 Thread 创建后回查失败: sessionId=${input.sessionId}`);
    }
    return reloaded;
  },

  /** 为多 Agent 委派创建子 Thread（depth=1 或 2，零物理外键） */
  async createChild(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly id?: AgentThreadId;
      readonly sessionId: SessionId;
      readonly parentThreadId: AgentThreadId;
      readonly delegationId: string;
      readonly depth: number;
      readonly agentCode: string;
      readonly presetVersion?: number | null;
      readonly intakePolicy?: ThreadIntakePolicy;
    },
  ): Promise<AgentThreadRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const id = input.id ?? IdFactory.agentThread();
    const rows = await scope.tx
      .insert(agentThreads)
      .values({
        id,
        tenantId,
        sessionId: input.sessionId,
        parentThreadId: input.parentThreadId,
        delegationId: input.delegationId,
        depth: input.depth,
        agentCode: input.agentCode,
        presetVersion: input.presetVersion ?? null,
        stateSchemaVersion: 1,
        intakePolicyJson: input.intakePolicy ?? WORKBENCH_DEFAULT_INTAKE_POLICY,
        activeTurnId: null,
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(tx: TenantTx, tenantId: TenantId, threadId: AgentThreadId): Promise<AgentThreadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(agentThreads, eq(agentThreads.id, threadId)).limit(1);
    return rows[0] ?? null;
  },

  async findPrimaryBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentThreadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentThreads, eq(agentThreads.sessionId, sessionId), isNull(agentThreads.parentThreadId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 受理写锁：按 threadId + sessionId 锁定 Thread 行，串行化同 Thread 排队与防抖合并 */
  async lockByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    sessionId: SessionId,
  ): Promise<AgentThreadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentThreads, eq(agentThreads.id, threadId), eq(agentThreads.sessionId, sessionId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 受理写锁：确保主 Thread 存在并加 FOR UPDATE 行锁 */
  async lockOrCreatePrimaryForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreatePrimaryThreadInput,
  ): Promise<AgentThreadRow> {
    const created = await this.createPrimaryIfAbsent(tx, tenantId, input);
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentThreads, eq(agentThreads.id, created.id))
      .for('update')
      .limit(1);
    return rows[0] ?? created;
  },

  async updateActiveTurn(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    activeTurnId: AgentTurnId | null,
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      agentThreads,
      { activeTurnId, updatedAt: new Date() },
      eq(agentThreads.id, threadId),
    );
  },

  async updateIntakePolicy(
    tx: TenantTx,
    tenantId: TenantId,
    threadId: AgentThreadId,
    intakePolicy: ThreadIntakePolicy,
  ): Promise<AgentThreadRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentThreads,
        { intakePolicyJson: intakePolicy, updatedAt: new Date() },
        eq(agentThreads.id, threadId),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 960 协议位预留：按委派账本 ID 查询是否已创建子 Thread */
  async existsByDelegationId(
    tx: TenantTx,
    tenantId: TenantId,
    delegationId: string,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentThreads, and(eq(agentThreads.delegationId, delegationId)))
      .limit(1);
    return rows.length > 0;
  },
};
