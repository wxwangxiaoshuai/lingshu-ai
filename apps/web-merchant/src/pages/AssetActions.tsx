import {AssetUnderstand} from './AssetUnderstand';
import {useState} from 'react';
import type {AssetAction,AssetView} from '@lingshu/shared';
import {Button,LibraryPreview,Modal,SelectInput,TextInput,Textarea,Text,toast} from '@lingshu/ui';
import {merchantFetch} from '../api-client';
import {useMerchantSession,useMerchantReadOnly} from '../session/merchant-session';

export function AssetActions({asset,done,compact,close}:{close?:()=>void;compact?:boolean;asset:AssetView;done:()=>void}) {
  const {user,currentStoreId,stores}=useMerchantSession();
  const frozen=useMerchantReadOnly();
  const canManage=!frozen&&(user?.role==='tenant_owner'||(user?.role==='store_manager'&&!!currentStoreId&&currentStoreId===asset.storeId));
  const canEdit=canManage||!frozen&&(asset.isUploader&&!!currentStoreId&&currentStoreId===asset.storeId);
  const [store,setStore]=useState<string>(asset.storeId??'');
  const [title,setTitle]=useState(asset.title);
  const [description,setDescription]=useState(asset.description);
  const [tags,setTags]=useState(asset.tags.join('，'));
  const [busy,setBusy]=useState(false);
  const [confirm,setConfirm]=useState<AssetAction>();
  const [refs,setRefs]=useState<string[]>([]);
  const path='/api/v1/merchant/assets/'+asset.id;
  async function request(action?:AssetAction) {
    setBusy(true);
    try {
      const key={revision:asset.revision,idempotencyKey:crypto.randomUUID()};
      if(action && action!=='restore' && action!==confirm) {
        const names=await merchantFetch<{name:string}[]>(path+'/references');
        setRefs(names.map(x=>x.name));
        setConfirm(action);
        return;
      }
      const input=action?{...key,archiveConfirmed:refs.length>0}:
        {...key,title,description,target:store===(asset.storeId??'')?undefined:
          store?{scope:'STORE_ONLY',storeId:store}:{scope:'BRAND_SHARED',storeId:null},tags:tags.split(/[,，]/).map(x=>x.trim()).filter(Boolean)};
      await merchantFetch(path+(action?'/'+action:''),{method:action?'POST':'PATCH',body:JSON.stringify(input)});
      done();
    } catch(error) {toast.error(error instanceof Error?error.message:'素材更新失败');}
    finally {setBusy(false);}
  }
  if(confirm&&refs.length)return <Modal appearance="library" open title="将素材转为归档保护？"
    onOpenChange={open=>{if(!open&&!busy)setConfirm(undefined);}}
    footer={<>
      <Button disabled={busy} onClick={()=>setConfirm(undefined)}>取消</Button>
      <Button variant="primary" disabled={busy} onClick={()=>request(confirm)}>转为归档保护</Button>
    </>}>
    <div className="library-protection grid gap-4">
      <div className="library-reference">
        {asset.mediaType!=='AUDIO'&&<img alt="" src={path+'/preview'+(asset.mediaType==='VIDEO'?'?cover=1':'')}/>}
        <div><small>正在引用此素材的内容</small>
          {refs.map((name,i)=><strong key={i}>{name}</strong>)}
        </div>
      </div>
      <div className="library-effects grid gap-2.5">
        <p><b>线上展示</b>已发布的内容继续使用这份素材。</p>
        <p><b>新任务</b>搜索结果中隐藏这份素材。</p>
        <p><b>存储空间</b>仍占用空间。换图或下线后可彻底删除。</p>
      </div>
    </div>
  </Modal>;
  const confirmation=confirm&&<div className="grid gap-3" role="alert">
    <Text>{confirm==='purge'?'彻底清除后无法恢复。':'移入回收站后保留 7 天，期间仍占用空间。'}</Text>
    <div className="flex gap-2">
      <Button disabled={busy} onClick={()=>setConfirm(undefined)}>取消</Button>
      <Button variant="danger" disabled={busy} onClick={()=>request(confirm)}>
        {confirm==='purge'?'彻底清除':'移入回收站'}
      </Button>
    </div>
  </div>;
  if(compact)return <div className="library-retained-actions flex items-center justify-between">
    <Button size="sm" disabled={busy} onClick={()=>request('restore')}>
      {asset.status==='ARCHIVED_REF'?'恢复至全部素材':'恢复'}
    </Button>
    {asset.status==='TRASHED'&&<Button size="sm" variant="danger-outline" disabled={busy}
      onClick={()=>request('purge')}>彻底清除</Button>}
    {confirm&&<Modal appearance="library" open title="确认清除素材" onOpenChange={v=>{if(!v)setConfirm(undefined);}}>
      {confirmation}</Modal>}
  </div>;
  const editing=asset.status==='ACTIVE'&&canEdit;
  const changed=store!==(asset.storeId??'');
  const footer=confirmation||<>
    {canManage&&asset.status!=='TRASHED'&&<Button className="mr-auto" variant="ghost" disabled={busy}
      onClick={()=>request('trash')}>移入回收站</Button>}
    {canManage&&asset.status!=='ACTIVE'&&<>
      <Button disabled={busy} onClick={()=>request('restore')}>恢复</Button>
      <Button variant="danger-outline" disabled={busy} onClick={()=>request('purge')}>彻底清除</Button>
    </>}
    <Button variant="ghost" onClick={()=>window.location.assign(path+'/download')}>下载原件</Button>
    {editing&&<>
      <AssetUnderstand assets={[asset]} done={done}/>
      <Button disabled={busy||!title.trim()} variant="primary" onClick={()=>request()}>
        {changed?'确认调整归属':'保存并免费复检'}
      </Button>
    </>}
  </>;
  return <LibraryPreview asset={asset} url={path+'/preview'} onClose={close??done} footer={footer}>
    {editing?<div className="library-fields grid gap-3">
      <label>素材标题<TextInput name="title" value={title} autoComplete="off" onChange={e=>setTitle(e.target.value)}/></label>
      {user?.role==='tenant_owner'&&stores.length>1&&<SelectInput aria-label="归属门店" value={store}
        options={[{value:'',label:'全品牌通用'},...stores.map(s=>({value:s.id,label:s.name}))]} onValueChange={setStore}/>}
      {changed&&store&&<Text tone="warning" role="status">改为门店专属后，将从全品牌和其他门店的锚点移除。</Text>}
      <label>描述<Textarea name="description" value={description} autoComplete="off" onChange={e=>setDescription(e.target.value)}/></label>
      <label>自定义标签<TextInput name="tags" autoComplete="off" value={tags} onChange={e=>setTags(e.target.value)}/></label>
    </div>:<Text weight="semibold">{asset.title}</Text>}
  </LibraryPreview>;
}
