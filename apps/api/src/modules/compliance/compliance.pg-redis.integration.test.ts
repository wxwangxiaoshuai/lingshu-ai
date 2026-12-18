import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  seedCompliancePlatformDictionaries,
  userRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  IdFactory,
  createLogger,
  PLATFORM_TENANT_ID,
  type FileId,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type {
  ComplianceRewritePort,
  ComplianceSemanticReviewPort,
  RewriteCandidateScorerPort,
} from '@lingshu/compliance';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

requireTestEnv({ database: true, redis: true });

const testDbUrl = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const rawRedisUrl = process.env.TEST_REDIS_URL;
const testRedisUrl = rawRedisUrl
  ? (() => {
      const u = new URL(rawRedisUrl);
      u.pathname = '/4';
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

describe('980 全域合规闸门、词库底座与双端隔离 API PG17 + Redis 7 真机全链路验收 (AC-01 ~ AC-07)',
  () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let appA: FastifyInstance;
    let appB: FastifyInstance;
    const createdTenantIds: TenantId[] = [];
    const createdDictIds: string[] = [];

    const stubRewritePort: ComplianceRewritePort = {
      async rewrite(inp) {
        if (inp.text.includes('独家秘方包治')) {
          return {
            rewrittenText: inp.text.replace('独家秘方包治', '特色匠心工艺'),
            confidenceBps: 9200,
            wordPairs: [
              {
                originalWord: '独家秘方包治',
                normalizedWord: '独家秘方包治',
                replacement: '特色匠心工艺',
              },
            ],
          };
        }
        return {
          rewrittenText: inp.text,
          confidenceBps: 8000,
          wordPairs: [],
        };
      },
    };

    let scorerCalledCount = 0;
    const stubCandidateScorer: RewriteCandidateScorerPort = {
      async compare(input) {
        scorerCalledCount++;
        return {
          winner: input.candidateReplacement === '精选传统工艺' ? 'candidate' : 'incumbent',
          confidenceBps: 9300,
          isGenericEnough: true,
          scoreDeltaBps: input.candidateReplacement === '精选传统工艺' ? 1500 : -500,
          reason: '校准决策模型裁决候选词更贴合通用合规表达',
        };
      },
    };

    async function registerAndLoginMerchant(
      app: FastifyInstance,
      suffix: string,
      industry: 'beauty_health' | 'retail' = 'beauty_health',
    ): Promise<{ tenantId: TenantId; storeId: StoreId; cookie: string }> {
      const mobile = `139${String(Date.now()).slice(-4)}${suffix.padStart(4, '0')}`;
      const passwordHash = await hashPassword('Abc123456!');
      const created = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile,
        passwordHash,
        companyName: `合规测试企业_${suffix}_${Date.now()}`,
        displayName: `主理人_${suffix}`,
        industry,
      });
      const tenantId = created.tenant.id as TenantId;
      const storeId = created.store.id as StoreId;
      createdTenantIds.push(tenantId);

      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile, password: 'Abc123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      return { tenantId, storeId, cookie: extractCookie(loginRes.headers['set-cookie']) };
    }

    async function loginPlatformAdmin(app: FastifyInstance): Promise<string> {
      const mobile = `138${String(Date.now()).slice(-8)}`;
      const passwordHash = await hashPassword('Admin123456!');
      await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile,
        passwordHash,
        displayName: '合规测试管理员',
      });
      const loginRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { mobile, password: 'Admin123456!' },
      });
      expect(loginRes.statusCode).toBe(200);
      return extractCookie(loginRes.headers['set-cookie']);
    }

    const stubSemanticReviewPort: ComplianceSemanticReviewPort = {
      async review() {
        return { decision: 'PASS', confidenceBps: 9000, reason: '测试桩语义复核通过' };
      },
    };

    const ensureSuiteReady = runSuiteSetupOnce(async () => {
      const testLogger = createLogger('compliance-it', 'silent');
      dbHandle = createDbPool({ connectionString: testDbUrl!, applicationName: 'compliance-it', logger: testLogger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      redisHandle = createRedisClient({ url: testRedisUrl!, purpose: 'general', logger: testLogger });
      await assertTestPing(await redisHandle.ping(), 'Redis');

      // 幂等 Seed 两次验证零副作用
      const seed1 = await seedCompliancePlatformDictionaries(dbHandle.db);
      const seed2 = await seedCompliancePlatformDictionaries(dbHandle.db);
      expect(seed1.dictionariesEnsured).toBeGreaterThanOrEqual(4);
      expect(seed2.dictionariesEnsured).toBe(seed1.dictionariesEnsured);

      appA = await buildApp({
        env: TEST_ENV,
        db: dbHandle,
        redis: redisHandle,
        complianceRewritePort: stubRewritePort,
        complianceSemanticReviewPort: stubSemanticReviewPort,
        complianceCandidateScorer: stubCandidateScorer,
      });
      appB = await buildApp({
        env: TEST_ENV,
        db: dbHandle,
        redis: redisHandle,
        complianceRewritePort: stubRewritePort,
        complianceSemanticReviewPort: stubSemanticReviewPort,
      });
    });
    beforeEach(ensureSuiteReady);

    afterAll(async () => {
      const client = await dbHandle.pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        for (const dictId of createdDictIds) {
          await client.query('DELETE FROM compliance_word_entries WHERE dictionary_id = $1', [dictId]);
          await client.query('DELETE FROM compliance_dictionaries WHERE id = $1', [dictId]);
        }
        for (const tid of createdTenantIds) {
          await client.query('DELETE FROM compliance_word_entries WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM compliance_dictionaries WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM compliance_tenant_policies WHERE tenant_id = $1', [tid]);
          await client.query('DELETE FROM compliance_rewrite_candidates WHERE tenant_id = $1', [tid]);
        }
        await client.query(
          `DELETE FROM compliance_rewrite_candidates WHERE normalized_word = '独家秘方包治'`,
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      await appA.close();
      await appB.close();
      await redisHandle.close();
      await dbHandle.close();
    });

    it('AC-01 / AC-07 / DR-01：五层词库、资质文件上传闭环、有效期失效、RLS 防护与双端隔离', async () => {
      const adminCookie = await loginPlatformAdmin(appA);
      const merchantA = await registerAndLoginMerchant(appA, '8001', 'beauty_health');
      const merchantB = await registerAndLoginMerchant(appA, '8002', 'beauty_health');

      // 1. 双端隔离：商家调用管理端接口必须 401/403
      const crossEnd = await appA.inject({
        method: 'GET',
        url: '/api/v1/admin/compliance/dictionaries',
        headers: { cookie: merchantA.cookie },
      });
      expect([401, 403]).toContain(crossEnd.statusCode);

      // 2. 商家尝试加白平台红线词“全网第一”（allowTenantWhitelist=false）必须 422 拒绝
      const redlineWl = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchantA.cookie },
        payload: {
          layer: 'TENANT_WHITELIST',
          word: '全网第一',
          qualificationNote: '伪造证明',
        },
      });
      expect(redlineWl.statusCode).toBe(422);

      // 3. 租户 A 上传合规资质附件（bizDomain=compliance, bizScene=qualification_doc）并确认
      const presignRes = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/files/presign',
        headers: { cookie: merchantA.cookie },
        payload: {
          bizDomain: 'compliance',
          bizScene: 'qualification_doc',
          fileName: 'special-cosmetic-cert.pdf',
          mimeType: 'application/pdf',
          declaredSizeBytes: 1024,
          idempotencyKey: `idem_cert_${Date.now()}`,
        },
      });
      expect(presignRes.statusCode).toBe(200);
      const presignData = presignRes.json().data as { fileId: FileId; uploadUrl: string };
      const uploadPath = presignData.uploadUrl.startsWith('http')
        ? new URL(presignData.uploadUrl).pathname
        : presignData.uploadUrl;
      const putRes = await appA.inject({
        method: 'PUT',
        url: uploadPath,
        headers: { 'content-type': 'application/pdf' },
        payload: Buffer.alloc(1024, 65),
      });
      expect(putRes.statusCode).toBe(200);

      const confirmRes = await appA.inject({
        method: 'POST',
        url: `/api/v1/merchant/files/${presignData.fileId}/confirm`,
        headers: { cookie: merchantA.cookie },
      });
      expect(confirmRes.statusCode).toBe(200);

      // 4. 租户 A 添加可持证行业词“美白淡斑”白名单（有效期内）
      const wlRes = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchantA.cookie },
        payload: {
          layer: 'TENANT_WHITELIST',
          word: '美白淡斑',
          qualificationNote: '国妆特字 G20260001',
          qualificationFileId: presignData.fileId,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      });
      expect(wlRes.statusCode).toBe(201);
      const wlId = wlRes.json().data.id as string;

      // 有效期内：租户 A 放行，租户 B 仍拦截
      const checkA = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本品具有美白淡斑功效', industry: 'beauty_health', channel: 'GENERAL' },
      });
      expect(checkA.statusCode).toBe(200);
      expect(checkA.json().data.decision).toBe('PASS');

      const checkB = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantB.cookie },
        payload: { text: '本品具有美白淡斑功效', industry: 'beauty_health', channel: 'GENERAL' },
      });
      expect(checkB.statusCode).toBe(200);
      expect(checkB.json().data.decision).toBe('BLOCK');

      // CR-01 回归：美业商家 B 不传 industry 或篡改传 general 时，仍须按租户权威行业拦截“美白淡斑”
      const checkBNoIndustry = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantB.cookie },
        payload: { text: '本品具有美白淡斑功效', channel: 'GENERAL' },
      });
      expect(checkBNoIndustry.statusCode).toBe(200);
      expect(checkBNoIndustry.json().data.decision).toBe('BLOCK');

      const checkBSpoofIndustry = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantB.cookie },
        payload: { text: '本品具有美白淡斑功效', industry: 'general', channel: 'GENERAL' },
      });
      expect(checkBSpoofIndustry.statusCode).toBe(200);
      expect(checkBSpoofIndustry.json().data.decision).toBe('BLOCK');

      // CR-03 回归：商家重复添加同归一化黑名单词条返回 409 RESOURCE_CONFLICT
      const bl1 = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchantA.cookie },
        payload: { layer: 'TENANT_BLACKLIST', word: '品牌禁词A' },
      });
      expect(bl1.statusCode).toBe(201);
      const blDup = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchantA.cookie },
        payload: { layer: 'TENANT_BLACKLIST', word: '品牌 * 禁词A' },
      });
      expect(blDup.statusCode).toBe(409);

      // CR-05 回归：store_operator 角色调词库管理返回 403，但调 /check 放行
      const opMobile = `137${String(Date.now()).slice(-4)}8099`;
      const opHash = await hashPassword('Abc123456!');
      await withTenantTransaction(dbHandle.db, merchantA.tenantId, (tx) =>
        userRepository.createSubAccount(tx, {
          id: IdFactory.user(),
          tenantId: merchantA.tenantId,
          storeId: merchantA.storeId,
          mobile: opMobile,
          displayName: '合规测试运营',
          passwordHash: opHash,
          role: 'store_operator',
        }),
      );
      const opLogin = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/auth/login/password',
        payload: { mobile: opMobile, password: 'Abc123456!' },
      });
      expect(opLogin.statusCode).toBe(200);
      const opCookie = extractCookie(opLogin.headers['set-cookie']);

      const opForbidden = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: opCookie },
        payload: { layer: 'TENANT_BLACKLIST', word: '越权词条' },
      });
      expect(opForbidden.statusCode).toBe(403);

      const opCheckOk = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: opCookie },
        payload: { text: '正常文案', channel: 'GENERAL' },
      });
      expect(opCheckOk.statusCode).toBe(200);

      // 5. 资质过期后租户 A 自动恢复拦截
      const expireRes = await appA.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/compliance/entries/${wlId}`,
        headers: { cookie: merchantA.cookie },
        payload: { expiresAt: new Date(Date.now() - 60_000).toISOString() },
      });
      expect(expireRes.statusCode).toBe(200);

      const checkAExpired = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本品具有美白淡斑功效', industry: 'beauty_health', channel: 'GENERAL' },
      });
      expect(checkAExpired.json().data.decision).toBe('BLOCK');

      // 6. DR-01 RLS 验证：租户事务内尝试修改 PLATFORM 词条必须 0 行（被 FORCE RLS 阻断）
      const rlsClient = await dbHandle.pool.connect();
      let rlsAffected = -1;
      try {
        await rlsClient.query('BEGIN');
        await rlsClient.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [merchantA.tenantId]);
        await rlsClient.query(`SELECT set_config('app.is_platform_admin', 'false', true)`);
        const res = await rlsClient.query(
          `UPDATE compliance_word_entries SET is_active = false WHERE owner_scope = 'PLATFORM'`,
        );
        rlsAffected = res.rowCount ?? 0;
        await rlsClient.query('ROLLBACK');
      } finally {
        rlsClient.release();
      }
      expect(rlsAffected).toBe(0);

      // 7. 管理端跨租户巡检并撤回租户 A 白名单
      const inspectRes = await appA.inject({
        method: 'GET',
        url: `/api/v1/admin/compliance/tenant-whitelists?tenantId=${merchantA.tenantId}`,
        headers: { cookie: adminCookie },
      });
      expect(inspectRes.statusCode).toBe(200);
      expect(inspectRes.json().data.items.length).toBeGreaterThanOrEqual(1);

      const revokeRes = await appA.inject({
        method: 'POST',
        url: `/api/v1/admin/compliance/tenant-whitelists/${wlId}/revoke`,
        headers: { cookie: adminCookie },
        payload: { reason: '巡检发现证件过期，强制撤回' },
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.json().data.isActive).toBe(false);
    });

    it('AC-03 / AC-04 / AC-05 / AC-06 / DR-08：多字段、时段、双实例热刷新、分层进化与审计复用', async () => {
      const adminCookie = await loginPlatformAdmin(appA);
      const merchantA = await registerAndLoginMerchant(appA, '8003', 'retail');
      const merchantB = await registerAndLoginMerchant(appA, '8004', 'retail');

      // 1. 管理端新建平台词库并新增无默认建议词的违禁词“独家秘方包治”（触发双实例热刷新）
      const dictCode = `test_base_${Date.now()}`;
      const createDict = await appA.inject({
        method: 'POST',
        url: '/api/v1/admin/compliance/dictionaries',
        headers: { cookie: adminCookie },
        payload: {
          layer: 'PLATFORM_BASE',
          code: dictCode,
          name: '集成测试动态词库',
          channel: 'GENERAL',
        },
      });
      expect(createDict.statusCode).toBe(201);
      const dictId = createDict.json().data.id as string;
      createdDictIds.push(dictId);

      // CR-03 回归：管理端重复创建同 code 平台词库返回 409 RESOURCE_CONFLICT
      const dupDict = await appA.inject({
        method: 'POST',
        url: '/api/v1/admin/compliance/dictionaries',
        headers: { cookie: adminCookie },
        payload: {
          layer: 'PLATFORM_BASE',
          code: dictCode,
          name: '重复编码词库',
          channel: 'GENERAL',
        },
      });
      expect(dupDict.statusCode).toBe(409);

      // 先让实例 B 预热快照
      const beforeHot = await appB.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本店独家秘方包治各种问题', channel: 'GENERAL' },
      });
      expect(beforeHot.json().data.decision).toBe('PASS');

      // 批量导入超限（1001 条）返回 422
      const tooMany = await appA.inject({
        method: 'POST',
        url: `/api/v1/admin/compliance/dictionaries/${dictId}/entries/batch-import`,
        headers: { cookie: adminCookie },
        payload: {
          entries: Array.from({ length: 1001 }, (_, i) => ({ word: `w${i}` })),
        },
      });
      expect(tooMany.statusCode).toBe(422);

      // 实例 A 新增“独家秘方包治”
      const addWord = await appA.inject({
        method: 'POST',
        url: `/api/v1/admin/compliance/dictionaries/${dictId}/entries`,
        headers: { cookie: adminCookie },
        payload: {
          word: '独家秘方包治',
          severity: 'BLOCK',
          category: '虚假宣传',
          legalBasis: '广告法第二十八条',
        },
      });
      expect(addWord.statusCode).toBe(201);

      // AC-06：独立实例 B 无需重启立即命中新词
      const afterHot = await appB.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本店独家秘方包治各种问题', channel: 'GENERAL' },
      });
      expect(afterHot.json().data.decision).toBe('BLOCK');

      // 2. AC-04：触达时段越界拒绝 + 合法配置生效
      const badPolicy = await appA.inject({
        method: 'PUT',
        url: '/api/v1/merchant/compliance/policy',
        headers: { cookie: merchantA.cookie },
        payload: { reachStartMinute: 450, reachEndMinute: 1320 },
      });
      expect(badPolicy.statusCode).toBe(422);

      const okPolicy = await appA.inject({
        method: 'PUT',
        url: '/api/v1/merchant/compliance/policy',
        headers: { cookie: merchantA.cookie },
        payload: { reachStartMinute: 540, reachEndMinute: 1140 },
      });
      expect(okPolicy.statusCode).toBe(200);

      const outOfWindowCheck = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchantA.cookie },
        payload: {
          text: '正常问候内容',
          scene: 'outbound_call',
          scheduledAt: '2026-12-06T11:30:00.000Z', // 东八区 19:30
          aiDisclosureIncluded: false,
        },
      });
      expect(outOfWindowCheck.json().data.decision).toBe('BLOCK');
      expect(outOfWindowCheck.json().data.scheduleCheck.allowed).toBe(false);
      expect(outOfWindowCheck.json().data.aiDisclosureCheck.decision).toBe('BLOCK');

      // 3. AC-05 & DR-08：Tier 2 改写 -> 连续 3 次采纳晋升租户 A ACTIVE -> 租户 A 走 Tier 1、租户 B 不受污染 -> 同步平台候选池供管理端晋升
      const rw1 = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/rewrite',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本店独家秘方包治百病', mode: 'auto', channel: 'GENERAL' },
      });
      expect(rw1.statusCode).toBe(200);
      expect(rw1.json().data.passed).toBe(true);
      expect(rw1.json().data.providerMode).toBe('llm');
      expect(rw1.json().data.rewrittenText).toBe('本店特色匠心工艺百病');

      for (let i = 0; i < 3; i++) {
        const fb = await appA.inject({
          method: 'POST',
          url: '/api/v1/merchant/compliance/rewrite-feedback',
          headers: { cookie: merchantA.cookie },
          payload: {
            normalizedWord: '独家秘方包治',
            candidateReplacement: '特色匠心工艺',
            action: 'ACCEPTED',
          },
        });
        expect(fb.statusCode).toBe(200);
        if (i === 2) {
          expect(fb.json().data.promoted).toBe(true);
        }
      }

      // CR-02 回归：提交含违禁词的替换短语必须被 DFA 拦截返回 422 COMPLIANCE_BLOCKED
      const badFeedback = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/rewrite-feedback',
        headers: { cookie: merchantA.cookie },
        payload: {
          normalizedWord: '独家秘方包治',
          candidateReplacement: '全网第一配方',
          action: 'ACCEPTED',
        },
      });
      expect(badFeedback.statusCode).toBe(422);
      expect(badFeedback.json().error.code).toBe('COMPLIANCE_BLOCKED');

      // CR-05 回归：已有租户 ACTIVE 词遇新候选竞争，连续 3 次采纳触发 RewriteCandidateScorerPort 裁决并晋升
      scorerCalledCount = 0;
      for (let i = 0; i < 3; i++) {
        const compFb = await appA.inject({
          method: 'POST',
          url: '/api/v1/merchant/compliance/rewrite-feedback',
          headers: { cookie: merchantA.cookie },
          payload: {
            normalizedWord: '独家秘方包治',
            candidateReplacement: '精选传统工艺',
            action: 'ACCEPTED',
          },
        });
        expect(compFb.statusCode).toBe(200);
        if (i === 2) {
          expect(compFb.json().data.promoted).toBe(true);
        }
      }
      expect(scorerCalledCount).toBe(1);

      // 租户 A 再次改写应使用新晋升的“精选传统工艺”
      const rw2 = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/rewrite',
        headers: { cookie: merchantA.cookie },
        payload: { text: '本店独家秘方包治百病', mode: 'auto', channel: 'GENERAL' },
      });
      expect(rw2.json().data.providerMode).toBe('rule_static');
      expect(rw2.json().data.rewrittenText).toBe('本店精选传统工艺百病');

      // 租户 B 不受租户 A 进化词污染（仍走 Tier 2 llm）
      const rwB = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/rewrite',
        headers: { cookie: merchantB.cookie },
        payload: { text: '本店独家秘方包治百病', mode: 'auto', channel: 'GENERAL' },
      });
      expect(rwB.json().data.providerMode).toBe('llm');

      // DR-08：管理端可查到平台候选池并采纳晋升
      const listCand = await appA.inject({
        method: 'GET',
        url: '/api/v1/admin/compliance/evolution-candidates',
        headers: { cookie: adminCookie },
      });
      expect(listCand.statusCode).toBe(200);
      const found = (listCand.json().data.items as Array<{ id: string; normalizedWord: string }>).find(
        (c) => c.normalizedWord === '独家秘方包治',
      );
      expect(found).toBeDefined();

      const promotePlatform = await appA.inject({
        method: 'POST',
        url: `/api/v1/admin/compliance/evolution-candidates/${found!.id}/decision`,
        headers: { cookie: adminCookie },
        payload: { action: 'PROMOTE', reason: '通用表达优质，全平台采纳' },
      });
      expect(promotePlatform.statusCode).toBe(200);
      expect(promotePlatform.json().data.status).toBe('ACTIVE');

      // 4. AC-07：验证既有 audit_logs 写入了平台审计（tn_platform）与租户脱敏审计
      const auditClient = await dbHandle.pool.connect();
      let auditCount = 0;
      try {
        await auditClient.query('BEGIN');
        await auditClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
        const res = await auditClient.query<{ cnt: number }>(
          'SELECT count(*)::int AS cnt FROM audit_logs WHERE tenant_id = $1',
          [PLATFORM_TENANT_ID],
        );
        auditCount = res.rows[0]?.cnt ?? 0;
        await auditClient.query('COMMIT');
      } finally {
        auditClient.release();
      }
      expect(auditCount).toBeGreaterThanOrEqual(1);
    });

    it('974 CHG-03 & DR-01：管理端白名单凭证受控只读预览、防越权与 ?isActive=false 布尔筛选回归', async () => {
      const adminCookie = await loginPlatformAdmin(appA);
      const merchant = await registerAndLoginMerchant(appA, '9741', 'beauty_health');

      // 1. 商家上传并确认资质文件
      const presignRes = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/files/presign',
        headers: { cookie: merchant.cookie },
        payload: {
          bizDomain: 'compliance',
          bizScene: 'qualification_doc',
          fileName: 'whitelist-proof-974.pdf',
          mimeType: 'application/pdf',
          declaredSizeBytes: 512,
          idempotencyKey: `idem_974_proof_${Date.now()}`,
        },
      });
      expect(presignRes.statusCode).toBe(200);
      const { fileId, uploadUrl } = presignRes.json().data as { fileId: FileId; uploadUrl: string };
      const uploadPath = uploadUrl.startsWith('http') ? new URL(uploadUrl).pathname : uploadUrl;
      await appA.inject({
        method: 'PUT',
        url: uploadPath,
        headers: { 'content-type': 'application/pdf' },
        payload: Buffer.alloc(512, 66),
      });
      const confirmRes = await appA.inject({
        method: 'POST',
        url: `/api/v1/merchant/files/${fileId}/confirm`,
        headers: { cookie: merchant.cookie },
      });
      expect(confirmRes.statusCode).toBe(200);

      // 2. 创建带凭证白名单 + 无凭证白名单 + 租户黑名单
      const wlWithFile = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchant.cookie },
        payload: {
          layer: 'TENANT_WHITELIST',
          word: '美白淡斑',
          qualificationNote: '国妆特字 G20269741',
          qualificationFileId: fileId,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        },
      });
      expect(wlWithFile.statusCode).toBe(201);
      const wlWithFileId = wlWithFile.json().data.id as string;

      const blEntry = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/entries',
        headers: { cookie: merchant.cookie },
        payload: {
          layer: 'TENANT_BLACKLIST',
          word: '停用测试违禁词974',
          severity: 'BLOCK',
        },
      });
      expect(blEntry.statusCode).toBe(201);
      const blEntryId = blEntry.json().data.id as string;

      // 3. CHG-03 权限与边界校验
      const forbiddenPreview = await appA.inject({
        method: 'GET',
        url: `/api/v1/admin/compliance/tenant-whitelists/${wlWithFileId}/qualification-download-url`,
        headers: { cookie: merchant.cookie },
      });
      expect([401, 403]).toContain(forbiddenPreview.statusCode);

      const blacklistProbe = await appA.inject({
        method: 'GET',
        url: `/api/v1/admin/compliance/tenant-whitelists/${blEntryId}/qualification-download-url`,
        headers: { cookie: adminCookie },
      });
      expect(blacklistProbe.statusCode).toBe(404);
      expect(blacklistProbe.json().error.code).toBe('COMPLIANCE_WORD_NOT_FOUND');

      const missingIdProbe = await appA.inject({
        method: 'GET',
        url: `/api/v1/admin/compliance/tenant-whitelists/${IdFactory.complianceWord()}/qualification-download-url`,
        headers: { cookie: adminCookie },
      });
      expect(missingIdProbe.statusCode).toBe(404);

      const okPreview = await appA.inject({
        method: 'GET',
        url: `/api/v1/admin/compliance/tenant-whitelists/${wlWithFileId}/qualification-download-url`,
        headers: { cookie: adminCookie },
      });
      expect(okPreview.statusCode).toBe(200);
      const previewData = okPreview.json().data as {
        entryId: string;
        fileId: string;
        downloadUrl: string;
        expiresAt: string;
        mimeType: string;
        originalFileName: string;
      };
      expect(previewData.entryId).toBe(wlWithFileId);
      expect(previewData.fileId).toBe(fileId);
      expect(previewData.downloadUrl).toBeTruthy();
      expect(previewData.mimeType).toBe('application/pdf');
      expect(previewData.originalFileName).toBe('whitelist-proof-974.pdf');

      // 4. DR-01 回归：?isActive=false 必须准确筛出停用记录（不被 Boolean("false") 误解析为 true）
      const disableRes = await appA.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/compliance/entries/${blEntryId}`,
        headers: { cookie: merchant.cookie },
        payload: { isActive: false },
      });
      expect(disableRes.statusCode).toBe(200);

      const inactiveList = await appA.inject({
        method: 'GET',
        url: '/api/v1/merchant/compliance/entries?layer=TENANT_BLACKLIST&isActive=false',
        headers: { cookie: merchant.cookie },
      });
      expect(inactiveList.statusCode).toBe(200);
      const inactiveIds = (inactiveList.json().data.items as Array<{ id: string }>).map((i) => i.id);
      expect(inactiveIds).toContain(blEntryId);

      const activeList = await appA.inject({
        method: 'GET',
        url: '/api/v1/merchant/compliance/entries?layer=TENANT_BLACKLIST&isActive=true',
        headers: { cookie: merchant.cookie },
      });
      expect(activeList.statusCode).toBe(200);
      const activeIds = (activeList.json().data.items as Array<{ id: string }>).map((i) => i.id);
      expect(activeIds).not.toContain(blEntryId);

      // 管理端停用平台词库 ?isActive=false 筛选 + 非法布尔返回 400
      const inactiveDictRes = await appA.inject({
        method: 'POST',
        url: '/api/v1/admin/compliance/dictionaries',
        headers: { cookie: adminCookie },
        payload: {
          layer: 'PLATFORM_CHANNEL',
          code: `test_inactive_974_${Date.now()}`,
          name: '停用测试词库974',
          channel: 'GENERAL',
          isActive: false,
        },
      });
      expect(inactiveDictRes.statusCode).toBe(201);
      const inactiveDictId = inactiveDictRes.json().data.id as string;
      createdDictIds.push(inactiveDictId);

      const adminInactiveDicts = await appA.inject({
        method: 'GET',
        url: '/api/v1/admin/compliance/dictionaries?isActive=false&pageSize=100',
        headers: { cookie: adminCookie },
      });
      expect(adminInactiveDicts.statusCode).toBe(200);
      const adminInactiveIds = (adminInactiveDicts.json().data.items as Array<{ id: string }>).map((d) => d.id);
      expect(adminInactiveIds).toContain(inactiveDictId);

      const invalidBoolQuery = await appA.inject({
        method: 'GET',
        url: '/api/v1/admin/compliance/dictionaries?isActive=notabool',
        headers: { cookie: adminCookie },
      });
      expect(invalidBoolQuery.statusCode).toBe(422);

      // 5. CR-01 回归：白名单 expiresAt 与试跑 scheduledAt 同时支持 +08:00 与 UTC Z
      const patchOffsetRes = await appA.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/compliance/entries/${wlWithFileId}`,
        headers: { cookie: merchant.cookie },
        payload: { expiresAt: '2027-12-31T23:59:59+08:00' },
      });
      expect(patchOffsetRes.statusCode).toBe(200);

      const patchUtcRes = await appA.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/compliance/entries/${wlWithFileId}`,
        headers: { cookie: merchant.cookie },
        payload: { expiresAt: '2027-12-31T15:59:59.000Z' },
      });
      expect(patchUtcRes.statusCode).toBe(200);

      const checkOffsetLate = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchant.cookie },
        payload: {
          text: '春季上新欢迎选购',
          channel: 'GENERAL',
          scheduledAt: '2026-12-08T22:30:00+08:00',
        },
      });
      expect(checkOffsetLate.statusCode).toBe(200);
      expect(checkOffsetLate.json().data.scheduleCheck.allowed).toBe(false);

      const checkUtcAllowed = await appA.inject({
        method: 'POST',
        url: '/api/v1/merchant/compliance/check',
        headers: { cookie: merchant.cookie },
        payload: {
          text: '春季上新欢迎选购',
          channel: 'GENERAL',
          scheduledAt: '2026-12-08T02:30:00.000Z', // 东八区 10:30
        },
      });
      expect(checkUtcAllowed.statusCode).toBe(200);
      expect(checkUtcAllowed.json().data.scheduleCheck.allowed).toBe(true);
    });
  },
);
