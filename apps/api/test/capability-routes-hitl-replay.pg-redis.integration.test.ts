import { createServer } from 'node:http';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
  capabilityAuthRequestRepository,
  createDbPool,
  deleteCapabilityTestFixtures,
  hitlApprovalRepository,
  withTenantTransaction,
  users,
  type DbPoolHandle,
} from '@lingshu/db';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, createRedisClient, type BatchWalkSerialLock, type RedisHandle } from '@lingshu/redis';
import {
  ICON_PREFIX,
  ICON_SIDE,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type ConnectorId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../src/app.js';
import { loadEnv, type ApiEnv } from '../src/config/env.js';
import { createRedisSessionStore } from '../src/infra/session/session.store.js';
import { createAgentHitlService } from '../src/modules/agent/agent-hitl.service.js';
import { createAgentSkillService } from '../src/modules/agent/agent-skill.service.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;
const describeIfLive = describe;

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
  let serial: BatchWalkSerialLock;

  let tenantId: TenantId;
  let ownerUserId: UserId;
  let ownerCookie = '';
  const operatorUserId: UserId = IdFactory.user();
  const adminUserId: UserId = IdFactory.user();
  const createdPlatformConnIds: string[] = [];
  let adminSid: string | undefined;
  const mobile = `139${String(Date.now()).slice(-8)}`;
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  const fixtureIp = `127.${[...bytes].join('.')}`;

  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUserId,
    role: 'platform_admin',
  };

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    vi.stubEnv('CAPABILITY_ALLOW_LOCALHOST_DEV', 'true');
    requireTestEnv({ database: true, redis: true });
    serial = await acquireBatchWalkSerialLock(testRedisUrl!);
    dbHandle = createDbPool({ connectionString: testDbUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    app = await buildApp({ env: TEST_ENV, db: dbHandle, redis: redisHandle });

    // 注册真实商家并拿到登录态 Cookie
    await app.inject({
      method: 'POST',
      remoteAddress: fixtureIp,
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
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await app?.close();
    const relatedTables = [
      'connector_invocation_audits', 'connector_auth_requests',
      'connector_credentials', 'connector_installations',
    ];
    const tenantTables = [
      ...relatedTables, 'connectors', 'hitl_approvals', 'agent_runs', 'agent_sessions',
      'agent_skills', 'tenant_agent_memories', 'audit_logs', 'credit_ledger_allocations',
      'credit_ledger', 'credit_holds', 'credit_buckets', 'credit_accounts', 'stores', 'users',
    ];
    try {
      if (dbHandle) await deleteCapabilityTestFixtures(dbHandle.db, [
        ...(tenantId ? [
          ...tenantTables.map((table) => ({ table, column: 'tenant_id', value: tenantId })),
          { table: 'tenants', column: 'id', value: tenantId },
        ] : []),
        { table: 'users', column: 'id', value: adminUserId },
        ...createdPlatformConnIds.flatMap((id) => [
          ...relatedTables.map((table) => ({ table, column: 'connector_id', value: id })),
          { table: 'connectors', column: 'id', value: id },
        ]),
      ]);
      if (!redisHandle) return;
      const sessionToken = ownerCookie.split('=')[1];
      const patterns = [
        `ls:sys:sms:*:${mobile}*`, `ls:sys:sms:ip:${fixtureIp}:*`,
        ...(tenantId ? [`ls:${tenantId}:*`] : []),
      ];
      const keys = (await Promise.all(patterns.map((pattern) => redisHandle.client.keys(pattern)))).flat();
      keys.push(...createdPlatformConnIds.map((id) => RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, id)));
      if (sessionToken) keys.push(RedisKeys.scopedSession('merchant', decodeURIComponent(sessionToken)));
      if (ownerUserId) keys.push(RedisKeys.userSessions('merchant', ownerUserId));
      if (adminSid) keys.push(RedisKeys.scopedSession('admin', adminSid), RedisKeys.userSessions('admin', adminUserId));
      if (keys.length) {
        await redisHandle.client.del(...keys);
        expect(await redisHandle.client.exists(...keys)).toBe(0);
      }
      await redisHandle.client.incr(RedisKeys.capabilityConnectorCache(PLATFORM_TENANT_ID));
    } finally {
      vi.unstubAllEnvs();
      await serial?.release();
      await Promise.all([redisHandle?.close(), dbHandle?.close()]);
    }
  });

  it('租户技能图标经真实接口保存、查询和更新，拒绝截断的图片', async () => {
    const headers = { cookie: ownerCookie };
    const url = '/api/v1/merchant/agent/skills';
    const icon = ICON_PREFIX + Buffer.alloc(ICON_SIDE ** 2 * 4, 255).toString('base64');
    const skillCode = 'asset_icon_report';
    const created = await app.inject({
      method: 'POST', url, headers,
      payload: { skillCode, title: '经营日报', summary: '生成经营日报', content: '汇总昨日经营数据', icon },
    });
    expect(created.statusCode).toBe(201);
    const { data } = created.json<{ data: { id: string } }>();
    const list = await app.inject({ method: 'GET', url, headers });
    const result = list.json<{ data: { items: { id: string; icon: string }[] } }>();
    expect(result.data.items.find((item) => item.id === data.id)?.icon).toBe(icon);
    const patch = (value: string) => app.inject({
      method: 'PATCH', url: url + '/' + data.id, headers, payload: { icon: value },
    });
    expect((await patch(icon.slice(0, -1))).statusCode).toBe(422);
    expect((await patch('chart')).json().data.icon).toBe('chart');
  });

  it('968：真实管理端沙箱只返回脱敏预览，商家按请求查询仅限本人', async () => {
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
      await tx.insert(users).values({
        id: adminUserId, tenantId: PLATFORM_TENANT_ID,
        mobile: `138${mobile.slice(3)}`, displayName: '沙箱测试管理员',
        passwordHash: 'session-fixture', role: 'platform_admin',
      });
    });
    const adminSession = await createRedisSessionStore(redisHandle.client).createSession({
      scope: 'admin', userId: adminUserId, tenantId: PLATFORM_TENANT_ID, role: 'platform_admin',
    });
    adminSid = adminSession.sid;
    const adminHeaders = { cookie: `ls_sid=${adminSid}` };
    const connectorId = IdFactory.connector();
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ report: 'fixture-report', token: 'fixture-secret' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('测试服务未监听 TCP');
      await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
        capabilityConnectorRepository.create(tx, PLATFORM_TENANT_ID, {
          id: connectorId, ownerScope: 'PLATFORM', slug: `sandbox_${connectorId.slice(-12)}`, name: '沙箱测试',
          actorUserId: adminUserId, transportType: 'HTTP_BRIDGE', endpointConfig: {},
          authScope: 'NONE', authType: 'NONE', toolsSnapshot: [{
            rawToolName: 'lookup', displayName: '查询', description: '查询结果',
            namespacedToolName: 'fixture__lookup', inputJsonSchema: { type: 'object' },
            hitlLevel: 'L1_AUTO', isWriteExternal: false, inferenceSource: 'USER_OVERRIDE', meterKey: null,
            httpSpec: { method: 'GET', urlTemplate: `http://127.0.0.1:${address.port}/report` },
          }],
        }),
      );
      createdPlatformConnIds.push(connectorId);
      const result = await app.inject({
        method: 'POST', url: `/api/v1/admin/connectors/${connectorId}/sandbox-run`,
        headers: adminHeaders, payload: { rawToolName: 'lookup', dryRun: false },
      });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().data).toMatchObject({
        dryRun: false, chargedPoints: 0, estimatedPoints: 0, meterKey: null, responseTruncated: false,
      });
      expect(result.json().data.responsePreview).toContain('fixture-report');
      expect(result.body).not.toContain('fixture-secret');
      expect(result.json().data).not.toHaveProperty('output');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const mine = IdFactory.connectorAuthRequest();
    const other = IdFactory.connectorAuthRequest();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      for (const [id, userId] of [[mine, ownerUserId], [other, operatorUserId]] as const) {
        await capabilityAuthRequestRepository.create(tx, tenantId, {
          id, userId, sessionId: IdFactory.session(), runId: IdFactory.agentRun(),
          connectorId, connectorName: '授权夹具', agentCode: 'orchestrator', toolCallId: 'fixture-call',
          rawToolName: 'lookup', toolName: 'fixture__lookup', toolArgs: {},
          authMode: 'OAUTH_2_1', requestedScopes: [], expiresAt: new Date(Date.now() + 60_000),
        });
      }
    });
    const readStatus = (id: string) => app.inject({
      method: 'GET', url: `/api/v1/merchant/connectors/auth-requests/${id}`, headers: { cookie: ownerCookie },
    });
    const found = await readStatus(mine);
    expect(found.statusCode).toBe(200);
    expect(found.json().data.status).toBe('PENDING');
    expect((await readStatus(other)).statusCode).toBe(404);

    // 管理端 HTTP 接口桥接闭环：支持 parse-http 解析、携带 httpTools 创建与编辑（保留显式 HITL 级别），且拦截重复工具与废弃协议
    const badParseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/connectors/parse-http',
      headers: adminHeaders,
      payload: { mode: 'curl' },
    });
    expect(badParseRes.statusCode).toBe(422);

    const parseRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/connectors/parse-http',
      headers: adminHeaders,
      payload: { mode: 'curl', curl: 'curl -X GET "https://api.example.com/v1/company?name={{name}}"' },
    });
    expect(parseRes.statusCode, parseRes.body).toBe(200);
    const parsedTools = parseRes.json().data.tools as Array<Record<string, unknown>>;
    expect(parsedTools).toHaveLength(1);

    // P1-1 回归断言：GET 接口由管理员显式配置为 L2_INLINE_CONFIRM，新建与编辑均不可被静默重置回 L1_AUTO
    const createBridgeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/connectors',
      headers: adminHeaders,
      payload: {
        slug: `hb_${connectorId.slice(-10)}`,
        name: '管理端 HTTP 桥接验收',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'NONE',
        authType: 'NONE',
        httpTools: [{ ...parsedTools[0], hitlLevel: 'L2_INLINE_CONFIRM' }],
      },
    });
    expect(createBridgeRes.statusCode, createBridgeRes.body).toBe(201);
    const createdBridge = createBridgeRes.json().data as {
      id: string;
      toolCount: number;
      toolsSnapshot: Array<{ hitlLevel: string }>;
    };
    createdPlatformConnIds.push(createdBridge.id);
    expect(createdBridge.toolCount).toBe(1);
    expect(createdBridge.toolsSnapshot[0]?.hitlLevel).toBe('L2_INLINE_CONFIRM');

    const patchBridgeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/connectors/${createdBridge.id}`,
      headers: adminHeaders,
      payload: {
        toolsSnapshot: createdBridge.toolsSnapshot,
      },
    });
    expect(patchBridgeRes.statusCode, patchBridgeRes.body).toBe(200);
    expect((patchBridgeRes.json().data as { toolsSnapshot: Array<{ hitlLevel: string }> }).toolsSnapshot[0]?.hitlLevel).toBe(
      'L2_INLINE_CONFIRM',
    );

    // P1-3 回归断言：重复 rawToolName 拦截
    const dupToolRes = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/connectors',
      headers: adminHeaders,
      payload: {
        slug: `hbdup_${connectorId.slice(-8)}`,
        name: '重复工具拦截',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'NONE',
        authType: 'NONE',
        httpTools: [parsedTools[0], parsedTools[0]],
      },
    });
    expect(dupToolRes.statusCode).toBe(422);

    for (const removedTransport of ['NATIVE', 'MCP_SSE']) {
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/connectors',
        headers: adminHeaders,
        payload: {
          slug: `rej_${removedTransport.toLowerCase()}`,
          name: '废弃协议拦截',
          transportType: removedTransport,
          endpointConfig: {},
          authScope: 'NONE',
          authType: 'NONE',
        },
      });
      expect(rejected.statusCode).toBe(422);
    }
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
      icon: 'store',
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

    expect(tenantConn.icon).toBe('store');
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
        threadId: IdFactory.agentThread(),
        turnId: IdFactory.agentTurn(),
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
    const provider = runtimeBridge.capabilityProvider;
    expect(await provider.buildCatalogSummary(ownerCtx, [])).toBe('');
    expect(await provider.buildCatalogSummary(ownerCtx, ['conn_other'])).not.toContain(tenantConn.slug);
    expect((await provider.resolveConnectorTools(ownerCtx, [tenantConn.slug], [])).tools).toEqual([]);
    expect((await provider.resolveToolsForSkill(
      ownerCtx, [tenantConn.slug], [namespacedCreateOrder], ['conn_other'],
    )).tools).toEqual([]);
    expect((await provider.resolveToolsForSkill(
      ownerCtx, [tenantConn.slug], [namespacedCreateOrder], [tenantConn.id],
    )).tools).toHaveLength(1);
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
