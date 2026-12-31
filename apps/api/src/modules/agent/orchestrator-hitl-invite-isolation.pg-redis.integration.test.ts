import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AgentToolGovernanceRegistry,
  createCoreToolPlane,
  createDbHitlGateAdapter,
  registerSystemPackGovernanceSpecs,
  type ToolSpec,
} from '@lingshu/agent-runtime';
import { createInviteService, createPgTeamDataStore } from '@lingshu/core-domains/org';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentSessionRepository,
  createDbPool,
  hitlApprovalRepository,
  storeRepository,
  teamInviteRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type TenantTx,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  A2UI_PROTOCOL_VERSION,
  createLogger,
  IdFactory,
  INVITE_SECRET_MASK_COPY,
  SurfaceIdSchema,
  type AgentRunId,
  type AgentTurnId,
  type SessionId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { createAgentSessionSnapshotService } from './agent-session-snapshot.service.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('总管家门店钉死、邀请幂等脱敏与权限/余额最前置拦截（真机 PG+Redis）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:orch-hitl-invite', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_hitl929_${suffix}` as TenantId;
  const ownerId = `usr_own929_${suffix}` as UserId;
  const operatorId = `usr_op929_${suffix}` as UserId;
  const store1Id = `st_one929_${suffix}` as StoreId;
  const store2Id = `st_two929_${suffix}` as StoreId;
  const storeFrozenId = `st_frz929_${suffix}` as StoreId;

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerId,
    role: 'tenant_owner',
    storeId: store2Id,
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };
  const operatorCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: operatorId,
    role: 'store_operator',
    storeId: store2Id,
    entitlements: { planCode: 'PRO', cloudConcurrencyLimit: 5 },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'orch-hitl-invite-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    // 准备真实租户、门店（二店 ACTIVE + 冻结门店 FROZEN）与用户
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'ACTIVE')`, [
        tenantId,
        `929集成测试租户_${suffix}`,
      ]);
      await client.query(
        `INSERT INTO stores (id, tenant_id, name, status) VALUES ($1, $2, '一店', 'ACTIVE'), ($3, $2, '二店', 'ACTIVE'), ($4, $2, '冻结店', 'FROZEN')`,
        [store1Id, tenantId, store2Id, storeFrozenId],
      );
      await client.query(
        `INSERT INTO users (id, tenant_id, mobile, display_name, password_hash, role, status) VALUES ($1, $2, $3, '王老板', 'hash_test', 'tenant_owner', 'ACTIVE'), ($4, $2, $5, '小运营', 'hash_test', 'store_operator', 'ACTIVE')`,
        [ownerId, tenantId, `1390001${suffix.slice(-4)}`, operatorId, `1390002${suffix.slice(-4)}`],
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
          await tx.execute(`DELETE FROM agent_events WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM hitl_approvals WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM team_invites WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM agent_sessions WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM users WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM stores WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
        });
      }
      if (redisHandle) {
        const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
      }
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('AC-01 / AC-02: 二店 1 天运营邀请落库 store_id 一致、expires_at 误差 ≤ 5 分钟、幂等重放不双建且冻结门店被拒绝', async () => {
    const teamStore = createPgTeamDataStore(dbHandle.db, {
      storeQuery: {
        findStoreBasic: async (tid: TenantId, sid: StoreId, tx?: TenantTx) => {
          const row = tx
            ? await storeRepository.findById(tx, tid, sid)
            : await withTenantTransaction(dbHandle.db, tid, (t) => storeRepository.findById(t, tid, sid));
          return row ? { id: row.id as StoreId, name: row.name, status: row.status } : null;
        },
      } as never,
      tenantQuery: {} as never,
    });
    const inviteService = createInviteService({
      teamStore,
      smsProvider: { sendSms: async () => ({ ok: true, messageId: 'sms_1' }) } as never,
      logger,
    });

    const idemKey = `hitl_idem_${suffix}`;
    const beforeMs = Date.now();
    const first = await inviteService.createInvite(ownerCtx, {
      storeId: store2Id,
      role: 'store_operator',
      expiresInHours: 24,
      idempotencyKey: idemKey,
    });

    expect(first.invite.storeId).toBe(store2Id);
    const expiresMs = new Date(first.invite.expiresAt).getTime();
    const expectedMs = beforeMs + 24 * 3600 * 1000;
    expect(Math.abs(expiresMs - expectedMs)).toBeLessThanOrEqual(5 * 60 * 1000);

    // 幂等重放：相同 idempotencyKey 返回同一条邀请记录，绝不双建
    const replay = await inviteService.createInvite(ownerCtx, {
      storeId: store2Id,
      role: 'store_operator',
      expiresInHours: 24,
      idempotencyKey: idemKey,
    });
    expect(replay.invite.id).toBe(first.invite.id);
    expect(replay.invitePath).toBe(first.invitePath);

    const allInvites = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      teamInviteRepository.listInvitesByTenant(tx, tenantId),
    );
    expect(allInvites).toHaveLength(1);
    expect(allInvites[0]!.invite.storeId).toBe(store2Id);

    // 冻结门店：邀请创建应被阻断（非营业中门店）
    await expect(
      inviteService.createInvite(ownerCtx, {
        storeId: storeFrozenId,
        role: 'store_operator',
        expiresInHours: 24,
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
  });

  it('AC-03 / AC-04 + P1-02: 共享会话快照与 SSE 事实流对老板保留 inviteId、对运营隐藏复制且全路径零明文 token；纯控制帧不扫 team_invites', async () => {
    const teamStore = createPgTeamDataStore(dbHandle.db, {
      storeQuery: {
        findStoreBasic: async (tid: TenantId, sid: StoreId, tx?: TenantTx) => {
          const row = tx
            ? await storeRepository.findById(tx, tid, sid)
            : await withTenantTransaction(dbHandle.db, tid, (t) => storeRepository.findById(t, tid, sid));
          return row ? { id: row.id as StoreId, name: row.name, status: row.status } : null;
        },
      } as never,
      tenantQuery: {} as never,
    });
    const inviteService = createInviteService({
      teamStore,
      smsProvider: { sendSms: async () => ({ ok: true, messageId: 'sms_2' }) } as never,
      logger,
    });
    const created = await inviteService.createInvite(ownerCtx, {
      storeId: store2Id,
      role: 'store_operator',
      expiresInHours: 24,
      idempotencyKey: `hitl_snap_${suffix}`,
    });
    const rawToken = created.invitePath.split('/invite/')[1]!;
    expect(rawToken.length).toBeGreaterThan(10);

    const sessionId = IdFactory.session();
    const threadId = IdFactory.agentThread();
    const sessionRow = await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      const s = await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        agentCode: 'orchestrator',
        title: '二店邀请共享会话',
        storeId: store2Id,
        visibilityScope: 'TENANT_SHARED',
        createdBy: ownerId,
      });
      await agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId,
        threadId,
        events: [
          {
            eventType: 'assistant/message',
            payloadJson: { content: `已生成邀请链接 /invite/${rawToken}` },
            ignorable: false,
          },
          {
            eventType: 'a2ui/surface',
            payloadJson: {
              message: {
                version: A2UI_PROTOCOL_VERSION,
                updateComponents: {
                  surfaceId: SurfaceIdSchema.parse(`sfc_inv_${created.invite.id}`),
                  components: [
                    {
                      id: 'rcpt_inv',
                      component: 'system_op_confirm',
                      props: {
                        mode: 'RECEIPT',
                        operationTitle: '已生成二店邀请链接',
                        receiptSummary: `有效期至 2026-12-25 13:30，/invite/${rawToken}`,
                        inviteId: created.invite.id,
                        copyableLinkLabel: '复制邀请链接',
                      },
                    },
                  ],
                },
              },
            },
            ignorable: true,
          },
          {
            eventType: 'turn/state_changed',
            payloadJson: { turnId: 'turn_ctrl_1', status: 'COMPLETED' },
            ignorable: true,
          },
        ],
      });
      return s;
    });

    const snapshotService = createAgentSessionSnapshotService({
      db: dbHandle.db,
      fileQueryPort: {} as FileQueryPort,
    });

    // 老板视图：无明文 token，保留 inviteId 供 DIRECT_API 复制
    const ownerSnap = await snapshotService.buildSessionSnapshot(ownerCtx, sessionRow);
    expect(JSON.stringify(ownerSnap.snapshot)).not.toContain(rawToken);
    const ownerReceipt = ownerSnap.snapshot.messages
      .flatMap((m) => m.a2uiSurfaces ?? [])
      .find((s) => 'updateComponents' in s);
    expect(ownerReceipt).toBeDefined();
    if (ownerReceipt && 'updateComponents' in ownerReceipt) {
      expect(ownerReceipt.updateComponents.components[0]!.props['inviteId']).toBe(created.invite.id);
    }

    // 运营视图：无明文 token，剥离 inviteId 并展示 COPY-06 脱敏说明
    const opSnap = await snapshotService.buildSessionSnapshot(operatorCtx, sessionRow);
    expect(JSON.stringify(opSnap.snapshot)).not.toContain(rawToken);
    const opReceipt = opSnap.snapshot.messages
      .flatMap((m) => m.a2uiSurfaces ?? [])
      .find((s) => 'updateComponents' in s);
    expect(opReceipt).toBeDefined();
    if (opReceipt && 'updateComponents' in opReceipt) {
      const props = opReceipt.updateComponents.components[0]!.props;
      expect(props['inviteId']).toBeUndefined();
      expect(String(props['receiptSummary'])).toContain(INVITE_SECRET_MASK_COPY);
    }

    // P1-02：纯控制帧（seq > 2 仅含 turn/state_changed）严禁查询 team_invites
    const inviteListSpy = vi.spyOn(teamInviteRepository, 'listRedactionKeys');
    const ctrlBatch = await snapshotService.loadCommittedFramesAfterSeq(ownerCtx, sessionRow, 2, 50);
    expect(ctrlBatch.frames).toHaveLength(1);
    expect(ctrlBatch.frames[0]!.event).toBe('turn.state');
    expect(inviteListSpy).not.toHaveBeenCalled();
    inviteListSpy.mockRestore();
    await withTenantTransaction(dbHandle.db, tenantId, tx =>
      agentEventRepository.appendEventsAtomic(tx, tenantId, {
        sessionId, threadId, events: [{
          eventType: 'turn/state_changed',
          payloadJson: { turnId: 'atrn_queue', status: 'QUEUED',
            queuedItem: { editable: false, text: '分享 /invite/' + rawToken } },
        }],
      }));
    const queued = await snapshotService.loadCommittedFramesAfterSeq(operatorCtx, sessionRow, 3, 50);
    expect(queued.frames).toHaveLength(1);
    expect(JSON.stringify(queued.frames)).toContain(INVITE_SECRET_MASK_COPY);
    expect(JSON.stringify(queued.frames)).not.toContain(rawToken);
  });

  it('AC-14: store_operator 越权与零余额调用高风险工具均前置拦截，hitl_approvals 新增行数为 0', async () => {
    const registry = new AgentToolGovernanceRegistry();
    registerSystemPackGovernanceSpecs(registry);
    const hitlGate = createDbHitlGateAdapter({
      db: dbHandle.db,
      toolGovernanceRegistry: registry,
    });

    const inviteTool: ToolSpec = {
      name: 'sys_team_create_invite',
      description: '生成邀请链接',
      parameters: z.object({ storeId: z.string(), role: z.string() }),
      requiredPermission: 'team.manage',
      hitlLevel: 'L2_INLINE_CONFIRM',
      meterKey: 'test.invite_precheck',
      recoveryPolicy: 'IDEMPOTENT_REPLAY',
      async execute() {
        return { ok: true };
      },
    };

    const plane = createCoreToolPlane({
      tools: [inviteTool],
      hitlGate,
      toolBillingGate: {
        preCheckQuota: async () => ({ allowed: false, requiredPoints: 10, availablePoints: 0 }),
        holdCredits: async () => ({ ok: true, estimatedPoints: 10, holdId: IdFactory.hold() }),
        commitHold: async () => ({ chargedPoints: 0 }),
        releaseHold: async () => undefined,
      },
      logger,
    });

    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun() as AgentRunId;
    const turnId = IdFactory.agentTurn() as AgentTurnId;

    // 1) store_operator 越权调用（无 team.manage）
    const opRes = await plane.executeTool({
      ctx: operatorCtx,
      sessionId,
      runId,
      turnId,
      agentCode: 'orchestrator',
      toolCallId: 'tc_ac14_op',
      toolName: 'sys_team_create_invite',
      rawArgs: { storeId: store2Id, role: 'store_operator' },
      runSignal: new AbortController().signal,
    });
    expect(opRes.ok).toBe(false);
    expect(opRes.suspendedHitl).toBeUndefined();

    // 2) owner 零余额调用（逾额预校验最前置）
    const zeroCreditRes = await plane.executeTool({
      ctx: ownerCtx,
      sessionId,
      runId,
      turnId,
      agentCode: 'orchestrator',
      toolCallId: 'tc_ac14_zero',
      toolName: 'sys_team_create_invite',
      rawArgs: { storeId: store2Id, role: 'store_operator' },
      runSignal: new AbortController().signal,
    });
    expect(zeroCreditRes.ok).toBe(false);
    expect(zeroCreditRes.suspendedHitl).toBeUndefined();

    // 断言真实 PG hitl_approvals 新增行数为 0
    const approvals = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.listBySession(tx, tenantId, sessionId),
    );
    expect(approvals).toHaveLength(0);
  });
});
