import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { createDbPool } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { IdFactory, createLogger, type TenantContext } from '@lingshu/shared';
import { createMockTencentCosAdapter, createStorageProviderRegistry } from '@lingshu/core-domains/infra/storage';
import {
  createAssetIngest,
  createAssetManagement,
  createAssetQuote,
  createAssetService,
  createAssetSubmission,
} from '@lingshu/core-domains/assets';
import { createCreditQueryPort, createPgCreditStore } from '@lingshu/core-domains/credit';
import type { ComplianceGuardService } from '@lingshu/compliance';
import { registerErrorAndTraceHooks } from '../../plugins/error-handler.js';
import { registerMerchantAssetRoutes } from './merchant-assets.routes.js';
import { setup } from './asset-test-setup.js';

function createStubComplianceGuard(): ComplianceGuardService {
  return {
    checkFields: async (_ctx, req) => {
      const joined = Object.values(req.fields).flat().join(' ');
      const blocked = joined.includes('全网第一');
      return {
        decision: blocked ? 'BLOCK' : 'PASS',
        snapshotVersion: 'test-v1',
        fields: blocked
          ? [
              {
                fieldPath: 'tags',
                hits: [
                  {
                    matchedText: '全网第一',
                    severity: 'BLOCK',
                    category: 'ABSOLUTE',
                    legalBasis: '广告法第九条',
                    suggestedReplacement: '门店人气',
                  },
                ],
              },
            ]
          : [],
      } as unknown as Awaited<ReturnType<ComplianceGuardService['checkFields']>>;
    },
  } as ComplianceGuardService;
}

async function seedAsset(
  admin: ReturnType<typeof createDbPool>,
  schema: string,
  ctx: TenantContext,
  opts: { title: string; analysis?: string; status?: string; storeId?: string | null },
) {
  const id = IdFactory.asset();
  const file = IdFactory.file();
  const scope = opts.storeId ? 'STORE_ONLY' : 'BRAND_SHARED';
  await admin.pool.query(
    `insert into ${schema}.storage_files
     (id,tenant_id,biz_domain,biz_scene,bucket_name,object_key,original_file_name,declared_mime_type,
      declared_size_bytes,actual_size_bytes,actual_mime_type,status,idempotency_key,uploaded_by,expires_at)
     values ($1,$2,'assets','upload','test',$3,'demo.jpg','image/jpeg',100,100,'image/jpeg','CONFIRMED',$3,$4,now())`,
    [file, ctx.tenantId, id, ctx.userId],
  );
  await admin.pool.query(
    `insert into ${schema}.media_assets
     (id,tenant_id,file_id,source,uploaded_by,scope,store_id,status,size_bytes,fingerprint,media_type,mime_type,
      has_audio,title,description,tags,semantic_tags,shot_role,analysis,media_complete,visual_light,text_light,
      light,usage_count,leads,impressions,revision)
     values ($1,$2,$3,'WEB_UPLOAD',$4,$5,$6,$7,100,'fp','IMAGE','image/jpeg',false,
      $8,'','{}','{}','GENERAL',$9,true,'PASS','PASS','PASS',0,0,0,1)`,
    [
      id,
      ctx.tenantId,
      file,
      ctx.userId,
      scope,
      opts.storeId ?? null,
      opts.status ?? 'ACTIVE',
      opts.title,
      opts.analysis ?? 'STORED_ONLY',
    ],
  );
  return id;
}

describe('素材库 911 筛选与批量管理真机集成测试', () => {
  it('覆盖 analysis 筛选、批量整理含合规拦截、回收站批量恢复/彻底清除/一键清空及越权拦截', async () => {
    const schema = 'assets_ux_' + randomUUID().replaceAll('-', '');
    const admin = createDbPool(process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lingshu_ai');
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set('options', '-c search_path=' + schema + ',public');
    const db = createDbPool(url.href);
    const redis = createRedisClient({ url: process.env.TEST_REDIS_URL!, logger: createLogger('assets-ux-test') });
    const app = Fastify();
    let activeCtx: TenantContext = {
      role: 'tenant_owner',
      traceId: IdFactory.trace(),
      tenantId: IdFactory.tenant(),
      userId: IdFactory.user(),
      storeId: IdFactory.store(),
    };
    try {
      expect(await redis.ping()).toBe(true);
      await setup(schema, activeCtx, admin);
      registerErrorAndTraceHooks(app);
      const registry = createStorageProviderRegistry();
      registry.register(createMockTencentCosAdapter().adapter);
      const guard = createStubComplianceGuard();
      registerMerchantAssetRoutes(
        app,
        {
          requireMerchantAuth: () => async (req) => { req.tenantContext = activeCtx; },
          requireAdminAuth: () => async () => { throw new Error('不应调用管理端'); },
        },
        createAssetService(db.db, undefined, guard),
        createAssetManagement(db.db, guard),
        registry,
        createAssetIngest(db.db, registry),
        createAssetQuote({ db: db.db, credit: createCreditQueryPort(createPgCreditStore(db.db)) }),
        createAssetSubmission({
          db: db.db,
          credit: createCreditQueryPort(createPgCreditStore(db.db)),
          logger: createLogger('asset-ux-submit'),
        }),
      );

      // 1. 准备不同 analysis 状态的素材并验证 analysis 筛选
      const storedId = await seedAsset(admin, schema, activeCtx, { title: '待理解实拍', analysis: 'STORED_ONLY', storeId: activeCtx.storeId });
      const failedId = await seedAsset(admin, schema, activeCtx, { title: '失败实拍', analysis: 'FAILED', storeId: activeCtx.storeId });
      const readyId = await seedAsset(admin, schema, activeCtx, { title: '已理解实拍', analysis: 'READY', storeId: activeCtx.storeId });

      const onlyFailed = (await app.inject('/assets?analysis=FAILED')).json();
      expect(onlyFailed.data.items.map((i: { id: string }) => i.id)).toEqual([failedId]);
      const onlyStored = (await app.inject('/assets?analysis=STORED_ONLY')).json();
      expect(onlyStored.data.items.map((i: { id: string }) => i.id)).toEqual([storedId]);

      // 2. 批量整理：正常追加标签与镜头角色
      const editKey = randomUUID();
      const editRes = await app.inject({
        method: 'POST',
        url: '/assets/batch/edit',
        payload: {
          idempotencyKey: editKey,
          items: [
            { assetId: storedId, revision: 1 },
            { assetId: readyId, revision: 1 },
          ],
          addTags: ['双十二主推'],
          shotRole: 'HOOK',
        },
      });
      expect(editRes.statusCode).toBe(200);
      expect(editRes.json().data).toEqual({ updatedIds: [storedId, readyId].sort(), blockedIds: [] });

      // 幂等重放应返回同样结果
      const replayRes = await app.inject({
        method: 'POST',
        url: '/assets/batch/edit',
        payload: {
          idempotencyKey: editKey,
          items: [
            { assetId: storedId, revision: 1 },
            { assetId: readyId, revision: 1 },
          ],
          addTags: ['双十二主推'],
          shotRole: 'HOOK',
        },
      });
      expect(replayRes.statusCode).toBe(200);

      // 3. 批量追加敏感词标签必须触发合规拦截 BLOCKED
      const blockedRes = await app.inject({
        method: 'POST',
        url: '/assets/batch/edit',
        payload: {
          idempotencyKey: randomUUID(),
          items: [{ assetId: readyId, revision: 2 }],
          addTags: ['全网第一'],
        },
      });
      expect(blockedRes.statusCode).toBe(200);
      expect(blockedRes.json().data.blockedIds).toEqual([readyId]);

      // 4. 回收站批量恢复、批量彻底清除与一键清空
      const trashed1 = await seedAsset(admin, schema, activeCtx, { title: '废片1', status: 'TRASHED', storeId: activeCtx.storeId });
      const trashed2 = await seedAsset(admin, schema, activeCtx, { title: '废片2', status: 'TRASHED', storeId: activeCtx.storeId });
      const trashed3 = await seedAsset(admin, schema, activeCtx, { title: '废片3', status: 'TRASHED', storeId: activeCtx.storeId });

      const restoreRes = await app.inject({
        method: 'POST',
        url: '/assets/batch/restore',
        payload: { idempotencyKey: randomUUID(), items: [{ assetId: trashed1, revision: 1 }] },
      });
      expect(restoreRes.statusCode).toBe(200);
      expect(restoreRes.json().data.restoredIds).toEqual([trashed1]);

      const purgeRes = await app.inject({
        method: 'POST',
        url: '/assets/batch/purge',
        payload: { idempotencyKey: randomUUID(), items: [{ assetId: trashed2, revision: 1 }] },
      });
      expect(purgeRes.statusCode).toBe(200);
      expect(purgeRes.json().data).toEqual({ purgedIds: [trashed2], protectedIds: [] });

      const emptyRes = await app.inject({
        method: 'POST',
        url: '/assets/trash/empty',
        payload: { idempotencyKey: randomUUID() },
      });
      expect(emptyRes.statusCode).toBe(200);
      expect(emptyRes.json().data).toEqual({ purgedCount: 1, remainingCount: 0 });
      expect((await app.inject('/assets?status=TRASHED')).json().data.items).toEqual([]);

      // 5. store_operator 越权调用批量管理接口应返回 403
      await admin.pool.query(`update ${schema}.users set role='store_operator' where tenant_id=$1 and id=$2`, [
        activeCtx.tenantId,
        activeCtx.userId,
      ]);
      activeCtx = { ...activeCtx, role: 'store_operator' };
      const forbiddenEmpty = await app.inject({
        method: 'POST',
        url: '/assets/trash/empty',
        payload: { idempotencyKey: randomUUID() },
      });
      expect(forbiddenEmpty.statusCode).toBe(403);
      expect(trashed3).toBeTruthy();
    } finally {
      const keys = await redis.client.keys('ls:' + activeCtx.tenantId + ':*');
      if (keys.length) await redis.client.del(...keys);
      await Promise.all([app.close(), db.close(), redis.close()]);
      try {
        await admin.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await admin.close();
      }
    }
  }, 60000);
});
