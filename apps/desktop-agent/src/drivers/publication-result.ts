import type {DesktopDriverContext} from './types.js';
/** 外部提交后只等待平台回执，禁止因扫码或超时再次点击发送。 */
export async function waitPublication(ctx:DesktopDriverContext,success:RegExp){
 const page=ctx.page;
 if(!page)return false;
 let resumed=false;
 for(let i=0;i<40&&!ctx.signal.aborted;i++){
 const status=await page.evaluate(()=>document.body.innerText.slice(-4000));
 if(/发布失败|保存失败|群发失败|审核不通过|权限不足|操作频繁/.test(status))return false;
 if(/管理员扫码|扫码验证|扫码确认/.test(status)){
 if(!resumed&&await ctx.requestHumanTakeover('CAPTCHA_REQUIRED','请在平台完成本次发布验证，完成后继续')!=='RESUMED')return false;
 resumed=true;
 }else if(success.test(status))return true;
 await new Promise(resolve=>setTimeout(resolve,750));
 }
 return false;
}
