import {randomUUID} from 'node:crypto';
import {and,desc,eq,inArray,isNull,ne,or,sql} from 'drizzle-orm';
import {AssetIdSchema,type AssetListQuery,type AssetReference,type AssetUse,type StorageProviderCode,type StoreId,type TenantId} from '@lingshu/shared';
import type {TenantTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import {assetRefs as refs,assetUsage as usage,assetWorkContributions as workContrib,mediaAssets as a} from '../../schema/assets.js';
import {storageFiles} from '../../schema/storage.js';
import {tenants} from '../../schema/tenant.js';
import {assetFilters,type AssetRange} from './library.js';

export async function addAssetUsage(tx:TenantTx,tenantId:TenantId,item:AssetUse) {
  const {assetId,accountId,platform}=item;
  const publishedAt=new Date(item.publishedAt);
  await tx.insert(usage).values({id:randomUUID(),assetId,tenantId,accountId,platform,publishedAt,usageCount:1})
    .onConflictDoUpdate({target:[usage.tenantId,usage.assetId,usage.platform,usage.accountId],
      set:{usageCount:sql`${usage.usageCount}+1`,publishedAt:sql`greatest(${usage.publishedAt},excluded.published_at)`,updatedAt:new Date()},
      setWhere:tenantWhere(usage,tenantId)});
  await tx.update(a).set({usageCount:sql`${a.usageCount}+1`,updatedAt:new Date()})
    .where(tenantWhere(a,tenantId,eq(a.id,assetId)));
}

export async function setAssetReference(tx:TenantTx,tenantId:TenantId,item:AssetReference) {
  const {assetId,refType,refId,displayName,active,sequence}=item;
  const [row]=await tx.insert(refs).values({id:randomUUID(),tenantId,assetId,refType,refId,displayName,active,sequence})
    .onConflictDoUpdate({target:[refs.tenantId,refs.assetId,refs.refType,refs.refId],
      set:{displayName,active,sequence,updatedAt:new Date()},
      setWhere:tenantWhere(refs,tenantId,sql`${refs.sequence} < excluded.sequence`)})
    .returning({active:refs.active});
  if(row)await tx.update(a).set({revision:sql`${a.revision}+1`,updatedAt:new Date()})
    .where(tenantWhere(a,tenantId,eq(a.id,assetId)));
  return !!row;
}

/** 单次批量登记或释放多条素材引用（消除循环串行写库并保证同一事务原子性） */
export async function setAssetReferencesBatch(tx: TenantTx, tenantId: TenantId, items: readonly AssetReference[]) {
  if (items.length === 0) return 0;
  const now = new Date();
  const rows = await tx
    .insert(refs)
    .values(
      items.map((item) => ({
        id: randomUUID(),
        tenantId,
        assetId: item.assetId,
        refType: item.refType,
        refId: item.refId,
        displayName: item.displayName,
        active: item.active,
        sequence: item.sequence,
      })),
    )
    .onConflictDoUpdate({
      target: [refs.tenantId, refs.assetId, refs.refType, refs.refId],
      set: {
        displayName: sql`excluded.display_name`,
        active: sql`excluded.active`,
        sequence: sql`excluded.sequence`,
        updatedAt: now,
      },
      setWhere: tenantWhere(refs, tenantId, sql`${refs.sequence} < excluded.sequence`),
    })
    .returning({ assetId: refs.assetId });
  const changedIds = [...new Set(rows.map((r) => r.assetId))];
  if (changedIds.length > 0) {
    await tx
      .update(a)
      .set({ revision: sql`${a.revision}+1`, updatedAt: now })
      .where(tenantWhere(a, tenantId, inArray(a.id, changedIds)));
  }
  return rows.length;
}

export async function addAssetMetrics(tx:TenantTx,tenantId:TenantId,
  items:readonly {assetId:string;leads:number;impressions:number}[]) {
  const values=sql.join(items.map(i=>sql`(${i.assetId}::text,${i.leads}::bigint,${i.impressions}::bigint)`),sql`,`);
  await tx.execute(sql`update media_assets as m set leads=m.leads+v.leads,impressions=m.impressions+v.impressions,
    updated_at=now() from (values ${values}) as v(id,leads,impressions)
    where m.tenant_id=${tenantId} and m.id=v.id`);
}

/** 批量查询指定作品对一组素材的历史绝对贡献（931 CHG-06 同事务防 N+1） */
export async function findWorkContributionsBatch(
  tx: TenantTx,
  tenantId: TenantId,
  assetIds: readonly string[],
  sourceType: string,
  sourceObjectId: string,
): Promise<Map<string, { readonly impressions: number; readonly leads: number }>> {
  if (assetIds.length === 0) return new Map();
  const rows = await tx
    .select({
      assetId: workContrib.assetId,
      impressions: workContrib.impressions,
      leads: workContrib.leads,
    })
    .from(workContrib)
    .where(
      tenantWhere(
        workContrib,
        tenantId,
        inArray(workContrib.assetId, [...assetIds]),
        eq(workContrib.sourceType, sourceType),
        eq(workContrib.sourceObjectId, sourceObjectId),
      ),
    );
  return new Map(
    rows.map((r) => [r.assetId, { impressions: Number(r.impressions), leads: Number(r.leads) }]),
  );
}

/** 批量 UPSERT 单作品对一组素材的绝对贡献 */
export async function upsertWorkContributionsBatch(
  tx: TenantTx,
  tenantId: TenantId,
  items: readonly {
    readonly assetId: string;
    readonly sourceType: string;
    readonly sourceObjectId: string;
    readonly impressions: number;
    readonly leads: number;
  }[],
): Promise<void> {
  if (items.length === 0) return;
  const now = new Date();
  await tx
    .insert(workContrib)
    .values(
      items.map((item) => ({
        id: randomUUID(),
        tenantId,
        assetId: item.assetId,
        sourceType: item.sourceType,
        sourceObjectId: item.sourceObjectId,
        impressions: Math.max(0, Math.trunc(item.impressions)),
        leads: Math.max(0, Math.trunc(item.leads)),
        updatedAt: now,
      })),
    )
    .onConflictDoUpdate({
      target: [workContrib.tenantId, workContrib.assetId, workContrib.sourceType, workContrib.sourceObjectId],
      set: {
        impressions: sql`excluded.impressions`,
        leads: sql`excluded.leads`,
        updatedAt: now,
      },
      setWhere: tenantWhere(workContrib, tenantId),
    });
}

/** 批量按差额更新 media_assets 汇总指标列（GREATEST(0, ...) 防负值） */
export async function applyAssetMetricsDeltaBatch(
  tx: TenantTx,
  tenantId: TenantId,
  deltas: readonly { readonly assetId: string; readonly deltaImpressions: number; readonly deltaLeads: number }[],
): Promise<void> {
  if (deltas.length === 0) return;
  const values = sql.join(
    deltas.map((d) => sql`(${d.assetId}::text,${d.deltaLeads}::bigint,${d.deltaImpressions}::bigint)`),
    sql`,`,
  );
  await tx.execute(sql`update media_assets as m
    set leads=GREATEST(0, m.leads+v.delta_leads),
        impressions=GREATEST(0, m.impressions+v.delta_impressions),
        updated_at=now()
    from (values ${values}) as v(id,delta_leads,delta_impressions)
    where m.tenant_id=${tenantId} and m.id=v.id`);
}

export interface AssetMatchOptions {
  version?:string;
  passOnly:boolean;
  account?:{platform:string;accountId:string};
  vector?:{model:string;values:number[]};
}

/** 只读最小候选投影，精确计算过滤集距离，向量版本不匹配时禁止交叉比较。 */
export async function matchAssets(tx:TenantTx,tenantId:TenantId,range:AssetRange,
  query:AssetListQuery,opts:AssetMatchOptions) {
  const account=opts.account;
  const where=assetFilters(tx,tenantId,range,{...query,q:undefined,status:opts.version?'ACTIVE':query.status});
  const vector=opts.vector;
  const distance=vector?sql<number|null>`case when ${a.modelVersion}=${vector.model}
      and vector_dims(${a.embedding})=${vector.values.length}
      then ${a.embedding} <=> ${JSON.stringify(vector.values)}::vector end`:sql<null>`null`;
  const keyword=query.q?sql<number|null>`case
    when strpos(lower(${a.title}),lower(${query.q}))>0 then 3
    when strpos(lower(array_to_string(${a.tags}||${a.semanticTags},' ')),lower(${query.q}))>0 then 2
    when strpos(lower(concat_ws(' ',${a.description},${a.aiSummary},${a.ocrText},${a.transcript})),lower(${query.q}))>0 then 1 end`:sql<number>`1`;
  const order=query.sort==='leads'?a.leads:query.sort==='usage'?a.usageCount:
    sql<number>`(extract(epoch from ${a.createdAt})*1000000)::double precision`;
  const rows=await tx.select({id:a.id,fileId:a.fileId,title:a.title,mediaType:a.mediaType,aspectRatio:a.aspectRatio,durationMs:a.durationMs,leads:a.leads,keyword,distance,order,
    lastAccountUse:usage.publishedAt,light:a.light}).from(a)
    .leftJoin(usage,account?and(eq(usage.tenantId,tenantId),eq(usage.assetId,a.id),
      eq(usage.platform,account.platform),eq(usage.accountId,account.accountId)):sql`false`)
    .where(and(where,opts.version?and(eq(a.analysis,'READY'),eq(a.mediaComplete,true),eq(a.ruleVersion,opts.version),
      inArray(a.light,opts.passOnly?['PASS']:['PASS','WARNING'])):undefined));
  return rows.map(row=>({...row,id:AssetIdSchema.parse(row.id)}));
}

export interface WecomDispatchAssetRow {
  readonly assetId: string;
  readonly storeId: string | null;
  readonly status: string;
  readonly light: string;
  readonly fileId: string;
  readonly providerCode: StorageProviderCode;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly fileSize: number;
}

/** 批量查 932 素材及已确认未删除的 storage_files 纯 COS 键（P0-05 / P1-4J） */
export async function findAssetsWithStorageForDispatch(
  tx: TenantTx,
  tenantId: TenantId,
  assetIds: readonly string[],
): Promise<WecomDispatchAssetRow[]> {
  if (assetIds.length === 0) return [];
  const rows = await tx
    .select({
      assetId: a.id,
      storeId: a.storeId,
      status: a.status,
      light: a.light,
      fileId: a.fileId,
      providerCode: storageFiles.providerCode,
      storageKey: storageFiles.objectKey,
      mimeType: storageFiles.declaredMimeType,
      actualMimeType: storageFiles.actualMimeType,
      fileSize: storageFiles.declaredSizeBytes,
      actualSizeBytes: storageFiles.actualSizeBytes,
    })
    .from(a)
    .innerJoin(
      storageFiles,
      and(
        eq(storageFiles.id, a.fileId),
        eq(storageFiles.tenantId, tenantId),
        eq(storageFiles.status, 'CONFIRMED'),
        isNull(storageFiles.deletedAt),
      ),
    )
    .where(tenantWhere(a, tenantId, inArray(a.id, [...assetIds])));
  return rows.map((r) => ({
    assetId: r.assetId,
    storeId: r.storeId,
    status: r.status,
    light: r.light,
    fileId: r.fileId,
    providerCode: r.providerCode,
    storageKey: r.storageKey,
    mimeType: r.actualMimeType ?? r.mimeType,
    fileSize: r.actualSizeBytes ?? r.fileSize,
  }));
}

export interface WecomAssetPreviewRow {
  readonly assetId: string;
  readonly title: string;
  readonly providerCode: StorageProviderCode;
  readonly storageKey: string;
}

/** 批量查询 932 实拍素材的标题与已确认未删除 COS 存储键（显式 tenantId，供私域唤醒/朋友圈缩略图预览使用） */
export async function findAssetPreviewsByIds(
  tx: TenantTx,
  tenantId: TenantId,
  assetIds: readonly string[],
  storeScope?: StoreId | null,
): Promise<WecomAssetPreviewRow[]> {
  const uniqueIds = [...new Set(assetIds.filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const rows = await tx
    .select({
      assetId: a.id,
      title: a.title,
      providerCode: storageFiles.providerCode,
      storageKey: storageFiles.objectKey,
    })
    .from(a)
    .innerJoin(
      storageFiles,
      and(
        eq(storageFiles.id, a.fileId),
        eq(storageFiles.tenantId, tenantId),
        eq(storageFiles.status, 'CONFIRMED'),
        isNull(storageFiles.deletedAt),
      ),
    )
    .where(
      tenantWhere(
        a,
        tenantId,
        inArray(a.id, uniqueIds),
        ne(a.status, 'PURGED'),
        ...(storeScope ? [or(isNull(a.storeId), eq(a.storeId, storeScope))] : []),
      ),
    );
  return rows.map((r) => ({
    assetId: r.assetId,
    title: r.title || '门店实拍图',
    providerCode: r.providerCode,
    storageKey: r.storageKey,
  }));
}

export interface SidebarAssetSearchRow {
  readonly assetId: string;
  readonly storeId: string | null;
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO';
  readonly mimeType: string;
  readonly fileSize: number;
  readonly providerCode: StorageProviderCode;
  readonly storageKey: string;
  readonly coverFileId: string | null;
}

/** 企微侧边栏三态作用域素材检索（跳过 verifyActor，仅返回 ACTIVE+PASS 且文件 CONFIRMED 的 IMAGE/VIDEO） */
export async function searchSidebarAssetsRows(
  tx: TenantTx,
  tenantId: TenantId,
  range: AssetRange,
  query: { readonly q?: string; readonly limit?: number },
): Promise<SidebarAssetSearchRow[]> {
  const where = assetFilters(tx, tenantId, range, {
    q: query.q,
    status: 'ACTIVE',
    compliance: 'PASS',
    limit: query.limit ?? 12,
    sort: 'latest',
  });
  const rows = await tx
    .select({
      assetId: a.id,
      storeId: a.storeId,
      title: a.title,
      mediaType: a.mediaType,
      coverFileId: a.coverFileId,
      providerCode: storageFiles.providerCode,
      storageKey: storageFiles.objectKey,
      mimeType: storageFiles.declaredMimeType,
      actualMimeType: storageFiles.actualMimeType,
      fileSize: storageFiles.declaredSizeBytes,
      actualSizeBytes: storageFiles.actualSizeBytes,
    })
    .from(a)
    .innerJoin(
      storageFiles,
      and(
        eq(storageFiles.id, a.fileId),
        eq(storageFiles.tenantId, tenantId),
        eq(storageFiles.status, 'CONFIRMED'),
        isNull(storageFiles.deletedAt),
      ),
    )
    .where(and(where, inArray(a.mediaType, ['IMAGE', 'VIDEO'])))
    .orderBy(desc(a.createdAt))
    .limit(Math.min(Math.max(query.limit ?? 12, 1), 30));

  return rows.map((r) => ({
    assetId: r.assetId,
    storeId: r.storeId,
    title: r.title,
    mediaType: r.mediaType === 'VIDEO' ? 'VIDEO' : 'IMAGE',
    mimeType: r.actualMimeType ?? r.mimeType,
    fileSize: r.actualSizeBytes ?? r.fileSize,
    providerCode: r.providerCode,
    storageKey: r.storageKey,
    coverFileId: r.coverFileId ?? null,
  }));
}

export interface PublicWecomMediaAssetRow {
  readonly assetId: string;
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO';
  readonly providerCode: StorageProviderCode;
  readonly storageKey: string;
  readonly mimeType: string;
  readonly fileSize: number;
  readonly coverStorageKey: string | null;
  readonly coverProviderCode: StorageProviderCode | null;
  readonly coverMimeType: string | null;
}

/** 1A 匿名公开素材代理只读查询：同事务强校验租户未归档/未冻结 + media_assets(ACTIVE+PASS) + storage_files(CONFIRMED) */
export async function findPublicMediaAssetWithStorage(
  tx: TenantTx,
  tenantId: TenantId,
  assetId: string,
): Promise<PublicWecomMediaAssetRow | null> {
  const [tenant] = await tx
    .select({ status: tenants.status, isFrozen: tenants.isFrozen })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!tenant || tenant.status === 'ARCHIVED' || tenant.isFrozen) {
    return null;
  }
  const [row] = await tx
    .select({
      assetId: a.id,
      title: a.title,
      mediaType: a.mediaType,
      coverFileId: a.coverFileId,
      providerCode: storageFiles.providerCode,
      storageKey: storageFiles.objectKey,
      mimeType: storageFiles.declaredMimeType,
      actualMimeType: storageFiles.actualMimeType,
      fileSize: storageFiles.declaredSizeBytes,
      actualSizeBytes: storageFiles.actualSizeBytes,
    })
    .from(a)
    .innerJoin(
      storageFiles,
      and(
        eq(storageFiles.id, a.fileId),
        eq(storageFiles.tenantId, tenantId),
        eq(storageFiles.status, 'CONFIRMED'),
        isNull(storageFiles.deletedAt),
      ),
    )
    .where(
      tenantWhere(
        a,
        tenantId,
        eq(a.id, assetId),
        eq(a.status, 'ACTIVE'),
        eq(a.light, 'PASS'),
      ),
    )
    .limit(1);
  if (!row) return null;

  let coverStorageKey: string | null = null;
  let coverProviderCode: StorageProviderCode | null = null;
  let coverMimeType: string | null = null;
  if (row.coverFileId) {
    const [coverFile] = await tx
      .select({
        providerCode: storageFiles.providerCode,
        objectKey: storageFiles.objectKey,
        declaredMimeType: storageFiles.declaredMimeType,
        actualMimeType: storageFiles.actualMimeType,
      })
      .from(storageFiles)
      .where(
        and(
          eq(storageFiles.id, row.coverFileId),
          eq(storageFiles.tenantId, tenantId),
          eq(storageFiles.status, 'CONFIRMED'),
          isNull(storageFiles.deletedAt),
        ),
      )
      .limit(1);
    if (coverFile) {
      coverStorageKey = coverFile.objectKey;
      coverProviderCode = coverFile.providerCode;
      coverMimeType = coverFile.actualMimeType ?? coverFile.declaredMimeType;
    }
  }

  return {
    assetId: row.assetId,
    title: row.title,
    mediaType: row.mediaType === 'VIDEO' ? 'VIDEO' : 'IMAGE',
    providerCode: row.providerCode,
    storageKey: row.storageKey,
    mimeType: row.actualMimeType ?? row.mimeType,
    fileSize: row.actualSizeBytes ?? row.fileSize,
    coverStorageKey,
    coverProviderCode,
    coverMimeType,
  };
}
