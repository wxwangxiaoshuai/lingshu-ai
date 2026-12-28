// 公开站错误页不依赖脚本、远程字体或商家素材，下线后也不能泄露旧快照。
const shop = `<svg aria-hidden="true" width="184" height="124" viewBox="0 0 184 124" fill="none">
<circle cx="92" cy="64" r="59" fill="#edf5ff"/>
<path d="M10 106h164M23 96V66l13-12 13 12v30m90 0V58h20v38" stroke="#b7d5fa" stroke-width="2" stroke-linecap="round"/>
<ellipse cx="92" cy="107" rx="62" ry="5" fill="#cbdff9"/>
<rect x="51" y="45" width="82" height="60" rx="4" fill="white" stroke="#2872cf" stroke-width="2"/>
<path d="M53 30h78l11 22H42z" fill="#cbe3ff"/>
<path d="M53 30h15l-6 22H42zm31 0h16l2 22H82zm32 0h15l11 22h-20z" fill="#2379ed"/>
<path d="M42 52h100a10 10 0 0 1-20 0 10 10 0 0 1-20 0 10 10 0 0 1-20 0 10 10 0 0 1-20 0 10 10 0 0 1-20 0" fill="#96c3ff"/>
<path d="M42 52h20a10 10 0 0 1-20 0m40 0h20a10 10 0 0 1-20 0m40 0h20a10 10 0 0 1-20 0" fill="#125ebe"/>
<rect x="60" y="70" width="34" height="24" rx="3" fill="#dbeeff"/><path d="M67 85l9-9m-2 13 12-12" stroke="white" stroke-width="3"/>
<path d="M102 105V69h22v36" fill="#5799ef"/><circle cx="108" cy="87" r="2" fill="white"/>
<path d="M146 12v16m-8-8h16M34 32v10m-5-5h10" stroke="#eda835" stroke-width="3" stroke-linecap="round"/></svg>`;

export const directoryStyles = `<style>
*{box-sizing:border-box}body{margin:0;color:#172438;background:linear-gradient(#eaf3ff,transparent 390px),#f5f9fe;
font:16px/1.65 "HarmonyOS Sans SC","PingFang SC","Microsoft YaHei",sans-serif;min-height:100vh}
main{width:min(940px,90%);margin:auto;padding:clamp(32px,8vh,90px) 0}
h1,h2,p{margin:0}h1{font-size:clamp(26px,4vw,36px);letter-spacing:-.02em}h2{font-size:20px}
p,span{color:#5d6b7e;font-size:15px}a{color:#075dc5;text-underline-offset:4px}
:focus-visible{outline:3px solid #1769cf;outline-offset:4px}
.action,button{display:inline-flex;align-items:center;justify-content:center;background:#0966d6;color:white;
border:0;border-radius:10px;padding:0 22px;min-height:46px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.action:hover,button:hover{background:#0053b6}
.notice{display:grid;place-content:center;text-align:center;min-height:100svh;padding:36px 0}
.notice svg,.empty svg{display:block;margin:0 auto 20px}.notice p,.empty p{margin:8px auto 0;max-width:30em;text-wrap:pretty}
.notice .action{margin:26px auto 0}.tag{font:bold 13px/2 monospace;letter-spacing:.14em;color:#075dc5}
form,.empty,li{background:white;border-radius:18px;border:1px solid #e1e9f3;box-shadow:0 6px 24px #14396608}
form{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin:28px 0 18px;padding:16px}
label,select{flex:1;min-width:150px}input,select{font:inherit;padding:0 12px;color:inherit;background:white;border:1px solid #b6c8de;border-radius:10px;height:46px;width:100%}
.empty{text-align:center;padding:44px 18px}.empty a{display:inline-block;padding:12px}
ul{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:16px;padding:0;list-style:none}
li{padding:16px;overflow-wrap:anywhere}li a{display:block;color:inherit;font-size:18px;font-weight:600;text-decoration:none}
li a:hover{color:#075dc5}img{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:10px}nav{text-align:center}
.skip-link:not(:focus),label span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media(max-width:600px){form{display:grid;grid-template-columns:1fr auto}label,select{grid-column:1/-1}form a{padding:9px}}
</style>`;

export function directoryEmpty(filtered: boolean) {
  return `<section class="empty">${shop}${filtered
    ? '<h2>没有找到符合条件的商家</h2><p>试试其他城市或行业，或清除筛选条件。</p><a href="/directory">查看全部商家</a>'
    : '<h2>暂时没有公开的商家</h2><p>商家发布名片后，会在这里展示。请稍后再来看看。</p>'}</section>`;
}

export function renderPublicNotice(status: 404 | 410) {
  const title = status === 404 ? '未找到商家名片' : '商家名片已下线';
  const hint = status === 404 ? '链接可能有误或已失效，请检查地址，或在名录中查找商家。' : '这张名片已停止展示，你可以在名录中浏览其他商家。';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${title} · 畅营家商家名录</title>${directoryStyles}</head>
<body><main class="notice">${shop}<div class="tag">${status}</div><h1>${title}</h1><p>${hint}</p>
<a class="action" href="/directory">浏览商家名录</a></main></body></html>`;
}
