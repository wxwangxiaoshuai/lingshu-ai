import {ASSET_MEDIA_FORMATS,AssetIdSchema,type FileId,type StoreId} from '@lingshu/shared';
import {merchantFetch} from '../../api-client';
import type {UploadedAttachmentItem} from './WorkbenchComposer';

/** 已发送的受支持媒体才进入素材库。确认失败不回滚已发送的会话，也不生成新上传凭证。 */
export async function archiveAttachments(attachments:readonly UploadedAttachmentItem[],sent:readonly FileId[],
  storeId:StoreId|null,signal:AbortSignal) {
  const media=attachments.filter(a=>sent.includes(a.fileId)&&Object.hasOwn(ASSET_MEDIA_FORMATS,a.mimeType));
  const pending=[...new Set(media.map(a=>a.fileId))];
  const total=pending.length;
  let saved=0;
  const consume=async()=>{
    for(let fileId=pending.shift();fileId&&!signal.aborted;fileId=pending.shift()) {
      try {
        const result=await merchantFetch<{assetId:string}>('/api/v1/merchant/assets/import',{
          method:'POST',signal,body:JSON.stringify({source:'CHAT_UPLOAD',fileId,storeId:storeId??undefined,
            idempotencyKey:'chat_asset_'+fileId}),
        });
        AssetIdSchema.parse(result.assetId);
        saved++;
      }catch{
        // 单个附件超限不影响同批其余附件，按成功数统一反馈。
      }
    }
  };
  await Promise.all([consume(),consume()]);
  return {saved,total};
}
