import type {Page} from 'playwright-core';
import {HumanVerifyMediaSchema} from '@lingshu/shared';

/** 仅截取本次群发审批弹窗的二维码。登录验证和整页图像不进入此通道。 */
export async function capturePublicationCode(page:Page,executionId:string,base:string,auth:string|null){
 if(!auth||new URL(page.url()).hostname!=='mp.weixin.qq.com')return;
 const dialog=page.locator('[role="dialog"]:visible,.weui-desktop-dialog:visible,.dialog:visible').filter({hasText:/群发|确认发送/}).last();
 if(!await dialog.isVisible()||/登录/.test(await dialog.innerText()))return;
 const node=dialog.locator('img[src*="qrcode" i],img[class*="qrcode" i],canvas[class*="qrcode" i]').first();
 if(!await node.isVisible())return;
 const png=await node.screenshot({type:'png',timeout:3000});
 if(png.length>256*1024)return;
 const response=await fetch(base+'/api/v1/public/desktop/publication-code',{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body:JSON.stringify({executionId,bytes:png.length}),signal:AbortSignal.timeout(5000)});
 if(!response.ok)return;
 const {data}=await response.json() as {data:{uploadUrl:string;headers:Record<string,string>;media:unknown}};
 const media=HumanVerifyMediaSchema.parse(data.media);
 if(!data.uploadUrl.startsWith('https://'))return;
 const result=await fetch(data.uploadUrl,{method:'PUT',body:new Uint8Array(png),headers:data.headers,signal:AbortSignal.timeout(8000)});
 if(result.ok)return media;
}
