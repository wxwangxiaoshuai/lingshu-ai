import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  creditAccounts,
  creditBuckets,
  legalDisputeCaseRepository,
  storeRepository,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  createLogger,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { assertTestPing, requireTestEnv, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const rawRedisUrl = process.env.TEST_REDIS_URL;
const testRedisUrl = rawRedisUrl
  ? (() => {
      const u = new URL(rawRedisUrl);
      u.pathname = '/5';
      return u.toString();
    })()
  : undefined;

const TEST_ENV: ApiEnv = loadEnv({
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  API_HOST: '127.0.0.1',
  API_PORT: '3000',
  COOKIE_SECRET: 'test-cookie-secret-1234567890',
  CORS_ALLOWED_ORIGINS: 'https://merchant.lingshu.ai',
  SMS_PROVIDER: 'dev',
  SMS_DEV_FIXED_CODE: '123456',
  WECHAT_PAY_MODE: 'mock',
  TENCENT_COS_MODE: 'mock',
  KYB_ENTERPRISE_MODE: 'mock',
  KYB_FACE_MODE: 'mock',
  TENCENT_HUIYAN_REDIRECT_URL: 'https://merchant.lingshu.ai/settings/kyb/callback',
  ORDER_SYNC_THROTTLE_MS: '5000',
});

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('法务合规工作台 API 多门店 IDOR 防越权与 980 DFA 真机集成测试', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let app: FastifyInstance;
  const createdTenantIds: TenantId[] = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const testLogger = createLogger('legal-api-it', 'silent');
    dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'legal-api-it', logger: testLogger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger: testLogger });
    await assertTestPing(await redisHandle.ping(), 'Redis');

    app = await buildApp({
      env: TEST_ENV,
      db: dbHandle,
      redis: redisHandle,
    });
  });

  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      if (createdTenantIds.length > 0) {
        await client.query('DELETE FROM legal_contract_diffs WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM legal_contract_reviews WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM legal_company_checks WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM legal_marketing_audits WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM legal_dispute_cases WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM proactive_broadcast_items WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM credit_buckets WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM credit_accounts WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM users WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM stores WHERE tenant_id = ANY($1)', [createdTenantIds]);
        await client.query('DELETE FROM tenants WHERE id = ANY($1)', [createdTenantIds]);
      }
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    for (const tid of createdTenantIds) {
      const keys = await redisHandle.client.keys(`ls:${tid}:*`).catch(() => []);
      if (keys.length > 0) await redisHandle.client.del(...keys).catch(() => undefined);
    }
    await app.close();
    await redisHandle.close();
    await dbHandle.close();
  });

  it('P0-2 多门店店长传 ?storeId=他店 403 拦截 + 辞退赔偿档案对店长/运营严格隔离 + 营销深审 980 DFA 连通', async () => {
    const seedSuffix = String(Date.now()).slice(-6);
    const ownerMobile = `139${seedSuffix}01`;
    const managerMobile = `139${seedSuffix}02`;
    const operatorMobile = `139${seedSuffix}03`;
    const passwordHash = await hashPassword('Abc123456!');

    const created = await authRepository.registerMerchantAtomic(dbHandle.db, {
      mobile: ownerMobile,
      passwordHash,
      companyName: `法务IDOR测试企业_${seedSuffix}`,
      displayName: '测试老板',
      industry: 'retail',
    });
    const tenantId = created.tenant.id as TenantId;
    const storeA = created.store.id as StoreId;
    const ownerId = created.user.id as UserId;
    createdTenantIds.push(tenantId);

    // 创建第二家门店 Store B，以及归属 Store A 的店长与运营账号
    const storeB = (
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId,
          name: '二号分店',
          city: '上海',
          address: '静安区测试路 88 号',
        }),
      )
    ).id as StoreId;

    const managerUser = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      userRepository.createSubAccount(tx, {
        id: IdFactory.user(),
        tenantId,
        mobile: managerMobile,
        passwordHash,
        displayName: '一店店长',
        role: 'store_manager',
        storeId: storeA,
      }),
    );
    const operatorUser = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      userRepository.createSubAccount(tx, {
        id: IdFactory.user(),
        tenantId,
        mobile: operatorMobile,
        passwordHash,
        displayName: '一店运营',
        role: 'store_operator',
        storeId: storeA,
      }),
    );

    const login = async (mobile: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile, password: 'Abc123456!' },
      });
      expect(res.statusCode).toBe(200);
      return extractCookie(res.headers['set-cookie']);
    };

    const ownerCookie = await login(ownerMobile);
    const managerCookie = await login(managerMobile);
    const operatorCookie = await login(operatorMobile);

    // 1. 老板分别在 Store A 与 Store B 创建合同快扫记录
    const scanA = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/legal/contracts/quick-scan',
      headers: { cookie: ownerCookie },
      payload: {
        title: '一店商铺租赁合同',
        fileFormat: 'DOCX',
        storeId: storeA,
        rawText: '甲方：一店房东有限公司\n乙方：一号门店\n第一条 租金 8000 元。',
      },
    });
    expect(scanA.statusCode).toBe(201);

    const scanB = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/legal/contracts/quick-scan',
      headers: { cookie: ownerCookie },
      payload: {
        title: '二店机密加盟合同',
        fileFormat: 'DOCX',
        storeId: storeB,
        rawText: '甲方：二店品牌总部有限公司\n乙方：二号分店\n第一条 加盟费 50000 元。',
      },
    });
    expect(scanB.statusCode).toBe(201);

    // 2. P0-2 验证：一店店长显式传 ?storeId=storeB 必须被 403 拒绝
    const idorCrossStore = await app.inject({
      method: 'GET',
      url: `/api/v1/merchant/legal/contracts?storeId=${storeB}`,
      headers: { cookie: managerCookie },
    });
    expect(idorCrossStore.statusCode).toBe(403);

    // 一店店长不传 storeId 查询，仅可见一店合同，绝不可见二店合同
    const managerList = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/legal/contracts',
      headers: { cookie: managerCookie },
    });
    expect(managerList.statusCode).toBe(200);
    const managerItems = (managerList.json().data.items as Array<{ title: string }>);
    expect(managerItems.some((it) => it.title === '一店商铺租赁合同')).toBe(true);
    expect(managerItems.some((it) => it.title === '二店机密加盟合同')).toBe(false);

    // 运营角色访问合同列表必须 403
    const operatorContracts = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/legal/contracts',
      headers: { cookie: operatorCookie },
    });
    expect(operatorContracts.statusCode).toBe(403);

    // 3. P0-2 验证：老板独占辞退赔偿档案与跨店/他人案件严格隔离
    const laborCase = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      legalDisputeCaseRepository.create(tx, tenantId, {
        id: IdFactory.legalDisputeCase(),
        storeId: storeA,
        createdBy: ownerId,
        caseType: 'LABOR_DISMISS',
        title: '核心员工辞退赔偿测算（绝密）',
        city: '上海',
        facts: { years: 3 },
        playbookPayload: {
          riskAssessment: '建议协商解除并支付 N 经济补偿',
          costEstimate: '36000 元',
          safeScripts: ['协商沟通话术'],
          evidenceChecklist: ['考勤记录'],
          forbiddenPhrases: ['无条件开除'],
        },
        citations: [],
      }),
    );

    const storeBCase = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      legalDisputeCaseRepository.create(tx, tenantId, {
        id: IdFactory.legalDisputeCase(),
        storeId: storeB,
        createdBy: ownerId,
        caseType: 'COMPLAINT_12315',
        title: '二店 12315 客诉研判',
        city: '上海',
        facts: {},
        playbookPayload: {
          riskAssessment: '中等客诉风险',
          safeScripts: [],
          evidenceChecklist: [],
          forbiddenPhrases: [],
        },
        citations: [],
      }),
    );

    const operatorOwnCase = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      legalDisputeCaseRepository.create(tx, tenantId, {
        id: IdFactory.legalDisputeCase(),
        storeId: storeA,
        createdBy: operatorUser.id as UserId,
        caseType: 'COMPLAINT_12315',
        title: '一店运营本人客诉研判',
        city: '上海',
        facts: {},
        playbookPayload: {
          riskAssessment: '低风险',
          safeScripts: [],
          evidenceChecklist: [],
          forbiddenPhrases: [],
        },
        citations: [],
      }),
    );

    // 运营查询 /legal/cases：只能看到本人发起的非辞退案件，绝不可见辞退案和二店案
    const opCasesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/legal/cases',
      headers: { cookie: operatorCookie },
    });
    expect(opCasesRes.statusCode).toBe(200);
    const opCaseIds = (opCasesRes.json().data.items as Array<{ id: string }>).map((x) => x.id);
    expect(opCaseIds).toEqual([operatorOwnCase.id]);

    // 店长查询 /legal/cases：绝不可见 LABOR_DISMISS，也不可见二店案件
    const mgrCasesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/legal/cases',
      headers: { cookie: managerCookie },
    });
    expect(mgrCasesRes.statusCode).toBe(200);
    const mgrCaseIds = (mgrCasesRes.json().data.items as Array<{ id: string }>).map((x) => x.id);
    expect(mgrCaseIds).not.toContain(laborCase.id);
    expect(mgrCaseIds).not.toContain(storeBCase.id);
    expect(mgrCaseIds).toContain(operatorOwnCase.id);

    // 店长与运营尝试导出老板辞退案或二店案均必须 403
    const opExportLabor = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/legal/cases/${laborCase.id}/export`,
      headers: { cookie: operatorCookie },
      payload: { format: 'DOCX_DRAFT' },
    });
    expect(opExportLabor.statusCode).toBe(403);

    const opExportStoreB = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/legal/cases/${storeBCase.id}/export`,
      headers: { cookie: operatorCookie },
      payload: { format: 'DOCX_DRAFT' },
    });
    expect(opExportStoreB.statusCode).toBe(403);

    const mgrExportStoreB = await app.inject({
      method: 'POST',
      url: `/api/v1/merchant/legal/cases/${storeBCase.id}/export`,
      headers: { cookie: managerCookie },
      payload: { format: 'DOCX_DRAFT' },
    });
    expect(mgrExportStoreB.statusCode).toBe(403);

    // 确认 managerUser 正常用于多角色测试
    expect(managerUser.role).toBe('store_manager');

    // 4. Feature 903 统一余额预校验：零积分租户调用营销深审必须被前置拦截返回 402
    const mktNoCreditRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/legal/marketing-audits',
      headers: { cookie: operatorCookie },
      payload: {
        text: '全网最低价！三天根治敏感肌，最终解释权归本店所有。',
        platform: 'XHS',
        sourceChannel: 'LEGAL_PAGE',
        idempotencyKey: `api_it_mkt_nocredit_${seedSuffix}`,
      },
    });
    expect(mktNoCreditRes.statusCode).toBe(402);

    // 发放测试积分后，P0-1 回归验证：营销深审通过真实 980 ComplianceGuardService.checkFields 执行不报错
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await tx
        .insert(creditAccounts)
        .values({ tenantId, status: 'ACTIVE', totalRemainingPoints: 10_000, heldPoints: 0, overdraftPoints: 0, version: 1 })
        .onConflictDoNothing();
      await tx.insert(creditBuckets).values({
        id: `bkt_test_${seedSuffix}`,
        tenantId,
        bucketCategory: 'GIFT',
        priority: 1,
        totalPoints: 10_000,
        remainingPoints: 10_000,
        status: 'ACTIVE',
        sourceDomain: 'admin_adjust',
        sourceType: 'test_grant',
        sourceRefId: `test_grant_${seedSuffix}`,
      });
    });

    const mktRes = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/legal/marketing-audits',
      headers: { cookie: operatorCookie },
      payload: {
        text: '全网最低价！三天根治敏感肌，最终解释权归本店所有。',
        platform: 'XHS',
        sourceChannel: 'LEGAL_PAGE',
        idempotencyKey: `api_it_mkt_${seedSuffix}`,
      },
    });
    expect(mktRes.statusCode).toBe(201);
    expect(mktRes.json().data.verdict).toBe('BLOCK');
  });
});
