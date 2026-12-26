import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentRunRepository,
  agentThreadRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
} from '@lingshu/db';
import { AgentToolGovernanceRegistry, createRedisAgentCoordinator } from '@lingshu/agent-runtime';
import type { ComplianceGuardService } from '@lingshu/compliance';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type HitlApprovalId,
  type SessionId,
  type TenantContext,
} from '@lingshu/shared';
import { createAgentPresetService, type ModelRoutingQueryPort } from '../src/modules/agent/agent-preset.service.js';
import { createAdminAgentTestService } from '../src/modules/agent/admin-agent-test.service.js';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import type { AgentWorkerClient } from '../src/modules/agent/agent-worker.client.js';
import type { MerchantAgentService } from '../src/modules/agent/agent.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const describeReal = describe;

describeReal('Feature 953 管理端数字员工版本治理与平台试跑（真机 PG + Redis 集成测试）', () => {
  let dbHandle: ReturnType<typeof createDbPool>;
  let redisHandle: ReturnType<typeof createRedisClient>;
  const agentCode = `test_closure_${Date.now().toString(36)}`;
  const adminA: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: IdFactory.user(),
    role: 'platform_admin',
  };
  const adminB: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: IdFactory.user(),
    role: 'platform_admin',
  };
  const createdSessionIds: string[] = [];
  const createdApprovalIds: string[] = [];

  let profileStatus: 'ACTIVE' | 'DISABLED' = 'ACTIVE';
  const routingPort: ModelRoutingQueryPort = {
    async listChatProfiles() {
      return [
        {
          profileKey: 'chat.standard',
          displayName: '标准经营对话',
          description: '通用对话模型',
          status: profileStatus,
          capabilitiesSummary: '标准对话',
          hasBoundModels: true,
        },
      ];
    },
    async findProfileByKey(key) {
      if (key === 'chat.standard') {
        return { profileKey: key, displayName: '标准经营对话', taskType: 'CHAT', status: profileStatus };
      }
      if (key === 'embed.default') {
        return { profileKey: key, displayName: '向量模型', taskType: 'EMBEDDING', status: 'ACTIVE' };
      }
      return null;
    },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL! });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({
      url: TEST_REDIS_URL!,
      purpose: 'general',
      logger: createLogger('test-953', 'silent'),
    });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    for (const approvalId of createdApprovalIds) {
      await dbHandle.pool.query('DELETE FROM hitl_approvals WHERE id = $1', [approvalId]);
    }
    for (const sessionId of createdSessionIds) {
      await dbHandle.pool.query('DELETE FROM agent_runs WHERE session_id = $1', [sessionId]);
      await dbHandle.pool.query('DELETE FROM agent_events WHERE session_id = $1', [sessionId]);
      await dbHandle.pool.query('DELETE FROM agent_turns WHERE session_id = $1', [sessionId]);
      await dbHandle.pool.query('DELETE FROM agent_threads WHERE session_id = $1', [sessionId]);
      await dbHandle.pool.query('DELETE FROM agent_sessions WHERE id = $1', [sessionId]);
    }
    await dbHandle.pool.query('DELETE FROM agent_preset_versions WHERE agent_code = $1', [agentCode]);
    await dbHandle.pool.query('DELETE FROM agent_presets WHERE agent_code = $1', [agentCode]);
    await dbHandle.pool.query('DELETE FROM audit_logs WHERE actor_user_id = $1', [adminA.userId]);
    await redisHandle.client.del(RedisKeys.agentPresetVersionCache(agentCode)).catch(() => {});
    await redisHandle.close();
    await dbHandle.pool.end();
  });

  it('覆盖单草稿并发、乐观锁、语义无变更短路径、路由门禁、先发后灰度与试跑会话失效隔离', async () => {
    const presetService = createAgentPresetService({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRoutingQueryPort: routingPort,
    });

    // 1. 新建员工，拒绝非 4 档内置对话路由（AppError.validation 返回 422 VALIDATION_FAILED）
    await expect(
      presetService.createPreset(adminA, {
        agentCode,
        name: '闭环测试员工',
        systemPrompt: '你是测试员工',
        modelProfileKey: 'embed.default',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });

    const created = await presetService.createPreset(adminA, {
      agentCode,
      name: '闭环测试员工',
      systemPrompt: '初始提示词 v1',
      modelProfileKey: 'chat.standard',
      allowedTools: ['kb_search', 'delegate_to_agent'],
      connectorPolicy: { mode: 'NONE', allowedCategories: [], allowedConnectorIds: [] },
      delegateTargetCodes: ['geo'],
      harnessPolicy: { memoryEnabled: false, keepRecentMessages: 8 },
      hitlActionOverrides: { 'agent.handoff': 'L3_STRONG_APPROVAL' },
    });
    expect(created.version.version).toBe(1);
    expect(created.version.configRevision).toBe(1);

    // 2. 已有草稿 v1 时禁止再创建第二份草稿
    await expect(
      presetService.createVersion(adminA, agentCode, {
        systemPrompt: '冲突草稿',
        allowedTools: ['kb_search'],
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_DRAFT_EXISTS', httpStatus: 409 });

    // 3. 语义相等 PATCH 不递增 configRevision 且不改 updatedAt
    const beforeUpdatedAt = created.version.updatedAt.getTime();
    const noopPatched = await presetService.updateDraftVersion(adminA, agentCode, 1, {
      expectedRevision: 1,
      allowedTools: ['delegate_to_agent', 'kb_search'], // 顺序不同但集合一致
    });
    expect(noopPatched.configRevision).toBe(1);
    expect(noopPatched.updatedAt.getTime()).toBe(beforeUpdatedAt);

    // 4. 实质变更递增 configRevision，且旧 revision 触发 409 冲突
    const rev2 = await presetService.updateDraftVersion(adminA, agentCode, 1, {
      expectedRevision: 1,
      systemPrompt: '修订提示词 v1-r2',
    });
    expect(rev2.configRevision).toBe(2);

    await expect(
      presetService.updateDraftVersion(adminB, agentCode, 1, {
        expectedRevision: 1,
        systemPrompt: '并发旧修订写入',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_VERSION_CONFLICT', httpStatus: 409 });

    // 5. 无正式版时禁止开启灰度
    await expect(
      presetService.configureCanary(adminA, agentCode, {
        version: 1,
        canaryPercent: 20,
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_PUBLISH_REQUIRED_BEFORE_CANARY', httpStatus: 422 });

    // 6. 停用路由拦截发布；恢复后正式发布 v1
    profileStatus = 'DISABLED';
    await expect(presetService.publishVersion(adminA, agentCode, 1)).rejects.toMatchObject({
      code: 'AGENT_PRESET_ROUTING_UNAVAILABLE',
      httpStatus: 422,
    });
    profileStatus = 'ACTIVE';
    const pubV1 = await presetService.publishVersion(adminA, agentCode, 1, { expectedRevision: 2 });
    expect(pubV1.preset.publishedVersion).toBe(1);

    // 正式版不可编辑/删除
    await expect(
      presetService.updateDraftVersion(adminA, agentCode, 1, { expectedRevision: 2, systemPrompt: 'x' }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_VERSION_IMMUTABLE', httpStatus: 409 });

    // 7. 幂等创建 v2 草稿
    const v2a = await presetService.createVersion(adminA, agentCode, {
      systemPrompt: 'v2 草稿',
      allowedTools: ['kb_search'],
      createIdempotencyKey: 'idem-create-v2',
    });
    const v2b = await presetService.createVersion(adminA, agentCode, {
      systemPrompt: 'v2 草稿',
      allowedTools: ['kb_search'],
      createIdempotencyKey: 'idem-create-v2',
    });
    expect(v2a.version).toBe(2);
    expect(v2b.id).toBe(v2a.id);

    // 8. 平台试跑会话：装配真实 createAgentHitlService（V1），端到端验证原位审批无副作用 + cancelTestTurn 命中真实 runId
    const silentLogger = createLogger('test-953-hitl', 'silent');
    const stubAgentService = {} as unknown as MerchantAgentService;
    const stubWorkerClient = {
      startRun: async () => ({ runId: IdFactory.agentRun() }),
      resumeRun: async () => ({ resumed: true }),
    } as unknown as AgentWorkerClient;
    const realHitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard: {
        inspect: async () => ({ decision: 'PASS', hits: [], channel: 'GENERAL' }),
      } as unknown as ComplianceGuardService,
      toolGovernanceRegistry: new AgentToolGovernanceRegistry(),
      workerClient: stubWorkerClient,
      logger: silentLogger,
    });
    const testService = createAdminAgentTestService({
      db: dbHandle.db,
      redis: redisHandle.client,
      agentService: stubAgentService,
      hitlService: realHitlService,
      modelRoutingQueryPort: routingPort,
    });

    const testSession = await testService.createTestSession(adminA, agentCode, { presetVersion: 2 });
    createdSessionIds.push(testSession.id);
    expect(testSession.isStale).toBe(false);
    expect(testSession.presetSnapshot?.modelProfileDisplayName).toBe('标准经营对话');

    const v2UpdatedAtBeforeTest = v2a.updatedAt.getTime();
    const sent = await testService.sendTestMessage(adminA, agentCode, testSession.id as SessionId, {
      content: '你好，测试一下',
    });
    expect(sent.turnId).toBeTruthy();

    // 跨操作者 adminB 尝试续写被 403 拒绝
    await expect(
      testService.sendTestMessage(adminB, agentCode, testSession.id as SessionId, { content: '越权续写' }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 验证 last_tested_at 已写回且 updated_at 未变
    const v2AfterTest = (await presetService.listVersions(agentCode)).items.find((v) => v.version === 2)!;
    expect(v2AfterTest.lastTestedAt).not.toBeNull();
    expect(v2AfterTest.updatedAt.getTime()).toBe(v2UpdatedAtBeforeTest);

    // 8a（V1）：创建真实 PENDING 试跑审批，调用真实 decideTestApproval -> decideApproval(..., { platformTestMode: true })
    const liveApprovalId = IdFactory.hitlApproval();
    createdApprovalIds.push(liveApprovalId);
    const liveRunId = IdFactory.agentRun();
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
      const primaryThread = await agentThreadRepository.findPrimaryBySession(
        tx,
        PLATFORM_TENANT_ID,
        testSession.id as SessionId,
      );
      expect(primaryThread).not.toBeNull();
      await agentRunRepository.create(tx, PLATFORM_TENANT_ID, {
        id: liveRunId,
        sessionId: testSession.id as SessionId,
        threadId: primaryThread!.id as AgentThreadId,
        turnId: sent.turnId as AgentTurnId,
        triggeredBy: adminA.userId,
        traceId: adminA.traceId,
        idempotencyKey: `run_v1_${liveRunId}`,
        agentCode,
        presetVersion: 2,
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 10,
        maxRunCredits: 100,
      });
      await hitlApprovalRepository.replacePendingAndCreate(tx, PLATFORM_TENANT_ID, {
        id: liveApprovalId,
        sessionId: testSession.id as SessionId,
        runId: liveRunId,
        turnId: sent.turnId as AgentTurnId,
        agentCode,
        actionType: 'agent.handoff',
        toolName: 'handoff_to_agent',
        toolCallId: 'tc_test_v1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'lead.handoff',
        title: 'V1 真实原位审批验证',
        summary: '验证 platformTestMode 不报 403 且不写渐进授权记忆',
        originalArgs: { targetAgentCode: 'geo' },
        requestedBy: adminA.userId,
        expiresAt: new Date(Date.now() + 60_000),
      });
    });

    const memCountBefore = await dbHandle.pool.query(
      'SELECT COUNT(*)::int AS cnt FROM tenant_agent_memories WHERE tenant_id = $1',
      [PLATFORM_TENANT_ID],
    );
    const decided = await testService.decideTestApproval(adminA, agentCode, liveApprovalId, {
      decision: 'APPROVED',
      rememberPreference: true,
      autoApproveFuture: true,
      preferenceSummary: '不应落库的试跑偏好',
      idempotencyKey: `idem_v1_approve_${liveApprovalId}`,
    });
    expect(decided.approval.status).toBe('APPROVED');
    const memCountAfter = await dbHandle.pool.query(
      'SELECT COUNT(*)::int AS cnt FROM tenant_agent_memories WHERE tenant_id = $1',
      [PLATFORM_TENANT_ID],
    );
    expect(memCountAfter.rows[0].cnt).toBe(memCountBefore.rows[0].cnt);

    // 8b（P1-4）：验证 cancelTestTurn 命中真实 agent_runs.id（而非 turn.id 强转）
    const coordinator = createRedisAgentCoordinator(redisHandle.client);
    await testService.cancelTestTurn(adminA, agentCode, sent.turnId as AgentTurnId);
    expect(await coordinator.isCancelled(PLATFORM_TENANT_ID, liveRunId as AgentRunId)).toBe(true);
    await redisHandle.client.del(RedisKeys.tenant(PLATFORM_TENANT_ID, 'agent', `run_cancel:${liveRunId}`));

    // 构造另一条 PENDING 试跑审批用于验证草稿更新后自动失效
    const approvalId = IdFactory.hitlApproval();
    createdApprovalIds.push(approvalId);
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, PLATFORM_TENANT_ID, {
        id: approvalId,
        sessionId: testSession.id as SessionId,
        runId: IdFactory.agentRun(),
        turnId: sent.turnId as AgentTurnId,
        agentCode,
        actionType: 'agent.handoff',
        toolName: 'handoff_to_agent',
        toolCallId: 'tc_test_1',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'lead.handoff',
        title: '试跑审批',
        summary: '试跑审批摘要',
        originalArgs: {},
        requestedBy: adminA.userId,
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );

    // 修改草稿 v2 -> 旧审批自动 CANCELLED，旧试跑会话发消息与审批均报 409 AGENT_TEST_SESSION_STALE
    await presetService.updateDraftVersion(adminA, agentCode, 2, {
      expectedRevision: 1,
      systemPrompt: 'v2 草稿再次修改',
    });

    const approvalAfterEdit = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      hitlApprovalRepository.findById(tx, PLATFORM_TENANT_ID, approvalId as HitlApprovalId),
    );
    expect(approvalAfterEdit?.status).toBe('CANCELLED');

    await expect(
      testService.sendTestMessage(adminA, agentCode, testSession.id as SessionId, { content: '旧会话续写' }),
    ).rejects.toMatchObject({ code: 'AGENT_TEST_SESSION_STALE', httpStatus: 409 });

    // 9. 开启 v2 灰度 -> 关闭灰度并克隆为新草稿 v3
    const canaryOn = await presetService.configureCanary(adminA, agentCode, {
      version: 2,
      canaryPercent: 10,
    });
    expect(canaryOn.preset.canaryVersion).toBe(2);

    // 灰度中版本锁定不可编辑
    await expect(
      presetService.updateDraftVersion(adminA, agentCode, 2, { expectedRevision: 2, systemPrompt: 'x' }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_VERSION_LOCKED', httpStatus: 409 });

    const canaryOff = await presetService.configureCanary(adminA, agentCode, {
      version: 2,
      canaryPercent: 0,
      disable: true,
      cloneToDraft: true,
    });
    expect(canaryOff.preset.canaryVersion).toBeNull();
    expect(canaryOff.clonedDraftVersion?.version).toBe(3);

    // 10. 删除 v3 草稿后，再建草稿为 v4（单调不复用）
    await presetService.deleteDraftVersion(adminA, agentCode, 3, 1);
    const v4 = await presetService.createVersion(adminA, agentCode, {
      systemPrompt: 'v4 新草稿',
      allowedTools: ['kb_search'],
    });
    expect(v4.version).toBe(4);
  });
});
