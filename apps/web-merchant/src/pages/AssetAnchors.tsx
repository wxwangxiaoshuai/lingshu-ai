import {useEffect,useState} from 'react';
import {BRAND_ANCHOR_LABELS,type AssetAnchorView,type AssetView,type CursorResult} from '@lingshu/shared';
import {Button,Heading,LibraryAnchor,Modal,SelectInput,Text,toast} from '@lingshu/ui';
import {merchantFetch} from '../api-client';
import {useMerchantSession,useMerchantReadOnly} from '../session/merchant-session';

const base='/api/v1/merchant/assets';
interface Props {
  version:number;
  store:string;
  selected?:string;
  select:(slot:string,store:string)=>void;
  upload:(slot:AssetAnchorView['slot'],store:string)=>void;
  refresh:()=>void;
}

export function AssetAnchors({store,version,selected,select,upload,refresh}:Props) {
  const {stores,currentStoreId,user}=useMerchantSession();
  const [slots,setSlots]=useState<AssetAnchorView[]>([]);
  const [editing,setEditing]=useState<AssetAnchorView>();
  const [collapsed,setCollapsed]=useState(false);
  const manage=!useMerchantReadOnly()&&(user?.role==='tenant_owner' || (user?.role==='store_manager' && !!store && store===currentStoreId));
  useEffect(()=>{
    const request=new AbortController();
    setSlots([]);
    void merchantFetch<AssetAnchorView[]>(base+'/anchors'+(store?'?storeId='+store:''),{signal:request.signal})
      .then(data=>{if(!request.signal.aborted)setSlots(data);})
      .catch(()=>{if(!request.signal.aborted)toast.error('锚点加载失败');});
    return ()=>request.abort();
  },[store,version]);
  const active=slots.find(s=>s.slot===selected);
  const fallback=slots.find(s=>s.fallback&&s.items[0]?.light==='UNCHECKED');
  const [showResult,setShowResult]=useState('');
  return <>
    {fallback?.fallback&&<section className="library-anchors flex flex-wrap items-center gap-3" aria-live="polite">
      <Text weight="semibold">{showResult===fallback.fallback.id?'AI 选用全品牌素材「'+fallback.fallback.title+'」，本店原主视觉仍保留。':
        fallback.items[0]?.title+' · 未体检，AI 暂不使用。本店暂无其他可用素材，已回退至全品牌'+BRAND_ANCHOR_LABELS[fallback.slot]+'。'}</Text>
      <Button disabled={showResult===fallback.fallback.id} onClick={()=>setShowResult(fallback.fallback!.id)}>查看取材结果</Button>
    </section>}
    <section className="library-anchors mt-4"  aria-label="品牌视觉锚点">
    <div className="flex flex-wrap items-center gap-2">
      <Heading size="section">品牌视觉锚点</Heading>
      <Text size="label" tone="muted">已配置 {slots.filter(s=>s.items.length).length} / 7 · AI 创作优先使用</Text>
      {stores.length>1 && <SelectInput controlSize="md" aria-label="锚点范围" className="ml-auto w-auto"
        options={[{value:'',label:'全品牌默认锚点'},...stores.filter(s=>user?.role==='tenant_owner'||s.id===currentStoreId)
          .map(s=>({value:s.id,label:s.name+'（本店覆写）'}))]} value={store}
        onValueChange={s=>select('',s)}/>}
      <Text size="label" tone="muted" className="max-lg:hidden">点击已配锚点筛选画廊 · 点击空槽快速补齐</Text>
      <Button variant="ghost" size="sm" aria-expanded={!collapsed} onClick={()=>setCollapsed(!collapsed)}>{collapsed?'展开':'收起'}</Button>
    </div>
    {!collapsed && <div className="mt-3 flex overflow-x-auto gap-2.5 max-[1120px]:[&>div]:min-w-[136px] min-[1121px]:grid min-[1121px]:grid-cols-7">
      {slots.map(s=>{
        const main=s.items[0];
        return <LibraryAnchor key={s.slot} label={BRAND_ANCHOR_LABELS[s.slot]} title={main?.title}
          selected={selected===s.slot} manage={manage} onManage={()=>setEditing(s)}
          onClick={()=>main?select(selected===s.slot?'':s.slot,store):setEditing(s)}
          preview={main && main.mediaType!=='AUDIO'?base+'/'+main.id+'/preview'+(main.mediaType==='VIDEO'?'?cover=1':''):undefined}/>;
      })}
    </div>}
    {active&&<div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
      <div className="library-anchor-filter">已按锚点筛选 <strong>{BRAND_ANCHOR_LABELS[active.slot]}</strong>
        <Button variant="ghost" size="sm" onClick={()=>select('',store)}>清除</Button>
      </div>
      {manage&&<Button size="sm" onClick={()=>setEditing(active)}>管理锚点</Button>}
    </div>}
    {editing && <AnchorEditor slot={editing} store={store} close={()=>setEditing(undefined)}
      upload={()=>{setEditing(undefined);upload(editing.slot,store);}} refresh={refresh}/>}
  </section></>;
}

function AnchorEditor({slot,store,close,upload,refresh}:{
  slot:AssetAnchorView;store:string;close:()=>void;upload:()=>void;refresh:()=>void;
}) {
  const [items,setItems]=useState(slot.items);
  const [choices,setChoices]=useState<readonly AssetView[]>([]);
  const [busy,setBusy]=useState(false);
  const [cursor,setCursor]=useState<string|null>();
  async function choose() {
    setBusy(true);
    try {
      const page=await merchantFetch<CursorResult<AssetView>>(base+'?limit=100'+(store?'&storeId='+store:'')+(cursor?'&cursor='+encodeURIComponent(cursor):''));
      setCursor(page.nextCursor);
      setChoices([...choices,...page.items.filter(a=>a.light!=='BLOCKED' && (!a.storeId||a.storeId===store))]);
    } catch {toast.error('候选素材加载失败');}finally{setBusy(false);}
  }
  async function save() {
    setBusy(true);
    try {
      const target=store?{scope:'STORE_ONLY',storeId:store}:{scope:'BRAND_SHARED',storeId:null};
      const body=JSON.stringify({idempotencyKey:crypto.randomUUID(),target,revision:slot.revision,
        items:items.map(a=>({assetId:a.id,revision:a.revision}))});
      await merchantFetch(base+'/anchors/'+slot.slot,{method:'PUT',body});
      close();refresh();
    } catch {toast.error('锚点保存失败，请刷新后重试');}
    finally {setBusy(false);}
  }
  return <Modal appearance="library" open title={(slot.items.length?'管理锚点：':'补充锚点：')+BRAND_ANCHOR_LABELS[slot.slot]}
    onOpenChange={v=>{if(!v)close();}} footer={<Button disabled={busy} variant="primary" onClick={save}>完成</Button>}>
    <div className="grid gap-3">
      <Text>已绑定 {items.length} / 5 · 首条为主视觉</Text>
      {items.map((item,i)=><div key={item.id} className="flex items-center gap-2">
        <Text truncate>{item.title}</Text>
        {item.light==='UNCHECKED' && <Text size="label">未体检 · AI 暂不使用</Text>}
        {i>0 && <Button onClick={()=>setItems([item,...items.filter(a=>a!==item)])}>设为主视觉</Button>}
        <Button onClick={()=>setItems(items.filter(a=>a!==item))}>移出</Button>
      </div>)}
      {cursor!==null&&<Button disabled={busy||items.length>=5} onClick={choose}>{cursor?'加载更多':'从已有素材中挑选'}</Button>}
      {cursor===null&&!choices.length&&<Text role="status">暂无可绑定素材</Text>}
      <Button disabled={busy} onClick={upload}>＋ 上传素材</Button>
      {choices.filter(a=>!items.some(i=>i.id===a.id)).map(a=>
        <Button key={a.id} disabled={items.length>=5} onClick={()=>setItems([...items,a])}>{a.title}</Button>)}
    </div>
  </Modal>;
}
