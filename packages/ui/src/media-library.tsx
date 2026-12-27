import { Image, Upload, Play } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { FileInput } from './file-uploader.js';
import { ASSET_MEDIA_FORMATS } from '@lingshu/shared';
import type { ReactNode } from 'react';
import type { AssetCapacity, AssetView } from '@lingshu/shared';
import { Button } from './button.js';
import { Progress } from './progress.js';
import { Text } from './primitives.js';
import { Modal } from './dialog.js';

const labels = { PASS:'合规通过', WARNING:'建议优化', BLOCKED:'违规拦截', UNCHECKED:'未体检' };
const tones = { PASS:'success', WARNING:'warning', BLOCKED:'danger', UNCHECKED:'muted' } as const;
const media = { IMAGE:'图片', VIDEO:'视频', AUDIO:'音频' };
const fieldLabels: Record<string, string> = {
  title: '标题',
  description: '描述',
  tags: '标签',
  semanticTags: 'AI 标签',
  summary: 'AI 摘要',
  ocr: '画面文字',
  transcript: '语音转写',
};

export function LibraryCapacity({quota}:{quota:AssetCapacity}) {
  const ratio = quota.quotaBytes ? quota.usedBytes / quota.quotaBytes * 100 : 100;
  return <div className="grid w-[157px] gap-1">
    <Text size="label" tone={ratio>=100?'danger':'muted'}>{ratio>=100?'超额 ⓘ ':'已用 '}<Text mono weight="semibold" tone={ratio>=100?'danger':'default'}>
      {(quota.usedBytes/1024**3).toFixed(1)}</Text> / {(quota.quotaBytes/1024**3).toFixed(1)} GB</Text>
    <Progress aria-label="已用存储空间" className="h-1" value={Math.min(ratio,100)}
      tone={ratio>=100?'danger':ratio>=85?'warning':'brand'} />
  </div>;
}

interface MediaProps {
  asset:AssetView;
  url:string;
}

function MediaPlayer({asset,url}:MediaProps) {
  if (asset.mediaType==='VIDEO') return <video className="w-full max-h-[65vh]" controls src={url} preload="metadata" aria-label={asset.title}/>;
  if (asset.mediaType==='AUDIO') return <audio className="w-full" controls src={url} preload="metadata" aria-label={asset.title}/>;
  return <img width={640} height={480} className="w-full h-full min-h-0 object-contain" alt={asset.title} src={url}/>;
}

export function LibraryCard({asset,url,onOpen}: MediaProps & {onOpen:()=>void}) {
  const seconds=Math.floor((asset.durationMs??0)/1000);
  const duration=[Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
  const days=asset.trashUntil?Math.max(0,Math.ceil((Date.parse(asset.trashUntil)-Date.now())/86400000)):null;
  const picture = asset.mediaType!=='AUDIO';
  const status=asset.analysis==='QUEUED'?'排队中':asset.analysis==='PROCESSING'?'AI 理解中…':
    asset.analysis==='FAILED'?'理解失败':labels[asset.light];
  return <Button variant="ghost" onClick={onOpen} aria-label={'查看'+asset.title}
    className="library-card group relative grid h-auto w-full min-w-0 grid-cols-1 gap-0 overflow-hidden rounded-library-card border-hairline bg-surface p-0 text-left shadow-sm motion-safe:transition-transform motion-safe:hover:-translate-y-[3px]">
    <span className="relative grid aspect-[1.42] w-full place-items-center overflow-hidden bg-workspace">
      {picture ? <img width={420} height={296} src={asset.mediaType==='VIDEO'?url+'?cover=1':url} alt="" loading="lazy"
        className="absolute inset-0 size-full object-cover"/> : <span aria-hidden className="library-audio absolute inset-0 flex items-center justify-evenly">
          {Array.from({length:72},(_,i)=><span key={i} className="w-px bg-current" style={{height:(7+Math.abs(Math.sin(i*2.4)*Math.cos(i/7))*46)+'%'}}/>)}
        </span>}
      {asset.mediaType==='VIDEO' && <Play aria-hidden className="library-badge relative size-10 rounded-full border p-2"/>}
      <span className="absolute library-badge left-2.5 bottom-2.5 rounded-md px-2 py-1">
        <span className="text-label tabular-nums">{asset.aspectRatio??media[asset.mediaType]} · {seconds?duration:media[asset.mediaType]}</span>
      </span>
      <span className="library-light absolute top-2.5 right-2.5 rounded-full bg-surface px-2 py-1" data-light={asset.light}>
        <Text size="label" tone={tones[asset.light]}>{asset.status==='TRASHED'?'回收站':asset.status==='ARCHIVED_REF'?'归档保护':status}</Text>
      </span>
    </span>
    <span className="grid min-w-0 gap-2.5 p-3.5">
      <Text size="body" weight="semibold" tone="default" truncate>{asset.title}</Text>
      <span className="flex min-w-0 gap-1 overflow-hidden">
        {[...new Set([...asset.tags,...asset.semanticTags])].slice(0,3).map(tag=>
          <Text key={tag} size="label" className="rounded bg-surface-subtle px-1.5 py-0.5" truncate>{tag}</Text>)}
      </span>
      <Text className="border-t border-hairline pt-2.5 tabular-nums" size="label" tone="muted">
        {days!==null?'占用 '+(asset.sizeBytes/1024**2).toFixed(1)+' MB · 剩余 '+days+' 天':asset.status==='ARCHIVED_REF'?'归档保护 · '+(asset.sizeBytes/1024**2).toFixed(1)+' MB':
          '已用 '+asset.usageCount+' 次 · 带来 '+asset.leads+' 条线索'}
      </Text>
    </span>
  </Button>;
}

export function LibraryPreview({asset,url,onClose,children,footer}:MediaProps & {onClose:()=>void;children?:ReactNode;footer?:ReactNode}) {
  return <Modal footer={footer} appearance="library" size="xl" open onOpenChange={open=>{if(!open)onClose();}} title="素材详情" identity={<LibraryTitle upload={false}/>}>
    <div className="grid items-start gap-5 md:grid-cols-[1.05fr_1fr]">
      <div className="grid gap-3">
        <div className="relative grid aspect-[1.22] place-items-center overflow-hidden rounded-xl bg-workspace">
          <MediaPlayer asset={asset} url={url}/>
          {asset.mediaType==='IMAGE'&&<span className="library-badge absolute bottom-3 left-3 rounded-md px-2 py-1">
            {asset.aspectRatio??'图片'} · {(asset.sizeBytes/1024**2).toFixed(1)} MB</span>}
        </div>
        <div className="flex justify-evenly rounded-xl bg-workspace py-4">
          <Text size="label">使用次数　<Text mono weight="semibold">{asset.usageCount}</Text></Text>
          <Text size="label">贡献线索　<Text mono weight="semibold">{asset.leads}</Text></Text>
        </div>
        <Text className="text-center" tone="muted" size="label">
          {{WEB_UPLOAD:'网页上传',CHAT_UPLOAD:'聊天附件',OPEN_MEDIA:'AI 生成',WORKFLOW_OUTPUT:'工作流产物',DESKTOP_SYNC:'桌面同步'}[asset.source]}　·　{asset.scope==='BRAND_SHARED'?'全品牌通用':'门店专属'}</Text>
      </div>
      <div className="grid min-w-0 gap-3">
        {children}
        <div className="grid gap-1.5">
          <Text tone={tones[asset.light]} weight="semibold">{labels[asset.light]}</Text>
          {(asset.light === 'BLOCKED' || asset.light === 'WARNING') && (
            <div role={asset.light === 'BLOCKED' ? 'alert' : 'status'} className="library-upload-warning grid gap-1.5">
              <Text size="label" tone={asset.light === 'BLOCKED' ? 'danger' : 'warning'}>
                {asset.light === 'BLOCKED'
                  ? '检测到广告合规拦截风险，已自动从品牌锚点摘除。请修改标题/描述/标签并保存以免费复检，或更换合规原件。'
                  : '检测到潜在水印或表述优化项，建议优化标题/标签后复检，降低多平台分发限流风险。'}
              </Text>
              {!!asset.complianceHits?.length && (
                <ul className="grid gap-1 pt-1">
                  {asset.complianceHits.map((hit) => (
                    <li key={`${hit.field}-${hit.matchedText}-${hit.severity}`} className="flex flex-wrap items-baseline gap-1.5">
                      <Text size="label" tone="muted">{fieldLabels[hit.field] ?? hit.field}</Text>
                      <mark
                        className={
                          hit.severity === 'BLOCK'
                            ? 'rounded bg-danger-subtle px-1 py-0.5 text-label font-medium text-danger'
                            : 'rounded bg-warning-subtle px-1 py-0.5 text-label font-medium text-warning'
                        }
                      >
                        {hit.matchedText}
                      </mark>
                      {hit.legalBasis && <Text size="label" tone="muted">（{hit.legalBasis}）</Text>}
                      {hit.suggestedReplacement && (
                        <Text size="label" tone="default">
                          建议替换为「{hit.suggestedReplacement}」
                        </Text>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        {!footer&&asset.description && <Text className="whitespace-pre-wrap break-words">{asset.description}</Text>}
        {!!(asset.tags.length+asset.semanticTags.length) && <Text tone="muted">{[...asset.tags,...asset.semanticTags].join(' · ')}</Text>}
        {asset.aiSummary&&<div className="library-understand grid gap-1"><Text tone="brand" weight="semibold">AI 理解</Text>
          <Text className="whitespace-pre-wrap break-words">{asset.aiSummary}</Text></div>}
        {asset.ocrText&&<details><summary className="cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-brand">查看画面文字</summary><Text className="whitespace-pre-wrap break-words">{asset.ocrText}</Text></details>}
        {asset.transcript && <details><summary className="cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-brand">查看转写</summary><Text className="whitespace-pre-wrap break-words">{asset.transcript}</Text></details>}
      </div>
    </div>
  </Modal>;
}

export function LibraryAnchor({label,title,preview,selected,manage,onClick,onManage}:{
  label:string; title?:string; preview?:string; selected:boolean; manage:boolean;
  onClick:()=>void; onManage:()=>void;
}) {
  return <div className="group relative min-w-0">
    <Button variant="ghost" className="grid h-auto w-full min-w-0 grid-cols-1 gap-1 rounded-xl border-outline bg-surface p-1.5 pb-2 text-left aria-pressed:border-brand aria-pressed:bg-surface-selected disabled:opacity-80"
      data-empty={!title} aria-pressed={selected} aria-label={label+(title?'，'+title:'，待补充')}
      disabled={!title && !manage} onClick={onClick}>
      <span className="grid h-[clamp(56px,5vw,82px)] place-items-center overflow-hidden rounded-lg bg-workspace">
        {preview ? <img width={120} height={82} className="size-full object-cover" alt="" src={preview}/> :
          <Text size="label" tone="brand">{title?'音频':'＋ 待补充'}</Text>}
      </span>
      <Text truncate size="label" weight="semibold" tone="default">{label}</Text>
      <Text truncate size="label" tone="muted">{title ?? '点击上传或从库选'}</Text>
    </Button>
    {manage && title && <Button className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
      size="sm" aria-label={'管理'+label} onClick={onManage}>管理</Button>}
  </div>;
}

export function LibraryTitle({upload,iconOnly}:{upload:boolean;iconOnly?:boolean}) {
  const Glyph=upload?Upload:Image;
  return <span className="flex items-center gap-3">
    <span className="grid size-10 place-items-center rounded-xl bg-surface-selected text-brand"><Glyph aria-hidden size={22}/></span>
    {!iconOnly&&<Text size="section" weight="semibold">{upload?'上传创意素材':'素材详情'}</Text>}
  </span>;
}

export function LibraryDrop({choose,disabled,trial}:{
  choose:(files:File[])=>void;disabled:boolean;trial:boolean;
}) {
  const tile=useId();
  const ref=useRef<HTMLInputElement>(null);
  const [dragging,setDragging]=useState(false);
  return <div data-dragging={dragging} onDragOver={e=>{e.preventDefault();setDragging(!disabled);}}
    onDragLeave={e=>{if(!(e.relatedTarget instanceof Node&&e.currentTarget.contains(e.relatedTarget)))setDragging(false);}}
    onDrop={e=>{
    setDragging(false);
    e.preventDefault();
    if(!disabled)choose([...e.dataTransfer.files]);
  }}>
    <Button variant="ghost" className="library-drop h-auto w-full flex-col whitespace-normal [&_svg]:size-auto" onClick={()=>ref.current?.click()} disabled={disabled}>
      <svg width="72" height="58" viewBox="0 0 72 58" fill="none" aria-hidden="true">
          <rect x="4" y="13" width="35" height="37" rx="7" fill="var(--library-upload-rear)" transform="rotate(-14 4 13)"/>
          <rect x="36" y="4" width="35" height="39" rx="7" fill="var(--library-upload-front)" transform="rotate(14 36 4)"/>
          <rect x="15" y="9" width="42" height="45" rx="11" fill={'url(#'+tile+')'} stroke="white" strokeWidth="2"/>
          <path d="M36 40V22m-8 8 8-8 8 8M26 43h20" stroke="white" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
          <defs><linearGradient id={tile} x2="1" y2="1"><stop stopColor="var(--library-upload-start)"/><stop offset="1" stopColor="var(--library-upload-end)"/></linearGradient></defs>
        </svg>
      <Text tone="default" weight="semibold">拖放文件到这里，或 <Text tone="brand">选择文件</Text></Text>
      <Text size="label" tone="muted">每批最多 20 个文件</Text>
      <span className="library-limits flex flex-wrap justify-center gap-2">
        {['图片 ≤ 20 MB',trial?'视频 ≤ 100 MB · 3 分钟':'视频 ≤ 200 MB · 5 分钟','音频 ≤ 50 MB · 15 分钟'].map(label=>
          <Text key={label} size="label" tone="muted" className="rounded-md border border-hairline bg-surface px-2">{label}</Text>)}
      </span>
    </Button>
    <FileInput inputRef={ref} accept={Object.keys(ASSET_MEDIA_FORMATS)} multiple disabled={disabled}
      onPick={list=>choose([...list])}/>
  </div>;
}
