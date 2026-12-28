import {useState} from 'react';
import type {AssetId,AssetPickerCardProps,AssetUnderstandCardProps} from '@lingshu/shared';
import {Text} from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { A2uiMetaBar } from './a2ui-card-chrome.js';
import {LiquidSurfaceFrame,LiquidActionButton} from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

function AssetPickerCardInner({items,readonlyMode}:AssetPickerCardProps & {readonlyMode?:boolean}) {
  const [selected,setSelected]=useState<AssetId[]>([]);
  const selectedIds=items.filter(item=>selected.includes(item.assetId)).map(item=>item.assetId);
  return <LiquidSurfaceFrame title="素材库精选推荐（已自动过滤未通过体检的素材）" state="interactive"
    headerExtra={<Text role="status" size="label" tone="brand">已选 {selectedIds.length} / {items.length} 条</Text>}
    footerActions={<>
      <LiquidActionButton variant="secondary" className="mr-auto" label="打开素材库查看全部" action={{kind:'INSPECT_NAV',target:{routePath:'/assets'}}}/>
      <LiquidActionButton variant="primary" label={'使用选中素材继续生成（'+selectedIds.length+'）'} disabled={readonlyMode||!selectedIds.length}
        action={{kind:'AGENT_CONTINUE',actionName:'assets_continue',readableIntent:'请用我选中的素材继续创作',
          formValues:{selectedIds}}}/>
    </>}>
    <div className="a2ui-asset-grid">
      {items.map(({assetId,title,mediaType,light,aspectRatio,durationMs,leads})=>{
        const checked=selectedIds.includes(assetId);
        const seconds=Math.floor((durationMs??0)/1000);
        const time=[Math.floor(seconds/60),seconds%60].map(v=>String(v).padStart(2,'0')).join(':');
        const info=[aspectRatio,durationMs?time:mediaType==='IMAGE'?'图片':'',leads!=null?leads+' 条线索':''];
        const isWarning=light==='WARNING';
        return <div key={assetId} className={checked ? 'a2ui-asset-item a2ui-asset-item-on' : 'a2ui-asset-item'} data-selected={checked}>
          <div className="relative aspect-[2.16] overflow-hidden rounded-lg bg-surface-subtle">
            {mediaType!=='AUDIO'?<img width={260} height={120} alt="" loading="lazy" className="size-full object-cover"
              src={'/api/v1/merchant/assets/'+assetId+'/preview'+(mediaType==='VIDEO'?'?cover=1':'')}/>:
              <div className="grid h-full place-items-center">音频</div>}
            <LiquidActionButton label="预览" aria-label={'预览'+title} className="absolute right-2 top-2 z-10"
              action={{kind:'INSPECT_NAV',target:{modalKind:'media_preview',source:'asset',refId:assetId}}}/>
          </div>
          <LiquidActionButton label={title} aria-label={'选择'+title} aria-pressed={checked} disabled={readonlyMode}
            className="library-choice-title" variant="ghost" action={{kind:'LOCAL_UI',op:'toggle'}}
            onSuccess={()=>setSelected(checked?selectedIds.filter(id=>id!==assetId):[...selectedIds,assetId])}/>
          <Text size="label" tone="muted" mono truncate>{info.filter(Boolean).join(' · ')}</Text>
          <Text size="label" tone={isWarning?'warning':'success'}>{isWarning?'建议优化':'合规通过'}</Text>
        </div>;
      })}
    </div>
  </LiquidSurfaceFrame>;
}

const progress={STORED_ONLY:'仅存储',FAILED:'理解失败',QUEUED:'已排队',PROCESSING:'AI 理解中…',READY:'理解完成'};
const lights={PASS:'合规通过',BLOCKED:'违规拦截',WARNING:'建议优化',UNCHECKED:'未体检'};
function AssetUnderstandCardInner({id,title,revision,analysis,light,readonlyMode}:AssetUnderstandCardProps&{readonlyMode?:boolean}) {
  const [queued,setQueued]=useState<number>();
  const [errMsg,setErrMsg]=useState('');
  const state=queued===revision?'QUEUED':analysis;
  return <LiquidSurfaceFrame title="已存入素材库" state="interactive" footerActions={<>
    <LiquidActionButton variant="secondary" className="mr-auto" label="在素材库查看"
      action={{kind:'INSPECT_NAV',target:{routePath:'/assets?assetId='+id}}}/>
    {(state==='STORED_ONLY'||state==='FAILED')&&<LiquidActionButton variant="primary" disabled={readonlyMode}
      label={state==='FAILED'?'重试 AI 理解':'补全 AI 理解'}
      action={{kind:'DIRECT_API',handlerKey:'assets.trigger_understand',payload:{assetId:id,revision}}}
      onSuccess={result=>{setErrMsg('');if(result&&typeof result==='object'&&'queued' in result&&result.queued===true)setQueued(revision);}}
      onError={error=>setErrMsg(error instanceof Error?error.message:'提交理解失败，请稍后重试')}/>}
  </>}>
    <A2uiMetaBar left={title} right={`版本 v${revision}`} />
    <div className="flex flex-wrap items-center gap-2" role="status">
      <StatusBadge tone={state==='FAILED'?'red':state==='READY'?'green':state==='PROCESSING'||state==='QUEUED'?'blue':'gray'}>{progress[state]}</StatusBadge>
      <StatusBadge tone={light==='BLOCKED'?'red':light==='WARNING'?'orange':light==='PASS'?'green':'gray'}>{lights[light]}</StatusBadge>
    </div>
    {errMsg&&<Text role="alert" size="label" tone="danger">{errMsg}</Text>}
  </LiquidSurfaceFrame>;
}


export function AssetPickerCard(props: Parameters<typeof AssetPickerCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="asset_picker_card">
      <AssetPickerCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function AssetUnderstandCard(props: Parameters<typeof AssetUnderstandCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="asset_understand_card">
      <AssetUnderstandCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
