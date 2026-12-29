import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  agentPresetRepository,
  agentSessionRepository,
  agentThreadRepository,
  auditRepository,
  createDbPool,
  hitlApprovalRepository,
  seedOfficialAgentPresets,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  createLogger,
  type HitlApprovalId,
  type SessionId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createAgentPresetService } from '../src/modules/agent/agent-preset.service.js';
import { createMerchantAgentSessionOperations } from '../src/modules/agent/agent-session.service.js';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const PG_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const REDIS_URL = process.env.TEST_REDIS_URL;
const shouldRun = Boolean(PG_URL && REDIS_URL);
const describeIf = describe;

const silentLogger = createLogger('test-agent-workbench-separation', 'silent');

describeIf('总管家唯一工作台、团队名录三态与管理端交互模式配置（真实 PG + Redis）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;

  const tenantId: TenantId = IdFactory.tenant();
  const ownerUserId: UserId = IdFactory.user();
  const adminUserId: UserId = IdFactory.user();
  const customAgentCode = `custom_studio_${Date.now().toString(36)}`;

  const createdSessionIds: SessionId[] = [];
  const createdApprovalIds: HitlApprovalId[] = [];
  const createdPresetCodes: string[] = [];

  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  const liteOwnerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: ownerUserId,
    role: 'tenant_owner',
    entitlements: {
      planCode: 'LITE',
      canExecuteActiveAiTasks: true,
      allowTempHire: true,
      customEnabledAgentsOverride: true,
      enabledAgents: ['orchestrator', 'acquisition', 'geo', 'wecom_basic'],
    },
  };

  const frozenLiteOwnerCtx: TenantContext = {
    ...liteOwnerCtx,
    entitlements: {
      ...liteOwnerCtx.entitlements!,
      canExecuteActiveAiTasks: false,
    },
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: PG_URL! });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: REDIS_URL!, purpose: 'general', logger: silentLogger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await seedOfficialAgentPresets(dbHandle.db);
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      // 彻底清理测试租户会话、线程、审批单（使用参数化 pool.query 避免残留）
      if (createdApprovalIds.length > 0) {
        await dbHandle.pool.query(
          'DELETE FROM hitl_approvals WHERE tenant_id = $1 AND id = ANY($2::text[])',
          [tenantId, createdApprovalIds],
        );
      }
      if (createdSessionIds.length > 0) {
        await dbHandle.pool.query(
          'DELETE FROM agent_threads WHERE tenant_id = $1 AND session_id = ANY($2::text[])',
          [tenantId, createdSessionIds],
        );
        await dbHandle.pool.query(
          'DELETE FROM agent_sessions WHERE tenant_id = $1 AND id = ANY($2::text[])',
          [tenantId, createdSessionIds],
        );
      }

      // 彻底清理测试创建的自定义数字员工及其版本与审计日志
      if (createdPresetCodes.length > 0) {
        await dbHandle.pool.query(
          'DELETE FROM agent_preset_versions WHERE agent_code = ANY($1::text[])',
          [createdPresetCodes],
        );
        await dbHandle.pool.query(
          'DELETE FROM agent_presets WHERE agent_code = ANY($1::text[])',
          [createdPresetCodes],
        );
        await dbHandle.pool.query(
          'DELETE FROM audit_logs WHERE tenant_id = $1 AND actor_user_id = $2',
          [PLATFORM_TENANT_ID, adminUserId],
        );
        for (const code of createdPresetCodes) {
          await redisHandle.client.del(RedisKeys.agentPresetVersionCache(code));
        }
      }
      void auditRepository;
      void agentPresetRepository;
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('商家团队名录返回全量三态编制与交互模式，且冻结态不误标全员未包含', async () => {
    const presetService = createAgentPresetService({
      db: dbHandle.db,
      redis: redisHandle.client,
    });

    const planPolicy = await presetService.getPlanAgentPolicy('LITE');
    const activeRes = await presetService.listVisiblePresetsForMerchant(liteOwnerCtx);
    const orch = activeRes.items.find((i) => i.agentCode === 'orchestrator');
    const acq = activeRes.items.find((i) => i.agentCode === 'acquisition');
    const radar = activeRes.items.find((i) => i.agentCode === 'radar');

    expect(orch).toBeDefined();
    expect(orch?.accessDecision).toBe('INCLUDED');
    expect(orch?.interactionMode).toBe('orchestrator_hub');
    expect(orch?.delegationPrompt).toBeNull();

    expect(acq?.accessDecision).toBe('INCLUDED');
    expect(acq?.interactionMode).toBe('orchestrator_delegated');
    expect(acq?.delegationPrompt).toContain('获客官');

    // 907：growth_trial 已退役软删，live_host 与 voice_outbound 入口级隐藏停用，不出现在商家活跃名录
    expect(activeRes.items.some((i) => i.agentCode === 'growth_trial')).toBe(false);
    expect(activeRes.items.some((i) => i.agentCode === 'live_host')).toBe(false);
    expect(activeRes.items.some((i) => i.agentCode === 'voice_outbound')).toBe(false);

    // customEnabledAgentsOverride 限制下，不在定制白名单且默认临时雇佣池为空时返回 DENIED 且不泄露内部 reasonCode
    expect(radar).toBeDefined();
    expect(['DENIED', 'TEMP_HIRE_ALLOWED']).toContain(radar?.accessDecision);
    expect('reasonCode' in (radar as unknown as Record<string, unknown>)).toBe(false);

    // 若套餐策略允许按次雇佣，校验 TEMP_HIRE_ALLOWED 态与引导语
    const hireableCode = (planPolicy.tempHireableAgents ?? []).find(
      (c) => !(liteOwnerCtx.entitlements?.enabledAgents ?? []).includes(c),
    );
    if (hireableCode) {
      const hireItem = activeRes.items.find((i) => i.agentCode === hireableCode);
      expect(hireItem?.accessDecision).toBe('TEMP_HIRE_ALLOWED');
      expect(hireItem?.interactionMode).toBe('orchestrator_delegated');
      expect(hireItem?.delegationPrompt).toBeTruthy();
    }

    // P1-1：冻结态租户查询团队名录时，仍按套餐编制返回与活跃态完全一致的三态，绝不误标全员 DENIED
    const frozenRes = await presetService.listVisiblePresetsForMerchant(frozenLiteOwnerCtx);
    expect(
      frozenRes.items.map((i) => ({ code: i.agentCode, decision: i.accessDecision })),
    ).toEqual(activeRes.items.map((i) => ({ code: i.agentCode, decision: i.accessDecision })));
  });

  it('管理端数字员工 3 字段 CRUD 与唯一总管家 / 模式互斥不变量校验', async () => {
    const presetService = createAgentPresetService({
      db: dbHandle.db,
      redis: redisHandle.client,
    });

    // 1. 非总管家禁止创建为 orchestrator_hub
    await expect(
      presetService.createPreset(adminCtx, {
        agentCode: `${customAgentCode}_bad_hub`,
        name: '非法总管家',
        systemPrompt: '你是测试员工',
        interactionMode: 'orchestrator_hub',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_INVALID', httpStatus: 422 });

    // 2. dedicated_workspace 缺少 workspaceEntry 报错 422
    await expect(
      presetService.createPreset(adminCtx, {
        agentCode: `${customAgentCode}_bad_ws`,
        name: '缺路由工作室',
        systemPrompt: '你是测试员工',
        interactionMode: 'dedicated_workspace',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_INVALID', httpStatus: 422 });

    // 3. 正常创建 orchestrator_delegated 自定义员工
    createdPresetCodes.push(customAgentCode);
    const created = await presetService.createPreset(adminCtx, {
      agentCode: customAgentCode,
      name: '内容排版工作室',
      description: '提供可视化内容排版与合规校对',
      systemPrompt: '你是内容排版工作室专员',
      interactionMode: 'orchestrator_delegated',
      delegationPrompt: '  帮我安排内容排版工作室排版一篇新品推文：  ',
    });
    expect(created.preset.interactionMode).toBe('orchestrator_delegated');
    expect(created.preset.delegationPrompt).toBe('帮我安排内容排版工作室排版一篇新品推文：');
    expect(created.preset.workspaceEntry).toBeNull();

    // 4. 切换为 dedicated_workspace：保存 workspaceEntry 并自动清空 delegationPrompt
    const switched = await presetService.updatePreset(adminCtx, customAgentCode, {
      interactionMode: 'dedicated_workspace',
      workspaceEntry: { routePath: '/agents/copy-studio', actionLabel: '打开工作室' },
    });
    expect(switched.interactionMode).toBe('dedicated_workspace');
    expect(switched.delegationPrompt).toBeNull();
    expect(switched.workspaceEntry).toEqual({
      routePath: '/agents/copy-studio',
      actionLabel: '打开工作室',
    });

    // 5. 切回 orchestrator_delegated：自动清空 workspaceEntry
    const reverted = await presetService.updatePreset(adminCtx, customAgentCode, {
      interactionMode: 'orchestrator_delegated',
      delegationPrompt: '',
    });
    expect(reverted.interactionMode).toBe('orchestrator_delegated');
    expect(reverted.delegationPrompt).toBeNull();
    expect(reverted.workspaceEntry).toBeNull();

    // 6. 受保护总管家禁止修改交互模式
    await expect(
      presetService.updatePreset(adminCtx, 'orchestrator', {
        interactionMode: 'orchestrator_delegated',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_PRESET_PROTECTED', httpStatus: 422 });
  });

  it('工作台仅列出与可读总管家会话，且审批中心批量溯源可回跳总管家主会话', async () => {
    const sessionOps = createMerchantAgentSessionOperations({
      db: dbHandle.db,
      redis: redisHandle.client,
      fileQueryPort: {} as never,
    });
    const hitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard: {} as never,
      toolGovernanceRegistry: {} as never,
      workerClient: {} as never,
      logger: silentLogger,
    });

    // 1. 创建 1 条总管家会话
    const orchSession = await sessionOps.createSession(liteOwnerCtx, { title: '本周获客统筹' });
    createdSessionIds.push(orchSession.id);
    expect(orchSession.agentCode).toBe('orchestrator');

    // 2. 写入 1 条带总管家根会话的后台交接子会话，以及 1 条无总管家父会话的孤立子会话
    const childSessionId = IdFactory.session();
    const orphanSessionId = IdFactory.session();
    createdSessionIds.push(childSessionId, orphanSessionId);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: childSessionId,
        createdBy: ownerUserId,
        agentCode: 'acquisition',
        title: '获客官委派子会话',
        spawnSource: 'HANDOFF',
        parentSessionId: orchSession.id,
        rootSessionId: orchSession.id,
      });
      await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId: childSessionId,
        agentCode: 'acquisition',
        presetVersion: 1,
      });

      await agentSessionRepository.create(tx, tenantId, {
        id: orphanSessionId,
        createdBy: ownerUserId,
        agentCode: 'wecom_basic',
        title: '后台值守企微孤立会话',
        spawnSource: 'HEADLESS_API',
      });
      await agentThreadRepository.createPrimaryIfAbsent(tx, tenantId, {
        sessionId: orphanSessionId,
        agentCode: 'wecom_basic',
        presetVersion: 1,
      });
    });

    // 3. listSessions 仅返回总管家会话
    const listRes = await sessionOps.listSessions(liteOwnerCtx, { limit: 20 });
    expect(listRes.items.map((s) => s.id)).toEqual([orchSession.id]);

    // 4. 访问非总管家会话返回 404「找不到这条对话」
    await expect(sessionOps.requireReadableSession(liteOwnerCtx, childSessionId)).rejects.toMatchObject({
      code: 'AGENT_SESSION_NOT_FOUND',
      httpStatus: 404,
      message: '找不到这条对话',
    });

    // 5. 写入 3 条审批单：分别挂在总管家会话、委派子会话（有总管家根会话）、孤立子会话（无总管家祖先）
    const apOrchId = IdFactory.hitlApproval();
    const apChildId = IdFactory.hitlApproval();
    const apOrphanId = IdFactory.hitlApproval();
    createdApprovalIds.push(apOrchId, apChildId, apOrphanId);
    const expiresAt = new Date(Date.now() + 3_600_000);

    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      for (const spec of [
        { id: apOrchId, sessionId: orchSession.id, agentCode: 'orchestrator', title: '总管家直发审批' },
        { id: apChildId, sessionId: childSessionId, agentCode: 'acquisition', title: '子会话溯源审批' },
        { id: apOrphanId, sessionId: orphanSessionId, agentCode: 'wecom_basic', title: '孤立会话审批' },
      ]) {
        await hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
          id: spec.id,
          sessionId: spec.sessionId,
          runId: IdFactory.agentRun(),
          agentCode: spec.agentCode,
          actionType: 'content.publish',
          toolName: 'publish_post',
          toolCallId: `tc_${spec.id}`,
          level: 'L2_INLINE_CONFIRM',
          requiredPermission: 'content.publish',
          title: spec.title,
          summary: `${spec.title}摘要`,
          originalArgs: {},
          requestedBy: ownerUserId,
          expiresAt,
        });
      }
    });

    const apList = await hitlService.listApprovals(liteOwnerCtx, { pageSize: 20 });
    const byId = new Map(apList.items.map((a) => [a.id, a]));
    expect(byId.get(apOrchId)?.workbenchSessionId).toBe(orchSession.id);
    expect(byId.get(apChildId)?.workbenchSessionId).toBe(orchSession.id);
    expect(byId.get(apOrphanId)?.workbenchSessionId).toBeNull();

    // 单条详情与列表口径一致
    const childDetail = await hitlService.getApproval(liteOwnerCtx, apChildId);
    expect(childDetail.workbenchSessionId).toBe(orchSession.id);
    const orphanDetail = await hitlService.getApproval(liteOwnerCtx, apOrphanId);
    expect(orphanDetail.workbenchSessionId).toBeNull();
  });
});
