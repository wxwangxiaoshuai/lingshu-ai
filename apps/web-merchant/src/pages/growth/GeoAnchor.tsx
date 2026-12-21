import {useState} from 'react';
import {Button,Modal,Text,TextInput,Checkbox,LocalFilePicker,FormField,Tabs,Surface,StatusBadge,SelectInput,toast} from '@lingshu/ui';
import {GEO_INDEX_STATE_LABELS,GEO_TEMPLATE_LABELS,type GeoAnchorPageItemDto as Page,type GeoIndexState} from '@lingshu/shared';
import {geoApi} from '../../api/geo-api';

const groups:Record<string,Record<string,string>>={
 basic:{storeName:'门店或品牌名称',mainBusiness:'主营业务',city:'服务城市',address:'详细地址',businessHours:'营业时间',headline:'封面标题',registration:'备案与资质'},
 proof:{serviceTitle:'项目名称',servicePrice:'价格',serviceDetail:'项目详情',team:'团队与资质',review:'口碑 / 服务案例',experience:'服务经验',served:'累计服务',delivery:'交付周期',satisfaction:'回访满意度'},
 contact:{contactPhone:'公开电话',benefit:'到店权益',giftCode:'咨询口令'}
};
const labels:Record<string,string>={...groups.basic,...groups.proof,...groups.contact,coverUrl:'封面图片',wecomQrUrl:'企业微信二维码',faq:'常见问题',leadFormEnabled:'在线预约',noteEnabled:'咨询需求'};
type Draft=Record<string,unknown>;
function initial(p:Page):Draft{
 const c=p.conversionConfigJson??{};
 return {leadFormEnabled:c.leadFormEnabled!==false,noteEnabled:true,wecomQrUrl:c.wecomQrUrl??c.wechatQrUrl??'',contactPhone:c.phone??'',...p.draftSnapshotJson??p.publishedSnapshotJson};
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
async function compress(file:File,qr:boolean){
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
function Media({label,value,qr,change}:{label:string;value:string;qr:boolean;change:(v:string)=>void}){
 return <div className="flex flex-col gap-2">
 <LocalFilePicker accept={['image/png','image/jpeg','image/webp']} label={label} hint="PNG / JPG / WebP · 5 MB 内，保存后随名片发布" onReject={toast.error} onSelect={f=>void compress(f,qr).then(change).catch(()=>toast.error('无法处理图片，请更换尺寸较小的图片'))}/>
 <TextInput aria-label={label+'地址'} placeholder="或填写 HTTPS 图片地址" value={value.startsWith('data:')?'':value} onChange={e=>change(e.target.value)}/>
 {value&&<><img className="object-contain h-36" src={value} referrerPolicy="no-referrer" alt={label}/><Button variant="ghost" onClick={()=>change('')}>移除图片</Button></>}
 </div>
}
type Props={page:Page;publish:boolean;edit:boolean;reload:()=>Promise<void>};
export function GeoAnchor({page:p,publish,edit,reload}:Props){
 const [mode,set]=useState(''),[tab,select]=useState('basic'),[d,update]=useState(initial(p)),[template,choose]=useState(p.templateCode),[busy,wait]=useState(false);
 const route=initial(p)._route as Partial<Page>|undefined;
 const [slug,path]=useState(route?.tenantSlug??p.tenantSlug),[branch,subpath]=useState((route?route.storeSlug:p.storeSlug)??'')
 const put=(key:string,value:unknown)=>update(prev=>({...prev,[key]:value}));
 const faq=Array.isArray(d.faq)?d.faq as {q:string;a:string}[]:[];
 const media=tab==='basic'?'coverUrl':'wecomQrUrl';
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
 <div className="flex justify-between gap-3 flex-wrap"><Text size="body">{String(initial(p).storeName||p.tenantSlug)} · V{p.snapshotVersion}</Text>
 <StatusBadge tone={live?'green':'orange'}>{p.adminForceOffline?'平台已下线':GEO_INDEX_STATE_LABELS[p.indexState as GeoIndexState]}</StatusBadge></div>
 {typeof view.coverUrl==='string'&&view.coverUrl&&<img referrerPolicy="no-referrer" alt="名片封面" src={view.coverUrl} className="w-full h-52 object-cover"/>}
 <Text tone="muted">{String(view.city??'')}　{String(view.address??'')}　{String(view.businessHours??'')}</Text>
 <Text>{String(view.mainBusiness??'')}</Text>
 <Text tone="muted">{p.factsComplete?'四项资料齐全':'待补全名称、业务、地区及联系方式'}　·　{p.complianceState==='PASS'?'合规通过':p.complianceState==='REJECTED'?'未通过合规检查，请修订':'编辑并保存后检查合规'}　·　近 30 天抓取 {p.crawlerHits30d} 次</Text>
 <Text>名片带来的咨询</Text>
 <Text>累计打开企微码 {p.qrOpens??'—'} 次　/　拨号 {p.phoneClicks??'—'} 次　·　仅计意向</Text>
 {live&&p.publicUrl&&<a href={p.publicUrl} target="_blank" rel="noreferrer">{p.publicUrl} ↗</a>}
 {edit&&p.pendingDiffJson?.diff&&<Button variant="secondary" onClick={()=>{update(initial(p));set('edit');select('basic')}}>查看经营资料变更</Button>}
 <Checkbox disabled={!publish||busy} label="合规通过后自动同步经营资料" checked={p.autoRefreshOnCompliancePass} onCheckedChange={()=>void submit('sync')}/>
 <div className="flex flex-wrap gap-2"><GeoPreview page={p}/>{edit&&<Button variant="secondary" onClick={()=>{update(initial(p));choose(route?.templateCode??p.templateCode);path(route?.tenantSlug??p.tenantSlug);subpath((route?route.storeSlug:p.storeSlug)??'');select('basic');set('edit')}}>编辑资料</Button>}
 {publish&&<Button disabled={busy||p.adminForceOffline||!p.factsComplete||p.complianceState!=='PASS'} onClick={()=>set('publish')}>{live?'核对并更新':'确认上线'}</Button>}</div></div>
 <Modal open={!!mode} onOpenChange={o=>{if(!o&&!busy)set('')}} title={mode==='edit'?'编辑官方品牌名片':'核对公开内容'} size="lg" footer={<div className="flex gap-2 justify-end"><GeoPreview page={p} draft={mode==='edit'?d:initial(p)} template={mode==='edit'?template:p.templateCode}/><Button disabled={busy} onClick={()=>void submit(mode)}>{mode==='edit'?'保存草稿':'确认发布'}</Button></div>}>
 {mode==='edit'?<div className="flex flex-col gap-4">
 {Object.entries(p.pendingDiffJson?.diff??{}).map(([k,v])=><div key={k} className="flex items-center gap-2"><Text>{labels[k]??k}　{String(v.before??'—')} → {String(v.after??'—')}</Text><Button variant="secondary" onClick={()=>put(k,v.after)}>采用</Button></div>)}
 <Tabs ariaLabel="名片编辑" value={tab} onChange={select} items={[{label:'基本资料',value:'basic'},{label:'信任背书',value:'proof'},{label:'转化组件',value:'contact'}]}/>
 {tab==='basic'&&<div className="flex flex-col gap-2"><Text>访问路径 · 上线后原地址自动跳转</Text><div className="flex gap-2"><TextInput aria-label="企业路径" value={slug} onChange={e=>path(e.target.value)}/><TextInput aria-label="门店路径" placeholder="门店路径（可选）" value={branch} onChange={e=>subpath(e.target.value)}/></div></div>}
 {tab==='basic'&&<SelectInput aria-label="行业模板" value={template} onValueChange={choose} options={Object.entries(GEO_TEMPLATE_LABELS).map(([value,label])=>({value,label}))}/>}
 <div className="grid gap-3 sm:grid-cols-2">{Object.entries(groups[tab]!).map(([k,label])=><FormField key={k} id={'geo-'+k} label={label}>{field=><TextInput {...field} value={String(d[k]??'')} onChange={e=>put(k,e.target.value)}/>}</FormField>)}</div>
 {tab==='proof'?<>{faq.map((item,i)=><div key={i} className="flex gap-2">{(['q','a'] as const).map(k=><TextInput key={k} aria-label={k==='q'?'问题':'回答'} placeholder={k==='q'?'问题':'回答'} value={item[k]} onChange={e=>put('faq',faq.map((a,j)=>i===j?{...a,[k]:e.target.value}:a))}/>)}<Button variant="ghost" onClick={()=>put('faq',faq.filter((_,j)=>i!==j))}>移除</Button></div>)}<Button variant="secondary" onClick={()=>put('faq',[...faq,{q:'',a:''}])}>添加常见问题</Button></>:<Media key={media} label={labels[media]!} value={String(d[media]??'')} qr={tab==='contact'} change={v=>put(media,v)}/>}
 {tab==='contact'&&<>{['leadFormEnabled','noteEnabled'].map(k=><Checkbox key={k} label={labels[k]} checked={d[k]!==false} onCheckedChange={v=>put(k,v)}/>)}</>}
 </div>:<div className="flex flex-col gap-3"><Text tone="muted">当前线上 → 待发布版本 · 发布前重新检查合规与套餐额度</Text>
 {route&&<Text>路径 /{p.tenantSlug}/{p.storeSlug} → /{route.tenantSlug}/{route.storeSlug}　模板 {GEO_TEMPLATE_LABELS[(route.templateCode??p.templateCode) as keyof typeof GEO_TEMPLATE_LABELS]}</Text>}
 {Object.entries(labels).map(([k,l])=>{
 const old=p.publishedSnapshotJson?.[k],next=initial(p)[k];
 const show=(v:unknown)=>!v&&v!==false?'—':typeof v==='boolean'?v?'开启':'关闭':k.endsWith('Url')?<img alt={l} src={String(v)} className="h-24 object-contain" referrerPolicy="no-referrer"/>:typeof v==='string'?v:JSON.stringify(v);
 return JSON.stringify(old)!==JSON.stringify(next)&&<div key={k} className="grid grid-cols-3 gap-2 break-all"><Text>{l}</Text><Text tone="muted">{show(old)}</Text><Text>{show(next)}</Text></div>
 })}</div>}
 </Modal></Surface>
}
