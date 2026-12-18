import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  authRepository,
  createDbPool,
  storeRepository,
  tenantRepository,
  tenants,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import {
  deleteKbPilotPlatformKb,
  deleteKbPilotTenantChildren,
  deleteKbPilotUserAudit,
  reclaimMarkedRows,
} from '@lingshu/db/test-run';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createTestRun, type TestRun } from '@lingshu/redis/test-run';
import {
  assertTestPing,
  requireTestEnv,
  requiredDatabaseUrl,
  testRunMarker,
} from '@lingshu/shared/test-env';
import {
  createLogger,
  IdFactory,
  type KbId,
  type StoreId,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { buildApp } from '../../app.js';
import { loadEnv, type ApiEnv } from '../../config/env.js';
import { hashPassword } from '../../infra/security/password.js';

function extractCookie(setCookie: string | string[] | undefined): string {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return first ? (first.split(';')[0] ?? '') : '';
}

describe('Feature 976: KB HTTP 角色权限矩阵、多门店隔离与冻结态双层门禁真机验收 (AC-08 / AC-10)', () => {
    let dbHandle: DbPoolHandle;
    let redisHandle: RedisHandle;
    let app: FastifyInstance;
    let run: TestRun;
    let marker = '';
    const suffix = Date.now().toString(36).slice(-5);
    let bullmqPrefix = '';
    const createdTenantIds: TenantId[] = [];
    const createdPlatformKbIds: KbId[] = [];
    let adminUserId: UserId | null = null;
    let sentinelTenantId = '';
    let sentinelKey = '';

    beforeAll(async () => {
      const live = requireTestEnv({ database: true, redis: true });
      const logger = createLogger('kb-http-it', 'silent');
      dbHandle = createDbPool({
        connectionString: requiredDatabaseUrl(live),
        applicationName: 'kb-http-it',
        logger,
      });
      redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
      await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
      await assertTestPing(await redisHandle.ping(), 'Redis');
      run = await createTestRun(redisHandle.client, {
        logger,
        reclaimMarkedPg: async (input) => {
          await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
            for (const kbId of createdPlatformKbIds) {
              await deleteKbPilotPlatformKb(tx, kbId);
            }
            await reclaimMarkedRows(tx, {
              runId: input.runId,
              tenantIds: input.tenantIds,
              userIds: input.userIds,
              deleteTenantChildren: deleteKbPilotTenantChildren,
              deleteUserChildren: deleteKbPilotUserAudit,
            });
          });
        },
      });
      marker = testRunMarker(run.runId);
      bullmqPrefix = `ls:bullmq:${run.runId}:kb_http_${suffix}`;
      await run.trackPrefix(bullmqPrefix);
      sentinelTenantId = `tn_kb_sentinel_${suffix}`;
      sentinelKey = `ls:sys:test_sentinel:${randomUUID()}`;
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.insert(tenants).values({ id: sentinelTenantId, name: `哨兵企业_${suffix}` });
      });
      await redisHandle.client.set(sentinelKey, '1');

      const env: ApiEnv = loadEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        API_HOST: '127.0.0.1',
        API_PORT: '3000',
        REDIS_URL: live.redisUrl!,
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

      app = await buildApp({
        env,
        db: dbHandle,
        redis: redisHandle,
        bullmqPrefix,
      });
    });

    afterAll(async () => {
      try {
        await app?.close().catch(() => undefined);
        await run?.finish();
        if (dbHandle && sentinelTenantId) {
          const left = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
            tenantRepository.findById(tx, sentinelTenantId as TenantId),
          );
          expect(left).not.toBeNull();
          const created = await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
            const rows = [];
            for (const tenantId of createdTenantIds) {
              const row = await tenantRepository.findById(tx, tenantId);
              if (row) rows.push(row);
            }
            return rows;
          });
          expect(created).toHaveLength(0);
        }
        if (redisHandle && sentinelKey) expect(await redisHandle.client.get(sentinelKey)).toBe('1');
      } finally {
        if (dbHandle && sentinelTenantId) {
          await withPlatformAdminTransaction(dbHandle.db, (tx) =>
            tx.delete(tenants).where(eq(tenants.id, sentinelTenantId)),
          ).catch(() => undefined);
        }
        if (redisHandle && sentinelKey) await redisHandle.client.del(sentinelKey).catch(() => undefined);
        await dbHandle?.close();
        await redisHandle?.close();
      }
    });

    it('AC-08 & AC-10：验证角色权限、跨门店拦截、以及冻结态下算力拦截与只读/导出可用', async () => {
      const passwordHash = await hashPassword('Abc123456!');
      const ts4 = String(Date.now()).slice(-4);
      const ownerMobile = `137${ts4}1001`;
      const smMobile = `137${ts4}1002`;
      const opMobile = `137${ts4}1003`;
      const adminMobile = `138${ts4}1009`;

      // 1. 注册商家租户 + 创建第二门店 + 店长/运营子账号 + 平台管理员
      const reg = await authRepository.registerMerchantAtomic(dbHandle.db, {
        mobile: ownerMobile,
        passwordHash,
        companyName: `${marker}知识库HTTP测试企业_${suffix}`,
        displayName: `${marker}测试老板`,
        industry: 'beauty_health',
      });
      const tenantId = reg.tenant.id as TenantId;
      const store1Id = reg.store.id as StoreId;
      createdTenantIds.push(tenantId);
      await run.trackTenant(tenantId);
      await run.trackUser(reg.user.id);

      const store2 = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId,
          name: '徐汇二店',
        }),
      );
      const store2Id = store2.id as StoreId;

      const storeManagerId = IdFactory.user();
      const operatorId = IdFactory.user();
      await run.trackUser(storeManagerId);
      await run.trackUser(operatorId);
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await userRepository.createSubAccount(tx, {
          id: storeManagerId,
          tenantId,
          storeId: store1Id,
          mobile: smMobile,
          displayName: `${marker}静安店长`,
          passwordHash,
          role: 'store_manager',
        });
        await userRepository.createSubAccount(tx, {
          id: operatorId,
          tenantId,
          storeId: store1Id,
          mobile: opMobile,
          displayName: `${marker}静安专员`,
          passwordHash,
          role: 'store_operator',
        });
      });

      const adminUser = await authRepository.upsertPlatformAdmin(dbHandle.db, {
        mobile: adminMobile,
        passwordHash,
        displayName: `${marker}KB平台管理员`,
      });
      adminUserId = adminUser.id as UserId;
      await run.trackUser(adminUserId);

      // 登录四个角色获取会话 Cookie
      const login = async (url: string, mobile: string) => {
        const res = await app.inject({ method: 'POST', url, payload: { mobile, password: 'Abc123456!' } });
        expect(res.statusCode).toBe(200);
        return extractCookie(res.headers['set-cookie']);
      };
      const ownerCookie = await login('/api/v1/merchant/auth/login/password', ownerMobile);
      const smCookie = await login('/api/v1/merchant/auth/login/password', smMobile);
      const opCookie = await login('/api/v1/merchant/auth/login/password', opMobile);
      const adminCookie = await login('/api/v1/admin/auth/login', adminMobile);

      // 2. 平台管理员创建并发布平台官方库
      const createPlatformRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/kb/platform',
        headers: { cookie: adminCookie },
        payload: { name: '平台美业官方话术库', icon: 'faq' },
      });
      expect(createPlatformRes.statusCode).toBe(201);
      const platformKbId = createPlatformRes.json().data.id as KbId;
      createdPlatformKbIds.push(platformKbId);
      expect(createPlatformRes.json().data.icon).toBe('faq');
      const pixels = 'rgba48:' + Buffer.alloc(48 * 48 * 4, 128).toString('base64');

      const pubRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/kb/platform/${platformKbId}`,
        headers: { cookie: adminCookie },
        payload: { status: 'PUBLISHED', icon: pixels },
      });
      expect(pubRes.statusCode).toBe(200);

      // 3. 老板创建品牌通用库 + 门店 1 专属库 + 门店 2 专属库
      const createKb = async (payload: Record<string, unknown>) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/merchant/kb',
          headers: { cookie: ownerCookie },
          payload,
        });
        expect(res.statusCode).toBe(201);
        return res.json().data.id as KbId;
      };
      const globalKbId = await createKb({ name: '品牌通用库', scope: 'TENANT_GLOBAL', icon: pixels });
      const iconChange = await app.inject({
        method: 'PATCH', url: `/api/v1/merchant/kb/${globalKbId}`,
        headers: { cookie: ownerCookie }, payload: { icon: 'product' },
      });
      expect(iconChange.statusCode).toBe(200);
      const store1KbId = await createKb({ name: '静安店专属库', scope: 'STORE_SCOPED', storeId: store1Id });
      const store2KbId = await createKb({ name: '徐汇店专属库', scope: 'STORE_SCOPED', storeId: store2Id });

      // 4. AC-08：门店 1 店长权限与跨门店隔离
      const smListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/kb',
        headers: { cookie: smCookie },
      });
      expect(smListRes.statusCode).toBe(200);
      const smOwnIds = (smListRes.json().data.ownKbs as Array<{ id: string }>).map((k) => k.id);
      expect(smOwnIds).toContain(globalKbId);
      expect(smOwnIds).toContain(store1KbId);
      expect(smOwnIds).not.toContain(store2KbId);

      // 店长不能查看门店 2 详情、不能越权检索门店 2、不能修改品牌库、不能挂载平台库
      const smGetStore2 = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kb/${store2KbId}`,
        headers: { cookie: smCookie },
      });
      expect(smGetStore2.statusCode).toBe(403);

      const smSearchStore2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb/search',
        headers: { cookie: smCookie },
        payload: { query: '测试检索', storeId: store2Id },
      });
      expect(smSearchStore2.statusCode).toBe(403);

      const smPatchGlobal = await app.inject({
        method: 'PATCH',
        url: `/api/v1/merchant/kb/${globalKbId}`,
        headers: { cookie: smCookie },
        payload: { name: '越权改名' },
      });
      expect(smPatchGlobal.statusCode).toBe(403);

      const smMountPlatform = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/kb/platform-catalog/${platformKbId}/mount`,
        headers: { cookie: smCookie },
      });
      expect(smMountPlatform.statusCode).toBe(403);

      // 老板可成功挂载平台库
      const ownerMountPlatform = await app.inject({
        method: 'POST',
        url: `/api/v1/merchant/kb/platform-catalog/${platformKbId}/mount`,
        headers: { cookie: ownerCookie },
      });
      expect(ownerMountPlatform.statusCode).toBe(200);
      const shelf = await app.inject({
        method: 'GET', url: '/api/v1/merchant/kb', headers: { cookie: ownerCookie },
      });
      expect(shelf.json().data.ownKbs).toContainEqual(expect.objectContaining({ id: globalKbId, icon: 'product' }));
      expect(shelf.json().data.mountedPlatformKbs).toContainEqual(expect.objectContaining({ id: platformKbId, icon: pixels }));

      // 5. AC-08：门店专员仅只读，禁止创建/修改/跨门店检索
      const opCreateRes = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb',
        headers: { cookie: opCookie },
        payload: { name: '专员非法建库', scope: 'STORE_SCOPED', storeId: store1Id },
      });
      expect(opCreateRes.statusCode).toBe(403);

      const opGetStore1 = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kb/${store1KbId}`,
        headers: { cookie: opCookie },
      });
      expect(opGetStore1.statusCode).toBe(200);

      const opSearchStore2 = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb/search',
        headers: { cookie: opCookie },
        payload: { query: '测试检索', storeId: store2Id },
      });
      expect(opSearchStore2.statusCode).toBe(403);

      // 6. AC-10：将租户切换为 FROZEN_READONLY 冻结态，拦截写与算力检索/沙箱，放行列表/详情/Q&A 导出
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'FROZEN_READONLY',
          entitlementsSnapshot: { planCode: 'PRO' },
        });
        await tenantRepository.updateFreezeState(tx, tenantId, {
          isFrozen: true,
          frozenAt: new Date(),
          frozenReason: 'AC-10 冻结门禁测试',
        });
      });
      const frozenOwnerCookie = await login('/api/v1/merchant/auth/login/password', ownerMobile);

      const frozenCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb',
        headers: { cookie: frozenOwnerCookie },
        payload: { name: '冻结态建库', scope: 'TENANT_GLOBAL' },
      });
      expect(frozenCreate.statusCode).toBe(403);

      const frozenSearch = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb/search',
        headers: { cookie: frozenOwnerCookie },
        payload: { query: '热玛吉' },
      });
      expect(frozenSearch.statusCode).toBe(403);

      const frozenSandbox = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb/sandbox/search',
        headers: { cookie: frozenOwnerCookie },
        payload: { query: '热玛吉' },
      });
      expect(frozenSandbox.statusCode).toBe(403);

      // 只读列表、详情、Q&A 导出在冻结态 100% 可用
      const frozenList = await app.inject({
        method: 'GET',
        url: '/api/v1/merchant/kb',
        headers: { cookie: frozenOwnerCookie },
      });
      expect(frozenList.statusCode).toBe(200);

      const frozenDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kb/${globalKbId}`,
        headers: { cookie: frozenOwnerCookie },
      });
      expect(frozenDetail.statusCode).toBe(200);

      const frozenQaExport = await app.inject({
        method: 'GET',
        url: `/api/v1/merchant/kb/${globalKbId}/qa/export?format=json`,
        headers: { cookie: frozenOwnerCookie },
      });
      expect(frozenQaExport.statusCode).toBe(200);

      // 7. AC-10：GRACE_PERIOD（解冻后宽限期）放行写与算力操作
      await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
        await tenantRepository.updateStatusAndEntitlements(tx, tenantId, {
          status: 'GRACE_PERIOD',
          entitlementsSnapshot: { planCode: 'PRO' },
        });
        await tenantRepository.updateFreezeState(tx, tenantId, {
          isFrozen: false,
          frozenAt: null,
          frozenReason: null,
        });
      });
      const graceOwnerCookie = await login('/api/v1/merchant/auth/login/password', ownerMobile);
      const graceCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/merchant/kb',
        headers: { cookie: graceOwnerCookie },
        payload: { name: '宽限期允许建库', scope: 'TENANT_GLOBAL' },
      });
      expect(graceCreate.statusCode).toBe(201);
    });
});
