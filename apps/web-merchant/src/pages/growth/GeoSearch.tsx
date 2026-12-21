import {useState} from 'react'
import {Button,Text,TextInput,Modal,Surface,StatusBadge,SelectInput,toast} from '@lingshu/ui'
import {GEO_KEYWORD_CATEGORY_LABELS as categories,GEO_PROBE_ENGINE_LABELS as engines,type GeoProbeEngine,type GeoKeywordCategory,type GeoOverviewDto,type GeoKeywordItemDto as Term,type GeoProbeEvidenceDto} from '@lingshu/shared'
import {previewUploadedFile} from '../../api/file-api'
import {geoApi} from '../../api/geo-api'
type Props={items:Term[];report:GeoOverviewDto;storeId?:string;edit:boolean;desktop:boolean;reload:()=>Promise<void>;compose:(id:string)=>void;diagnose:()=>void}
export function GeoSearch({items,report:r,storeId,edit,desktop,reload,compose,diagnose}:Props){
 const [selected,pick]=useState<Term>(),[mode,set]=useState(''),[word,write]=useState(''),[names,change]=useState(''),[category,choose]=useState('GENERAL');
 const [shot,image]=useState('')
 const [busy,wait]=useState(false),[proof,show]=useState<GeoProbeEvidenceDto>(),[archive,toggle]=useState(false)
 function open(action:string,item?:Term){
 pick(item);set(action);write(action==='淘汰搜索词'?'':item?.keyword??'');change(item?.competitorNames.join('、')??'');choose(item?.category??'GENERAL')
 }
 async function submit(){
 wait(true)
 try{
 const body={keyword:word.trim(),category,competitorNames:names.split(/[，、,]/).map(s=>s.trim()).filter(Boolean)}
 if(mode==='淘汰搜索词'&&selected)await geoApi.eliminate(selected.id,word.trim()||undefined)
 else if(mode==='发起探测'&&selected)await geoApi.probe(selected.id,category)
 else if(selected)await geoApi.edit(selected.id,body)
 else await geoApi.createKeyword({...body,storeId})
 toast.success(mode==='发起探测'?'已提交探测，请刷新查看最新存证':'搜索词已更新');set('');await reload()
 }catch(e){toast.error(e instanceof Error?e.message:'操作失败')}finally{wait(false)}
 }
 const rows=items.filter(k=>k.status===(archive?'ARCHIVED':'ACTIVE'))
 return <Surface padding="lg"><div className="flex flex-col gap-4"><div className="flex gap-2 flex-wrap items-center">
 <Text className="flex-1">搜索词 {r.activeKeywordCount} / {r.maxIntentKeywords}　·　本月桌面探测 {r.monthlyProbeUsed} / {r.monthlyProbeLimit} 词次</Text>
 <Button variant="ghost" onClick={()=>toggle(!archive)}>{archive?'返回监测':'已淘汰'}</Button>
 {edit&&<Button variant="secondary" onClick={()=>open('新增搜索词')}>新增搜索词</Button>}</div>
 {!rows.length&&<div className="flex flex-col gap-3 py-8 items-center"><Text tone="muted">{archive?'暂无淘汰记录':'顾客会怎样搜索你的门店？先从一次搜店诊断开始。'}</Text>{edit&&!archive&&<Button onClick={diagnose}>立即首诊</Button>}</div>}
 <div className="flex flex-col gap-2">{rows.map(k=><div key={k.id} className="grid items-center gap-3 py-4 xl:grid-cols-[1fr_1.6fr_auto]">
 <div className="flex flex-col gap-1"><Text>{k.keyword}</Text><Text size="label" tone="muted">{categories[k.category as GeoKeywordCategory]}　{k.competitorNames.join(' · ')}</Text></div>
 <div className="flex flex-wrap gap-1">{Object.entries(engines).map(([engine,label])=>{
 const hit=r.recentProbes.find(v=>v.keywordId===k.id&&v.engine===engine)
 return <Button key={engine} variant="ghost" size="sm" disabled={!hit} onClick={()=>hit&&void geoApi.getProbeEvidence(hit.id).then(a=>show(a.data)).catch(e=>toast.error(e.message))}>{label} {hit?hit.status==='FAILED'?'失败':hit.status!=='SUCCEEDED'?'探测中':hit.brandRank?'#'+hit.brandRank:hit.brandMentioned?'提及':'未提及':'—'}</Button>
 })}</div>
 {!archive&&edit&&<div className="flex flex-wrap gap-1">{['编辑','淘汰搜索词','发起探测'].map(action=><Button key={action} variant="ghost" size="sm" onClick={()=>{open(action,k);if(action==='发起探测')choose('CLOUD_LIGHT')}}>{action}</Button>)}<Button size="sm" variant="secondary" onClick={()=>compose(k.id)}>起草</Button></div>}
 </div>)}</div></div>
 <Modal open={!!mode} title={mode} onOpenChange={()=>set('')} footer={<Button disabled={busy} onClick={()=>void submit()}>确认{mode}</Button>}>
 <div className="flex flex-col gap-3">{mode==='发起探测'?<><Text>{word}</Text><SelectInput aria-label="探测方式" value={category} onValueChange={choose} options={[{label:'云端快检 · 5 积分 / 词',value:'CLOUD_LIGHT'},...desktop?[{label:'桌面实测 · 三引擎共 1 词次 · 0 积分',value:'DESKTOP_REAL'}]:[]]}/></>:<>
 <TextInput aria-label="搜索词" value={word} onChange={e=>write(e.target.value)} placeholder={mode==='淘汰搜索词'?'替补词（留空则只归档）':'输入顾客会搜索的问题'}/>
 {mode!=='淘汰搜索词'&&<><SelectInput aria-label="意图分类" options={Object.entries(categories).map(([value,label])=>({value,label}))} value={category} onValueChange={choose}/><TextInput aria-label="竞品" placeholder="竞品名称，用顿号分隔，最多 10 个" value={names} onChange={e=>change(e.target.value)}/></>}</>}</div></Modal>
 <Modal open={!!proof} onOpenChange={()=>{show(undefined);image('')}} title="搜店存证">{proof&&<div className="flex flex-col gap-3"><Text>{engines[proof.engine as GeoProbeEngine]} · {new Date(proof.updatedAt).toLocaleString()}</Text><StatusBadge tone={proof.brandMentioned?'green':'orange'}>{proof.status!=='SUCCEEDED'?'尚未取得有效结果':proof.brandMentioned?'已提及':'未提及'}</StatusBadge><Text>{proof.answerSummary}</Text>{proof.screenshotCosKey?.startsWith('file:')&&<Button variant="secondary" onClick={()=>void previewUploadedFile(proof.screenshotCosKey!.slice(5)).then(image).catch(()=>toast.error('无法读取存证图片'))}>查看截图</Button>}{shot&&<img src={shot} alt="原始搜店截图"/>}<Text tone="muted">引用来源　{proof.citedDomains.join('、')||'暂无'}</Text><Text>提及竞品　{proof.competitorsMentioned?.join('、')||'暂无'}</Text>{proof.citedUrlsJson?.filter(l=>/^https?:\/\//i.test(l.url)).map((l,i)=><a href={l.url} key={i} rel="noreferrer" target="_blank">{l.title||l.domain} ↗</a>)}</div>}</Modal>
 </Surface>
}
