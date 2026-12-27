import {encode, type createAssetDistribution} from './distribution.js';
import {rankAssets} from './domain/ranking.js';
import { verifyActor } from './write-context.js';
export { createAssetIngest } from './ingest.service.js';
import {
  CursorResult, FileIdSchema, ASSET_MEDIA_FORMATS, AppError, AssetQuotaSchema, assertPermission, type AssetComplianceAnnotation, type AssetId, type AssetListQuery,
  type TenantContext, type StoreId,
} from '@lingshu/shared';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {
  matchAssets, loadAssetPage, assetCounts, assetPreviewSource, fileRepository, assetDetail, assetRetainedBytes, assetUsedBytes, listAssets, tenantRepository,
  withTenantTransaction, type LingShuDb, type TenantTx,
} from '@lingshu/db';
import { resolveTenantQuota } from '@lingshu/billing';

function rangeFor(ctx: TenantContext, requested?: StoreId) {
  if (ctx.role === 'tenant_owner') return requested;
  if (requested && requested !== ctx.storeId) throw AppError.forbidden('仅可查看本店素材');
  return ctx.storeId ?? null;
}

export function createAssetService(
  db: LingShuDb,
  encoder?:Parameters<typeof createAssetDistribution>[0]['encode'],
  guard?:ComplianceGuardService,
) {
  function read<T>(ctx: TenantContext, fn: (tx: TenantTx) => Promise<T>) {
    assertPermission(ctx,'workspace.chat');
    return withTenantTransaction(db,ctx.tenantId,async tx=>{
      await verifyActor(tx,ctx);
      return fn(tx);
    });
  }
  return {
    async list(ctx: TenantContext, q: AssetListQuery) {
      if (q.status === 'TRASHED') assertPermission(ctx,'asset.manage');
      const range=rangeFor(ctx,q.storeId);
      if(!q.q)return read(ctx,tx=>listAssets(tx,ctx.tenantId,range,q));
      // 向量编码在事务外执行。关键词降级必须告知用户，不将两种排序混合续页。
      await read(ctx,async()=>undefined);
      const vector=await encode({encode:encoder},ctx,q.q);
      return read(ctx,async tx=>{
        const rows=await matchAssets(tx,ctx.tenantId,range,q,{vector,passOnly:false});
        const mode=vector?vector.model+'_'+vector.values.length:'keyword';
        const ranked=rankAssets(rows,new Date());
        const cursor=(id:string)=>mode+':'+id;
        const start=q.cursor?ranked.findIndex(r=>cursor(r.item.id)===q.cursor)+1:0;
        if(q.cursor&&!start)throw AppError.conflict('检索已变化，请重新搜索','ASSET_REVISION_CONFLICT');
        const ids=ranked.slice(start,start+q.limit).map(r=>r.item.id);
        const items=await loadAssetPage(tx,ctx.tenantId,range,q,ids);
        const next=start+ids.length<ranked.length?cursor(ids.at(-1)!):null;
        return {...CursorResult.of(items,next),keywordOnly:!vector};
      });
    },
    async detail(ctx: TenantContext, id: AssetId) {
      const item = await read(ctx, tx => assetDetail(tx, ctx.tenantId, rangeFor(ctx), id, ctx.role !== 'store_operator', ctx.userId));
      if (!guard || (item.light !== 'BLOCKED' && item.light !== 'WARNING')) return item;
      try {
        // 0 积分内存 DFA 实时透出违规片段高亮、法规依据与建议替换词，供详情弹窗原位修订。
        const res = await guard.checkFields(ctx, {
          channel: 'GENERAL',
          fields: {
            title: item.title,
            description: item.description,
            tags: item.tags,
            semanticTags: item.semanticTags,
            summary: item.aiSummary ?? '',
            ocr: item.ocrText ?? '',
            transcript: item.transcript ?? '',
          },
        });
        const seen = new Set<string>();
        const complianceHits: AssetComplianceAnnotation[] = [];
        for (const fieldRes of res.fields) {
          const field = fieldRes.fieldPath.split('[')[0] || fieldRes.fieldPath;
          for (const hit of fieldRes.hits) {
            const key = `${field}:${hit.matchedText}:${hit.severity}`;
            if (seen.has(key)) continue;
            seen.add(key);
            complianceHits.push({
              field,
              matchedText: hit.matchedText,
              severity: hit.severity,
              category: hit.category,
              legalBasis: hit.legalBasis,
              suggestedReplacement: hit.suggestedReplacement,
            });
          }
        }
        return complianceHits.length > 0 ? { ...item, complianceHits } : item;
      } catch {
        return item;
      }
    },
    preview(ctx: TenantContext, id: AssetId, cover: boolean) {
      return read(ctx, async tx => {
        const source = await assetPreviewSource(tx,ctx.tenantId,rangeFor(ctx),id,ctx.role !== 'store_operator',cover);
        const file = await fileRepository.findById(tx,ctx.tenantId,FileIdSchema.parse(source.fileId));
        const mime = cover ? file?.actualMimeType : source.mime;
        if (!file || file.status !== 'CONFIRMED' || !file.actualSizeBytes || !mime ||
          !Object.hasOwn(ASSET_MEDIA_FORMATS,mime) || (cover && !mime.startsWith('image/'))) {
          throw AppError.of({code:'ASSET_NOT_FOUND',httpStatus:404,message:'媒体不可用'});
        }
        return {provider:file.providerCode, key:file.objectKey, size:file.actualSizeBytes, mime};
      });
    },
    quota(ctx: TenantContext) {
      return read(ctx,async tx => {
        const tenant = await tenantRepository.findById(tx,ctx.tenantId);
        if (!tenant) throw AppError.forbidden();
        const { freeStorageGb } = resolveTenantQuota(tenant.entitlementsSnapshot);
        return AssetQuotaSchema.parse({
          counts:await assetCounts(tx,ctx.tenantId,rangeFor(ctx),ctx.role!=='store_operator'),
          quotaBytes: freeStorageGb * 1024 ** 3,
          usedBytes: Number(await assetUsedBytes(tx,ctx.tenantId)),
          ...await assetRetainedBytes(tx,ctx.tenantId),
        });
      });
    },
  };
}
export { createAssetManagement } from './manage.js';
export { createAssetMaintenance, createAssetAttemptDispatchSweep } from './maintenance.js';
export { createAssetDistribution } from './distribution.js';
export {createWorkflowAssetArchive} from './import.service.js';
export {createAssetQuote,prepareAssetQuote,unavailable as assetModelUnavailable,type AssetQuoteDependencies} from './quote.js';
export {checkAssetFile} from './domain/policy.js';
export {lockAssetWriter} from './write-context.js';
export {deliverAssetAttempt} from './delivery.js';
export {createAssetSubmission} from './submit.js';
export {createAssetWorker} from './worker.js';
export {
  diagnoseAssetGrowthOpportunities,
  type DiagnosedOpportunity,
  type StoreGrowthGapContext,
  type SyncedAssetSignal,
} from './domain/opportunity-diagnosis.js';
