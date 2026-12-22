import {useEffect,useState} from 'react';
import {useNavigate} from 'react-router';
import {ASSET_MEDIA_FORMATS,AssetQuoteSchema,hasPermission,type AssetQuote} from '@lingshu/shared';
import {Button,Switch,Text} from '@lingshu/ui';
import {merchantFetch,MerchantApiError} from '../api-client';
import {useMerchantSession} from '../session/merchant-session';

function quoteError(error:unknown) {
  if(!(error instanceof MerchantApiError))return '无法获取预估积分';
  switch(error.code){
    case 'MODEL_CAPABILITY_UNAVAILABLE':return 'AI 理解所需模型尚未就绪';
    case 'PRICING_METER_NOT_FOUND':return 'AI 理解费率暂不可用';
    case 'CREDIT_ACCOUNT_FROZEN':return '积分账户已冻结';
    case 'SUBSCRIPTION_NOT_ACTIVE':return '当前订阅不支持 AI 理解';
    default:return '无法获取预估积分';
  }
}

type Estimate={body:string;quote?:AssetQuote;error?:string};

export function useEstimate(items:readonly {file:File}[],enabled:boolean) {
  const [state,setState]=useState<Estimate>();
  // 上传进度频繁更新，仅媒体组合变化时才需要重新报价。
  const body=enabled&&items.length?JSON.stringify({mediaTypes:items.map(({file})=>
    ASSET_MEDIA_FORMATS[file.type as keyof typeof ASSET_MEDIA_FORMATS])}):'';
  useEffect(()=>{
    setState(undefined);
    if(!body)return;
    const controller=new AbortController();
    const {signal}=controller;
    void merchantFetch('/api/v1/merchant/assets/quote',{method:'POST',body,signal})
      .then(result=>{
        if(!signal.aborted)setState({body,quote:AssetQuoteSchema.parse(result)});
      }).catch(error=>{
        if(!signal.aborted)setState({body,error:quoteError(error)});
      });
    return ()=>controller.abort();
  },[body]);
  return state?.body===body?state:undefined;
}

interface Props {
  estimate?:Estimate;enabled:boolean;toggle:(v:boolean)=>void;
  items:readonly {file:File}[];blocked:boolean;online:boolean;busy:boolean;
}
export function AssetEstimate({estimate,enabled,toggle,items,blocked,online,busy}:Props) {
  const {user}=useMerchantSession();
  const navigate=useNavigate();
  const insufficient=estimate?.quote?.affordable===false;
  const reason=blocked?'账号尚未绑定门店，无法上传':!online?'网络已断开，恢复后可重试未完成的文件。':
    insufficient?'积分不足，当前仅保存原文件。充值后可补做 AI 理解。':
    estimate?.error?estimate.error+'，仅存储原文件，不扣积分。':
    estimate?.quote?'理解预计最多消耗 '+estimate.quote.points+' 积分。':
    items.length?'正在预估积分…':null;
  return <div className="library-understand grid gap-1">
    <div className="flex items-center justify-between">
      <Text tone="brand" weight="semibold">✦　AI 理解与合规体检</Text>
      <Switch aria-label="开启 AI 理解与合规体检" checked={enabled} onCheckedChange={toggle} disabled={busy||!estimate?.quote?.affordable}/>
    </div>
    <Text size="label" tone="muted">自动识别画面、提取标签并检查合规风险。按实际消耗扣分，失败不扣分。</Text>
    {reason&&<div role="status" className="library-upload-warning flex items-center justify-between gap-2">
      <Text size="label">{reason}</Text>
      {insufficient&&user&&hasPermission(user.role,'billing.manage')&&
        <Button variant="ghost" size="sm" disabled={busy} onClick={()=>navigate('/settings/billing')}>去充值 ↗</Button>}
    </div>}
  </div>;
}
