import {beginUnderstanding} from './AssetUnderstand';
import {AssetEstimate,useEstimate} from './AssetEstimate';
import { useEffect, useRef, useState } from 'react';
import {
  ASSET_MEDIA_FORMATS, assetMediaLimits, BRAND_ANCHOR_LABELS, type AssetAnchorView,
  type AssetId, type AssetUploadTicket, type BrandAnchorSlot, type AssetTarget, StoreIdSchema,
} from '@lingshu/shared';
import { Button, LibraryDrop, LibraryTitle, Modal, SelectInput, Text, Progress, toast } from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import { putWithProgress } from '../hooks/use-file-upload';
import { useMerchantSession } from '../session/merchant-session';

const base='/api/v1/merchant/assets';
interface Item {
  key:string; file:File; fileId?:string; progress:number; uploaded?:boolean; assetId?:AssetId; error?:string;
}

async function upload(item:Item,target:AssetTarget,signal:AbortSignal,draw:()=>void) {
  const {file,key:idempotencyKey}=item;
  const request={method:'POST',signal};
  if (!item.uploaded) {
    const body=JSON.stringify({idempotencyKey,fileName:file.name,mimeType:file.type,sizeBytes:file.size,understand:false,target});
    const ticket=await merchantFetch<AssetUploadTicket>(base+'/presign',{...request,body});
    item.fileId=ticket.fileId;
    await putWithProgress({...ticket,method:'PUT'},file,ratio=>{item.progress=ratio*95;draw();},signal);
    item.uploaded=true;
  }
  const body=JSON.stringify({idempotencyKey,fileId:item.fileId});
  const {assetId}=await merchantFetch<{assetId:AssetId}>(base+'/confirm',{...request,body});
  signal.throwIfAborted();
  item.assetId=assetId;
  item.progress=100;
}

async function bind(slot:BrandAnchorSlot,target:AssetTarget,items:Item[],signal:AbortSignal) {
  const url=base+'/anchors'+(target.storeId?'?storeId='+target.storeId:'');
  const slots=await merchantFetch<AssetAnchorView[]>(url,{signal});
  const current=slots.find(s=>s.slot===slot)!;
  const next=[...items.map(i=>({assetId:i.assetId,revision:1})),
    ...current.items.filter(a=>!items.some(i=>i.assetId===a.id)).map(a=>({assetId:a.id,revision:a.revision}))];
  if(next.length>5) throw new Error('素材已入库，槽位最多绑定 5 条，请重新选择');
  const body=JSON.stringify({target,revision:current.revision,idempotencyKey:crypto.randomUUID(),items:next});
  await merchantFetch(base+'/anchors/'+slot,{method:'PUT',body,signal});
}

export function AssetUpload({onClose,initialSlot,initialStore}:{initialStore?:string;onClose:()=>void;initialSlot?:BrandAnchorSlot}) {
  const {stores,user,currentStoreId,tenant}=useMerchantSession();
  const [store,setStore]=useState<string>(initialStore!==undefined?(initialStore||'BRAND_SHARED'):
    stores.length===1?stores[0]!.id:user?.role==='tenant_owner'?'BRAND_SHARED':currentStoreId??'');
  const [slot,setSlot]=useState<string>(initialSlot??'');
  const [items,setItems]=useState<Item[]>([]);
  const [online,setOnline]=useState(navigator.onLine);
  useEffect(()=>{
    const update=()=>setOnline(navigator.onLine);
    window.addEventListener('online',update);
    window.addEventListener('offline',update);
    return ()=>{window.removeEventListener('online',update);window.removeEventListener('offline',update);};
  },[]);
  const [busy,setBusy]=useState(false);
  const owner=user?.role==='tenant_owner';
  const trial=tenant?.planCode==='TRIAL';
  const controller=useRef(new AbortController());
  useEffect(()=>{
    const scope=new AbortController();
    controller.current=scope;
    return ()=>scope.abort();
  },[]);
  const blocked=!store || (!owner&&!currentStoreId);
  const estimate=useEstimate(items,online&&!blocked);
  const [consent,setConsent]=useState<{key:string;points:number;id:string}>();
  const key=items.map(i=>i.key).join('/');
  // 首批仅按首次展示的报价默认勾选，追加、替换或手动关闭后都要重新确认。
  const firstBatch=useRef<string | null>(null);
  useEffect(()=>{
    if(!key)return;
    firstBatch.current??=key;
    if(firstBatch.current!==key||!estimate)return;
    firstBatch.current='';
    if(estimate.quote?.affordable)setConsent({key,points:estimate.quote.points,id:crypto.randomUUID()});
  },[key,estimate]);
  const enabled=!!consent&&consent.key===key&&estimate?.quote?.affordable===true&&estimate.quote.points<=consent.points;
  function choose(files:File[]) {
    if(slot && files.length+items.length>5)return toast.error('槽位最多绑定 5 条');
    if(files.length+items.length>20) return toast.error('每批最多 20 个文件');
    for(const f of files) {
      const type=ASSET_MEDIA_FORMATS[f.type as keyof typeof ASSET_MEDIA_FORMATS];
      if(!type || !f.size || f.size>assetMediaLimits(type,trial).bytes) return toast.error('文件类型或大小超出限制');
    }
    setItems([...items,...files.map(file=>({key:crypto.randomUUID(),file,progress:0}))]);
  }
  async function submit() {
    const signal=controller.current.signal;
    const target:AssetTarget=store==='BRAND_SHARED'?{scope:store,storeId:null}:
      {scope:'STORE_ONLY',storeId:StoreIdSchema.parse(store)};
    setBusy(true);
    try {
      // 并发最多两项，防止多段视频同时解码耗尽临时空间。
      const queue=items.filter(i=>!i.assetId);
      const consume=async()=>{
        for(let item=queue.shift();item&&!signal.aborted&&navigator.onLine;item=queue.shift()) {
          item.error=undefined;
          try {await upload(item,target,signal,()=>setItems([...items]));}
          catch(error) {item.error=error instanceof Error?error.message:'上传失败';}
          if(!signal.aborted)setItems([...items]);
        }
      };
      await Promise.all([consume(),consume()]);
      if(signal.aborted || items.some(i=>!i.assetId))return;
      if(slot)await bind(slot as BrandAnchorSlot,target,items,signal);
      if(enabled&&consent){
        const list=items.map(i=>({assetId:i.assetId!,revision:1}));
        try{await beginUnderstanding(list,consent.points,consent.id,signal);}
        catch(error){
          if(signal.aborted)return;
          toast.error('素材已入库，'+(error instanceof Error?error.message:'请稍后查看理解状态'));
        }
      }
      onClose();
    } catch(error){if(!signal.aborted)toast.error(error instanceof Error?error.message:'上传失败');}
    finally {setBusy(false);}
  }

  return <Modal open title="上传创意素材" appearance="library" identity={<LibraryTitle upload/>}
    onOpenChange={open=>{if(!open)onClose();}} footer={<>
      <Text className="mr-auto" size="label" tone="muted">{enabled?'最多 '+consent?.points+' 积分':'0 积分'}</Text>
      <Button onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={!online||blocked||busy||!items.length} onClick={submit}>
        {busy?'上传中…':(enabled?'上传并理解（':'仅存储并上传（')+items.length+'）'}
      </Button></>}>
    <div className="grid gap-3">
      <LibraryDrop disabled={busy||blocked} choose={choose} trial={trial}/>
      <div aria-live="polite" className="library-queue grid">
        {items.map(item=><div key={item.key} data-valid={!item.error} className="grid gap-1">
          <div className="flex items-center gap-2">
            <Text truncate size="label">{item.file.name}</Text>
            <Text size="label" mono className="ml-auto">{(item.file.size/1024**2).toFixed(2)} MB</Text>
            {!item.assetId && <Button aria-label={'移除'+item.file.name} disabled={busy} variant="ghost" size="sm"
              onClick={()=>setItems(items.filter(i=>i!==item))}>×</Button>}
          </div>
          {item.error && <Text tone="danger" size="label">{item.error}</Text>}
          {busy && <Progress value={item.progress} aria-label={item.file.name+'上传进度'}/>}
        </div>)}
      </div>
      <div className="library-fields flex flex-wrap gap-4 [&>label]:flex-[1_1_205px]">
        {owner && stores.length>1 && <label>归属门店<SelectInput aria-label="归属门店" value={store}
          disabled={busy||!!initialSlot||items.some(i=>!!i.fileId)} onValueChange={setStore}
          options={[{value:'BRAND_SHARED',label:'全品牌通用'},...stores.map(s=>({value:s.id,label:s.name}))]}/></label>}
        {user?.role!=='store_operator' && <label>品牌视觉锚点 · 可选<SelectInput aria-label="品牌视觉锚点"
          value={slot} onValueChange={setSlot} disabled={busy||!!initialSlot}
          options={[{value:'',label:'暂不绑定（普通创意素材）'},...Object.entries(BRAND_ANCHOR_LABELS).map(([value,label])=>({value,label}))]}/></label>}
      </div>
      <AssetEstimate estimate={estimate} enabled={enabled}
        toggle={v=>setConsent(v&&estimate?.quote?{key,points:estimate.quote.points,id:crypto.randomUUID()}:undefined)}
        items={items} blocked={blocked} online={online} busy={busy}/>
    </div>
  </Modal>;
}
