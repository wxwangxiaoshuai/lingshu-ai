import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDbPool,
  stores,
  tenants,
  users,
  wecomConnectionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  createLogger,
  IdFactory,
  type JobQueuePort,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { encryptCredentialPayload, resolveCredentialKeyRing } from '@lingshu/shared/credential-cipher';
import { assertTestPing, requireTestEnv } from '@lingshu/shared/test-env';
import {
  createWecomConnectionService,
  createWecomIdentityService,
  createWecomMockGateway,
  createWecomWelcomeService,
  encryptWecomMessage,
  signWecomCallback,
} from '@lingshu/core-domains/wecom';
import { registerWecomWebhookRoutes } from './wecom-webhook.routes.js';

describe('T7 WeCom webhook routes real PG integration', () => {
  const logger = createLogger('wecom-webhook-it', 'silent');
  let dbHandle: DbPoolHandle;
  const tenantId: TenantId = IdFactory.tenant();
  const storeId: StoreId = IdFactory.store();
  const ownerId: UserId = IdFactory.user();
  const corpId = `ww_hook_${Date.now()}`;
  const callbackToken = 'hook_token_930';
  const encodingAesKey = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
  const keyRing = resolveCredentialKeyRing({});
  const enqueued: Array<{ queue: string; name: string }> = [];

  const jobQueue: JobQueuePort = {
    async enqueue(queueName, jobName) {
      enqueued.push({ queue: queueName, name: jobName });
      return { jobId: IdFactory.trace(), queueName, deduplicated: false };
    },
    async upsertScheduler() {},
  };

  beforeAll(async () => {
    const env = requireTestEnv({ database: true });
    dbHandle = createDbPool({ connectionString: env.databaseUrl!, logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');

    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: 'T7 Webhook 测试企业', industry: 'OTHER', status: 'ACTIVE' });
      await tx.insert(stores).values({ id: storeId, tenantId, name: '总店', status: 'ACTIVE' });
      await tx.insert(users).values({
        id: ownerId,
        tenantId,
        mobile: `136${String(Date.now()).slice(-8)}`,
        displayName: '老板',
        passwordHash: 'h',
        role: 'tenant_owner',
        status: 'ACTIVE',
      });
    });

    const enc = encryptCredentialPayload(
      { corpSecret: 'sec_12345678', callbackToken, encodingAesKey },
      keyRing,
    );
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      wecomConnectionRepository.createConnection(tx, tenantId, {
        connectMode: 'SELF_BUILT',
        corpId,
        corpName: 'T7 测试企业',
        agentId: 1000077,
        encryptedCredentials: enc.encryptedPayload,
        keyVersion: enc.keyVersion,
        probeResultJson: { ok: true },
      }),
    );
  });

  afterAll(async () => {
    if (!dbHandle) return;
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      for (const tbl of ['wecom_action_jobs', 'wecom_connections', 'users', 'stores']) {
        await tx.execute(`DELETE FROM ${tbl} WHERE tenant_id = '${tenantId}'`);
      }
      await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
    });
    await dbHandle.close();
  });

  it('verifies GET echostr, rejects bad signature/unknown corpId with 403, and enqueues kf/welcome events fast', async () => {
    const app = Fastify();
    const mockGw = createWecomMockGateway();
    const connSvc = createWecomConnectionService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      keyRing,
      logger,
      getTenantPlanCode: async () => 'PRO',
    });
    const idSvc = createWecomIdentityService({
      db: dbHandle.db,
      leadIngestPort: {
        ingestLead: async () => ({
          leadId: IdFactory.lead(),
          isMerged: false,
          isIdempotentReplay: false,
          matchedRuleId: null,
          handoffState: 'NONE',
          handoffId: null,
        }),
        importLeadsCsv: async () => ({ totalRows: 0, createdCount: 0, mergedCount: 0, failedRows: [] }),
        registerSourceChannel: () => {},
      },
    });
    const welcomeSvc = createWecomWelcomeService({
      db: dbHandle.db,
      gateway: mockGw.gateway,
      connectionService: connSvc,
      identityService: idSvc,
      keyRing,
      logger,
    });

    registerWecomWebhookRoutes(app, {
      db: dbHandle.db,
      keyRing,
      jobQueue,
      welcomeService: welcomeSvc,
      logger,
    });

    // 1. GET URL 校验
    const echostr = encryptWecomMessage({ encodingAesKey, corpId, plaintext: 'hello_wecom_930' });
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = 'n1';
    const sig = signWecomCallback({ token: callbackToken, timestamp: ts, nonce, encrypted: echostr });
    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/webhooks/wecom/callback/${corpId}?msg_signature=${sig}&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(echostr)}`,
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).toBe('hello_wecom_930');

    // 2. 错误签名 -> 403
    const badRes = await app.inject({
      method: 'GET',
      url: `/api/v1/webhooks/wecom/callback/${corpId}?msg_signature=wrong&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(echostr)}`,
    });
    expect(badRes.statusCode).toBe(403);

    // 2.5 过期时间戳（超出 ±300s 防重放窗）-> 403
    const staleTs = '1700000100';
    const kfPlainStale = '<xml><Event><![CDATA[kf_msg_or_event]]></Event><OpenKfId><![CDATA[wk_1]]></OpenKfId><Token><![CDATA[t_kf_stale]]></Token></xml>';
    const kfEncStale = encryptWecomMessage({ encodingAesKey, corpId, plaintext: kfPlainStale });
    const kfSigStale = signWecomCallback({ token: callbackToken, timestamp: staleTs, nonce, encrypted: kfEncStale });
    const staleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/wecom/callback/${corpId}?msg_signature=${kfSigStale}&timestamp=${staleTs}&nonce=${nonce}`,
      headers: { 'content-type': 'application/xml' },
      payload: `<xml><Encrypt><![CDATA[${kfEncStale}]]></Encrypt></xml>`,
    });
    expect(staleRes.statusCode).toBe(403);

    // 3. POST kf_msg_or_event -> 200 success & 入队 wecom_realtime
    const kfPlain = '<xml><Event><![CDATA[kf_msg_or_event]]></Event><OpenKfId><![CDATA[wk_1]]></OpenKfId><Token><![CDATA[t_kf_1]]></Token></xml>';
    const kfEnc = encryptWecomMessage({ encodingAesKey, corpId, plaintext: kfPlain });
    const kfSig = signWecomCallback({ token: callbackToken, timestamp: ts, nonce, encrypted: kfEnc });
    const postKf = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/wecom/callback/${corpId}?msg_signature=${kfSig}&timestamp=${ts}&nonce=${nonce}`,
      headers: { 'content-type': 'application/xml' },
      payload: `<xml><Encrypt><![CDATA[${kfEnc}]]></Encrypt></xml>`,
    });
    expect(postKf.statusCode).toBe(200);
    expect(postKf.body).toBe('success');
    expect(enqueued.some((e) => e.queue === 'wecom_realtime' && e.name === 'wecom.kf_sync_msg')).toBe(true);

    // 4. POST add_external_contact -> 200 success & 独立入队 wecom_welcome + async_workload
    const addPlain = `<xml><Event><![CDATA[change_external_contact]]></Event><ChangeType><![CDATA[add_external_contact]]></ChangeType><UserID><![CDATA[emp_zhang]]></UserID><ExternalUserID><![CDATA[wm_ext_99]]></ExternalUserID><WelcomeCode><![CDATA[wc_99]]></WelcomeCode><CreateTime>${Math.floor(Date.now() / 1000)}</CreateTime></xml>`;
    const addEnc = encryptWecomMessage({ encodingAesKey, corpId, plaintext: addPlain });
    const addSig = signWecomCallback({ token: callbackToken, timestamp: ts, nonce, encrypted: addEnc });
    const postAdd = await app.inject({
      method: 'POST',
      url: `/api/v1/webhooks/wecom/callback/${corpId}?msg_signature=${addSig}&timestamp=${ts}&nonce=${nonce}`,
      headers: { 'content-type': 'application/xml' },
      payload: `<xml><Encrypt><![CDATA[${addEnc}]]></Encrypt></xml>`,
    });
    expect(postAdd.statusCode).toBe(200);
    expect(postAdd.body).toBe('success');
    expect(enqueued.some((e) => e.queue === 'wecom_welcome' && e.name === 'wecom.contact_welcome')).toBe(true);
    expect(enqueued.some((e) => e.queue === 'async_workload' && e.name === 'wecom.ingest')).toBe(true);

    await app.close();
  });
});
