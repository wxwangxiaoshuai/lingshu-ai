import { GEO_DISCLOSURE,escapeHtml as html, serializeSafeJsonLd } from './geo-anchor-gate.js';

/** 公开模板只读取白名单字段；不把整份经营画像、未发布草稿或归因规则塞给浏览器。 */
export function publicImage(value: unknown): string {
  if (typeof value === 'string' && value.length <= 180000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value)) return value;
  if (typeof value !== 'string' || !/^https:\/\//i.test(value)) return '';
  try {
    const url = new URL(value);
    return url.username || url.password ? '' : html(url.href);
  } catch {
    return '';
  }
}

export const publicTheme = `<style>
img[hidden]{display:none}*{box-sizing:border-box}body{margin:auto;max-width:1152px;padding:0 4%;font:15px/1.7 system-ui,"PingFang SC",sans-serif;color:#172438;font-variant-numeric:tabular-nums}
h1,h2,p{margin:0 0 12px}p,small{color:#475b74}h2{font-size:21px}header,nav,.actions,footer{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header{padding:22px 0;justify-content:space-between}header strong{font:600 22px "Songti SC",serif}a{color:#0065ce;text-decoration:none}
button,.call,input,select{font:inherit;color:inherit;padding:8px 14px;border:1px solid #cbd8e9;border-radius:7px;background:white}
button,.call,summary,select{cursor:pointer}button:hover,.call:hover{border-color:#0073eb}button:disabled{opacity:.65;cursor:wait}
.main{background:#0073eb;color:white;border-color:transparent}.main:hover{background:#0065ce}
.cover{isolation:isolate;position:relative;overflow:hidden;border-radius:16px;display:grid;align-content:center;min-height:240px;background:#f5f9fe;padding:6%}
.cover.photo{color:white;min-height:clamp(360px,34vw,450px);background:#172438}
.photo img,.photo:after{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-2}
.photo:after{content:"";background:linear-gradient(90deg,#0d1b2bc9,transparent);z-index:-1}.photo p,.photo small{color:white}.photo button:not(.main),.photo a{color:#172438}
.cover h1{font:600 clamp(32px,4vw,56px)/1.35 "Songti SC",serif;max-width:14em;white-space:pre-line;margin:14px 0}
.split{display:grid;grid-template-columns:1fr minmax(286px,32%);gap:6%;align-items:start;padding:30px 0}
aside,dialog{padding:24px;border:1px solid #e1e9f3;border-radius:14px;background:white;color:#172438}aside{position:sticky;top:20px}aside button,aside .call,input{display:block;width:100%;margin:10px 0;text-align:center}input{text-align:left}
dialog{width:min(92vw,440px)}dialog::backdrop{background:#17243866}dialog img{display:block;margin:20px auto;max-width:100%;object-fit:contain}
section,footer{border-top:1px solid #e1e9f3;padding:24px 0}section small{color:#0065ce}details{padding:12px 0}summary{font-weight:600}footer{justify-content:center}
.proof,.catalog{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:16px;margin:28px 0}.proof div{text-align:center}.proof b{display:block;font-size:26px}
.catalog{grid-template-columns:repeat(2,minmax(0,1fr));padding:0;list-style:none}.catalog img{width:100%;aspect-ratio:2;object-fit:cover;border-radius:12px}.catalog li{padding:18px 0;border-bottom:1px solid #e1e9f3}.catalog a{font-size:18px;font-weight:600}
body{overflow-wrap:anywhere}.actions{justify-content:flex-end}blockquote{border-left:2px solid #00d6b9;margin:16px 0;padding-left:18px}button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid #0065ce;outline-offset:3px}
@media(max-width:740px){.split,.catalog{display:block}nav a:not(.call){display:none}.photo img{object-position:75% center}.cover.photo{min-height:425px;align-content:end}.photo:after{background:linear-gradient(transparent,#0d1b2bda)}header strong{font-size:18px}.proof{grid-template-columns:1fr 1fr}aside{position:static}input,select{font-size:16px}.cover h1{font-size:32px}}
</style>`;

type PublicView = {
  snapshot: Record<string, unknown>;
  title: string; city: string; address: string; businessHours: string; mainBusiness: string;
  contactPhone: string; qrUrl: string; preview: boolean; faq: Array<{q: string;a: string}>;
  leadApiUrl: string; anchorPageId: string; enterprise: boolean;
};

function value(x: PublicView, key: string) {
  const v = x.snapshot[key];
  return typeof v === 'string' ? html(v.trim()) : '';
}

function contacts(x: PublicView) {
  if (x.preview) return { main: '', all: '', dialogs: '' };
  const tel = x.contactPhone.replace(/[^+\d-]/g, '');
  const form = x.snapshot.leadFormEnabled !== false;
  const code = publicImage(x.qrUrl);
  const gift = value(x,'giftCode');
  const controls = [
    code && '<button type="button" data-open="advisor">添加企业微信顾问</button>',
    form && '<button type="button" data-open="booking">在线预约到店时段</button>',
    tel && `<a data-dial class="call" href="tel:${tel}">一键拨号　${html(x.contactPhone)}</a>`,
  ].filter((item): item is string => Boolean(item));
  const main = (controls[0] ?? '').replace('type="button"', 'type="button" class="main"');
  const dialogs = (code ? `<dialog id="advisor" aria-labelledby="advisor-title">
    <h2 id="advisor-title">添加企业微信顾问</h2><p>${html(x.title)}</p>
    <img data-qr="${code}" referrerpolicy="no-referrer" width="212" height="212" alt="门店企业微信顾问二维码">
    <p role="status">使用微信扫码添加顾问${gift ? '，请说「'+gift+'」' : ''}</p>
    <div class="actions">${controls.slice(1).join('')}<button data-close>关闭</button></div></dialog>` : '') +
    (form ? `<dialog id="booking" aria-labelledby="book-title"><h2 id="book-title">预约咨询</h2><p>${html(x.title)}</p>
    <form id="geo-lead-form" method="post">
      <label>您的称呼<input name="customerName" autocomplete="name" maxlength="80" required></label>
      <label>联系电话<input name="phone" type="tel" autocomplete="tel" minlength="6" maxlength="32" required></label>
      <label>期望到店时间（选填）<input name="slot" type="datetime-local"></label>
      ${x.snapshot.noteEnabled === false ? '' : '<label>咨询需求（选填）<input name="note" maxlength="350"></label>'}
      <p role="status" aria-live="polite">实际时间以门店确认为准。</p>
      <div class="actions"><button type="button" data-close>关闭</button><button class="main" type="submit">提交预约</button></div>
    </form></dialog>` : '');
  return {main, all:main + controls.slice(1).join(''), dialogs};
}

export function publicBody(x: PublicView) {
  const cover = publicImage(x.snapshot.coverUrl);
  const {main, all, dialogs} = contacts(x);
  const title = html(x.title);
  const facts = [x.city,x.address,x.businessHours].filter(Boolean).map(html).join('　·　');
  const parts = [
    ['services','项目价目',value(x,'serviceTitle') ? `<h2>${value(x,'serviceTitle')}　${value(x,'servicePrice')}</h2><p>${value(x,'serviceDetail')}</p>` : ''],
    ['team',x.enterprise?'资质与能力':'服务团队',value(x,'team')],
    ['cases',x.enterprise?'服务案例':'顾客口碑',value(x,'review') ? '<blockquote>'+value(x,'review')+'</blockquote>' : ''],
    ['faq','常见问题',x.faq.map(f=>`<details><summary>${html(f.q)}</summary><p>${html(f.a)}</p></details>`).join('')],
  ].filter(p=>p[2]);
  const proof = ['experience','served','delivery','satisfaction'].map((k,i)=>value(x,k)
    ? `<div><b>${value(x,k)}</b><small>${['服务经验','累计服务','交付周期','回访满意度'][i]}</small></div>`:'').join('');
  return `<body><a href="#main-content" class="skip-link">跳到正文</a>
  <header><strong>${title}</strong><nav>${parts.map(([id,label])=>`<a href="#${id}">${label}</a>`).join('')}${main}</nav></header>
  <main id="main-content"><div class="cover${cover?' photo':''}">
  ${cover?`<img src="${cover}" alt="" referrerpolicy="no-referrer">`:''}
  <small>${html(x.city)}　${html(x.businessHours)}</small><h1>${value(x,'headline')||title}</h1>
  <p>${html(x.mainBusiness)}</p><div>${main}</div></div>
  ${proof?'<div class="proof">'+proof+'</div>':''}
  <div class="split"><div><p>${facts}</p>${parts.map(([id,label,content])=>`<section id="${id}"><small>${label}</small><div>${content}</div></section>`).join('')}</div>
  <aside><h2>${title}</h2><p>${html(x.businessHours)}</p>${value(x,'benefit')}
  ${value(x,'giftCode')?'<p>咨询时请说「'+value(x,'giftCode')+'」</p>':''}${all}</aside></div></main>
  <footer><small>${value(x,'registration')}　${GEO_DISCLOSURE}　由畅营家提供托管</small></footer>${dialogs}
  ${x.preview?'':publicActions(x)}</body>`;
}

function publicActions(x: PublicView) {
  // 路由和页面标识经安全序列化后进入脚本，永不注入用户原文。
  return `<script>
  (function(){
    const page=${serializeSafeJsonLd({anchorPageId:x.anchorPageId,api:x.leadApiUrl})};
    const params=new URLSearchParams(location.search);
    const known={'doubao.com':'豆包','deepseek.com':'DeepSeek','yuanbao.tencent.com':'腾讯元宝'};
    const host=document.referrer?new URL(document.referrer).hostname:'';
    const domain=Object.keys(known).find(d=>host===d||host.endsWith('.'+d));
    const context={anchorPageId:page.anchorPageId,referrerEngine:known[domain],intentTag:params.get('intent')?.slice(0,120)||undefined};
    function post(url,body){return fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',keepalive:true,body:JSON.stringify({...context,...body})})}
    function track(eventType){post(page.api.replace(/leads$/,'events'),{eventType}).catch(()=>{});}
    document.addEventListener('click',event=>{
      const el=event.target.closest('button,a');if(!el)return;
      if(el.hasAttribute('data-close'))el.closest('dialog').close();
      if(el.hasAttribute('data-dial'))track('PHONE_CALL_CLICK');
      if(!el.dataset.open)return;
      const dialog=document.getElementById(el.dataset.open);
      el.closest('dialog')?.close();
      if(dialog.id==='advisor'){
        track('WECOM_QR_OPEN');
        const image=dialog.querySelector('img');
        const hint=dialog.querySelector('p[role=status]');hint.dataset.normal??=hint.textContent;
        image.hidden=true;hint.textContent=hint.dataset.normal;image.onload=()=>{image.hidden=false};
        image.onerror=()=>{image.hidden=true;dialog.querySelector('p[role=status]').textContent='二维码暂时无法加载，请稍后重试或选择其他联系方式。'};
        image.src=image.dataset.qr;
      }
      dialog.showModal();
    });
    const form=document.getElementById('geo-lead-form');if(!form)return;
    let deviceFingerprint=crypto.randomUUID?.()||String(Date.now())+String(Math.random());
    try{deviceFingerprint=localStorage.getItem('ls_geo_fp')||deviceFingerprint;localStorage.setItem('ls_geo_fp',deviceFingerprint)}catch{ /* 禁用存储时仅本页复用 */ }
    form.onsubmit=async event=>{
      event.preventDefault();
      const button=form.querySelector('[type=submit]'),status=form.querySelector('p[role=status]');
      if(button.disabled)return;
      const fd=new FormData(form);
      const note=[fd.get('slot')&&'期望到店 '+fd.get('slot'),fd.get('note')].filter(Boolean).join(' · ');
      button.disabled=true;status.textContent='正在提交…';
      try{
        const response=await post(page.api,{deviceFingerprint,customerName:fd.get('customerName'),phone:fd.get('phone'),note});
        if(!response.ok){
          status.textContent=response.status===410?'门店已暂停预约。':response.status===429?'提交过于频繁，请稍后重试。':'请核对称呼和电话后重试。';return;
        }
        const result=await response.json();
        status.textContent=result.deduped?'已收到您的预约，无需重复提交。':'预约需求已提交，门店将与您确认时间。';
        form.reset();
      }catch{status.textContent='网络异常，信息已保留，请重试。'}
      finally{button.disabled=false}
    };
  })();</script>`;
}
