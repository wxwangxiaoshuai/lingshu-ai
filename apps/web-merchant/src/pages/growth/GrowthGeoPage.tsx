import {useCallback,useEffect,useState,useRef} from 'react'
import {useNavigate,useSearchParams} from 'react-router'
import {hasPermission} from '@lingshu/shared/permissions'
import {Button,Modal,MetricCapsule,PageContainer,Heading,Text,TextInput,FormField,Tabs,SelectInput,TopBanner,toast} from '@lingshu/ui'
import {geoApi} from '../../api/geo-api'
import {useMerchantReadOnly,useMerchantSession} from '../../session/merchant-session'
import {GeoSearch} from './GeoSearch'
import {GeoAnchor,GeoPreview} from './GeoAnchor'
import {GeoContent} from './GeoContent'

async function fetchData(id:string|undefined,days:string,model:string){
 const [ov,kw,pages,content,maps]=await Promise.all([geoApi.getOverview(id,days,model),geoApi.listKeywords(),geoApi.listAnchorPages(),geoApi.listSyndicate(),geoApi.listPoiAudits()])
 const terms=kw.data.filter(t=>!id||!t.storeId||t.storeId===id)
 const ids=new Set(terms.map(k=>k.id))
 return {r:ov.data,terms,all:pages.data,anchors:pages.data.filter(p=>!id||p.storeId===id),items:content.data.filter(i=>ids.has(i.keywordId)),audits:maps.data.filter(a=>!id||a.storeId===id)}
}
const money=(n:number)=>(n/100).toLocaleString('zh-CN',{style:'currency',currency:'CNY'})
export function GrowthGeoPage(){
 const {currentStoreId}=useMerchantSession()
 return <Workspace key={currentStoreId}/>
}
function Workspace(){
 const {currentStoreId,stores,setCurrentStoreId,user}=useMerchantSession()
 const readOnly=useMerchantReadOnly()
 const id=currentStoreId??undefined,edit=!readOnly&&!!user&&hasPermission(user.role,'content.generate'),publish=!readOnly&&!!user&&hasPermission(user.role,'content.publish')
 const [params,route]=useSearchParams(),go=useNavigate()
 const tab=params.get('tab')==='anchors'?'anchors':['syndicate','poi'].includes(params.get('tab')??'')?'syndicate':'keywords'
 const [days,period]=useState('30'),[model,attribute]=useState('FIRST_TOUCH'),[seed,choose]=useState(''),[modal,set]=useState(''),[busy,wait]=useState(false)
 const [data,show]=useState<Awaited<ReturnType<typeof fetchData>>>(),[error,fail]=useState(''),seq=useRef(0)
 const [fields,write]=useState({storeName:stores.find(s=>s.id===id)?.name??'',city:stores.find(s=>s.id===id)?.city??'',mainBusiness:''})
 const reload=useCallback(async()=>{
 const stamp=++seq.current
 try{const next=await fetchData(id,days,model);if(stamp===seq.current){show(next);fail('')}}
 catch(e){if(stamp===seq.current)fail(e instanceof Error?e.message:'加载失败')}
 },[id,days,model])
 useEffect(()=>{void reload();return ()=>{seq.current++}},[reload])
 const r=data?.r
 async function diagnose(){
 wait(true)
 try{
 const result=await geoApi.coldStartDiagnose({storeId:id,...r?.profileReady?{}:fields})
 toast.info(!result.data.validCount?'名片与搜索词已准备好，云端没有有效结果，本次不计费。请检查检索服务后重试。':result.data.upgradeHint||'搜索词与名片已生成，请查看各引擎存证');set('');route({tab:'keywords'});await reload()
 }catch(e){toast.error(e instanceof Error?e.message:'首诊失败')}finally{wait(false)}
 }
 const start=()=>r?.profileReady?void diagnose():set('diagnose')
 return <PageContainer><div className="flex flex-col gap-5">
 {r?.downgradeGraceDeadlineAt&&<TopBanner appearance="credit" tone="warn" message={'套餐降级，请于 '+new Date(r.downgradeGraceDeadlineAt).toLocaleDateString()+' 前选择保留的主力门店'} action={user?.role==='tenant_owner'?<Button variant="link" onClick={()=>set('retain')}>选择保留门店</Button>:undefined}/>}
 <div className="flex flex-wrap items-center gap-3"><Heading level={1} size="heading" className="flex-1">AI 搜索获客</Heading>
 {stores.length>1&&<div><SelectInput aria-label="切换门店" value={id} options={stores.map(s=>({value:s.id,label:s.name}))} onValueChange={v=>{const store=stores.find(s=>s.id===v);if(store)setCurrentStoreId(store.id)}}/></div>}
 <Button variant="ghost" onClick={()=>void reload()}>刷新</Button>
 {data?.anchors[0]&&<GeoPreview page={data.anchors[0]}/>}
 {edit&&<Button disabled={busy} onClick={start}>{busy?'诊断中…':'发起 AI 搜店首诊'}</Button>}</div>
 {data?.anchors.filter(p=>p.adminForceOffline).map(p=><TopBanner key={p.id} appearance="credit" tone="warn" message={'平台已暂停名片公开访问 · '+(p.adminOfflineReason||'请联系平台复核')}/>)}
 {error&&<Text role="alert">{error}</Text>}
 {r&&data?<><div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
 <MetricCapsule highlight onClick={()=>route({tab:'keywords'})} label="品牌 AI 提及率" value={r.recentProbes.some(p=>p.status==='SUCCEEDED'&&Date.parse(p.createdAt)>=Date.now()-Number(days)*86400000)?r.mentionRatePct+'%':'—'} subText={'近 '+days+' 天 · 仅统计有效结果'}/>
 <MetricCapsule onClick={()=>route({tab:'anchors'})} label="近 30 天 AI 抓取" value={String(r.crawlerHits30d)} subText={`已收录 ${r.indexedAnchorCount} / ${r.maxIndexedStores} 家门店`}/>
 <MetricCapsule label={'近 '+days+' 天归因获客线索'} value={String(r.geoLeadsCount)} subText="查看线索中心 ↗" onClick={()=>go('/crm')}/>
 <MetricCapsule label={'近 '+days+' 天归因成交金额'} value={r.geoWonDealAmountCents===null?'—':money(r.geoWonDealAmountCents)} subText={r.allowFullRoiFunnel?'查看词级漏斗 ↗':'升级全能增长小队解锁'} onClick={()=>set('roi')}/>
 </div>
 <Tabs ariaLabel="AI 搜索获客" value={tab} onChange={v=>route({tab:v})} items={[{value:'keywords',label:'AI 搜店诊断与搜索词'},{value:'anchors',label:'官方品牌名片页'},{value:'syndicate',label:'内容分发与地图核查'}]}/>
 {tab==='keywords'?<GeoSearch items={data.terms} report={r} edit={edit} storeId={id} desktop={!!user&&hasPermission(user.role,'desktop.operate')} reload={reload} diagnose={start} compose={v=>{choose(v);route({tab:'syndicate'})}}/>:
 tab==='anchors'?data.anchors.length?data.anchors.map(p=><GeoAnchor key={p.id+p.snapshotVersion} page={p} edit={edit} publish={publish} reload={reload}/>):<Text>完成首次搜店诊断后，即可编辑并预览本店名片。</Text>:
 <GeoContent trial={r.planCode==='TRIAL'} terms={data.terms.filter(k=>k.status==='ACTIVE')} items={data.items} audits={data.audits} storeId={id} seed={seed} edit={edit} publish={publish} reload={reload}/>}
 <Modal open={modal==='roi'} title="搜索词成交归因" onOpenChange={()=>set('')} size="lg">
 <div className="flex flex-col gap-4"><div className="flex gap-3"><SelectInput aria-label="归因周期" options={['7','30','90'].map(value=>({value,label:'近 '+value+' 天'}))} value={days} onValueChange={period}/><SelectInput aria-label="归因模型" disabled={!r.allowFullRoiFunnel} value={model} onValueChange={attribute} options={[{label:'首次触达',value:'FIRST_TOUCH'},{label:'末次触达',value:'LAST_TOUCH'}]}/></div>
 {r.keywordRoiRows.length?r.keywordRoiRows.map(row=><div key={row.groupKey} className="flex flex-wrap justify-between gap-3"><Text>{row.groupKey}</Text><Text>{row.totalCount} 线索 → {row.qualifiedCount} 有效 → {row.wonCount} 成交　{money(row.totalDealAmountCents)}</Text></div>):<Text>{r.allowFullRoiFunnel?'当前周期暂无归因记录':'本套餐仅统计名片直接留资，升级后可查看词级成交。'}</Text>}</div></Modal>
 <Modal open={modal==='retain'} title="确认保留此门店，其他名片将停止收录" onOpenChange={()=>set('')}>{data.all.filter(p=>p.storeId&&p.indexState==='INDEXABLE').map(p=><Button key={p.id} onClick={()=>void geoApi.retainDowngradeStore(p.storeId!).then(()=>{set('');void reload()}).catch(e=>toast.error(e.message))}>{String(p.publishedSnapshotJson?.storeName||p.storeSlug)}</Button>)}</Modal></>:!error&&<Text>正在读取门店数据…</Text>}
 <Modal open={modal==='diagnose'} title="发起 AI 搜店首诊" onOpenChange={()=>set('')} footer={<Button disabled={busy||Object.values(fields).some(s=>!s.trim())} onClick={()=>void diagnose()}>开始首诊</Button>}>
 <div className="flex flex-col gap-3">{(Object.keys(fields) as (keyof typeof fields)[]).map((k,i)=><FormField key={k} id={'geo-'+k} label={['门店或品牌名称','所在城市','主营业务'][i]!}>{f=><TextInput {...f} value={fields[k]} onChange={e=>write({...fields,[k]:e.target.value})}/>}</FormField>)}</div></Modal>
 </div></PageContainer>
}
