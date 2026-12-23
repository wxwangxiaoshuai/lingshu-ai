import {useEffect,useState} from 'react';
import {Button,Modal,Text,TextInput,Checkbox,LocalFilePicker,FormField,Tabs,Surface,StatusBadge,SelectInput,toast} from '@lingshu/ui';
import {GEO_INDEX_STATE_LABELS,GEO_TEMPLATE_LABELS,type AssetUploadTicket,type AssetView,type GeoAnchorPageItemDto as Page,type GeoIndexState} from '@lingshu/shared';
import {merchantFetch} from '../../api-client';
import {geoApi} from '../../api/geo-api';
import {scrmApi,type ScrmChannelEntryDto} from '../scrm/scrm.api';

const ASSETS_BASE='/api/v1/merchant/assets';
const groups:Record<string,Record<string,string>>={
 basic:{storeName:'门店或品牌名称',mainBusiness:'主营业务',city:'服务城市',address:'详细地址',businessHours:'营业时间',headline:'封面标题',registration:'备案与资质'},
 proof:{serviceTitle:'项目名称',servicePrice:'价格',serviceDetail:'项目详情',team:'团队与资质',review:'口碑 / 服务案例',experience:'服务经验',served:'累计服务',delivery:'交付周期',satisfaction:'回访满意度'},
 contact:{contactPhone:'公开电话',benefit:'到店权益',giftCode:'咨询口令'}
};
const labels:Record<string,string>={...groups.basic,...groups.proof,...groups.contact,coverUrl:'封面图片',wecomQrUrl:'企业微信二维码',wecomKfUrl:'微信客服获客链接',faq:'常见问题',leadFormEnabled:'在线预约',noteEnabled:'咨询需求'};
type Draft=Record<string,unknown>;
function initial(p:Page):Draft{
 const c=p.conversionConfigJson??{};
 return {leadFormEnabled:c.leadFormEnabled!==false,noteEnabled:true,wecomQrUrl:c.wecomQrUrl??c.wechatQrUrl??'',wecomKfUrl:(c as {wecomKfUrl?:string}).wecomKfUrl??'',wecomChannelEntryId:(c as {wecomChannelEntryId?:string}).wecomChannelEntryId??'',contactPhone:c.phone??'',...p.draftSnapshotJson??p.publishedSnapshotJson};
}
function payload(p:Page,d:Draft,templateCode=p.templateCode){
 return {storeId:p.storeId,tenantSlug:p.tenantSlug,storeSlug:p.storeSlug,templateCode,city:String(d.city??''),draftSnapshot:d,expectedSnapshotVersion:p.snapshotVersion};
}
export function GeoPreview({page,draft=initial(page),template=page.templateCode}:{page:Page;draft?:Draft;template?:string}){
 const [html,set]=useState('');
 return <><Button variant="secondary" onClick={()=>void geoApi.preview(payload(page,draft,template)).then(r=>set(r.data)).catch(e=>toast.error(e.message))}>预览名片</Button>
 <Modal open={!!html} size="xl" title="访客视角 · 预览不收集线索" onOpenChange={()=>set('')}>
 <iframe sandbox="" title="官方品牌名片预览" className="w-full h-[65vh]" srcDoc={html}/>
 </Modal></>
}
async function compress(file:Blob,qr:boolean){
 const image=await createImageBitmap(file);
 const scale=Math.min(1,(qr?640:1440)/Math.max(image.width,image.height));
 const canvas=document.createElement('canvas');
 canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
 const ctx=canvas.getContext('2d')!;
 ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
 ctx.drawImage(image,0,0,canvas.width,canvas.height);image.close();
 for(const quality of [.9,.75,.55,.35]){
  const url=canvas.toDataURL('image/webp',quality);
  if(url.length<=180000)return url;
 }
 throw Error('图片过大');
}
async function uploadToLibrary(file:File,storeId:string|null):Promise<string|null>{
 const key=crypto.randomUUID();
 const target=storeId?{scope:'STORE_ONLY',storeId}:{scope:'BRAND_SHARED',storeId:null};
 const ticket=await merchantFetch<AssetUploadTicket>(ASSETS_BASE+'/presign',{
  method:'POST',
  body:JSON.stringify({idempotencyKey:key,fileName:file.name,mimeType:file.type,sizeBytes:file.size,understand:false,target}),
 });
 const putRes=await fetch(ticket.uploadUrl,{method:'PUT',headers:ticket.headers,body:file});
 if(!putRes.ok)throw Error('素材上传失败');
 const confirmed=await merchantFetch<{assetId:string}>(ASSETS_BASE+'/confirm',{
  method:'POST',
  body:JSON.stringify({idempotencyKey:key,fileId:ticket.fileId}),
 });
 return confirmed.assetId;
}
function AssetLibraryPickerModal({open,storeId,onClose,onPick}:{open:boolean;storeId:string|null;onClose:()=>void;onPick:(asset:AssetView)=>void}){
 const [items,setItems]=useState<AssetView[]>([]);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState('');
 useEffect(()=>{
  if(!open)return;
  const ctrl=new AbortController();
  setLoading(true);setError('');
  const qs=storeId?'&storeId='+encodeURIComponent(storeId):'';
  void merchantFetch<{items:AssetView[]}>(ASSETS_BASE+'?status=ACTIVE&mediaType=IMAGE&limit=24'+qs,{signal:ctrl.signal})
   .then(r=>{if(!ctrl.signal.aborted)setItems(r.items.filter(item=>!item.storeId||item.storeId===storeId));})
   .catch(()=>{if(!ctrl.signal.aborted)setError('加载素材库失败，请稍后重试');})
   .finally(()=>{if(!ctrl.signal.aborted)setLoading(false);});
  return ()=>ctrl.abort();
 },[open,storeId]);
 return <Modal open={open} onOpenChange={o=>{if(!o)onClose();}} title="从素材库选择图片" size="lg">
  <div className="flex flex-col gap-3">
   {loading&&<Text tone="muted">正在加载素材库…</Text>}
   {error&&<Text role="alert" tone="danger">{error}</Text>}
   {!loading&&!error&&!items.length&&<Text tone="muted">素材库暂无可用图片，可直接本地上传并同步入库。</Text>}
   <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
    {items.map(item=><Button key={item.id} variant="ghost" disabled={item.light==='BLOCKED'} className="grid h-auto w-full min-w-0 grid-cols-1 gap-1.5 p-2 text-left"
     onClick={()=>onPick(item)}>
     <img width={220} height={140} alt={item.title} loading="lazy" className="h-28 w-full object-cover" src={ASSETS_BASE+'/'+item.id+'/preview'}/>
     <Text size="label" weight="semibold" truncate>{item.title}</Text>
     <Text size="label" tone={item.light==='BLOCKED'?'danger':item.light==='WARNING'?'warning':item.light==='PASS'?'success':'muted'}>
      {item.light==='BLOCKED'?'违规拦截（不可选用）':item.light==='WARNING'?'建议优化':item.light==='PASS'?'合规通过':'未体检'}
     </Text>
    </Button>)}
   </div>
  </div>
 </Modal>;
}
function Media({label,value,assetId,storeId,qr,change}:{
 label:string;value:string;assetId?:string;storeId:string|null;qr:boolean;
 change:(url:string,nextAssetId?:string)=>void;
}){
 const [pickerOpen,setPickerOpen]=useState(false);
 const [syncLib,setSyncLib]=useState(true);
 const [busy,setBusy]=useState(false);
 async function handleLocalFile(f:File){
  setBusy(true);
  try{
   const url=await compress(f,qr);
   let savedId:string|undefined;
   if(syncLib){
    try{savedId=(await uploadToLibrary(f,storeId))??undefined;}
    catch{toast.warning('图片已用于名片，但同步存入素材库失败（请检查素材库容量或权限）');}
   }
   change(url,savedId);
  }catch{toast.error('无法处理图片，请更换尺寸较小的图片');}
  finally{setBusy(false);}
 }
 async function handlePickAsset(asset:AssetView){
  if(asset.light==='BLOCKED'){toast.error('该素材存在合规拦截风险，请先修改复检或选择其他素材');return;}
  setPickerOpen(false);setBusy(true);
  try{
   const res=await fetch(ASSETS_BASE+'/'+asset.id+'/preview',{credentials:'include'});
   if(!res.ok)throw Error('无法读取素材原件');
   const url=await compress(await res.blob(),qr);
   change(url,asset.id);
   toast.success('已选用素材库图片，发布名片后自动开启引用保护');
  }catch{toast.error('读取素材失败，请重试');}
  finally{setBusy(false);}
 }
 return <div className="flex flex-col gap-2">
  <div className="flex flex-wrap items-center gap-2">
   <Button variant="secondary" disabled={busy} onClick={()=>setPickerOpen(true)}>从素材库选择</Button>
   <Checkbox label="本地上传同步存入素材库" checked={syncLib} onCheckedChange={v=>setSyncLib(Boolean(v))}/>
   {assetId&&<StatusBadge tone="blue">已关联素材库（发布后防误删）</StatusBadge>}
  </div>
  <LocalFilePicker accept={['image/png','image/jpeg','image/webp']} label={label} hint="PNG / JPG / WebP · 5 MB 内，保存后随名片发布" onReject={toast.error} onSelect={f=>void handleLocalFile(f)}/>
  <TextInput aria-label={label+'地址'} placeholder="或填写 HTTPS 图片地址" value={value.startsWith('data:')?'':value} onChange={e=>change(e.target.value,undefined)}/>
  {value&&<><img width={240} height={144} className="object-contain h-36" src={value} referrerPolicy="no-referrer" alt={label}/><Button variant="ghost" onClick={()=>change('',undefined)}>移除图片</Button></>}
  <AssetLibraryPickerModal open={pickerOpen} storeId={storeId} onClose={()=>setPickerOpen(false)} onPick={a=>void handlePickAsset(a)}/>
 </div>;
}
type Props={page:Page;publish:boolean;edit:boolean;reload:()=>Promise<void>};
export function GeoAnchor({page:p,publish,edit,reload}:Props){
 const [mode,set]=useState(''),[tab,select]=useState('basic'),[d,update]=useState(initial(p)),[template,choose]=useState(p.templateCode),[busy,wait]=useState(false);
 const route=initial(p)._route as Partial<Page>|undefined;
 const [slug,path]=useState(route?.tenantSlug??p.tenantSlug),[branch,subpath]=useState((route?route.storeSlug:p.storeSlug)??'')
 const [scrmEntries,setScrmEntries]=useState<ScrmChannelEntryDto[]>([]);
 useEffect(()=>{
  if(mode==='edit'&&tab==='contact'){
   void scrmApi.listChannelEntries(p.storeId??undefined).then(r=>setScrmEntries(r.items.filter(e=>e.isEnabled))).catch(()=>undefined);
  }
 },[mode,tab,p.storeId]);
 const put=(key:string,value:unknown)=>update(prev=>({...prev,[key]:value}));
 const faq=Array.isArray(d.faq)?d.faq as {q:string;a:string}[]:[];
 const media=tab==='basic'?'coverUrl':'wecomQrUrl';
 const mediaAssetKey=tab==='basic'?'coverAssetId':'wecomQrAssetId';
 const view=initial(p);
 const live=p.indexState==='INDEXABLE'&&!p.adminForceOffline;
 async function submit(action:string){
 wait(true);
 try{
 if(action==='edit'){
 for(const k of ['coverUrl','wecomQrUrl'])if(d[k]&&!/^https:\/\/|^data:image\//i.test(String(d[k])))throw Error('请使用 HTTPS 图片地址');
 await geoApi.upsertAnchorPage(payload({...p,tenantSlug:slug,storeSlug:branch||null},d,template));toast.success('草稿已保存，请核对后发布');
 }else if(action==='sync'){await geoApi.settings(p.id,!p.autoRefreshOnCompliancePass);toast.success('同步设置已更新')}
 else{const r=await geoApi.publishAnchorPage(p.id,p.snapshotVersion);toast.info(r.data.indexState==='INDEXABLE'?'名片已上线':GEO_INDEX_STATE_LABELS[r.data.indexState as GeoIndexState])}
 set('');await reload()
 }catch(e){toast.error(e instanceof Error?e.message:'操作失败')}finally{wait(false)}
 }
 return <Surface padding="lg"><div className="flex flex-col gap-4">
 <div className="flex justify-between gap-3 flex-wrap"><Text size="body" className="tabular-nums">{String(initial(p).storeName||p.tenantSlug)} · V{p.snapshotVersion}</Text>
 <StatusBadge tone={live?'green':'orange'}>{p.adminForceOffline?'平台已下线':GEO_INDEX_STATE_LABELS[p.indexState as GeoIndexState]}</StatusBadge></div>
 {typeof view.coverUrl==='string'&&view.coverUrl&&<img width={640} height={208} referrerPolicy="no-referrer" alt="名片封面" src={view.coverUrl} className="w-full h-52 object-cover"/>}
 <Text tone="muted">{String(view.city??'')}　{String(view.address??'')}　{String(view.businessHours??'')}</Text>
 <Text>{String(view.mainBusiness??'')}</Text>
 <Text tone="muted" className="tabular-nums">{p.factsComplete?'四项资料齐全':'待补全名称、业务、地区及联系方式'}　·　{p.complianceState==='PASS'?'合规通过':p.complianceState==='REJECTED'?'未通过合规检查，请修订':'编辑并保存后检查合规'}　·　近 30 天抓取 {p.crawlerHits30d} 次</Text>
 <Text>名片带来的咨询</Text>
 <Text className="tabular-nums">累计打开企微码 {p.qrOpens??'—'} 次　/　拨号 {p.phoneClicks??'—'} 次　·　仅计意向</Text>
 {live&&p.publicUrl&&<a href={p.publicUrl} target="_blank" rel="noreferrer">{p.publicUrl} <span aria-hidden="true">↗</span></a>}
 {edit&&p.pendingDiffJson?.diff&&<Button variant="secondary" onClick={()=>{update(initial(p));set('edit');select('basic')}}>查看经营资料变更</Button>}
 <Checkbox disabled={!publish||busy} label="合规通过后自动同步经营资料" checked={p.autoRefreshOnCompliancePass} onCheckedChange={()=>void submit('sync')}/>
 <div className="flex flex-wrap gap-2"><GeoPreview page={p}/>{edit&&<Button variant="secondary" onClick={()=>{update(initial(p));choose(route?.templateCode??p.templateCode);path(route?.tenantSlug??p.tenantSlug);subpath((route?route.storeSlug:p.storeSlug)??'');select('basic');set('edit')}}>编辑资料</Button>}
 {publish&&<Button variant="primary" disabled={busy||p.adminForceOffline||!p.factsComplete||p.complianceState!=='PASS'} onClick={()=>set('publish')}>{live?'核对并更新':'确认上线'}</Button>}</div></div>
 <Modal open={!!mode} onOpenChange={o=>{if(!o&&!busy)set('')}} title={mode==='edit'?'编辑官方品牌名片':'核对公开内容'} size="lg" footer={<div className="flex gap-2 justify-end"><GeoPreview page={p} draft={mode==='edit'?d:initial(p)} template={mode==='edit'?template:p.templateCode}/><Button variant="primary" disabled={busy} onClick={()=>void submit(mode)}>{mode==='edit'?'保存草稿':'确认发布'}</Button></div>}>
 {mode==='edit'?<div className="flex flex-col gap-4">
 {Object.entries(p.pendingDiffJson?.diff??{}).map(([k,v])=><div key={k} className="flex items-center gap-2"><Text>{labels[k]??k}　{String(v.before??'—')} → {String(v.after??'—')}</Text><Button variant="secondary" onClick={()=>put(k,v.after)}>采用</Button></div>)}
 <Tabs ariaLabel="名片编辑" value={tab} onChange={select} items={[{label:'基本资料',value:'basic'},{label:'信任背书',value:'proof'},{label:'转化组件',value:'contact'}]}/>
 {tab==='basic'&&<div className="flex flex-col gap-2"><Text>访问路径 · 上线后原地址自动跳转</Text><div className="flex gap-2"><TextInput aria-label="企业路径" value={slug} onChange={e=>path(e.target.value)}/><TextInput aria-label="门店路径" placeholder="门店路径（可选）" value={branch} onChange={e=>subpath(e.target.value)}/></div></div>}
 {tab==='basic'&&<SelectInput aria-label="行业模板" value={template} onValueChange={choose} options={Object.entries(GEO_TEMPLATE_LABELS).map(([value,label])=>({value,label}))}/>}
 <div className="grid gap-3 sm:grid-cols-2">{Object.entries(groups[tab]!).map(([k,label])=><FormField key={k} id={'geo-'+k} label={label}>{field=><TextInput {...field} value={String(d[k]??'')} onChange={e=>put(k,e.target.value)}/>}</FormField>)}</div>
 {tab==='proof'?<>{faq.map((item,i)=><div key={i} className="flex gap-2">{(['q','a'] as const).map(k=><TextInput key={k} aria-label={k==='q'?'问题':'回答'} placeholder={k==='q'?'问题':'回答'} value={item[k]} onChange={e=>put('faq',faq.map((a,j)=>i===j?{...a,[k]:e.target.value}:a))}/>)}<Button variant="ghost" onClick={()=>put('faq',faq.filter((_,j)=>i!==j))}>移除</Button></div>)}<Button variant="secondary" onClick={()=>put('faq',[...faq,{q:'',a:''}])}>添加常见问题</Button></>:<Media key={media} label={labels[media]!} value={String(d[media]??'')} assetId={typeof d[mediaAssetKey]==='string'?String(d[mediaAssetKey]):undefined} storeId={p.storeId} qr={tab==='contact'} change={(v,aid)=>update(prev=>({...prev,[media]:v,[mediaAssetKey]:aid??null}))}/>}
 {tab==='contact'&&scrmEntries.length>0&&<FormField id="geo-wecom-entry" label="挂载私域活码或微信客服入口（可选）">{field=><SelectInput {...field} value={String(d.wecomChannelEntryId||'__NONE__')} onValueChange={v=>{
  if(v==='__NONE__'){update(prev=>({...prev,wecomChannelEntryId:undefined,wecomKfUrl:''}));return;}
  const found=scrmEntries.find(e=>e.id===v);
  if(found){update(prev=>({...prev,wecomChannelEntryId:found.id,...(found.qrCodeUrl?{wecomQrUrl:found.qrCodeUrl}:{}),...(found.kfUrl?{wecomKfUrl:found.kfUrl}:{})}));}
 }} options={[{value:'__NONE__',label:'手动配置二维码/电话'},...scrmEntries.map(e=>({value:e.id,label:`${e.name}（${e.entryType==='KF_LINK'?'微信客服':'好友活码'}）`}))]}/>}</FormField>}
 {tab==='contact'&&<>{['leadFormEnabled','noteEnabled'].map(k=><Checkbox key={k} label={labels[k]} checked={d[k]!==false} onCheckedChange={v=>put(k,v)}/>)}</>}
 </div>:<div className="flex flex-col gap-3"><Text tone="muted">当前线上 → 待发布版本 · 发布前重新检查合规与套餐额度</Text>
 {route&&<Text>路径 /{p.tenantSlug}/{p.storeSlug} → /{route.tenantSlug}/{route.storeSlug}　模板 {GEO_TEMPLATE_LABELS[(route.templateCode??p.templateCode) as keyof typeof GEO_TEMPLATE_LABELS]}</Text>}
 {Object.entries(labels).map(([k,l])=>{
 const old=p.publishedSnapshotJson?.[k],next=initial(p)[k];
 const show=(v:unknown)=>!v&&v!==false?'—':typeof v==='boolean'?v?'开启':'关闭':k.endsWith('Url')?<img width={160} height={96} alt={l} src={String(v)} className="h-24 object-contain" referrerPolicy="no-referrer"/>:Array.isArray(v)?v.map(entry=>typeof entry==='object'&&entry&&'q' in entry?`${String((entry as {q?:unknown}).q??'')}：${String((entry as {a?:unknown}).a??'')}`:String(entry)).join('；')||'—':typeof v==='string'?v:String(v);
 return JSON.stringify(old)!==JSON.stringify(next)&&<div key={k} className="grid grid-cols-3 gap-2 break-all"><Text>{l}</Text><Text tone="muted">{show(old)}</Text><Text>{show(next)}</Text></div>
 })}</div>}
 </Modal></Surface>
}
