import http from 'node:http';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createDbPool,
  withTenantTransaction,
  capabilityAuthRequestRepository,
} from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import {
  createLogger,
  IdFactory,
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
import { requireTestEnv, requiredDatabaseUrl, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const logger = createLogger('test-capability-pg-redis');

describe('capability-hub real PG + Redis integration (T4/T6)', () => {
  const live = requireTestEnv({ database: true, redis: true });
  const dbHandle = createDbPool({ connectionString: requiredDatabaseUrl(live), logger });
  const redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
  const tenantId: TenantId = IdFactory.tenant();
  const userA: UserId = IdFactory.user();
  const userB: UserId = IdFactory.user();
  const ctxA: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userA,
    role: 'tenant_owner',
  };
  const ctxB: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId: userB,
    role: 'store_operator',
  };

  let mockServer: http.Server;
  let mockBaseUrl = '';
  let failUpstream = false;

  const fetchImpl = createSsrfSafeFetch({ allowLocalhostDev: true });
  const keyRing = resolveCredentialKeyRing({
    CAPABILITY_CREDENTIAL_KEY_RING: JSON.stringify({ k1: 'test-integration-secret-key-at-least-32-chars' }),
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
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    await assertTestPing(await redisHandle.ping(), 'Redis');
    requireTestEnv({ database: true, redis: true });
    mockServer = http.createServer((req, res) => {
      if (req.url?.startsWith('/api/orders')) {
        if (failUpstream) {
          res.writeHead(500);
          res.end('upstream error');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { items: [{ id: 'O-1', secretToken: 'tok_leak' }] } }));
        return;
      }
      if (req.url === '/oauth/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'at_live_123', refresh_token: 'rt_live_123', expires_in: 3600, scope: 'orders:read' }));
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
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    // 严格遵守测试数据零残留红线：清理本测试租户产生的全部 PG 与 Redis 数据
    for (const tbl of [
      'connector_invocation_audits',
      'connector_auth_requests',
      'connector_credentials',
      'connector_installations',
      'connectors',
    ]) {
      await dbHandle.pool.query(`DELETE FROM ${tbl} WHERE tenant_id = $1`, [tenantId]).catch(() => undefined);
    }

    const keys = await redisHandle.client.keys(`ls:${tenantId}:*`).catch(() => []);
    if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    await redisHandle.close().catch(() => undefined);
    await dbHandle.close().catch(() => undefined);
  });

  it('isolates USER private connectors from tenant_owner and executes HTTP bridge + redacted audit + circuit breaker', async () => {
    // 1. userB 创建个人私有 HTTP_BRIDGE 连接器
    const privateConn = await connectorService.createConnector(ctxB, {
      ownerScope: 'USER',
      slug: 'my_private_crm',
      name: '个人 CRM',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'USER_PERSONAL',
      authType: 'API_KEY',
      authConfig: { apiKeyIn: 'header', apiKeyName: 'X-Test-Key' },
      httpTools: [
        {
          rawToolName: 'list_orders',
          displayName: '查订单',
          description: '查询订单',
          httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/api/orders`, jsonPathFilter: '$.data.items[*].id' },
        },
      ],
    });

    // 老板 ctxA 不得看到 userB 的 USER 私有连接器（BR-01）
    await expect(connectorService.getConnectorDetail(ctxA, privateConn.id)).rejects.toThrow();

    // userB 写入加密凭证并沙箱试跑
    await credentialVault.upsertStaticCredential(ctxB, {
      connectorId: privateConn.id,
      authScope: 'USER_PERSONAL',
      authType: 'API_KEY',
      secret: { apiKey: 'sk-user-b-secret-9999' },
    });
    const runRes = await connectorService.sandboxRunTool(ctxB, privateConn.id, {
      rawToolName: 'list_orders',
      args: { apiKey: 'should-redact' },
    });
    expect(runRes.ok).toBe(true);
    expect(runRes.output).toContain('O-1');

    // 验证审计记录已落库且入参敏感字段脱敏（P1-5）
    const audits = await connectorService.listAudits(ctxB, privateConn.id);
    expect(audits.total).toBeGreaterThanOrEqual(1);
    expect(audits.items[0]?.requestPayload?.apiKey).toBe('[REDACTED]');

    // 触发 5 次上游 500 验证 Redis 滑窗熔断（BR-10）
    failUpstream = true;
    for (let i = 0; i < 5; i += 1) {
      await expect(
        connectorService.sandboxRunTool(ctxB, privateConn.id, { rawToolName: 'list_orders', args: {} }),
      ).rejects.toThrow();
    }
    await expect(
      connectorService.sandboxRunTool(ctxB, privateConn.id, { rawToolName: 'list_orders', args: {} }),
    ).rejects.toThrow(/熔断/);
    failUpstream = false;
  });

  it('enforces OAuth 2.1 one-time state, anti-Login-CSRF, and terminal tool_args cleanup', async () => {
    const oauthConn = await connectorService.createConnector(ctxA, {
      ownerScope: 'TENANT',
      slug: 'tenant_oauth_erp',
      name: '企业 OAuth ERP',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'TENANT_SHARED',
      authType: 'OAUTH_2_1',
      authConfig: {
        authorizationEndpoint: `${mockBaseUrl}/oauth/authorize`,
        tokenEndpoint: `${mockBaseUrl}/oauth/token`,
        clientId: 'client_123',
        defaultScopes: ['orders:read'],
      },
      httpTools: [],
    });

    const authReqId = IdFactory.connectorAuthRequest();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.create(tx, tenantId, {
        id: authReqId,
        userId: userA,
        sessionId: IdFactory.session(),
        runId: IdFactory.agentRun(),
        agentCode: 'orchestrator',
        connectorId: oauthConn.id as ConnectorId,
        connectorName: oauthConn.name,
        toolCallId: 'tc_oauth_1',
        toolName: 'conn_tenant_oauth__list',
        rawToolName: 'list',
        toolArgs: { sensitiveOrder: 'ORD_SECRET_1' },
        authMode: 'OAUTH_2_1',
        requestedScopes: ['orders:read'],
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    );

    const { state } = await oauth21Service.buildAuthorizeUrl({
      ctx: ctxA,
      trustDomain: 'merchant',
      connectorId: oauthConn.id,
      authRequestId: authReqId,
    });

    // 1. 跨用户重放 state 触发 Login CSRF 防御（403）— 先用新 state 测防 CSRF
    const { state: csrfState } = await oauth21Service.buildAuthorizeUrl({
      ctx: ctxA,
      trustDomain: 'merchant',
      connectorId: oauthConn.id,
      authRequestId: authReqId,
    });
    await expect(
      oauth21Service.handleOAuthCallback({
        ctx: ctxB,
        trustDomain: 'merchant',
        state: csrfState,
        code: 'code_1',
      }),
    ).rejects.toThrow(/不一致/);

    // 2. 正常回调：仅触发 1 次 Resume Run，且二次重放被 GETDEL 拦截
    const cbRes = await oauth21Service.handleOAuthCallback({
      ctx: ctxA,
      trustDomain: 'merchant',
      state,
      code: 'code_ok',
    });
    expect(cbRes.status).toBe('AUTHORIZED');
    // 962 目标态：API Key 授权完成后单事务调 signalTurn()，不再派生旧 Resume Run

    await expect(
      oauth21Service.handleOAuthCallback({
        ctx: ctxA,
        trustDomain: 'merchant',
        state,
        code: 'code_ok',
      }),
    ).rejects.toThrow(/过期或无效/);

    // 3. 验证终态 tool_args 已清空为 {}（P2-3）
    const updatedReq = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      capabilityAuthRequestRepository.findById(tx, tenantId, authReqId),
    );
    expect(updatedReq?.status).toBe('AUTHORIZED');
    expect(updatedReq?.toolArgs).toEqual({});
    expect(RedisKeys.capabilityOAuthState(tenantId, state)).toContain(tenantId);
  });

  it('merges toolOverrides incrementally across updates without clobbering sibling tools', async () => {
    const conn = await connectorService.createConnector(ctxA, {
      ownerScope: 'TENANT',
      slug: 'tenant_merge_ov',
      name: '多工具策略合并连接器',
      transportType: 'HTTP_BRIDGE',
      endpointConfig: {},
      authScope: 'NONE',
      authType: 'NONE',
      httpTools: [
        {
          rawToolName: 'read_items',
          displayName: '查询商品',
          description: '只读查询',
          inputJsonSchema: { type: 'object', properties: {} },
          httpSpec: { method: 'GET', urlTemplate: `${mockBaseUrl}/orders` },
        },
        {
          rawToolName: 'create_item',
          displayName: '新建商品',
          description: '写入商品',
          inputJsonSchema: { type: 'object', properties: {} },
          httpSpec: { method: 'POST', urlTemplate: `${mockBaseUrl}/orders` },
        },
      ],
    });

    // 第一次仅更新 tool A
    await connectorService.updateInstallation(ctxA, conn.id, {
      toolOverrides: {
        read_items: { enabled: false, hitlLevel: 'L1_AUTO' },
      },
    });
    // 第二次仅更新 tool B，不应冲掉 tool A 的覆写
    await connectorService.updateInstallation(ctxA, conn.id, {
      toolOverrides: {
        create_item: { enabled: true, hitlLevel: 'L2_INLINE_CONFIRM' },
      },
    });

    const detail = await connectorService.getConnectorDetail(ctxA, conn.id);
    expect(detail.toolOverrides.read_items?.enabled).toBe(false);
    expect(detail.toolOverrides.read_items?.hitlLevel).toBe('L1_AUTO');
    expect(detail.toolOverrides.create_item?.enabled).toBe(true);
    expect(detail.toolOverrides.create_item?.hitlLevel).toBe('L2_INLINE_CONFIRM');
  });
});
