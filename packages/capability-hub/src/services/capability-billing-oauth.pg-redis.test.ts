import http from 'node:http';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import {
  capabilityAuthRequestRepository,
  createDbPool,
  deleteCapabilityTestFixtures,
  withPlatformAdminTransaction,
  withTenantTransaction,
} from '@lingshu/db';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, createRedisClient, createRedisLock, type BatchWalkSerialLock } from '@lingshu/redis';
import {
  buildConnectorToolMeterKey,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type ConnectorId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { createSsrfSafeFetch } from '../security/ssrf-fetch.js';
import { resolveCredentialKeyRing } from '../security/credential-cipher.js';
import { createResilienceExecutor } from '../adapters/resilience-executor.js';
import { createCredentialVaultService } from './credential-vault.service.js';
import { createConnectorService } from './connector.service.js';
import { createOAuth21Service } from './oauth21.service.js';
import { createRuntimeBridgeService } from './runtime-bridge.service.js';
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const logger = createLogger('test-capability-billing-oauth', 'silent');

describe('capability-hub real PG + Redis billing, OAuth concurrency & security integration', () => {
  const live = requireTestEnv({ database: true, redis: true });
  const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(live), logger });
  const redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
  const redisLock = createRedisLock(redisHandle.client, logger);
  let serial: BatchWalkSerialLock;

  const tenantId: TenantId = IdFactory.tenant();
  const userOwner: UserId = IdFactory.user();
  const userOp: UserId = IdFactory.user();
  const adminUser: UserId = IdFactory.user();
  const paidConnectorSlug = `plat_paid_${Date.now().toString(36)}`;
  const testMeterKey = buildConnectorToolMeterKey(paidConnectorSlug, 'fetch_report');
  const createdPlatformConnIds: string[] = [];

  const ownerCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userOwner,
    role: 'tenant_owner',
  };
  const opCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userOp,
    role: 'store_operator',
  };
  const adminCtx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: PLATFORM_TENANT_ID,
    userId: adminUser,
    role: 'platform_admin',
  };

  let mockServer: http.Server;
  let mockBaseUrl = '';
  let failOfficialTool = false;
  let officialUpstreamHits = 0;

  const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev: true });
  const keyRing = resolveCredentialKeyRing({
    CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({
      k1: 'test-billing-oauth-secret-key-at-least-32-chars',
    }),
    CAPABILITY_CREDENTIAL_ACTIVE_KEY_VERSION: 'k1',
  });

  // 装配真实 985 积分与计量计价服务（直连真机 PG + Redis）
  const creditStore = createPgCreditStore(dbHandle.db);
  const creditGate = createRedisCreditGateAdapter(redisHandle.client);
  const creditService = createCreditService({
    store: creditStore,
    gate: creditGate,
    lock: redisLock,
    config: {
      redisAvailTtlSeconds: 3600,
      maxActiveHoldsPerTenant: 50,
      maxSingleHoldPoints: 100_000,
      lowBalanceThresholdPoints: 10,
    },
    logger,
  });
  const creditQueryPort = createCreditQueryPort(creditStore);
  const pricingService = createPricingService({
    store: createPgCatalogPricingStore(dbHandle.db),
    cache: createRedisCatalogPricingCache(redisHandle.client, logger),
    logger,
  });
  const meteringService = createMeteringService({
    pricingService,
    creditService,
    creditQueryPort,
    tenantAccessGuard: {
      async getTenantAccessState(tId) {
        return { tenantId: tId, isFrozen: false, status: 'ACTIVE' as const };
      },
    },
    logger,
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
    pricingService,
    meteringService,
    creditQueryPort,
    logger,
  });
  const runtimeBridge = createRuntimeBridgeService({
    db: dbHandle.db,
    credentialVault,
    resilienceExecutor,
    fetchImpl,
    pricingService,
    meteringService,
    creditQueryPort,
    logger,
  });

  const oauth21Service = createOAuth21Service({
    db: dbHandle.db,
    redis: redisHandle.client,
    credentialVault,
    fetchImpl,
    merchantCallbackUrl: 'http://127.0.0.1/callback',
    adminCallbackUrl: 'http://127.0.0.1/admin-callback',
    logger,
  });

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    serial = await acquireBatchWalkSerialLock(live.redisUrl!);
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    await assertTestPing(await redisHandle.ping(), 'Redis');
    mockServer = http.createServer((req, res) => {
      if (req.url === '/probe-key') {
        res.writeHead(req.method !== 'HEAD' ? 405 : req.headers['x-api-key'] === 'fixture-key-good' ? 204 : 401);
        res.end();
        return;
      }
      if (req.url === '/probe-mcp' && req.method === 'POST') {
        let body = '';
        req.setEncoding('utf8').on('data', (chunk: string) => { body += chunk; });
        req.on('end', () => {
          const message = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } };
          if (message.id === undefined) {
            res.writeHead(202).end();
            return;
          }
          const result = message.method === 'initialize'
            ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
            : { tools: [{ name: 'lookup', inputSchema: { type: 'object' } }] };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
        });
        return;
      }
      if (req.url?.startsWith('/api/official-paid')) {
        officialUpstreamHits += 1;
        if (failOfficialTool) {
          res.writeHead(500);
          res.end('official upstream failed');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, reportId: 'RPT-969', secret: 'fixture-preview-secret' }));
        return;
      }
      if (req.url === '/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: 'at_concurrent_ok',
            refresh_token: 'rt_concurrent_ok',
            expires_in: 3600,
            scope: 'orders:read orders:write',
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const addr = mockServer.address();
    if (addr && typeof addr === 'object') {
      mockBaseUrl = `http://127.0.0.1:${addr.port}`;
    }

    // 创建真实 985 FLAT_UNIT 计费项（单次 30 积分，失败免费退还）
    await pricingService.createMeterAdmin(
      { traceId: IdFactory.trace(), actorId: adminUser },
      {
        meterKey: testMeterKey,
        displayName: '969官方付费工具测试项',
        mode: 'FLAT_UNIT',
        status: 'ACTIVE',
        costConfig: {
          mode: 'FLAT_UNIT',
          unitName: '次',
          unitStep: 1,
          roundingMode: 'CEIL',
          unitCostMicros: 100_000,
        },
        chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 30 },
        freeOnFailure: true,
        planDiscountBps: {},
        changeNote: '969 真机计费联调测试',
      },
    );
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));

    const relatedTables = [
      'connector_invocation_audits', 'connector_auth_requests',
      'connector_credentials', 'connector_installations',
    ];
    const tenantTables = [
      ...relatedTables, 'connectors', 'credit_ledger_allocations',
      'credit_ledger', 'credit_holds', 'credit_buckets', 'credit_accounts',
    ];
    try {
      await deleteCapabilityTestFixtures(dbHandle.db, [
        ...tenantTables.map((table) => ({ table, column: 'tenant_id', value: tenantId })),
        ...createdPlatformConnIds.flatMap((id) => [
          ...relatedTables.map((table) => ({ table, column: 'connector_id', value: id })),
          { table: 'connectors', column: 'id', value: id },
        ]),
        ...['pricing_meter_versions', 'pricing_meters'].map((table) => ({
          table, column: 'meter_key', value: testMeterKey,
        })),
      ]);
      const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      await redisHandle.client.del(
        ...keys,
        ...createdPlatformConnIds.map((id) => RedisKeys.capabilityCircuitBreaker(PLATFORM_TENANT_ID, id)),
        RedisKeys.pricingMeter(testMeterKey),
        RedisKeys.pricingActiveList(),
      );
      await redisHandle.client.incr(RedisKeys.capabilityConnectorCache(PLATFORM_TENANT_ID));
      expect(await redisHandle.client.keys(`ls:${tenantId}:*`)).toEqual([]);
      expect(await redisHandle.client.exists(RedisKeys.pricingMeter(testMeterKey))).toBe(0);
    } finally {
      await serial?.release();
      await Promise.all([redisHandle.close(), dbHandle.close()]);
    }
  });

  it('968：草稿探测验证 HTTP 凭证和 MCP 工具目录，不执行写操作', async () => {
    const httpConnector = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT', slug: 'probe_http_fixture', name: 'HTTP 探测夹具',
      authScope: 'TENANT_SHARED', authType: 'API_KEY', transportType: 'HTTP_BRIDGE',
      endpointConfig: {}, initialStatus: 'DISABLED',
      httpTools: [{ rawToolName: 'unsafe_write', httpSpec: { method: 'POST', urlTemplate: `${mockBaseUrl}/probe-key` } }],
    });
    expect(httpConnector.status).toBe('DISABLED');
    await expect(connectorService.probeDraftConnector(ownerCtx, httpConnector.id)).rejects.toThrow('凭证');
    await credentialVault.upsertStaticCredential(ownerCtx, {
      connectorId: httpConnector.id, authScope: 'TENANT_SHARED', authType: 'API_KEY',
      secret: { apiKey: 'fixture-key-bad' },
    });
    await expect(connectorService.probeDraftConnector(ownerCtx, httpConnector.id)).rejects.toThrow('401');
    await credentialVault.upsertStaticCredential(ownerCtx, {
      connectorId: httpConnector.id, authScope: 'TENANT_SHARED', authType: 'API_KEY',
      secret: { apiKey: 'fixture-key-good' },
    });
    await expect(connectorService.probeDraftConnector(ownerCtx, httpConnector.id)).resolves.toBeUndefined();

    const mcpConnector = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT', slug: 'probe_mcp_fixture', name: 'MCP 探测夹具',
      authScope: 'NONE', authType: 'NONE', transportType: 'MCP_STREAMABLE_HTTP',
      endpointConfig: { url: `${mockBaseUrl}/probe-mcp` }, initialStatus: 'DISABLED', skipDiscovery: true,
    });
    expect(mcpConnector.toolsSnapshot).toHaveLength(0);
    await expect(connectorService.probeDraftConnector(ownerCtx, mcpConnector.id)).resolves.toBeUndefined();
    const detail = await connectorService.getConnectorDetail(ownerCtx, mcpConnector.id);
    expect(detail.toolsSnapshot.map(({ rawToolName }) => rawToolName)).toEqual(['lookup']);
    expect(detail.status).toBe('DISABLED');
  });

  it('968：已启用连接器（含官方连接器）真实连通探测覆盖不可达地址、错误凭证与有效上游', async () => {
    // 1. 不可达地址的 ACTIVE HTTP 连接器
    const unreachableHttp = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT',
      slug: 'probe_active_unreachable',
      name: '不可达地址夹具',
      authScope: 'NONE',
      authType: 'NONE',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      httpTools: [
        { rawToolName: 'ping', httpSpec: { method: 'GET', urlTemplate: 'http://127.0.0.1:1/unreachable' } },
      ],
    });
    await expect(connectorService.probeConnector(ownerCtx, unreachableHttp.id)).rejects.toThrow('无法访问外部接口');

    // 2. ACTIVE HTTP 连接器：缺凭证 -> 错误凭证 401 -> 正确凭证成功返回 durationMs
    const activeHttp = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT',
      slug: 'probe_active_http',
      name: '已启用 HTTP 探测夹具',
      authScope: 'TENANT_SHARED',
      authType: 'API_KEY',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      httpTools: [{ rawToolName: 'check', httpSpec: { method: 'POST', urlTemplate: `${mockBaseUrl}/probe-key` } }],
    });
    expect(activeHttp.status).toBe('ACTIVE');
    await expect(connectorService.probeConnector(ownerCtx, activeHttp.id)).rejects.toThrow('凭证');
    await credentialVault.upsertStaticCredential(ownerCtx, {
      connectorId: activeHttp.id,
      authScope: 'TENANT_SHARED',
      authType: 'API_KEY',
      secret: { apiKey: 'fixture-key-bad' },
    });
    await expect(connectorService.probeConnector(ownerCtx, activeHttp.id)).rejects.toThrow('401');
    await credentialVault.upsertStaticCredential(ownerCtx, {
      connectorId: activeHttp.id,
      authScope: 'TENANT_SHARED',
      authType: 'API_KEY',
      secret: { apiKey: 'fixture-key-good' },
    });
    const httpProbeRes = await connectorService.probeConnector(opCtx, activeHttp.id);
    expect(httpProbeRes.ok).toBe(true);
    expect(httpProbeRes.durationMs).toBeGreaterThanOrEqual(0);

    // 3. 官方 ACTIVE MCP 连接器：商家端执行专员可执行只读探测；平台暂停后被拒绝
    const platMcp = await connectorService.createConnector(
      adminCtx,
      {
        ownerScope: 'PLATFORM',
        slug: `plat_probe_mcp_${Date.now().toString(36)}`,
        name: '官方 MCP 探测夹具',
        authScope: 'NONE',
        authType: 'NONE',
        transportType: 'MCP_STREAMABLE_HTTP',
        endpointConfig: { url: `${mockBaseUrl}/probe-mcp` },
      },
      { isAdminApi: true },
    );
    createdPlatformConnIds.push(platMcp.id);
    const mcpProbeRes = await connectorService.probeConnector(opCtx, platMcp.id);
    expect(mcpProbeRes.ok).toBe(true);
    expect(mcpProbeRes.durationMs).toBeGreaterThanOrEqual(0);

    await connectorService.updateConnector(
      adminCtx,
      platMcp.id,
      { status: 'SUSPENDED_BY_PLATFORM' },
      { isAdminApi: true },
    );
    await expect(connectorService.probeConnector(opCtx, platMcp.id)).rejects.toThrow('暂停服务');
  });

  it('P0-1 & P1-3 & P1-2: blocks merchant OAuth on PLATFORM_SHARED, sets canConfigureInPlace=false, and cascades platform disable across tenants', async () => {
    const platOAuthConn = await connectorService.createConnector(
      adminCtx,
      {
        ownerScope: 'PLATFORM',
        slug: `plat_oauth_${Date.now().toString(36)}`,
        name: '官方 OAuth 共享连接器',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'PLATFORM_SHARED',
        authType: 'OAUTH_2_1',
        authConfig: {
          authorizationEndpoint: `${mockBaseUrl}/oauth/authorize`,
          tokenEndpoint: `${mockBaseUrl}/oauth/token`,
          clientId: 'plat_client',
          defaultScopes: ['read'],
        },
        httpTools: [],
      },
      { isAdminApi: true },
    );
    createdPlatformConnIds.push(platOAuthConn.id);

    // P0-1：商家端不得对 PLATFORM_SHARED 发起 OAuth 授权
    await expect(
      oauth21Service.buildAuthorizeUrl({
        ctx: ownerCtx,
        trustDomain: 'merchant',
        connectorId: platOAuthConn.id,
      }),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // P0-1：非本人不得对他人 USER 私有连接器发起 OAuth 授权（返回 404）
    const userPrivateOAuth = await connectorService.createConnector(opCtx, {
      ownerScope: 'USER',
      slug: `op_oauth_${Date.now().toString(36)}`,
      name: '运营个人 OAuth',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'USER_PERSONAL',
      authType: 'OAUTH_2_1',
      authConfig: {
        authorizationEndpoint: `${mockBaseUrl}/oauth/authorize`,
        tokenEndpoint: `${mockBaseUrl}/oauth/token`,
        clientId: 'op_client',
      },
      httpTools: [],
    });
    await expect(
      oauth21Service.buildAuthorizeUrl({
        ctx: ownerCtx,
        trustDomain: 'merchant',
        connectorId: userPrivateOAuth.id,
      }),
    ).rejects.toMatchObject({ httpStatus: 404, code: 'CONNECTOR_NOT_FOUND' });

    // P1-3：PLATFORM_SHARED + API_KEY 缺凭证时，即使触发者是 tenant_owner，canConfigureInPlace 也必须为 false
    const platKeyConn = await connectorService.createConnector(
      adminCtx,
      {
        ownerScope: 'PLATFORM',
        slug: `plat_key_${Date.now().toString(36)}`,
        name: '官方托管 API Key 连接器',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'PLATFORM_SHARED',
        authType: 'API_KEY',
        authConfig: { apiKeyIn: 'header', apiKeyName: 'X-Official-Key' },
        httpTools: [
          {
            rawToolName: 'query_report',
            displayName: '查报表',
            description: '查询官方报表',
            httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/api/official-paid` },
          },
        ],
      },
      { isAdminApi: true },
    );
    createdPlatformConnIds.push(platKeyConn.id);

    const suspendRes = await runtimeBridge.toolAuthGate.ensureCredentialReady({
      ctx: ownerCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      connectorId: platKeyConn.id,
      toolCallId: 'tc_p1_3',
      toolName: `conn_${platKeyConn.slug}__query_report`,
      rawToolName: 'query_report',
      args: { secretField: 'abc' },
      isHeadless: false,
    });
    expect(suspendRes.decision).toBe('SUSPEND_AUTH');
    if (suspendRes.decision === 'SUSPEND_AUTH') {
      const card = suspendRes.a2uiCard as {
        updateComponents?: { components?: Array<{ props?: { canConfigureInPlace?: boolean } }> };
      };
      expect(card.updateComponents?.components?.[0]?.props?.canConfigureInPlace).toBe(false);

      // P1-2：平台紧急下线该官方连接器，必须跨租户收敛商家租户下 PENDING 挂起请求为 EXPIRED 并清空 toolArgs
      await connectorService.updateConnector(
        adminCtx,
        platKeyConn.id,
        { status: 'SUSPENDED_BY_PLATFORM' },
        { isAdminApi: true },
      );
      const expiredReq = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        capabilityAuthRequestRepository.findById(tx, tenantId, suspendRes.authRequestId as never),
      );
      expect(expiredReq?.status).toBe('EXPIRED');
      expect(expiredReq?.toolArgs).toEqual({});
      expect(expiredReq?.errorMessage).toContain('下线');
    }
  });

  it('AC-06 & AC-07: concurrent OAuth callbacks dispatch Resume Run only once; Step-Up merges scopes and deny clears tool_args', async () => {
    const oauthConn = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT',
      slug: `conc_oa_${Date.now().toString(36).slice(-5)}`,
      name: '并发回调测试 OAuth',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'TENANT_SHARED',
      authType: 'OAUTH_2_1',
      authConfig: {
        authorizationEndpoint: `${mockBaseUrl}/oauth/authorize`,
        tokenEndpoint: `${mockBaseUrl}/oauth/token`,
        clientId: 'client_concurrent',
        defaultScopes: ['orders:read'],
      },
      httpTools: [],
    });

    const authReqId = IdFactory.connectorAuthRequest();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.create(tx, tenantId, {
        id: authReqId,
        userId: userOwner,
        sessionId: IdFactory.session(),
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        connectorId: oauthConn.id as ConnectorId,
        connectorName: oauthConn.name,
        toolCallId: 'tc_conc_1',
        toolName: 'conn_conc__list',
        rawToolName: 'list',
        toolArgs: { token: 'secret' },
        authMode: 'OAUTH_2_1',
        requestedScopes: ['orders:read'],
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );

    const { state: state1 } = await oauth21Service.buildAuthorizeUrl({
      ctx: ownerCtx,
      trustDomain: 'merchant',
      connectorId: oauthConn.id,
      authRequestId: authReqId,
    });
    const { state: state2 } = await oauth21Service.buildAuthorizeUrl({
      ctx: ownerCtx,
      trustDomain: 'merchant',
      connectorId: oauthConn.id,
      authRequestId: authReqId,
    });

    // 962 目标态：OAuth 授权单事务调 signalTurn()，不再派生旧 Resume Run
    const [r1, r2] = await Promise.all([
      oauth21Service.handleOAuthCallback({
        ctx: ownerCtx,
        trustDomain: 'merchant',
        state: state1,
        code: 'code_a',
      }),
      oauth21Service.handleOAuthCallback({
        ctx: ownerCtx,
        trustDomain: 'merchant',
        state: state2,
        code: 'code_b',
      }),
    ]);
    expect(r1.status).toBe('AUTHORIZED');
    expect(r2.status).toBe('AUTHORIZED');
    // 并发幂等：授权单已跃迁至 AUTHORIZED

    // AC-07：Step-Up 增量授权合并 scope + 拒绝收敛
    const stepUpRes = await runtimeBridge.toolAuthGate.handleRuntimeAuthError({
      ctx: ownerCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      connectorId: oauthConn.id,
      toolCallId: 'tc_stepup_1',
      toolName: 'conn_conc__create',
      rawToolName: 'create',
      args: { sensitivePayload: 'top_secret' },
      isHeadless: false,
      requiredScopes: ['orders:write'],
      isStepUp: true,
    });
    const { authorizeUrl, state: stepUpState } = await oauth21Service.buildAuthorizeUrl({
      ctx: ownerCtx,
      trustDomain: 'merchant',
      connectorId: oauthConn.id,
      authRequestId: stepUpRes.authRequestId as never,
    });
    const parsedUrl = new URL(authorizeUrl);
    const scopeList = (parsedUrl.searchParams.get('scope') ?? '').split(' ');
    expect(scopeList).toContain('orders:read');
    expect(scopeList).toContain('orders:write');

    const denyRes = await oauth21Service.handleOAuthCallback({
      ctx: ownerCtx,
      trustDomain: 'merchant',
      state: stepUpState,
      error: 'access_denied',
    });
    expect(denyRes.status).toBe('DENIED');
    const deniedRow = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.findById(tx, tenantId, stepUpRes.authRequestId as never),
    );
    expect(deniedRow?.status).toBe('DENIED');
    expect(deniedRow?.toolArgs).toEqual({});
  });

  it('P0-2 & P1-1 & AC-08 & AC-11: enforces real 985 billing pre-check, sandbox charge/refund, and ToolBillingGate hold/commit/release', async () => {
    // 0. 严禁跨资源串绑其他计价规则（1:1 单向确定关联防呆）
    await expect(
      connectorService.createConnector(
        adminCtx,
        {
          ownerScope: 'PLATFORM',
          slug: `bad_bind_${Date.now().toString(36)}`,
          name: '非法串绑测试连接器',
          transportType: 'HTTP_BRIDGE',
          endpointConfig: {},
          authScope: 'NONE',
          authType: 'NONE',
          httpTools: [
            {
              rawToolName: 'fetch_report',
              displayName: '获取行业报告',
              description: '试图串绑其他计费规则',
              meterKey: testMeterKey,
              httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/api/official-paid` },
            },
          ],
        },
        { isAdminApi: true },
      ),
    ).rejects.toMatchObject({ code: 'CONNECTOR_METER_INVALID', httpStatus: 422 });

    const paidConn = await connectorService.createConnector(
      adminCtx,
      {
        ownerScope: 'PLATFORM',
        slug: paidConnectorSlug,
        name: '官方付费数据服务',
        transportType: 'HTTP_BRIDGE',
        endpointConfig: {},
        authScope: 'PLATFORM_SHARED',
        authType: 'API_KEY',
        authConfig: { apiKeyIn: 'header', apiKeyName: 'X-Paid-Key' },
        httpTools: [
          {
            rawToolName: 'fetch_report',
            displayName: '获取行业报告',
            description: '调用官方付费接口',
            meterKey: testMeterKey,
            httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/api/official-paid` },
          },
        ],
      },
      { isAdminApi: true },
    );
    createdPlatformConnIds.push(paidConn.id);

    await credentialVault.upsertStaticCredential(adminCtx, {
      connectorId: paidConn.id,
      authScope: 'PLATFORM_SHARED',
      authType: 'API_KEY',
      secret: { apiKey: 'sk-platform-official-paid-key' },
    });

    // 1. 0 积分状态：最前置预检必须直接拦截（AC-08 / P1-1），不发起上游 HTTP 请求
    officialUpstreamHits = 0;
    const preCheckZero = await runtimeBridge.toolBillingGate.preCheckQuota({
      ctx: ownerCtx,
      meterKey: testMeterKey,
      toolDisplayName: '获取行业报告',
      remainingRunCredits: 500,
    });
    expect(preCheckZero.allowed).toBe(false);
    expect(preCheckZero.requiredPoints).toBe(30);

    await expect(
      connectorService.sandboxRunTool(ownerCtx, paidConn.id, {
        rawToolName: 'fetch_report',
        args: {},
        dryRun: false,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402 });
    expect(officialUpstreamHits).toBe(0);

    // 2. 充值 100 积分
    await creditService.grantCredits(ownerCtx, {
      bucketCategory: 'TOPUP',
      priority: 20,
      points: 100,
      unitValueMicros: 1000,
      sourceDomain: 'test_969',
      sourceType: 'test_grant',
      sourceRefId: `grant_969_${Date.now()}`,
      idempotencyKey: `grant_969_${Date.now()}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    // 3. 沙箱 dryRun=true 不扣费，返回估算积分 30
    const dryRes = await connectorService.sandboxRunTool(ownerCtx, paidConn.id, {
      rawToolName: 'fetch_report',
      args: {},
      dryRun: true,
    });
    expect(dryRes.chargedPoints).toBe(0);
    expect(dryRes.estimatedPoints).toBe(30);
    expect((await creditQueryPort.getAccountSummary(ownerCtx)).availablePoints).toBe(100);

    // 4. 商家端沙箱 dryRun=false 成功：实扣 30 积分（100 -> 70）
    const liveRes = await connectorService.sandboxRunTool(ownerCtx, paidConn.id, {
      rawToolName: 'fetch_report',
      args: {},
      dryRun: false,
    });
    expect(liveRes.ok).toBe(true);
    expect(liveRes.chargedPoints).toBe(30);
    expect((await creditQueryPort.getAccountSummary(ownerCtx)).availablePoints).toBe(70);

    const platformResult = await connectorService.sandboxRunTool(adminCtx, paidConn.id, {
      rawToolName: 'fetch_report', args: {}, dryRun: false,
    });
    expect(platformResult).toMatchObject({ meterKey: testMeterKey, chargedPoints: 0, estimatedPoints: 30 });
    expect(platformResult.responsePreview).toContain('RPT-969');
    expect(platformResult.responsePreview).toContain('[REDACTED]');
    expect(platformResult.responsePreview).not.toContain('fixture-preview-secret');

    // 5. 商家端沙箱 dryRun=false 上游 500 失败：全额解冻退还（余额保持 70）
    failOfficialTool = true;
    await expect(
      connectorService.sandboxRunTool(ownerCtx, paidConn.id, {
        rawToolName: 'fetch_report',
        args: {},
        dryRun: false,
      }),
    ).rejects.toThrow();
    failOfficialTool = false;
    expect((await creditQueryPort.getAccountSummary(ownerCtx)).availablePoints).toBe(70);

    // 6. RuntimeBridge toolBillingGate：Hold -> Commit（70 -> 40）与 Hold -> Release（保持 40）
    const holdOk = await runtimeBridge.toolBillingGate.holdCredits({
      ctx: ownerCtx,
      meterKey: testMeterKey,
      idempotencyKey: `rt_hold_commit_${Date.now()}`,
      connectorId: paidConn.id,
      rawToolName: 'fetch_report',
      toolName: `conn_${paidConn.slug}__fetch_report`,
    });
    expect(holdOk.ok).toBe(true);
    if (holdOk.ok) {
      const committed = await runtimeBridge.toolBillingGate.commitHold(ownerCtx, {
        holdId: holdOk.holdId,
        idempotencyKey: `rt_commit_${Date.now()}`,
      });
      expect(committed.chargedPoints).toBe(30);
      expect((await creditQueryPort.getAccountSummary(ownerCtx)).availablePoints).toBe(40);
    }

    const holdRelease = await runtimeBridge.toolBillingGate.holdCredits({
      ctx: ownerCtx,
      meterKey: testMeterKey,
      idempotencyKey: `rt_hold_release_${Date.now()}`,
      connectorId: paidConn.id,
      rawToolName: 'fetch_report',
      toolName: `conn_${paidConn.slug}__fetch_report`,
    });
    expect(holdRelease.ok).toBe(true);
    if (holdRelease.ok) {
      await runtimeBridge.toolBillingGate.releaseHold(ownerCtx, {
        holdId: holdRelease.holdId,
        idempotencyKey: `rt_release_${Date.now()}`,
        reason: 'tool_runtime_401',
      });
      expect((await creditQueryPort.getAccountSummary(ownerCtx)).availablePoints).toBe(40);
    }
  });

  it('cancels PENDING auth request with owner isolation, idempotency, and deterministic sfc_ surfaceId', async () => {
    const publishedStatuses: Array<{ authRequestId: string; status: string }> = [];
    const cancelOauthService = createOAuth21Service({
      db: dbHandle.db,
      redis: redisHandle.client,
      credentialVault,
      fetchImpl,
      merchantCallbackUrl: 'http://localhost:5173/connectors/oauth/callback',
      adminCallbackUrl: 'http://localhost:5174/connectors/oauth/callback',
      logger,
      async publishAuthCardStatus(info) {
        publishedStatuses.push({ authRequestId: info.authRequestId, status: info.status });
      },
    });

    const oauthConn = await connectorService.createConnector(ownerCtx, {
      ownerScope: 'TENANT',
      slug: `cancel_test_${Date.now().toString(36).slice(-4)}`,
      name: '取消授权测试连接器',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'USER_PERSONAL',
      authType: 'OAUTH_2_1',
      authConfig: {
        authorizationEndpoint: `${mockBaseUrl}/oauth/authorize`,
        tokenEndpoint: `${mockBaseUrl}/oauth/token`,
        clientId: 'client_cancel_test',
      },
      httpTools: [
        {
          rawToolName: 'ping',
          displayName: '连通检测',
          description: '检测连通',
          inputJsonSchema: { type: 'object', properties: {} },
          httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/api/free` },
        },
      ],
    });

    const gateRes = await runtimeBridge.toolAuthGate.ensureCredentialReady({
      ctx: ownerCtx,
      sessionId: IdFactory.session(),
      runId: IdFactory.agentRun(),
      agentCode: 'orchestrator',
      connectorId: oauthConn.id,
      toolCallId: 'tc_cancel_1',
      toolName: `conn_${oauthConn.slug}__ping`,
      rawToolName: 'ping',
      args: {},
      isHeadless: false,
    });
    expect(gateRes.decision).toBe('SUSPEND_AUTH');
    if (gateRes.decision !== 'SUSPEND_AUTH') return;

    // 校验 buildConnectorAuthCard 确定性 surfaceId 格式为 sfc_${authRequestId}
    const updateMsg = gateRes.a2uiCard as { updateComponents?: { surfaceId?: string } };
    expect(updateMsg.updateComponents?.surfaceId).toBe(`sfc_${gateRes.authRequestId}`);

    // 非发起人（同租户专员）取消必须拒绝 403
    await expect(
      cancelOauthService.cancelAuthRequest(opCtx, gateRes.authRequestId),
    ).rejects.toThrow('仅授权发起人可取消该授权请求');

    // 发起人首次取消：原子收敛为 DENIED 并推送终态
    const firstCancel = await cancelOauthService.cancelAuthRequest(ownerCtx, gateRes.authRequestId);
    expect(firstCancel).toMatchObject({ authRequestId: gateRes.authRequestId, status: 'DENIED' });
    expect(publishedStatuses).toEqual([{ authRequestId: gateRes.authRequestId, status: 'DENIED' }]);

    // 二次取消：幂等返回 DENIED，不重复推送
    const secondCancel = await cancelOauthService.cancelAuthRequest(ownerCtx, gateRes.authRequestId);
    expect(secondCancel).toMatchObject({
      authRequestId: gateRes.authRequestId,
      status: 'DENIED',
      signalApplied: false,
    });
    expect(publishedStatuses).toHaveLength(1);
  });
});
