import {randomUUID} from 'node:crypto';
import {and,eq,inArray,sql} from 'drizzle-orm';
import {AssetIdSchema,type AssetListQuery,type AssetReference,type AssetUse,type TenantId} from '@lingshu/shared';
import type {TenantTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import {assetRefs as refs,assetUsage as usage,mediaAssets as a} from '../../schema/assets.js';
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
  const rows=await tx.select({id:a.id,title:a.title,mediaType:a.mediaType,aspectRatio:a.aspectRatio,durationMs:a.durationMs,leads:a.leads,keyword,distance,order,
    lastAccountUse:usage.publishedAt,light:a.light}).from(a)
    .leftJoin(usage,account?and(eq(usage.tenantId,tenantId),eq(usage.assetId,a.id),
      eq(usage.platform,account.platform),eq(usage.accountId,account.accountId)):sql`false`)
    .where(and(where,opts.version?and(eq(a.analysis,'READY'),eq(a.mediaComplete,true),eq(a.ruleVersion,opts.version),
      inArray(a.light,opts.passOnly?['PASS']:['PASS','WARNING'])):undefined));
  return rows.map(row=>({...row,id:AssetIdSchema.parse(row.id)}));
}
