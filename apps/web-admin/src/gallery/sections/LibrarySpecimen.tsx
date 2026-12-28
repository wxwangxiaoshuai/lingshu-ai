import {useState} from 'react';
import {AssetViewSchema,IdFactory} from '@lingshu/shared';
import {AssetPickerCard,AssetUnderstandCard,LibraryCapacity,LibraryCard,LibraryPreview,LibraryDrop,LibraryAnchor,LibraryTitle,LiquidActionProvider} from '@lingshu/ui';
import {Specimen} from '../Section';

const sample=AssetViewSchema.parse({
  id:IdFactory.asset(),title:'品牌标志',description:'全品牌通用',tags:['品牌'],semanticTags:[],
  mediaType:'IMAGE',mimeType:'image/svg+xml',source:'WEB_UPLOAD',scope:'BRAND_SHARED',storeId:null,
  status:'ACTIVE',analysis:'READY',light:'PASS',revision:1,shotRole:'GENERAL',sizeBytes:1024,
  createdAt:'2026-12-21T00:00:00Z',trashUntil:null,transcript:null,durationMs:null,aspectRatio:'1:1',
  leads:0,usageCount:0,
});

export function LibrarySpecimen() {
  const [show,setShow]=useState(false);
  const [selected,setSelected]=useState(false);
  const url='/favicon.svg';
  return <Specimen label="素材库" className="grid gap-4 sm:grid-cols-3">
    <div className="grid content-start gap-4">
      <LibraryCapacity quota={{usedBytes:18400*1024**2,quotaBytes:100*1024**3}}/>
      <LibraryAnchor label="品牌 Logo" title={sample.title} preview={url} selected={selected} manage
        onClick={()=>setSelected(!selected)} onManage={()=>setShow(true)}/>
    </div>
    <LibraryCard asset={sample} url={url} onOpen={()=>setShow(true)}/>
    <div className="grid content-start gap-4">
      <LibraryTitle upload/>
      <LibraryDrop disabled trial={false} choose={()=>undefined}/>
    </div>
    <div className="sm:col-span-3 grid gap-4 md:grid-cols-2">
      <LiquidActionProvider surfaceId="sfc_gallery_library" catalogId="lingshu.business" adapter={{}}>
        <AssetPickerCard readonlyMode items={[
          {assetId:sample.id,title:'门店招牌实拍',mediaType:'IMAGE',light:'PASS',aspectRatio:'4:3',leads:12},
          {assetId:IdFactory.asset(),title:'口播探店视频',mediaType:'VIDEO',light:'WARNING',aspectRatio:'9:16',durationMs:35000,leads:4},
        ]}/>
        <AssetUnderstandCard readonlyMode id={sample.id} revision={1} title={sample.title} analysis="STORED_ONLY" light="UNCHECKED"/>
      </LiquidActionProvider>
    </div>
    {show && <LibraryPreview asset={sample} url={url} onClose={()=>setShow(false)}/>}
  </Specimen>;
}
