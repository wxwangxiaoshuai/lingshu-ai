import {creditHolds} from '../../schema/credit.js';
import {creditRepository} from '../credit.repository.js';
import {claimAssetAttempt,declineAssetAttempt,queueAssetAttempts,reserveAssetDelivery} from './attempts.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AssetListSchema, createLogger, IdFactory, type TenantId } from '@lingshu/shared';
import { createRedisClient } from '@lingshu/redis';
import { createDbPool, withTenantTransaction, type LingShuDb } from '../../client.js';
import { mediaAssets } from '../../schema/assets.js';
import { listAssets, assetDetail } from './library.js';
import { storageFiles } from '../../schema/storage.js';
import { assetUsedBytes, lockAssetQuota } from './quota.js';

it('同租户并发预占仅允许一笔，其他租户独立计额', async () => {
  const name = 'asset_test_' + randomUUID().replaceAll('-', '');
  const admin = createDbPool(process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lingshu_ai');
  const url = new URL(process.env.TEST_RLS_DATABASE_URL!);
  url.searchParams.set('options', '-c search_path=' + name + ',public');
  const app = createDbPool(url.href);
  const redis = createRedisClient({ url: process.env.TEST_REDIS_URL!, logger: createLogger('asset-test') });
  try {
    expect(await redis.ping()).toBe(true);
    const analysis=await readFile(new URL('../../../migrations/0054_asset_analysis.sql',import.meta.url),'utf8');
  const migration = await readFile(new URL('../../../migrations/0053_media_assets.sql', import.meta.url), 'utf8');
    const m0055 = (await readFile(new URL('../../../migrations/0055_storage_source_scope.sql', import.meta.url), 'utf8'))
      .replaceAll('ADD COLUMN ', 'ADD COLUMN IF NOT EXISTS ')
      .replaceAll('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ');
    const m0056 = (await readFile(new URL('../../../migrations/0056_generated_media_scope.sql', import.meta.url), 'utf8'))
      .replaceAll('ADD COLUMN ', 'ADD COLUMN IF NOT EXISTS ')
      .replaceAll('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ');
    await admin.pool.query(`CREATE SCHEMA ${name}; SET search_path=${name},public;
      CREATE TABLE credit_holds (LIKE public.credit_holds INCLUDING ALL);
      CREATE TABLE model_async_jobs (LIKE public.model_async_jobs INCLUDING ALL);
      CREATE TABLE storage_files (LIKE public.storage_files INCLUDING ALL);
      CREATE TABLE storage_file_parse_caches (LIKE public.storage_file_parse_caches INCLUDING ALL);
      ${migration}
      ${analysis}
      ${m0055}
      ${m0056}
      GRANT USAGE ON SCHEMA ${name} TO lingshu_app;
      GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ${name} TO lingshu_app;`);
    const tenant = IdFactory.tenant();
    const reserve = () => withTenantTransaction(app.db, tenant, async tx => {
      await lockAssetQuota(tx, tenant);
      const bytes = 10 * 1024 ** 2;
      if (await assetUsedBytes(tx, tenant) + BigInt(bytes) > 15n * 1024n ** 2n) return false;
      await tx.insert(storageFiles).values({
        id: IdFactory.file(), tenantId: tenant, bizDomain: 'assets', bizScene: 'upload',
        bucketName: name, objectKey: randomUUID(), originalFileName: '测试.jpg',
        declaredMimeType: 'image/jpeg', declaredSizeBytes: bytes, idempotencyKey: randomUUID(),
        uploadedBy: IdFactory.user(), expiresAt: new Date(Date.now() + 60000),
      });
      return true;
    });
    expect((await Promise.all([reserve(), reserve()])).filter(Boolean)).toHaveLength(1);
    await checkLibrary(app.db, tenant);
    await checkManagedHold(app.db,tenant);
    const other = IdFactory.tenant();
    expect(await withTenantTransaction(app.db, other, tx => assetUsedBytes(tx, other))).toBe(0n);
  } finally {
    await Promise.all([app.close(), redis.close()]);
    try {
      await admin.pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    } finally {
      await admin.close();
    }
  }
}, 20000);

async function checkLibrary(db: LingShuDb, tenantId: TenantId) {
  const store = IdFactory.store();
  const hidden = IdFactory.store();
  const values = [store, null, hidden, store, store, store].map((storeId,i) => ({
    id: IdFactory.asset(), tenantId, storeId, fileId: IdFactory.file(), uploadedBy: IdFactory.user(),
    scope: storeId ? 'STORE_ONLY' as const : 'BRAND_SHARED' as const,
    status: (['ACTIVE','ACTIVE','ACTIVE','TRASHED','ARCHIVED_REF','PURGED'] as const)[i]!,
    source: 'WEB_UPLOAD' as const, sizeBytes: 100, fingerprint: randomUUID(),
    mediaType: 'IMAGE' as const, mimeType:'image/jpeg', hasAudio:false, title:'实拍', description:'',
    tags:[], semanticTags:[], shotRole:'GENERAL' as const, analysis:'STORED_ONLY' as const,
    mediaComplete:false, visualLight:'UNCHECKED' as const, textLight:'PASS' as const,
    light:'UNCHECKED' as const, usageCount:0, leads:0, impressions:0, revision:0,
  }));
  await withTenantTransaction(db,tenantId,async tx=>{
    await tx.insert(mediaAssets).values(values);
    expect(await assetUsedBytes(tx,tenantId)).toBe(10n*1024n**2n+500n);
    const q = AssetListSchema.parse({limit:1,q:'实拍'});
    const first = await listAssets(tx,tenantId,store,q);
    expect(first.hasMore).toBe(true);
    const last = await listAssets(tx,tenantId,store,{...q,cursor:first.nextCursor!});
    expect(last.hasMore).toBe(false);
    expect([...first.items,...last.items].map(x=>x.id).sort()).toEqual(values.slice(0,2).map(x=>x.id).sort());
    await expect(assetDetail(tx,tenantId,store,values[2]!.id,true)).rejects.toMatchObject({httpStatus:404});
  });

  const first=values[0]!;
  const item={assetId:first.id,id:randomUUID(),revision:0,actorId:first.uploadedBy,feeVersion:'1',steps:[]};
  const queue=(id:string)=>withTenantTransaction(db,tenantId,tx=>queueAssetAttempts(tx,tenantId,[{...item,id}]));
  const ids=[item.id,randomUUID()];
  const results=await Promise.allSettled(ids.map(queue));
  for(const result of results)if(result.status==='rejected'&&result.reason.httpStatus!==409)throw result.reason;
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{httpStatus:409}});
  const id=ids[results.findIndex(r=>r.status==='fulfilled')]!;
  const key={id,assetId:first.id};
  const reserve=()=>withTenantTransaction(db,tenantId,tx=>reserveAssetDelivery(tx,tenantId,id));
  expect((await Promise.all([reserve(),reserve()])).filter(Boolean)).toEqual([{generation:1,assetId:first.id}]);
  const claim=()=>withTenantTransaction(db,tenantId,tx=>claimAssetAttempt(tx,tenantId,key));
  const older=await claim();
  const newer=await claim();
  expect(newer?.epoch).toBe(2);
  const decline=(epoch:number)=>withTenantTransaction(db,tenantId,tx=>
    declineAssetAttempt(tx,tenantId,{...key,epoch},'MODEL_CAPABILITY_UNAVAILABLE'));
  expect(await decline(older!.epoch)).toBe(false);
  expect(await decline(newer!.epoch)).toBe(true);
  expect(await claim()).toBeUndefined();
  await withTenantTransaction(db,tenantId,async tx=>{
    expect(await assetDetail(tx,tenantId,store,first.id,true)).toMatchObject({analysis:'STORED_ONLY',revision:2});
  });
}

async function checkManagedHold(db:LingShuDb,tenantId:TenantId) {
  const now=new Date();
  const rows=['asset.understand','ordinary'].map(meterKey=>({
    id:IdFactory.hold(),tenantId,meterKey,idempotencyKey:randomUUID(),requestFingerprint:randomUUID(),
    estimatedPoints:1,expiresAt:new Date(+now-1),bizRefId:randomUUID(),
  }));
  await withTenantTransaction(db,tenantId,async tx=>{
    await tx.insert(creditHolds).values(rows);
    const candidates=await creditRepository.findExpiredHoldKeys(tx,{tenantId,now,limit:10});
    expect(candidates.map(r=>r.holdId)).toEqual([rows[1]!.id]);
    expect(await creditRepository.markHoldExpiredIfStillHeld(tx,tenantId,rows[0]!.id,now)).toBeNull();
    expect(await creditRepository.markHoldExpiredIfStillHeld(tx,tenantId,rows[1]!.id,now)).toMatchObject({status:'EXPIRED'});
  });
}
