import {useCallback,useEffect,useRef,useState} from 'react';
import {AssetQuoteRequestSchema,AssetQuoteSchema,AssetViewSchema,type AssetQuote} from '@lingshu/shared';
import {Button,Modal,Text} from '@lingshu/ui';
import {merchantFetch} from '../../api-client';
import {beginUnderstanding} from '../AssetUnderstand';

interface Consent {
  title:string;
  quote:AssetQuote;
  accept:(yes:boolean)=>void;
}

/** 回放旧卡也必须重新拉取权限、版本和报价，卡片参数不能代替本次扣费确认。 */
export function useAssetConsent(scope:string) {
  const [prompt,setPrompt]=useState<Consent>();
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>{
    pending.current?.abort();
    pending.current=null;
  },[scope]);
  const trigger=useCallback(async(payload:Record<string,unknown>)=>{
    const request=AssetQuoteRequestSchema.parse({items:[payload]});
    if(!('items' in request))return;
    pending.current?.abort();
    const controller=new AbortController();
    pending.current=controller;
    const {signal}=controller;
    const base='/api/v1/merchant/assets/';
    const [row,price]=await Promise.all([
      merchantFetch(base+request.items[0]!.assetId,{signal}),
      merchantFetch(base+'quote',{method:'POST',body:JSON.stringify(request),signal}),
    ]);
    signal.throwIfAborted();
    const {title}=AssetViewSchema.parse(row);
    const quote=AssetQuoteSchema.parse(price);
    const approved=await new Promise<boolean>(resolve=>{
      const accept=(yes:boolean)=>{setPrompt(undefined);resolve(yes);};
      signal.addEventListener('abort',()=>accept(false),{once:true});
      setPrompt({title,quote,accept});
    });
    if(!approved||!quote.affordable||signal.aborted)return {queued:false};
    await beginUnderstanding(request.items,quote.points,crypto.randomUUID(),signal);
    return {queued:true};
  },[scope]);
  const dialog=prompt&&<Modal appearance="library" open title="AI 理解与合规体检"
    onOpenChange={v=>{if(!v)prompt.accept(false);}} footer={<>
      <Button onClick={()=>prompt.accept(false)}>取消</Button>
      <Button variant="primary" disabled={!prompt.quote.affordable} onClick={()=>prompt.accept(true)}>确认理解</Button>
    </>}>
    <Text>{prompt.title} · 预计最多消耗 {prompt.quote.points} 积分</Text>
    {!prompt.quote.affordable&&<Text role="status" tone="warning">积分不足，原文件已保留。</Text>}
  </Modal>;
  return {trigger,dialog};
}
