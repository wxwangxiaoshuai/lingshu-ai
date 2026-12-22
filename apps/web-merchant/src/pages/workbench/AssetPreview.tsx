import {useEffect,useState} from 'react';
import {AssetViewSchema,ASSET_MEDIA_FORMATS,type AssetId,type AssetView} from '@lingshu/shared';
import {LibraryPreview,Modal,Text} from '@lingshu/ui';
import {merchantFetch} from '../../api-client';

export function AssetPreview({id,close}:{id:AssetId;close:()=>void}) {
  const [asset,setAsset]=useState<AssetView|null>();
  const url='/api/v1/merchant/assets/'+id;
  useEffect(()=>{
    const controller=new AbortController();
    void merchantFetch<unknown>(url,{signal:controller.signal}).then(data=>{
      if(controller.signal.aborted)return;
      const row=AssetViewSchema.parse(data);
      const type=ASSET_MEDIA_FORMATS[row.mimeType as keyof typeof ASSET_MEDIA_FORMATS];
      setAsset(row.id===id&&type===row.mediaType?row:null);
    }).catch(()=>{if(!controller.signal.aborted)setAsset(null);});
    return ()=>controller.abort();
  },[id,url]);
  if(asset)return <div onErrorCapture={()=>setAsset(null)}>
    <LibraryPreview asset={asset} url={url+'/preview'} onClose={close}/>
  </div>;
  return <Modal title="素材预览" open onOpenChange={open=>{if(!open)close();}}>
    <Text role="status">{asset===null?'素材不可用':'正在加载素材…'}</Text>
  </Modal>;
}
