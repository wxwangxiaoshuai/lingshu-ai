import {createPortal} from 'react-dom';
import {AssetBatchBar} from './AssetBatchBar';
import { AssetActions } from './AssetActions';
import { AssetAnchors } from './AssetAnchors';
import { AssetUpload } from './AssetUpload';
import { DesktopSyncCapsuleModal, type MerchantDesktopSyncOverview } from './DesktopSyncCapsuleModal';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  hasPermission, BrandAnchorSlotSchema, AssetIdSchema, type BrandAnchorSlot, type AssetQuota, type AssetView, type CursorResult,
} from '@lingshu/shared';
import {
  Checkbox, Button, Heading, LibraryTitle, LibraryCapacity, LibraryCard, SegmentedControl, SelectInput, Text, TextInput,
} from '@lingshu/ui';
import { merchantFetch } from '../api-client';
import {useMerchantSession,useMerchantReadOnly} from '../session/merchant-session';

const base = '/api/v1/merchant/assets';
const tabs = [
  {value:'ACTIVE',label:'全部素材'}, {value:'ARCHIVED_REF',label:'归档保护'}, {value:'TRASHED',label:'回收站'},
];
const filters = {
  mediaType:{'':'全部类型',IMAGE:'图片',VIDEO:'视频',AUDIO:'音频'},
  shotRole:{'':'全部镜头角色',HOOK:'钩子吸睛',PAIN_POINT:'痛点场景',DEMO:'产品展示',PROOF:'信任背书',CTA:'行动号召',GENERAL:'通用画面'},
  aspectRatio:{'':'全部画幅','1:1':'1:1','3:4':'3:4','4:3':'4:3','9:16':'9:16','16:9':'16:9'},
  compliance:{'':'全部合规状态',PASS:'合规通过',WARNING:'建议优化',BLOCKED:'违规拦截',UNCHECKED:'未体检'},
  source:{'':'全部来源',WEB_UPLOAD:'网页上传',DESKTOP_SYNC:'桌面同步',CHAT_UPLOAD:'对话入库',OPEN_MEDIA:'AI 生成',WORKFLOW_OUTPUT:'业务成片'},
  sort:{latest:'按最新上传',usage:'按使用最多',leads:'按线索贡献最高'},
};

export function AssetsPage() {
  const {user,tenant,currentStoreId} = useMerchantSession();
  return <Library key={[tenant?.id,useMerchantReadOnly(),user?.id,user?.role,currentStoreId].join('/')}/>;
}

function useAssets(query:string) {
  const [page,setPage] = useState<CursorResult<AssetView>&{keywordOnly?:boolean}>();
  const [cursor,setCursor] = useState('');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(true);
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setBusy(true);
    setError('');
    const timer = setTimeout(()=>{
      const path = base+'?'+query+(cursor?'&cursor='+encodeURIComponent(cursor):'');
      void merchantFetch<CursorResult<AssetView>>(path,{signal:controller.signal}).then(result=>{
        if (controller.signal.aborted) return;
        setPage(old=>cursor && old ? {...result,items:[...old.items,...result.items]} : result);
      }).catch(()=>{
        if (!controller.signal.aborted) setError('素材加载失败，请重试');
      }).finally(()=>{if (!controller.signal.aborted) setBusy(false);});
    },200);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[query,cursor,retry]);
  return {page,error,busy,load:()=>setCursor(page?.nextCursor ?? ''),retry:()=>setRetry(x=>x+1)};
}

function Gallery({query,open,refresh,notices}:{notices:HTMLDivElement|null;refresh:()=>void;query:string;open:(asset:AssetView)=>void}) {
  const frozen=useMerchantReadOnly();
  const {user,currentStoreId}=useMerchantSession();
  const [items,setItems]=useState<AssetView[]>([]);
  const {page,error,busy,load,retry} = useAssets(query);
  const recovering=page?.items.find(item=>item.recovering);
  const failed=page?.items.find(item=>item.mediaType==='AUDIO'&&item.status==='ACTIVE'&&item.analysis==='FAILED');
  return <section aria-label="素材画廊"  aria-busy={busy} className="mt-4 grid gap-4">
    {notices&&createPortal(<>
    {recovering&&<div className="library-anchors mb-4 flex flex-wrap items-center gap-2" role="status">
      <Text weight="semibold">{recovering.title} · 正在恢复分析结果，请勿重复提交</Text><Button disabled>恢复中</Button>
    </div>}
    {failed&&<div className="library-anchors mb-4 flex flex-wrap items-center gap-2" role="status">
      <Text weight="semibold">{failed.title} · 音频分析失败，未扣积分</Text>
      <Button onClick={()=>open(failed)}>{frozen?'查看详情':'查看并重试分析'}</Button>
    </div>}
    </>,notices)}
    <div className="grid grid-cols-1 gap-library-grid min-[561px]:grid-cols-2 lg:grid-cols-4">
      {page?.items.map(asset=>{
        const canManage=!frozen&&(user?.role==='tenant_owner'||
          (user?.role==='store_manager'&&!!currentStoreId&&asset.storeId===currentStoreId));
        const checked=items.includes(asset);
        return <div key={asset.id} className="group relative min-w-0">
          <LibraryCard asset={asset} url={base+'/'+asset.id+'/preview'} onOpen={()=>open(asset)}/>
          {canManage&&asset.status!=='ACTIVE'&&<AssetActions asset={asset} done={refresh} compact/>}
          {canManage&&asset.status==='ACTIVE'&&<Checkbox aria-label={'选择'+asset.title} checked={checked} disabled={!checked&&items.length>=20}
            className={'absolute left-3 top-3 '+(checked?'':'opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100')}
            onCheckedChange={on=>setItems(on?[...items,asset]:items.filter(a=>a!==asset))}/>}
        </div>;
      })}
    </div>
    <div role="status" className="flex items-center justify-center gap-2">
      {page?.keywordOnly&&<Text tone="muted">语义检索暂不可用，仅显示关键词匹配</Text>}
      {error && <><Text tone="danger">{error}</Text><Button onClick={retry}>重试</Button></>}
      {busy && <Text tone="muted">正在加载素材…</Text>}
      {!busy && !error && !page?.items.length && <Text tone="muted">暂无符合条件的素材</Text>}
      {!busy && !error && page?.hasMore && <Button onClick={load}>加载更多</Button>}
    </div>
    {!!items.length&&<AssetBatchBar items={items} clear={()=>setItems([])} refresh={refresh}/> }
  </section>;
}

function Library() {
  const {user,stores,currentStoreId} = useMerchantSession();
  const navigate=useNavigate();
  const [params,setParams] = useSearchParams();
  const [upload,setUpload]=useState<{slot?:BrandAnchorSlot;store?:string}>();
  const [notices,setNotices]=useState<HTMLDivElement|null>(null);
  const [version,setVersion]=useState(0);
  const [quota,setQuota] = useState<AssetQuota>();
  const [criteria,setCriteria] = useState<Record<string,string>>(()=>{
    const anchorSlot=BrandAnchorSlotSchema.safeParse(params.get('anchorSlot')).data;
    const initial:Record<string,string>={};
    if(anchorSlot)initial.anchorSlot=anchorSlot;
    const sourceParam=params.get('source');
    if(sourceParam && Object.hasOwn(filters.source, sourceParam)) initial.source=sourceParam;
    return initial;
  });
  const [desktopOverview, setDesktopOverview] = useState<MerchantDesktopSyncOverview | null>(null);
  // 锚点和画廊共用归属，跨标签重新挂载不能将门店编辑误写为品牌默认。
  const anchorStore=stores.length===1?stores[0]!.id:user?.role==='tenant_owner'?criteria.storeId??'':currentStoreId??'';
  const [asset,setAsset] = useState<AssetView>();
  const [message,setMessage] = useState('');
  const trigger = useRef<HTMLElement|null>(null);
  const id = params.get('assetId');
  const choices = user?.role==='store_operator' ? tabs.slice(0,2) : tabs;
  const status = choices.find(t=>t.value===params.get('tab'))?.value ?? 'ACTIVE';
  const missing=user?.role!=='tenant_owner'&&!currentStoreId;
  const empty=status==='ACTIVE'&&quota?.counts?.ACTIVE===0&&!Object.keys(criteria).length;
  const full=!!quota&&quota.usedBytes>=quota.quotaBytes;
  const frozen=useMerchantReadOnly();
  const canUpload=!frozen&&!!quota&&!full&&!missing;
  const query = new URLSearchParams({...criteria,status}).toString();
  useEffect(()=>{
    const controller = new AbortController();
    void merchantFetch<AssetQuota>(base+'/quota',{signal:controller.signal})
      .then(setQuota).catch(()=>{if (!controller.signal.aborted) setMessage('无法获取素材容量');});
    void merchantFetch<MerchantDesktopSyncOverview>('/api/v1/merchant/desktop/asset-folders',{signal:controller.signal})
      .then(setDesktopOverview).catch(()=>{/* 未配置桌面端时保持空态 */});
    return ()=>controller.abort();
  },[version]);
  useEffect(()=>{
    setAsset(undefined);
    if (!id) return;
    const controller = new AbortController();
    if (AssetIdSchema.safeParse(id).success) {
      void merchantFetch<AssetView>(base+'/'+encodeURIComponent(id),{signal:controller.signal})
        .then(result=>{if(!controller.signal.aborted)setAsset(result);})
        .catch(()=>{if(!controller.signal.aborted)setMessage('素材不可用');});
    }
    return ()=>controller.abort();
  },[id]);
  function change(field:string,value:string) {
    const next = {...criteria};
    if (value) next[field]=value;
    else delete next[field];
    setCriteria(next);
  }
  return <div className="library-page mx-auto w-full max-w-[1536px] px-library-inset py-library-block">
    <header className="flex flex-wrap items-center justify-between gap-4 pb-library-heading">
      <div className="flex flex-wrap items-center gap-4">
        <Heading level={1} size="metric">素材库</Heading>
        <SegmentedControl aria-label="素材状态" value={status} options={choices.map(t=>({...t,label:t.label+' '+(quota?.counts?.[t.value as keyof NonNullable<AssetQuota['counts']>]??'')}))}
          onValueChange={tab=>setParams({tab})}/>
      </div>
      <div className="flex items-center gap-4">
        {quota && <LibraryCapacity quota={quota}/>}
        <DesktopSyncCapsuleModal
          overview={desktopOverview}
          onGoDesktopSettings={() => navigate('/settings/desktop')}
          onSyncTriggered={() => setVersion((v) => v + 1)}
        />
        {!empty && <Button variant="primary" disabled={!canUpload}
          onClick={()=>setUpload({})}>＋ 上传素材</Button>}
      </div>
    </header>
    <div ref={setNotices}/>
    {missing&&<Text role="status" tone="warning">账号尚未关联门店，请联系老板关联后再上传。</Text>}
    {quota&&quota.usedBytes>=quota.quotaBytes*0.85&&<div className="flex flex-wrap items-center gap-3 py-2">
      <Text role="status" tone={full?'danger':'warning'}>{full?'素材容量已满，暂时无法新增。':'素材容量即将用完。'}
        回收站占用 {(quota.trashedBytes/1024**3).toFixed(2)} GB，归档保护占用 {(quota.archivedBytes/1024**3).toFixed(2)} GB。
      </Text>
      {user?.role!=='store_operator'&&<Button size="sm" onClick={()=>setParams({tab:'TRASHED'})}>清理回收站</Button>}
      {user&&hasPermission(user.role,'billing.view')&&<Button size="sm" onClick={()=>navigate('/settings/billing')}>升级套餐</Button>}
    </div>}
    {frozen&&<Text role="status" tone="warning">企业已冻结，素材库仅可浏览和下载</Text>}
    {message && <Text role="alert" tone="danger">{message}</Text>}
    {status==='ACTIVE' && (!empty||params.get('view')==='anchors') && <AssetAnchors store={anchorStore} version={version} selected={criteria.anchorSlot} upload={(slot,store)=>canUpload?setUpload({slot,store}):setMessage('当前无法新增素材，请检查门店及容量')}
      refresh={()=>setVersion(v=>v+1)} select={(slot,store)=>{
        const next={...criteria};
        if(slot) next.anchorSlot=slot;else delete next.anchorSlot;
        delete next.scope;
        if(store) next.storeId=store;else delete next.storeId;
        setCriteria(next);
      }}/>}
    {!empty&&<section aria-label="筛选素材" className="library-filters mt-5 flex flex-wrap items-center gap-library-filter">
      <TextInput type="search" name="q" autoComplete="off" aria-label="搜索素材" className="library-search"
        prefixIcon={<Text weight="semibold" tone="brand">✦ AI 搜索</Text>}
        suffix={<Button variant="ghost" size="sm" onClick={()=>setCriteria({})}>重置</Button>}
        placeholder="描述你想找的画面、声音或用途…" value={criteria.q ?? ''} onChange={e=>change('q',e.target.value)}/>
      {Object.entries(filters).map(([key,labels])=><SelectInput key={key} controlSize="md"
        aria-label={key==='sort'?'排序':Object.values(labels)[0]} value={criteria[key] ?? (key==='sort'?'latest':'')}
        options={Object.entries(labels).map(([value,label])=>({value,label}))}
        onValueChange={value=>change(key,value)} className={key==='sort'?'order-last ml-auto w-auto':'w-auto'}/>)}
      {stores.length>1 && user?.role==='tenant_owner' && <SelectInput aria-label="门店" controlSize="md" className="w-auto"
        options={[{value:'',label:'全部门店与全品牌'},{value:'BRAND_SHARED',label:'全品牌通用'},...stores.map(s=>({value:s.id,label:s.name}))]}
        value={criteria.storeId ?? criteria.scope ?? ''} onValueChange={value=>{
          const next={...criteria};
          delete next.storeId;
          delete next.anchorSlot;
          delete next.scope;
          if(value==='BRAND_SHARED')next.scope=value;
          else if(value){next.storeId=value;next.scope='STORE_ONLY';}
          setCriteria(next);
        }}/>}
    </section>}
    {upload && <AssetUpload initialSlot={upload.slot} initialStore={upload.store} onClose={()=>{setUpload(undefined);setVersion(v=>v+1);}}/>}
    {empty?<div className="flex flex-col items-center gap-2.5 px-6 py-14 text-center">
      <LibraryTitle upload={false} iconOnly/>
      <Heading size="section">暂无创意素材</Heading>
      <Text tone="muted" className="max-w-[420px]">上传门店实拍、产品视频或口播音频，供 AI 创作复用。</Text>
      <Button variant="primary" disabled={!canUpload} onClick={()=>setUpload({})}>＋ 上传素材</Button>
    </div>:<Gallery notices={notices} refresh={()=>setVersion(v=>v+1)} key={query+version} query={query} open={item=>{
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setParams({tab:status,assetId:item.id});
    }}/>}
    {asset && asset.id===id && <AssetActions key={asset.id} asset={asset}
      close={()=>{setParams({tab:status});requestAnimationFrame(()=>trigger.current?.focus());}}
      done={()=>{setParams({tab:status});setVersion(v=>v+1);}}/>}
  </div>;
}
