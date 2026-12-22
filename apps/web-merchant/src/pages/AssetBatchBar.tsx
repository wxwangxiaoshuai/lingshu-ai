import {AssetUnderstand} from './AssetUnderstand';
import {useState} from 'react';
import {Button,Modal,Surface,Text,toast} from '@lingshu/ui';
import type {AssetBatch,AssetView} from '@lingshu/shared';
import {merchantFetch} from '../api-client';

interface Selection {
  items:AssetView[];
  clear:()=>void;
  refresh:()=>void;
}
interface Review {
  request:AssetBatch;
  refs:{assetId:string;name:string}[];
}

export function AssetBatchBar({items,clear,refresh}:Selection) {
  const [review,setReview]=useState<Review>();
  const [busy,setBusy]=useState(false);
  async function submit() {
    setBusy(true);
    try {
      const request=review?.request??{items:items.map(({id,revision})=>({assetId:id,revision})),idempotencyKey:crypto.randomUUID()};
      const base='/api/v1/merchant/assets/batch/';
      const options={method:'POST',body:JSON.stringify(request)};
      if(!review) {
        const refs=await merchantFetch<Review['refs']>(base+'references',options);
        setReview({request,refs});
        return;
      }
      await merchantFetch(base+'trash',options);
      refresh();
    } catch(error){toast.error(error instanceof Error?error.message:'素材已变化，请刷新后重试');}
    finally{setBusy(false);}
  }
  return <Surface className="sticky bottom-4 z-10 mx-auto flex max-w-full flex-wrap items-center gap-3 p-3">
    <AssetUnderstand assets={items} done={refresh}/>
    <Text>已选 {items.length} 项</Text>
    <Button disabled={busy} variant="ghost" onClick={clear}>取消选择</Button>
    <Button disabled={busy} variant="danger-outline" onClick={submit}>批量移入回收站</Button>
    {review&&<Modal open title="确认移入回收站" onOpenChange={open=>{if(!open&&!busy)setReview(undefined);}} footer={<>
      <Button disabled={busy} onClick={()=>setReview(undefined)}>取消</Button>
      <Button disabled={busy} variant="danger" onClick={submit}>确认处理 {items.length} 项</Button>
    </>}>
      <Text>未被引用的素材将在回收站保留 7 天，期间仍占用空间。</Text>
      {!!review.refs.length&&<Text>以下素材仍被引用，将归档保护并继续占用空间。</Text>}
      {review.refs.map(({assetId,name},index)=><div key={index}>
        <Text>{items.find(i=>i.id===assetId)?.title} · {name}</Text>
      </div>)}
    </Modal>}
  </Surface>;
}
