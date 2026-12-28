import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentThreadRepository,
  agentThreadStateRepository,
  agentTurnRepository,
  createDbPool,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { PLAN_BOARD_STATE_NAMESPACE } from '@lingshu/agent-runtime';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  type AgentThreadId,
  type PlanBoardState,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createMerchantAgentService } from './agent.service.js';
import { createAgentTurnControlService } from './agent-turn-control.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('会话任务计划取消（真机 PG+Redis）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:plan-cancel-pg', 'silent');
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const tenantId = `tn_plancxl_${suffix}` as TenantId;
  const otherTenantId = `tn_planoth_${suffix}` as TenantId;
  const ownerId = `usr_plancxl_${suffix}` as UserId;
  const otherOwnerId = `usr_planoth_${suffix}` as UserId;

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };
  const otherCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: otherTenantId,
    userId: otherOwnerId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const noopFileQueryPort: FileQueryPort = {
    async getConfirmedFile() {
      throw new Error('此场景不应读取文件');
    },
    async getSignedReadUrl() {
      throw new Error('意外读取文件地址');
    },
    async getObjectBuffer() {
      throw new Error('意外读取文件内容');
    },
    async getSignedReadUrlPlatform() {
      throw new Error('意外读取平台文件');
    },
    async markFileDeleted() {
      throw new Error('意外删除文件');
    },
    async getConfirmedFilesBatch() {
      return [];
    },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'plan-cancel-pg-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE'), ($3, $4, 'ACTIVE')`,
        [tenantId, `计划取消测试租户_${suffix}`, otherTenantId, `计划取消他租户_${suffix}`],
      );
      await client.query(
        `INSERT INTO users (id, tenant_id, mobile, display_name, password_hash, role, status)
         VALUES ($1, $2, $3, '计划取消老板', 'hash_test', 'tenant_owner', 'ACTIVE'),
                ($4, $5, $6, '他租户老板', 'hash_test', 'tenant_owner', 'ACTIVE')`,
        [ownerId, tenantId, `1390101${suffix.slice(0, 4)}`, otherOwnerId, otherTenantId, `1390102${suffix.slice(0, 4)}`],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      if (dbHandle) {
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          for (const tid of [tenantId, otherTenantId]) {
            await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_thread_states WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_turns WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_threads WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM users WHERE tenant_id = '${tid}'`);
            await tx.execute(`DELETE FROM tenants WHERE id = '${tid}'`);
          }
        });
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          for (const sqlText of [
            `SELECT count(*)::int AS cnt FROM tenants WHERE id IN ('${tenantId}', '${otherTenantId}')`,
            `SELECT count(*)::int AS cnt FROM agent_sessions WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`,
            `SELECT count(*)::int AS cnt FROM agent_thread_states WHERE tenant_id IN ('${tenantId}', '${otherTenantId}')`,
          ]) {
            const check = await tx.execute(sqlText);
            const rows = (check as unknown as { rows?: Array<{ cnt: number }> }).rows ?? [];
            expect(Number(rows[0]?.cnt ?? 0)).toBe(0);
          }
        });
      }
      if (redisHandle) {
        for (const tid of [tenantId, otherTenantId]) {
          const keys = await redisHandle.client.keys(`ls:${tid}:*`);
          if (keys.length > 0) await redisHandle.client.del(...keys);
        }
      }
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  function creditQueryPort() {
    return {
      getAccountSummary: async () => ({
        tenantId,
        status: 'ACTIVE' as const,
        availablePoints: 100,
        signedNetAvailablePoints: 100,
        heldPoints: 0,
        overdraftPoints: 0,
        expiringWithin7DaysPoints: 0,
        frozenReason: null,
        frozenAt: null,
        updatedAt: null,
      }),
    };
  }

  function service() {
    const turnControl = createAgentTurnControlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      logger,
    });
    return createMerchantAgentService({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort: noopFileQueryPort,
      creditQueryPort: creditQueryPort() as never,
      cancelTurn: turnControl.cancelTurn,
      logger,
    });
  }

  async function seedPlanSession(plan: PlanBoardState): Promise<{ sessionId: SessionId; threadId: AgentThreadId }> {
    const agent = service();
    const session = await agent.createSession(ownerCtx, { title: '计划取消会话' });
    const sessionId = session.id;
    const thread = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadRepository.findPrimaryBySession(tx, tenantId, sessionId),
    );
    if (!thread) throw new Error('missing primary thread');
    const threadId = thread.id as AgentThreadId;
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadStateRepository.upsertCas(tx, tenantId, {
        threadId,
        namespace: PLAN_BOARD_STATE_NAMESPACE,
        expectedRevision: 0,
        stateJson: plan as unknown as Record<string, unknown>,
      }),
    );
    return { sessionId, threadId };
  }

  function activePlan(planId: string): PlanBoardState {
    return {
      planId,
      goal: '完成本周到店转化复盘',
      status: 'ACTIVE',
      steps: [
        { stepId: 's1', title: '汇总线索', ownerLabel: 'AI 总管家', status: 'completed' },
        { stepId: 's2', title: '输出建议', ownerLabel: 'AI 总管家', status: 'in_progress' },
      ],
      updatedAtIso: new Date().toISOString(),
      collapsedByDefault: false,
    };
  }

  it('取消进行中计划会落库 CANCELLED，重复取消保持幂等，跨租户不可见', async () => {
    const plan = activePlan(`p_cxl_${suffix}`);
    const { sessionId, threadId } = await seedPlanSession(plan);
    const agent = service();

    const first = await agent.cancelSessionPlan(ownerCtx, sessionId, { planId: plan.planId, reason: '先停一下' });
    expect(first.alreadyTerminal).toBe(false);
    expect(first.plan.status).toBe('CANCELLED');
    expect(first.plan.cancelReason).toBe('先停一下');

    const stored = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentThreadStateRepository.getByNamespace(tx, tenantId, threadId, PLAN_BOARD_STATE_NAMESPACE),
    );
    expect(stored?.stateJson).toMatchObject({ planId: plan.planId, status: 'CANCELLED' });

    const second = await agent.cancelSessionPlan(ownerCtx, sessionId, { planId: plan.planId });
    expect(second.alreadyTerminal).toBe(true);
    expect(second.plan.status).toBe('CANCELLED');

    await expect(agent.cancelSessionPlan(otherCtx, sessionId, { planId: plan.planId })).rejects.toMatchObject({
      httpStatus: 404,
    });
  });

  it('已完成计划取消时保持 COMPLETED，不会改写成已结束', async () => {
    const plan: PlanBoardState = {
      planId: `p_done_${suffix}`,
      goal: '已完成的计划',
      status: 'COMPLETED',
      steps: [{ stepId: 's1', title: '汇总线索', ownerLabel: 'AI 总管家', status: 'completed' }],
      updatedAtIso: new Date().toISOString(),
      collapsedByDefault: true,
    };
    const { sessionId } = await seedPlanSession(plan);
    const result = await service().cancelSessionPlan(ownerCtx, sessionId, { planId: plan.planId });
    expect(result.alreadyTerminal).toBe(true);
    expect(result.plan.status).toBe('COMPLETED');
  });

  it('结束计划时若会话仍有运行中回合，会先取消该回合', async () => {
    const plan = activePlan(`p_run_${suffix}`);
    const { sessionId, threadId } = await seedPlanSession(plan);
    const turnId = IdFactory.agentTurn();
    await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
      await ptx.execute(
        `INSERT INTO agent_turns (id, tenant_id, session_id, thread_id, triggered_by, actor_role, trace_id, client_request_id, status, queue_order)
         VALUES ('${turnId}', '${tenantId}', '${sessionId}', '${threadId}', '${ownerId}', 'tenant_owner', 'trc_${turnId}', 'req_${turnId}', 'RUNNING', 1)`,
      );
    });

    const result = await service().cancelSessionPlan(ownerCtx, sessionId, { planId: plan.planId });
    expect(result.plan.status).toBe('CANCELLED');

    const turn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, turnId),
    );
    expect(turn?.status).toBe('CANCELLED');
  });

  it('计划已完成后再次取消，不会误停后来新开的运行中回合', async () => {
    const plan: PlanBoardState = {
      planId: `p_done_run_${suffix}`,
      goal: '已完成的计划',
      status: 'COMPLETED',
      steps: [{ stepId: 's1', title: '汇总线索', ownerLabel: 'AI 总管家', status: 'completed' }],
      updatedAtIso: new Date().toISOString(),
      collapsedByDefault: true,
    };
    const { sessionId, threadId } = await seedPlanSession(plan);
    const turnId = IdFactory.agentTurn();
    await withPlatformAdminTransaction(dbHandle.db, async (ptx) => {
      await ptx.execute(
        `INSERT INTO agent_turns (id, tenant_id, session_id, thread_id, triggered_by, actor_role, trace_id, client_request_id, status, queue_order)
         VALUES ('${turnId}', '${tenantId}', '${sessionId}', '${threadId}', '${ownerId}', 'tenant_owner', 'trc_${turnId}', 'req_${turnId}', 'RUNNING', 1)`,
      );
    });

    const result = await service().cancelSessionPlan(ownerCtx, sessionId, { planId: plan.planId });
    expect(result.alreadyTerminal).toBe(true);
    expect(result.plan.status).toBe('COMPLETED');

    const turn = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      agentTurnRepository.findById(tx, tenantId, turnId),
    );
    expect(turn?.status).toBe('RUNNING');
  });
});
