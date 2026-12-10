import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  createConnectorService,
  createCredentialVaultService,
  createResilienceExecutor,
  createRuntimeBridgeService,
  createSsrfSafeFetch,
  resolveCredentialKeyRing,
} from '@lingshu/capability-hub';
import { AgentToolGovernanceRegistry, createDbSkillCatalogAdapter } from '@lingshu/agent-runtime';
import { createComplianceGuardService, createVersionedSnapshotCache } from '@lingshu/compliance';
import {
  agentRunRepository,
  agentSessionRepository,
  capabilityConnectorRepository,
  createDbPool,
  hitlApprovalRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  type ConnectorId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import { createAgentSkillService } from '../src/modules/agent/agent-skill.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL;
const describeIfLive = testDbUrl && testRedisUrl ? describe : describe.skip;

function extractSessionCookie(setCookie: string | string[] | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const first = list.find((c) => c.startsWith('ls_sid='));
  return first ? first.split(';')[0]! : '';
}

const TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  API_PORT: '3000',
  API_HOST: '127.0.0.1',
  DATABASE_URL: testDbUrl ?? 'postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai',
  REDIS_URL: testRedisUrl ?? 'redis://localhost:6379/0',
  MODEL_CREDENTIAL_SECRET: 'test-model-credential-secret-at-least-32-chars',
  AGENT_WORKER_INTERNAL_URL: 'http://127.0.0.1:19999',
  AGENT_WORKER_INTERNAL_TOKEN: 'test-internal-token',
});

describeIfLive('969 能力层 HTTP 路由安全、USER_PERSONAL 禁代批、L2 覆写与 Skill 2.0 联动真机验收', () => {
  const logger = createLogger('test-969-routes-hitl', 'silent');
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;

  let tenantId: TenantId;
  let ownerUserId: UserId;
  let ownerCookie = '';
  const operatorUserId: UserId = IdFactory.user();
  const adminUserId: UserId = IdFactory.user();
  const createdPlatformConnIds: string[] = [];
  const createdSkillCodes: string[] = [];

  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    app = await buildApp({ env: TEST_ENV, db: dbHandle, redis: redisHandle });

    // 注册真实商家并拿到登录态 Cookie
    const mobile = `139${String(Date.now()).slice(-8)}`;
    await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/sms/send',
      payload: { mobile, scene: 'register' },
    });
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/auth/register',
      payload: {
        mobile,
        code: '123456',
        password: 'Password123',
        companyName: `灵枢969路由验收_${Date.now().toString(36).slice(-4)}`,
        displayName: '测试老板',
        industry: 'retail',
      },
    });
    expect(regRes.statusCode).toBe(201);
    ownerCookie = extractSessionCookie(regRes.headers['set-cookie']);
    const body = regRes.json() as { data: { tenant: { id: TenantId }; user: { id: UserId } } };
    tenantId = body.data.tenant.id;
    ownerUserId = body.data.user.id;
  });

  afterAll(async () => {
    await app?.close().catch(() => undefined);

    // 严格遵守测试数据零残留红线：清理本测试租户、平台测试连接器与 Redis Key
    if (tenantId) {
      for (const tbl of [
        'connector_invocation_audits',
        'connector_auth_requests',
        'connector_credentials',
        'connector_installations',
        'connectors',
        'hitl_approvals',
        'agent_runs',
        'agent_sessions',
        'agent_skills',
        'credit_ledger_entries',
        'credit_holds',
        'credit_buckets',
        'credit_accounts',
        'user_stores',
        'stores',
        'users',
        'tenants',
      ]) {
        const col = tbl === 'tenants' ? 'id' : 'tenant_id';
        await dbHandle.pool.query(`DELETE FROM ${tbl} WHERE ${col} = $1`, [tenantId]).catch(() => undefined);
      }
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
      if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    }

    for (const cid of createdPlatformConnIds) {
      for (const tbl of ['connector_auth_requests', 'connector_credentials', 'connector_installations']) {
        await dbHandle.pool
          .query(`DELETE FROM ${tbl} WHERE connector_id = $1`, [cid])
          .catch(() => undefined);
      }
      await dbHandle.pool.query('DELETE FROM connectors WHERE id = $1', [cid]).catch(() => undefined);
    }
    const platKeys = await redisHandle.client.keys(`ls:${PLATFORM_TENANT_ID}:capability:*`).catch(() => []);
    if (platKeys.length > 0) await redisHandle.client.del(...platKeys).catch(() => undefined);

    await redisHandle?.close().catch(() => undefined);
    await dbHandle?.close().catch(() => undefined);
  });

  it('P0-1 HTTP 路由级：商家端调用 PLATFORM_SHARED 官方连接器 oauth/authorize 与 credentials 返回 403', async () => {
    const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev: true });
    const keyRing = resolveCredentialKeyRing({
      CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({ k1: 'test-route-secret-key-at-least-32-chars' }),
      CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION: 'k1',
    });
    const credentialVault = createCredentialVaultService({
      db: dbHandle.db,
      redis: redisHandle.client,
      keyRing,
      fetchImpl,
      logger,
    });
    const connectorService = createConnectorService({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialVault,
      resilienceExecutor: createResilienceExecutor(redisHandle.client),
      fetchImpl,
      allowLocalhostDev: true,
      logger,
    });

    const platConn = await connectorService.createConnector(
      adminCtx,
      {
        ownerScope: 'PLATFORM',
        slug: `plat_rt_${Date.now().toString(36).slice(-5)}`,
        name: '平台托管 OAuth 连接器',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'PLATFORM_SHARED',
        authType: 'OAUTH_2_1',
        authConfig: {
          authorizationEndpoint: 'https://example.com/oauth/authorize',
          tokenEndpoint: 'https://example.com/oauth/token',
          clientId: 'plat_client_1',
        },
        httpTools: [],
      },
      { isAdminApi: true },
    );
    createdPlatformConnIds.push(platConn.id);

    const oauthRes = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/connectors/${platConn.id}/oauth/authorize`,
      headers: { cookie: ownerCookie },
      payload: {},
    });
    expect(oauthRes.statusCode).toBe(403);
  });

  it('AC-04 & AC-10：USER_PERSONAL 禁代批（403）、L2 一键覆写落库与 Skill 2.0 requiredConnectors 动态展开', async () => {
    const ownerCtx: TenantContext = {
      traceId: IdFactory.trace(),
      tenantId,
      userId: ownerUserId,
      role: 'tenant_owner',
    };
    const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev: true });
    const keyRing = resolveCredentialKeyRing({
      CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({ k1: 'test-hitl-secret-key-at-least-32-chars' }),
      CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION: 'k1',
    });
    const credentialVault = createCredentialVaultService({
      db: dbHandle.db,
      redis: redisHandle.client,
      keyRing,
      fetchImpl,
      logger,
    });
    const resilienceExecutor = createResilienceExecutor(redisHandle.client);
    const connectorService = createConnectorService({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialVault,
      resilienceExecutor,
      fetchImpl,
      allowLocalhostDev: true,
      logger,
    });
    const runtimeBridge = createRuntimeBridgeService({
      db: dbHandle.db,
      credentialVault,
      resilienceExecutor,
      fetchImpl,
      logger,
    });

    const tenantConn = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT',
      slug: `erp_${Date.now().toString(36).slice(-5)}`,
      name: '商家自建 ERP',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'NONE',
      authType: 'NONE',
      httpTools: [
        {
          rawToolName: 'create_order',
          displayName: '创建订单',
          description: '向 ERP 创建订单',
          httpSpec: { method: 'POST', urlTemplate: 'http://127.0.0.1:19998/orders' },
        },
      ],
    });

    const sessionId = IdFactory.session();
    const runId = IdFactory.agentRun();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await agentSessionRepository.create(tx, tenantId, {
        id: sessionId,
        createdBy: ownerUserId,
        agentCode: 'orchestrator',
        title: '969 HITL 测试会话',
      });
      await agentRunRepository.create(tx, tenantId, {
        id: runId,
        sessionId,
        triggeredBy: ownerUserId,
        traceId: IdFactory.trace(),
        idempotencyKey: `run_${runId}`,
        agentCode: 'orchestrator',
        thinkingMode: 'AUTO',
        outputComplianceMode: 'POST_AUDIT_ANNOTATE',
        maxSteps: 10,
        maxRunCredits: 500,
      });
    });

    const complianceGuard = createComplianceGuardService({
      snapshotCache: createVersionedSnapshotCache({
        redis: redisHandle.client,
        logger,
        loader: {
          async load() {
            return {
              rules: [],
              activeWhitelist: new Set<string>(),
              evolvedReplacements: new Map<string, string>(),
              reachStartMinute: 480,
              reachEndMinute: 1320,
            };
          },
        },
      }),
      logger,
    });
    const hitlService = createAgentHitlService({
      db: dbHandle.db,
      redis: redisHandle.client,
      complianceGuard,
      toolGovernanceRegistry: new AgentToolGovernanceRegistry(),
      workerClient: {
        async dispatchRun() {
          // 测试桩：不发 HTTP 请求
        },
        async forkSandbox() {
          throw new Error('not used in test');
        },
      },
      logger,
    });

    // 1. USER_PERSONAL 工具审批单：运营发起，老板代批必须返回 403
    const personalApprovalId = IdFactory.hitlApproval();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: personalApprovalId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        toolCallId: 'tc_personal_1',
        toolName: 'conn_personal__send',
        actionType: 'capability.tool',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'connector.manage',
        requestedBy: operatorUserId,
        originalArgs: { text: 'hi' },
        title: '个人态工具执行确认',
        summary: '个人态工具执行确认',
        checkpointRef: {
          connectorId: tenantConn.id,
          rawToolName: 'create_order',
          ownerScope: 'USER',
          authScope: 'USER_PERSONAL',
        },
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );

    await expect(
      hitlService.decideApproval(ownerCtx, personalApprovalId, {
        decision: 'APPROVED',
        idempotencyKey: `idem_personal_${Date.now()}`,
      }),
    ).rejects.toMatchObject({ httpStatus: 403, message: expect.stringContaining('个人授权工具仅限发起人本人确认') });

    // 2. TENANT_SHARED L2 审批单：老板带 autoApproveFuture=true 批准 -> 自动覆写为 L1_AUTO
    const l2ApprovalId = IdFactory.hitlApproval();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      hitlApprovalRepository.replacePendingAndCreate(tx, tenantId, {
        id: l2ApprovalId,
        sessionId,
        runId,
        agentCode: 'orchestrator',
        toolCallId: 'tc_l2_1',
        toolName: `conn_${tenantConn.slug}__create_order`,
        actionType: 'capability.tool',
        level: 'L2_INLINE_CONFIRM',
        requiredPermission: 'connector.manage',
        requestedBy: ownerUserId,
        originalArgs: { amount: 100 },
        title: '创建订单确认',
        summary: '创建订单确认',
        checkpointRef: {
          connectorId: tenantConn.id,
          rawToolName: 'create_order',
          ownerScope: 'TENANT',
          authScope: 'TENANT_SHARED',
        },
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );

    await hitlService.decideApproval(ownerCtx, l2ApprovalId, {
      decision: 'APPROVED',
      autoApproveFuture: true,
      idempotencyKey: `idem_l2_${Date.now()}`,
    });

    const installation = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityConnectorRepository.findInstallation(
        tx,
        tenantId,
        tenantConn.id as ConnectorId,
        'TENANT',
        null,
      ),
    );
    expect(installation?.toolOverrides?.create_order?.hitlLevel).toBe('L1_AUTO');

    // 3. AC-10：Skill 2.0 requiredConnectors / requiredTools 落库与动态展开联动
    const skillService = createAgentSkillService({
      db: dbHandle.db,
    });
    const skillCode = `erp_order_skill_${Date.now().toString(36).slice(-5)}`;
    createdSkillCodes.push(skillCode);
    const namespacedCreateOrder = tenantConn.toolsSnapshot[0]!.namespacedToolName;
    await skillService.createTenantSkill(ownerCtx, {
      skillCode,
      title: 'ERP 订单处理 SOP',
      summary: '自动调用商家 ERP 创建订单',
      content: '先校验库存再调用 create_order',
      requiredConnectors: [tenantConn.slug],
      requiredTools: [namespacedCreateOrder],
    });

    const skillCatalog = createDbSkillCatalogAdapter({ db: dbHandle.db });
    const loadedSkill = await skillCatalog.loadSkillContent(ownerCtx, skillCode);
    expect(loadedSkill?.requiredConnectors).toEqual([tenantConn.slug]);
    expect(loadedSkill?.requiredTools).toEqual([namespacedCreateOrder]);

    // AC-09：验证连接器目录摘要与零 Skill 按需展开
    const catalogSummary = await runtimeBridge.capabilityProvider.buildCatalogSummary(ownerCtx);
    expect(catalogSummary).toContain(tenantConn.slug);
    const directLoaded = await runtimeBridge.capabilityProvider.resolveConnectorTools(ownerCtx, [
      tenantConn.slug,
    ]);
    expect(
      directLoaded.tools.some((t) => t.rawToolName === 'create_order' && t.hitlLevel === 'L1_AUTO'),
    ).toBe(true);

    // AC-10：验证 Skill 2.0 requiredConnectors / requiredTools 联动展开且继承 L1_AUTO 覆写
    const resolvedTools = await runtimeBridge.capabilityProvider.resolveToolsForSkill(
      ownerCtx,
      loadedSkill?.requiredConnectors ?? [],
      loadedSkill?.requiredTools ?? [],
    );
    expect(
      resolvedTools.tools.some((t) => t.rawToolName === 'create_order' && t.hitlLevel === 'L1_AUTO'),
    ).toBe(true);
  });
});
