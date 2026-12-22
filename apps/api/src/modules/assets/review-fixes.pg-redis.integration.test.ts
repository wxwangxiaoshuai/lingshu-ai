import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import {
  activeAssetRefs,
  anchorRows,
  createDbPool,
  fileRepository,
  insertAsset,
  nextQueuedAssetAttempt,
  queueAssetAttempts,
  reserveAssetDelivery,
  withTenantTransaction,
} from '@lingshu/db';
import { createRedisClient, createRedisLock } from '@lingshu/redis';
import {
  AssetIdSchema,
  FileIdSchema,
  IdFactory,
  createLogger,
  type AssetId,
  type FileId,
  type GeoAnchorPageId,
  type JobQueuePort,
  type TenantContext,
} from '@lingshu/shared';
import {
  createAssetAttemptDispatchSweep,
  createAssetDistribution,
  createAssetIngest,
  createAssetManagement,
  createAssetQuote,
  createAssetService,
  createAssetWorker,
} from '@lingshu/core-domains/assets';
import { createModelFileResolverAdapter } from '@lingshu/model-runtime';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
  registerAgentFileScenePolicies,
  registerAssetFileScenePolicies,
} from '@lingshu/core-domains/file';
import { createGeoAnchorService, createGeoComplianceAdapter } from '@lingshu/core-domains/geo';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
  type StorageProviderPort,
} from '@lingshu/core-domains/infra/storage';
import { createComplianceGuardService, createVersionedSnapshotCache } from '@lingshu/compliance';
import { setup } from './asset-test-setup.js';

const dbUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
const run = dbUrl && redisUrl ? describe : describe.skip;

run('932 第二轮复评修复与 GEO 闭环（真机 PG + Redis）', () => {
  const schema = 't932_fix_' + randomUUID().replace(/-/g, '').slice(0, 10);
  const admin = createDbPool(process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lingshu_ai');
  const appUrl = new URL(dbUrl!);
  appUrl.searchParams.set('options', '-c search_path=' + schema + ',public');
  const appDb = createDbPool(appUrl.href);
  const logger = createLogger({ service: 'assets-fix-test', level: 'silent' });
  const redis = createRedisClient({ url: redisUrl!, purpose: 'general', logger });
  const tenantId = IdFactory.tenant();
  const storeId = IdFactory.store();
  const ownerCtx: TenantContext = {
    tenantId,
    storeId,
    userId: IdFactory.user(),
    role: 'tenant_owner',
    traceId: IdFactory.trace(),
    entitlements: { planCode: 'PRO' },
  };
  const operatorCtx: TenantContext = {
    tenantId,
    storeId,
    userId: IdFactory.user(),
    role: 'store_operator',
    traceId: IdFactory.trace(),
    entitlements: { planCode: 'PRO' },
  };

  afterAll(async () => {
    const keys = await redis.client.keys(`ls:${tenantId}:*`);
    if (keys.length) await redis.client.del(...keys);
    await admin.pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await Promise.all([appDb.close(), admin.close(), redis.close()]);
  });

  it('覆盖 P0-1/P0-2/P1-1/P1-3/P1-6 及 GEO 品牌名片双向引用闭环', async () => {
    await setup(schema, ownerCtx, admin);
    // 补充 GEO 所需表及测试运营账号
    await admin.pool.query(
      `SET search_path=${schema},public;
       CREATE TABLE geo_tenant_states (LIKE public.geo_tenant_states INCLUDING ALL);
       CREATE TABLE geo_anchor_pages (LIKE public.geo_anchor_pages INCLUDING ALL);
       GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA ${schema} TO lingshu_app;`,
    );
    await admin.pool.query(
      `INSERT INTO ${schema}.users(id,tenant_id,store_id,mobile,display_name,password_hash,role)
       VALUES ($1,$2,$3,$4,'测试运营','disabled','store_operator')`,
      [operatorCtx.userId, tenantId, storeId, schema + '_op'],
    );

    // 1. P0-2：store_operator 不可下载 SERVER_ONLY/KYB/合规/知识库文件，也不可经聊天白名单读取
    const { adapter: mockStorage } = createMockTencentCosAdapter();
    const storageRegistry = createStorageProviderRegistry();
    storageRegistry.register(mockStorage);
    const policies = createFileScenePolicyRegistry();
    registerAgentFileScenePolicies(policies);
    registerAssetFileScenePolicies(policies);
    policies.register({
      bizDomain: 'kyb',
      bizScene: 'business_license',
      allowedMimeTypes: ['image/png'],
      maxSizeBytes: 10 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      requiredPermission: 'kyb.submit',
      readPermission: 'kyb.submit',
    });
    policies.register({
      bizDomain: 'compliance',
      bizScene: 'qualification_doc',
      allowedMimeTypes: ['image/png'],
      maxSizeBytes: 10 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      requiredPermission: 'compliance.manage',
      readPermission: 'compliance.manage',
    });
    policies.register({
      bizDomain: 'kb',
      bizScene: 'document',
      allowedMimeTypes: ['text/plain'],
      maxSizeBytes: 10 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      requiredPermissions: ['kb.manage'],
      readPermission: 'kb.manage',
    });
    const fileStore = createPgFileStore(appDb.db);
    const fileService = createFileService({
      fileStore,
      storageRegistry,
      policyRegistry: policies,
      logger,
    });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });

    const seedConfirmedFile = async (bizDomain: string, bizScene: string, uploadedBy = ownerCtx.userId) => {
      const id = IdFactory.file();
      const now = new Date();
      await withTenantTransaction(appDb.db, tenantId, async (tx) => {
        await fileRepository.createPending(tx, {
          id,
          tenantId,
          bizDomain,
          bizScene,
          providerCode: mockStorage.getProviderCode(),
          bucketName: 'mock-bucket',
          objectKey: `tenants/${tenantId}/${bizDomain}/${bizScene}/${id}.png`,
          originalFileName: `${bizScene}.png`,
          declaredMimeType: 'image/png',
          declaredSizeBytes: 128,
          accessLevel: 'PRIVATE',
          idempotencyKey: `seed:${id}`,
          uploadedBy,
          originStoreId: bizScene === 'chat_attachment' ? storeId : null,
          expiresAt: new Date(now.getTime() + 600_000),
        });
        await fileRepository.markConfirmed(tx, tenantId, id, {
          actualMimeType: 'image/png',
          actualSizeBytes: 128,
          etag: 'etag-' + id,
          confirmedAt: now,
        });
      });
      return id;
    };

    const kybId = await seedConfirmedFile('kyb', 'business_license');
    const compId = await seedConfirmedFile('compliance', 'qualification_doc');
    const kbId = await seedConfirmedFile('kb', 'document');
    const spillId = await seedConfirmedFile('agent', 'tool_spill');
    const chatId = await seedConfirmedFile('agent', 'chat_attachment', operatorCtx.userId);

    for (const restrictedId of [kybId, compId, kbId, spillId]) {
      await expect(fileService.getDownloadUrl(operatorCtx, restrictedId)).rejects.toMatchObject({ httpStatus: 403 });
    }
    const chatOnly = await fileQueryPort.getConfirmedFilesBatch!(
      tenantId,
      [kybId, compId, kbId, spillId, chatId],
      operatorCtx,
      [{ bizDomain: 'agent', bizScene: 'chat_attachment' }],
    );
    expect(chatOnly.map((f) => f.fileId)).toEqual([chatId]);

    // 3. P1-3：presign 幂等重放遇存储签名瞬时故障不撤销进行中的 PENDING 上传
    let failPresign = false;
    const flakyProvider: StorageProviderPort = {
      ...mockStorage,
      async presignUpload(input) {
        if (failPresign) throw new Error('transient cos error');
        return mockStorage.presignUpload(input);
      },
    };
    const flakyRegistry = createStorageProviderRegistry();
    flakyRegistry.register(flakyProvider);
    const ingest = createAssetIngest(appDb.db, flakyRegistry);
    const idemKey = 'idem_' + randomUUID();
    const firstTicket = await ingest.presign(ownerCtx, {
      idempotencyKey: idemKey,
      fileName: 'hero.png',
      mimeType: 'image/png',
      sizeBytes: 2048,
      target: { scope: 'BRAND_SHARED', storeId: null },
    });
    failPresign = true;
    await expect(
      ingest.presign(ownerCtx, {
        idempotencyKey: idemKey,
        fileName: 'hero.png',
        mimeType: 'image/png',
        sizeBytes: 2048,
        target: { scope: 'BRAND_SHARED', storeId: null },
      }),
    ).rejects.toThrow('transient cos error');
    const stillPending = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      fileRepository.findById(tx, tenantId, firstTicket.fileId),
    );
    expect(stillPending?.status).toBe('PENDING');

    // 4. P1-6（980 复检变 BLOCKED 自动摘锚点）+ P1-1（槽位唤醒与分钟级补发）+ GEO 双向引用闭环
    const seedAsset = async (title: string, targetStoreId: typeof storeId | null = null): Promise<AssetId> => {
      const fileId = await seedConfirmedFile('assets', 'upload');
      const assetId = IdFactory.asset();
      await withTenantTransaction(appDb.db, tenantId, (tx) =>
        insertAsset(tx, tenantId, {
          id: assetId,
          fileId,
          source: 'WEB_UPLOAD',
          originKey: null,
          uploadedBy: ownerCtx.userId,
          scope: targetStoreId ? 'STORE_ONLY' : 'BRAND_SHARED',
          storeId: targetStoreId,
          sizeBytes: 1024,
          fingerprint: randomUUID(),
          mediaType: 'IMAGE',
          mimeType: 'image/png',
          coverFileId: null,
          durationMs: null,
          width: 400,
          height: 400,
          aspectRatio: '1:1',
          hasAudio: false,
          title,
          description: '门店实拍',
          tags: ['实拍'],
          semanticTags: [],
          shotRole: 'GENERAL',
          status: 'ACTIVE',
          analysis: 'STORED_ONLY',
          mediaComplete: false,
          visualLight: 'UNCHECKED',
          textLight: 'UNCHECKED',
          light: 'UNCHECKED',
          usageCount: 0,
          leads: 0,
          impressions: 0,
          revision: 1,
        }),
      );
      return AssetIdSchema.parse(assetId);
    };

    const anchorAssetId = await seedAsset('门店合规招牌');
    const snapshotCache = createVersionedSnapshotCache({
      redis: redis.client,
      logger,
      loader: {
        async load() {
          return {
            rules: [
              {
                wordId: 'cw_test_1' as never,
                word: '全网第一',
                normalizedWord: '全网第一',
                matchMode: 'SUBSTRING',
                safePhrases: [],
                severity: 'BLOCK',
                allowTenantWhitelist: false,
                layer: 'SYSTEM_BASE',
                category: 'ABSOLUTE_CLAIM',
                legalBasis: '广告法第九条',
                suggestedReplacement: '口碑优选',
              },
            ],
            activeWhitelist: new Set<string>(),
            evolvedReplacements: new Map<string, string>(),
            reachStartMinute: 480,
            reachEndMinute: 1320,
          };
        },
      },
    });
    const guardService = createComplianceGuardService({ snapshotCache, logger });
    const manage = createAssetManagement(appDb.db, guardService, snapshotCache);

    // 绑定至品牌锚点
    const emptySlotRev = (await manage.anchors(ownerCtx)).find((s) => s.slot === 'BRAND_LOGO')!.revision;
    await manage.save(ownerCtx, 'BRAND_LOGO', {
      target: { scope: 'BRAND_SHARED', storeId: null },
      revision: emptySlotRev,
      idempotencyKey: 'bind_' + randomUUID(),
      items: [{ assetId: anchorAssetId, revision: 1 }],
    });
    const beforeAnchors = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      anchorRows(tx, tenantId, 'BRAND_SHARED'),
    );
    expect(beforeAnchors.some((r) => r.slot === 'BRAND_LOGO' && r.asset.id === anchorAssetId)).toBe(true);

    // 编辑标题加入极限词「全网第一」→ 0 积分 980 复检变 BLOCKED → 自动摘除锚点
    await manage.edit(ownerCtx, anchorAssetId, {
      idempotencyKey: 'edit_' + randomUUID(),
      revision: 1,
      title: '全网第一门店招牌',
      description: '门店实拍',
      tags: ['实拍'],
    });
    const afterAnchors = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      anchorRows(tx, tenantId, 'BRAND_SHARED'),
    );
    expect(afterAnchors.some((r) => r.slot === 'BRAND_LOGO' && r.asset.id === anchorAssetId)).toBe(false);

    // P1-1：排队任务立即可唤醒 + 分钟级巡检补发
    const a1 = await seedAsset('排队素材1');
    const a2 = await seedAsset('排队素材2');
    const attempt1 = randomUUID();
    const attempt2 = randomUUID();
    await withTenantTransaction(appDb.db, tenantId, (tx) =>
      queueAssetAttempts(tx, tenantId, [
        { id: attempt1, assetId: a1, revision: 1, actorId: ownerCtx.userId, feeVersion: 'v1', steps: [] },
        { id: attempt2, assetId: a2, revision: 1, actorId: ownerCtx.userId, feeVersion: 'v1', steps: [] },
      ]),
    );
    const nextId = await withTenantTransaction(appDb.db, tenantId, (tx) => nextQueuedAssetAttempt(tx, tenantId));
    expect(nextId).toBeTruthy();
    const reserved = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      reserveAssetDelivery(tx, tenantId, nextId!, true),
    );
    expect(reserved?.generation).toBe(1);

    const enqueued: string[] = [];
    const fakeQueue = {
      async enqueue(_q: string, _name: string, env: { idempotencyKey?: string }) {
        enqueued.push(env.idempotencyKey ?? '');
      },
    } as unknown as JobQueuePort;
    await admin.pool.query(
      `update ${schema}.asset_attempts set due_at = now() - interval '2 seconds' where id = $1`,
      [attempt2],
    );
    const sweep = createAssetAttemptDispatchSweep(appDb.db, logger, fakeQueue);
    const sweepRes = await sweep(ownerCtx.traceId);
    expect(sweepRes.dispatched).toBeGreaterThanOrEqual(1);
    expect(enqueued.length).toBeGreaterThanOrEqual(1);

    // P0-2：model-file-resolver 场景白名单拦截 KYB/合规/知识库敏感文件，放行本人 chat_attachment
    const modelResolver = createModelFileResolverAdapter({ fileQueryPort });
    await expect(modelResolver.resolveFileForInference(ownerCtx, kybId)).rejects.toThrow();
    await expect(modelResolver.resolveFileForInference(ownerCtx, compId)).rejects.toThrow();
    await expect(modelResolver.resolveFileForInference(ownerCtx, kbId)).rejects.toThrow();
    const resolvedChat = await modelResolver.resolveFileForInference(operatorCtx, chatId);
    expect(resolvedChat.signedUrl).toBeTruthy();

    // P0-3：agent/tool_spill 持久化 originStoreId，拒绝同租户其他成员跨主体读取
    const spillBuf = Buffer.from('boss secret output');
    const spillFile = await fileService.ingestServerStream(ownerCtx, {
      bizDomain: 'agent',
      bizScene: 'tool_spill',
      fileName: 'owner-spill.txt',
      mimeType: 'text/plain',
      stream: Readable.from([spillBuf]),
      contentLength: spillBuf.byteLength,
      idempotencyKey: 'spill_' + randomUUID(),
    });
    const spillAllowedScenes = [{ bizDomain: 'agent', bizScene: 'tool_spill' }] as const;
    const ownerSpillRead = await fileQueryPort.getConfirmedFile(tenantId, spillFile.fileId, {
      actor: ownerCtx,
      allowedScenes: spillAllowedScenes,
    });
    expect(ownerSpillRead.fileId).toBe(spillFile.fileId);
    await expect(
      fileQueryPort.getConfirmedFile(tenantId, spillFile.fileId, {
        actor: operatorCtx,
        allowedScenes: spillAllowedScenes,
      }),
    ).rejects.toThrow();

    // P1-4：createAssetService.detail 透出 980 违规片段高亮与替换建议
    const assetService = createAssetService(appDb.db, undefined, guardService);
    const blockedDetail = await assetService.detail(ownerCtx, anchorAssetId);
    expect(blockedDetail.light).toBe('BLOCKED');
    expect(blockedDetail.complianceHits?.some((h) => h.matchedText === '全网第一' && h.suggestedReplacement === '口碑优选')).toBe(true);

    // P1-5：confirmUpload 过期 409 与降级超额拦截
    const ingestNormal = createAssetIngest(appDb.db, storageRegistry);
    const expiredKey = 'exp_' + randomUUID();
    const expiredTicket = await ingestNormal.presign(ownerCtx, {
      idempotencyKey: expiredKey,
      fileName: 'expired.png',
      mimeType: 'image/png',
      sizeBytes: 64,
      understand: false,
      target: { scope: 'BRAND_SHARED', storeId: null },
    });
    await admin.pool.query(
      `update ${schema}.storage_files set expires_at = now() - interval '5 minutes' where id = $1`,
      [expiredTicket.fileId],
    );
    await expect(
      ingestNormal.confirm(ownerCtx, { idempotencyKey: expiredKey, fileId: expiredTicket.fileId }),
    ).rejects.toMatchObject({ httpStatus: 409 });

    // P1-5：降级超额拦截（租户已用字节超过降级后 TRIAL 配额时 presign 拦截）
    await admin.pool.query(
      `update ${schema}.tenants set entitlements_snapshot = '{"planCode":"TRIAL","freeStorageGb":0}'::jsonb where id = $1`,
      [tenantId],
    );
    await expect(
      ingestNormal.presign(ownerCtx, {
        idempotencyKey: 'quota_blk_' + randomUUID(),
        fileName: 'overquota.png',
        mimeType: 'image/png',
        sizeBytes: 1024,
        understand: false,
        target: { scope: 'BRAND_SHARED', storeId: null },
      }),
    ).rejects.toMatchObject({ code: 'ASSET_QUOTA_EXCEEDED', httpStatus: 409 });
    await admin.pool.query(
      `update ${schema}.tenants set entitlements_snapshot = '{"planCode":"PRO"}'::jsonb where id = $1`,
      [tenantId],
    );

    // P1-5：余额不足（402 场景）报价返回 affordable: false，引导降级 STORED_ONLY 不阻断上传
    const quoteService = createAssetQuote({
      db: appDb.db,
      credit: {
        async getSpendableSummary() {
          return {
            status: 'ACTIVE',
            spendableNetAvailablePoints: 0,
          };
        },
      } as never,
      pricing: {
        async getActiveMeterByKey(meterKey: string) {
          const isParent = meterKey === 'asset.understand';
          return {
            id: 'pm_test_' + meterKey,
            meterKey,
            displayName: meterKey,
            billingCategory: 'MODEL_CALL',
            unitName: '次',
            freeOnFailure: true,
            costConfig: { mode: 'FLAT_UNIT', unitStep: 1, unitCostMicros: isParent ? 1000 : 100_000, roundingMode: 'CEIL' },
            chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: isParent ? 1 : 10, minPoints: 1 },
            planDiscountBps: {},
            status: 'ACTIVE',
            version: 1,
            effectiveFrom: new Date(0),
            effectiveTo: null,
          };
        },
      } as never,
      models: async (steps) => steps.map((step) => ({ step, modelKey: `model.${step}`, input: 1000, output: 200 })),
    });
    const quoteRes = await quoteService(ownerCtx, { mediaTypes: ['IMAGE'] });
    expect(quoteRes.affordable).toBe(false);
    expect(quoteRes.points).toBeGreaterThan(0);

    // GEO ↔ 932 素材库双向闭环（P0-4）：
    // 1) 同事务原子校验：绑定 BLOCKED 素材或他店素材拒绝并回滚，不产生 INDEXABLE 半状态
    // 2) 发布正常素材登记引用，编辑该素材变 BLOCKED 时联动下线名片并清公开缓存
    const storeB = IdFactory.store();
    await admin.pool.query(
      `insert into ${schema}.stores(id,tenant_id,name) values ($1,$2,'二店')`,
      [storeB, tenantId],
    );
    const storeBAssetId = await seedAsset('二店专属封面', storeB);

    const geoAssetId = await seedAsset('GEO 品牌封面');
    const distribution = createAssetDistribution({
      db: appDb.db,
      version: async () => 'v_test_1',
    });
    const invalidatedSlugs: string[] = [];
    const geoAnchor = createGeoAnchorService({
      db: appDb.db,
      subscriptionReader: {
        async getTenantSubscriptionSnapshot() {
          return { planCode: 'PRO', status: 'ACTIVE', gracePeriodEnd: null };
        },
      },
      complianceCheck: createGeoComplianceAdapter(guardService),
      publicCache: {
        async invalidateAnchorSlug(tSlug, sSlug) {
          invalidatedSlugs.push(`${tSlug}/${sSlug ?? ''}`);
        },
        async bumpIndexVersion() {
          invalidatedSlugs.push('INDEX_BUMP');
        },
      },
      assetPort: {
        async registerOrReleaseReference(ctx, input) {
          await distribution.registerOrReleaseAssetReference(ctx.tenantId, ctx, input);
        },
        async syncReferencesInTx(tx, ctx, items, options) {
          await distribution.syncAssetReferencesInTx(tx, ctx.tenantId, ctx, items, options);
        },
      },
    });
    const manageWithGeo = createAssetManagement(
      appDb.db,
      guardService,
      snapshotCache,
      async (tx, ctx, anchorPageIds) => {
        const slugs = await geoAnchor.handleBlockedAssetInTx(tx, ctx, anchorPageIds as GeoAnchorPageId[]);
        return () => geoAnchor.invalidatePublicAnchors(slugs);
      },
    );

    // 反例 1：名片引用 BLOCKED 素材发布 -> 422 COMPLIANCE_BLOCKED 且事务回滚（保持 PREVIEW_NOINDEX）
    const blockedPage = await geoAnchor.upsertAnchorPage(ownerCtx, {
      storeId,
      tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
      storeSlug: 'main',
      templateCode: 'LOCAL_RETAIL',
      city: '上海',
      draftSnapshot: {
        storeName: '灵枢示范店',
        mainBusiness: '现磨咖啡与烘焙',
        city: '上海',
        contactPhone: '13800138000',
        coverUrl: 'https://example.com/blocked.webp',
        coverAssetId: anchorAssetId,
      },
    });
    await expect(
      geoAnchor.publishAnchorPage(ownerCtx, blockedPage.id as GeoAnchorPageId, blockedPage.snapshotVersion),
    ).rejects.toMatchObject({ code: 'COMPLIANCE_BLOCKED', httpStatus: 422 });
    const afterBlockedAttempt = (await geoAnchor.listAnchorPages(ownerCtx)).find((p) => p.id === blockedPage.id)!;
    expect(afterBlockedAttempt.indexState).toBe('PREVIEW_NOINDEX');

    // 反例 2：门店 A 名片引用门店 B 专属素材 -> 403 且回滚
    const crossStorePage = await geoAnchor.upsertAnchorPage(ownerCtx, {
      storeId,
      tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
      storeSlug: 'main',
      templateCode: 'LOCAL_RETAIL',
      city: '上海',
      expectedSnapshotVersion: afterBlockedAttempt.snapshotVersion,
      draftSnapshot: {
        storeName: '灵枢示范店',
        mainBusiness: '现磨咖啡与烘焙',
        city: '上海',
        contactPhone: '13800138000',
        coverUrl: 'https://example.com/storeb.webp',
        coverAssetId: storeBAssetId,
      },
    });
    await expect(
      geoAnchor.publishAnchorPage(ownerCtx, crossStorePage.id as GeoAnchorPageId, crossStorePage.snapshotVersion),
    ).rejects.toMatchObject({ httpStatus: 403 });

    // 正例：切换为合法封面发布上线 -> 原子登记引用
    const page = await geoAnchor.upsertAnchorPage(ownerCtx, {
      storeId,
      tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
      storeSlug: 'main',
      templateCode: 'LOCAL_RETAIL',
      city: '上海',
      expectedSnapshotVersion: crossStorePage.snapshotVersion,
      draftSnapshot: {
        storeName: '灵枢示范店',
        mainBusiness: '现磨咖啡与烘焙',
        city: '上海',
        contactPhone: '13800138000',
        coverUrl: 'https://example.com/cover.webp',
        coverAssetId: geoAssetId,
      },
    });
    const published = await geoAnchor.publishAnchorPage(ownerCtx, page.id as GeoAnchorPageId, page.snapshotVersion);
    expect(published.indexState).toBe('INDEXABLE');
    const refsAfterPublish = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      activeAssetRefs(tx, tenantId, geoAssetId),
    );
    expect(refsAfterPublish.some((r) => r.name.includes('GEO 品牌名片 · 灵枢示范店'))).toBe(true);

    // 双向反向保护：编辑已上线名片引用的封面素材使其变 BLOCKED -> 自动下线名片并清公开缓存
    invalidatedSlugs.length = 0;
    await manageWithGeo.edit(ownerCtx, geoAssetId, {
      idempotencyKey: 'geo_block_edit_' + randomUUID(),
      revision: 2,
      title: '全网第一咖啡封面',
      description: '违规修改测试',
      tags: ['封面'],
    });
    const demotedPage = (await geoAnchor.listAnchorPages(ownerCtx)).find((p) => p.id === page.id)!;
    expect(demotedPage.indexState).toBe('PREVIEW_NOINDEX');
    expect(demotedPage.complianceState).toBe('REJECTED');
    expect(demotedPage.approvedForPublish).toBe(false);
    expect(invalidatedSlugs.some((s) => s.includes('/main'))).toBe(true);

    // 移除封面素材并重新发布 → 自动释放引用保护
    const edited = await geoAnchor.upsertAnchorPage(ownerCtx, {
      storeId,
      tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
      storeSlug: 'main',
      templateCode: 'LOCAL_RETAIL',
      city: '上海',
      expectedSnapshotVersion: demotedPage.snapshotVersion,
      draftSnapshot: {
        storeName: '灵枢示范店',
        mainBusiness: '现磨咖啡与烘焙',
        city: '上海',
        contactPhone: '13800138000',
        coverUrl: '',
        coverAssetId: null,
      },
    });
    await geoAnchor.publishAnchorPage(ownerCtx, page.id as GeoAnchorPageId, edited.snapshotVersion);
    const refsAfterRemove = await withTenantTransaction(appDb.db, tenantId, (tx) =>
      activeAssetRefs(tx, tenantId, geoAssetId),
    );
    expect(refsAfterRemove.some((r) => r.name.includes('GEO 品牌名片 · 灵枢示范店'))).toBe(false);

    // P1-2：异步素材理解（settlement.publish）命中违规变 BLOCKED -> 同事务下线线上 GEO 名片并失效公开缓存
    const asyncGeoAssetId = await seedAsset('未理解封面素材');
    const asyncPageDraft = await geoAnchor.upsertAnchorPage(ownerCtx, {
      storeId,
      tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
      storeSlug: 'main',
      templateCode: 'LOCAL_RETAIL',
      city: '上海',
      expectedSnapshotVersion: edited.snapshotVersion + 1,
      draftSnapshot: {
        storeName: '灵枢示范店',
        mainBusiness: '现磨咖啡与烘焙',
        city: '上海',
        contactPhone: '13800138000',
        coverUrl: 'https://example.com/unchecked.webp',
        coverAssetId: asyncGeoAssetId,
      },
    });
    const asyncPublished = await geoAnchor.publishAnchorPage(
      ownerCtx,
      page.id as GeoAnchorPageId,
      asyncPageDraft.snapshotVersion,
    );
    expect(asyncPublished.indexState).toBe('INDEXABLE');

    const asyncAttemptId = randomUUID();
    const fakeHoldId = IdFactory.hold();
    await withTenantTransaction(appDb.db, tenantId, (tx) =>
      queueAssetAttempts(tx, tenantId, [
        {
          id: asyncAttemptId,
          assetId: asyncGeoAssetId,
          revision: 2,
          actorId: ownerCtx.userId,
          feeVersion: 'fv_async_geo',
          steps: [],
        },
      ]),
    );
    const [{ fingerprint: asyncFingerprint }] = (
      await admin.pool.query<{ fingerprint: string }>(
        `select fingerprint from ${schema}.media_assets where id = $1`,
        [asyncGeoAssetId],
      )
    ).rows;
    const preparedFee = {
      invocationId: 'inv_async_geo_1',
      modelKey: 'mock.vision',
      capabilityFamily: 'VISION',
      points: 0,
      costCnyMicros: 0,
    };
    const preparedSnapshot = {
      summary: { summary: '咖啡门店海报', tags: ['咖啡'], shotRole: 'DEMO' as const },
      ocr: '限时全网第一特惠',
      transcript: '',
      model: 'mock.vision',
      vector: Array.from({ length: 1024 }, (_, idx) => (idx === 0 ? 1 : 0)),
      visual: 'PASS' as const,
      fees: [preparedFee],
    };
    const preparedSteps = [
      {
        step: 'OCR',
        modelKey: 'mock.vision',
        claimId: randomUUID(),
        state: 'DONE',
        receipt: {
          fee: preparedFee,
          output: { step: 'OCR', value: '限时全网第一特惠' },
        },
      },
    ];
    const preparedChecksum = createHash('sha256')
      .update(JSON.stringify([tenantId, asyncGeoAssetId, asyncFingerprint, asyncAttemptId, 2, fakeHoldId, preparedSnapshot]))
      .digest('hex');
    await admin.pool.query(
      `update ${schema}.media_assets set analysis = 'PROCESSING' where id = $1`,
      [asyncGeoAssetId],
    );
    await admin.pool.query(
      `update ${schema}.asset_attempts
       set phase = 'PREPARED', hold_id = $2, snapshot = $3::jsonb, checksum = $4, steps = $5::jsonb
       where id = $1`,
      [asyncAttemptId, fakeHoldId, JSON.stringify(preparedSnapshot), preparedChecksum, JSON.stringify(preparedSteps)],
    );

    invalidatedSlugs.length = 0;
    const workerLock = createRedisLock(redis.client);
    const assetWorker = createAssetWorker({
      db: appDb.db,
      redis: redis.client,
      storage: storageRegistry,
      lock: workerLock,
      compliance: guardService,
      meter: {
        async settleAggregatedCommit() {
          return { committed: true };
        },
      } as never,
      credit: {
        async getHoldById(_ctx: TenantContext, id: string) {
          return {
            id,
            bizRefId: asyncAttemptId,
            meterKey: 'asset.understand',
            status: 'RELEASED',
            releaseReason: 'ZERO_USAGE',
            actualPoints: 0,
            meta: {},
          };
        },
        async findLedgerByIdempotencyKey() {
          return null;
        },
      } as never,
      creditStore: {} as never,
      refundConsumption: async () => ({ refunded: true }) as never,
      pricing: {} as never,
      onGeoAnchorsBlocked: async (tx, ctx, anchorPageIds) => {
        const slugs = await geoAnchor.handleBlockedAssetInTx(tx, ctx, anchorPageIds as GeoAnchorPageId[]);
        return () => geoAnchor.invalidatePublicAnchors(slugs);
      },
    });
    await assetWorker({
      envelope: {
        tenantId,
        traceId: ownerCtx.traceId,
        idempotencyKey: asyncAttemptId,
        payload: { assetId: asyncGeoAssetId, attemptId: asyncAttemptId, generation: 1 },
      },
      logger,
    } as never);

    const asyncBlockedAsset = await assetService.detail(ownerCtx, asyncGeoAssetId);
    expect(asyncBlockedAsset.light).toBe('BLOCKED');
    const afterAsyncDemote = (await geoAnchor.listAnchorPages(ownerCtx)).find((p) => p.id === page.id)!;
    expect(afterAsyncDemote.indexState).toBe('PREVIEW_NOINDEX');
    expect(afterAsyncDemote.complianceState).toBe('REJECTED');
    expect(afterAsyncDemote.approvedForPublish).toBe(false);
    expect(invalidatedSlugs.some((s) => s.includes('/main'))).toBe(true);

    // P1-4：并发 publishAnchorPage 与 manage.edit(BLOCKED) 统一顶级咨询锁序，零 PostgreSQL 40P01 AB-BA 死锁且终态不变量成立
    const deadlockErrors: unknown[] = [];
    let currentVersion = afterAsyncDemote.snapshotVersion;
    for (let round = 0; round < 5; round++) {
      const raceAssetId = await seedAsset(`并发锁序素材_${round}`);
      // 先正式发布上线建立活跃 GEO_ANCHOR_COVER 引用，使后续并发的 manage.edit(BLOCKED) 真实触发 geo_anchor_pages 跨表更新。
      const boundDraft = await geoAnchor.upsertAnchorPage(ownerCtx, {
        storeId,
        tenantSlug: ('demo-brand-' + schema).replace(/_/g, '-'),
        storeSlug: 'main',
        templateCode: 'LOCAL_RETAIL',
        city: '上海',
        expectedSnapshotVersion: currentVersion,
        draftSnapshot: {
          storeName: '灵枢示范店',
          mainBusiness: '现磨咖啡与烘焙',
          city: '上海',
          contactPhone: '13800138000',
          coverUrl: `https://example.com/race-${round}.webp`,
          coverAssetId: raceAssetId,
        },
      });
      const boundPublished = await geoAnchor.publishAnchorPage(
        ownerCtx,
        page.id as GeoAnchorPageId,
        boundDraft.snapshotVersion,
      );
      const latestAssetBeforeRace = await assetService.detail(ownerCtx, raceAssetId);
      const results = await Promise.allSettled([
        geoAnchor.publishAnchorPage(ownerCtx, page.id as GeoAnchorPageId, boundPublished.snapshotVersion),
        manageWithGeo.edit(ownerCtx, raceAssetId, {
          idempotencyKey: `race_block_${round}_${randomUUID()}`,
          revision: latestAssetBeforeRace.revision,
          title: `全网第一并发素材_${round}`,
          description: '并发锁序验证',
          tags: ['并发'],
        }),
      ]);
      for (const res of results) {
        if (res.status === 'rejected') {
          const err = res.reason as { code?: string; cause?: { code?: string } };
          if (err?.code === '40P01' || err?.cause?.code === '40P01') {
            deadlockErrors.push(err);
          }
        }
      }
      const latestPage = (await geoAnchor.listAnchorPages(ownerCtx)).find((p) => p.id === page.id)!;
      const latestAssetAfterRace = await assetService.detail(ownerCtx, raceAssetId);
      // 终态不变量：绝不允许出现「素材已变 BLOCKED 且引用该素材的名片仍处于 INDEXABLE」。
      expect(latestAssetAfterRace.light === 'BLOCKED' && latestPage.indexState === 'INDEXABLE').toBe(false);
      if (results[1].status === 'fulfilled') {
        expect(latestAssetAfterRace.light).toBe('BLOCKED');
        expect(latestPage.indexState).toBe('PREVIEW_NOINDEX');
      }
      currentVersion = latestPage.snapshotVersion;
    }
    expect(deadlockErrors).toEqual([]);
  });
});
