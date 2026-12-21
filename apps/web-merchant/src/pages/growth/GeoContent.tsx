import {useEffect,useState} from 'react'
import {Button,Text,TextInput,Textarea,Modal,Surface,StatusBadge,SelectInput,toast} from '@lingshu/ui'
import {GEO_SYNDICATE_CHANNEL_LABELS as channels,GEO_POI_PLATFORM_LABELS as platforms,type GeoPoiPlatform,type GeoSyndicateChannel,type GeoSyndicateItemDto as Item,type GeoKeywordItemDto,type GeoPoiAuditItemDto} from '@lingshu/shared'
import {geoApi} from '../../api/geo-api'
const states:Record<string,string>={PUBLISHED:'已发布',DRAFT:'草稿',APPROVED:'待回填',PENDING_APPROVAL:'待审核',FAILED:'失败',DISPATCHING:'桌面处理中',DRAFT_SAVED:'已存草稿箱',NEED_HUMAN:'需人工操作',CANCELLED:'已取消'}
type Props={trial:boolean;terms:GeoKeywordItemDto[];items:Item[];audits:GeoPoiAuditItemDto[];storeId?:string;seed:string;edit:boolean;publish:boolean;reload:()=>Promise<void>}
export function GeoContent({trial,terms,items,audits,storeId,seed,edit,publish,reload}:Props){
 const [kw,pick]=useState(seed||terms[0]?.id||''),[chosen,choose]=useState(['ZHIHU']),[code,setCode]=useState(''),[item,open]=useState<Item>(),[title,set]=useState(''),[body,write]=useState(''),[url,link]=useState(''),[mode,switchMode]=useState(''),[busy,wait]=useState(false)
 function review(i:Item){open(i);set(i.title);write(i.bodyMarkdown);link(i.publishedUrl??'');switchMode(i.channel==='WECHAT_MP'?'WECHAT_DRAFT_ONLY':i.publishMode)}
 async function act(fn:()=>Promise<unknown>,msg:string){
 wait(true)
 try{await fn();toast.success(msg);open(undefined);await reload()}catch(e){toast.error(e instanceof Error?e.message:'操作失败')}finally{wait(false)}
 }
 const manual=item?.channel==='MANUAL_PACK'
 return <div className="grid gap-4 xl:grid-cols-[3fr_2fr]"><Surface padding="lg"><div className="flex flex-col gap-4">
 <Text>内容分发　·　{items.length} 篇</Text>
 {edit&&<><SelectInput aria-label="目标搜索词" value={kw} placeholder="请先添加搜索词" options={terms.map(t=>({value:t.id,label:t.keyword}))} onValueChange={pick}/>
 <div className="flex flex-wrap gap-2">{Object.entries(channels).map(([key,label])=><Button key={key} variant={chosen.includes(key)?'primary':'secondary'} onClick={()=>choose(chosen.includes(key)?chosen.filter(x=>x!==key):[...chosen,key])}>{label}</Button>)}</div>
 <TextInput aria-label="渠道归因口令" value={code} placeholder="归因口令（可选）" onChange={e=>setCode(e.target.value)}/>
 {chosen.includes('MANUAL_PACK')&&<Text tone="muted">头条、小红书、搜狐、抖音等平台请复制图文并手动回填链接。</Text>}
 <Button disabled={busy||!kw||!chosen.length||trial&&chosen.length>1} onClick={()=>void act(async()=>{
 const pending=[...chosen]
 for(const channel of chosen){
 await geoApi.generateSyndicate({keywordId:kw,channel,softAttributionCode:code.trim()||undefined,idempotencyKey:crypto.randomUUID()})
 pending.shift();choose([...pending])
 }
 choose(chosen)
 },'稿件已生成，请核对后分发')}>生成稿件 · {trial?'体验版限单篇':chosen.length+' 篇'}</Button></>}
 <div className="divide-y">{items.map(i=><div key={i.id} className="flex gap-3 items-center py-4"><div className="flex-1 flex flex-col gap-1"><Text>{i.title}</Text><Text size="label" tone="muted">{channels[i.channel as GeoSyndicateChannel]} · {i.complianceState==='PASS'?'合规通过':'需修订'}</Text></div><StatusBadge tone={i.publishStatus==='PUBLISHED'?'green':'orange'}>{states[i.publishStatus]}</StatusBadge><Button variant="secondary" size="sm" onClick={()=>review(i)}>查看稿件</Button></div>)}</div>
 </div></Surface>
 <Surface padding="lg"><div className="flex flex-col gap-4"><Text>地图信息核查</Text><Text tone="muted">对照官方资料，逐个平台确认公开信息是否一致。</Text>
 {edit&&<Button variant="secondary" disabled={busy||!storeId} onClick={()=>void act(()=>geoApi.runPoiAudits(storeId),'已更新核查清单')}>发起四平台体检</Button>}
 {Object.entries(platforms).map(([key,label])=>{
 const a=audits.find(a=>a.platform===key as GeoPoiPlatform)
 return <div className="flex flex-col gap-2" key={key}><div className="flex justify-between"><Text>{label}</Text><Text tone="muted">{!a?'未体检':a.auditStatus==='CONSISTENT'?'已核对':'待人工核对'}</Text></div>
 {a&&<><Text size="label" tone="muted">{a.fixCopyPack}</Text><div className="flex gap-2"><Button variant="ghost" size="sm" onClick={()=>void navigator.clipboard.writeText(a.fixCopyPack??'').then(()=>toast.success('已复制')).catch(()=>toast.error('请手动复制'))}>复制修正文案</Button>
 {edit&&a.auditStatus!=='CONSISTENT'&&<Button variant="secondary" size="sm" disabled={busy} onClick={()=>void act(()=>geoApi.resolvePoiAudit(a.id),'核对完成')}>已核对一致</Button>}</div></>}</div>
 })}</div></Surface>
 <Modal size="lg" open={!!item} onOpenChange={()=>open(undefined)} title="稿件审核与发布">
 {item&&<div className="flex flex-col gap-3"><Text>{channels[item.channel as GeoSyndicateChannel]}　·　{states[item.publishStatus]}　{item.softAttributionCode}</Text>
 <TextInput aria-label="稿件标题" value={title} onChange={e=>set(e.target.value)}/><Textarea aria-label="正文" rows={10} value={body} onChange={e=>write(e.target.value)}/>
 {item.channel==='WECHAT_MP'&&<><SelectInput aria-label="公众号发布方式" value={mode} onValueChange={switchMode} options={[{value:'WECHAT_DRAFT_ONLY',label:'仅存草稿箱'},{value:'WECHAT_MASS_SEND',label:'正式群发 · 每日一次，需管理员扫码'}]}/>
 {item.desktopExecutionId&&publish&&['DISPATCHING','NEED_HUMAN'].includes(item.publishStatus)&&<PublicationCode id={item.desktopExecutionId} finish={()=>{open(undefined);void reload()}}/>}</>}
 {publish&&!['PUBLISHED','DISPATCHING','APPROVED'].includes(item.publishStatus)&&<Button disabled={busy} onClick={()=>void act(()=>geoApi.publish(item.id,{editedTitle:title,editedBodyMarkdown:body,publishMode:mode}),manual?'已核准，可复制并回填':'已提交桌面端，请等待执行结果')}>{manual?'审核图文包':mode==='WECHAT_MASS_SEND'?'确认向全部关注者群发':mode==='WECHAT_DRAFT_ONLY'?'确认存入草稿箱':'确认发布'}</Button>}
 {item.complianceState==='PASS'&&<Button variant="secondary" onClick={()=>void navigator.clipboard.writeText(item.title+'\n'+item.bodyMarkdown).then(()=>toast.success('已复制已审核版本')).catch(()=>toast.error('复制失败'))}>复制已审核图文</Button>}
 {item.publishedUrl&&/^https?:\/\//i.test(item.publishedUrl)&&<a rel="noreferrer" target="_blank" href={item.publishedUrl}>查看已发布内容 ↗</a>}
 {publish&&['PUBLISHED','APPROVED','DRAFT_SAVED','NEED_HUMAN'].includes(item.publishStatus)&&item.complianceState==='PASS'&&<div className="flex gap-2"><TextInput aria-label="发布链接" placeholder="https://…" value={url} onChange={e=>link(e.target.value)}/><Button variant="secondary" disabled={busy||!/^https?:\/\//i.test(url)} onClick={()=>void act(()=>geoApi.submitBacklink(item.id,url),'已回填链接')}>回填链接</Button></div>}</div>}
 </Modal></div>
}

function PublicationCode({id,finish}:{id:string;finish:()=>void}){
 const [code,set]=useState<{downloadUrl:string;expiresAtIso:string}|null>(null)
 const [locked,lock]=useState(false)
 useEffect(()=>{
 let current=true
 const load=async()=>{
 try{
 const result=await geoApi.publicationCode(id)
 if(current)set(result.data)
 }catch{if(current)set(null)}
 }
 void load()
 const timer=setInterval(()=>void load(),5000)
 return ()=>{current=false;clearInterval(timer)}
 },[id])
 return <div className="flex flex-col gap-3">
 {code&&Date.parse(code.expiresAtIso)>Date.now()?<><img className="object-contain h-52" referrerPolicy="no-referrer" alt="公众号管理员本次群发确认码" src={code.downloadUrl}/><Text>扫码后请在桌面端继续。有效至 {new Date(code.expiresAtIso).toLocaleTimeString()}</Text></>:<Text>暂无有效群发确认码。请检查桌面端任务，登录验证需在本机完成。</Text>}
 <div className="flex gap-2">
 <Button disabled={locked} variant="secondary" onClick={()=>{lock(true);void geoApi.refreshVerifyMedia(id).then(()=>toast.info('已请求重新获取验证码')).catch(e=>toast.error(e.message));setTimeout(()=>lock(false),15000)}}>刷新验证码</Button>
 <Button variant="danger" onClick={()=>void geoApi.cancel(id).then(finish).catch(e=>toast.error(e.message))}>取消发布</Button></div></div>
}
