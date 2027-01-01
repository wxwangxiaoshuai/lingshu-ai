import { Button } from '@lingshu/ui/button';
import { useState } from 'react';
const messages = [
  '“全城最好的服务”难以证实。写清周末几点关门，顾客更好安排时间。',
  '请按门店资料核对营业时间，再确认发布账号和时间。',
  '你已确认这份稿件。实际发布时，电脑助手会按设定时间提交。',
];

export function Review({ origin }: { origin: string; }) {
  const [phase, setPhase] = useState(0);
  const [compare, toggle] = useState(false);
  const revised = phase > 0 && !compare;
  return (
    <section id="vision" className="wrap block">
      <div className="copy">
        <div className="eyebrow">发布确认</div><h2>文案交给 AI，<br />发布由<span>你</span>拍板</h2>
        <p>把夸张的宣传语改成顾客关心的营业时间。<br />你确认后，电脑助手才会发布。</p></div>
      <div className="review"><div className="sheet" data-phase={phase}>
        <div className="by"><svg aria-hidden="true"><use href="#shield" /></svg><h3>发布前确认</h3><small>演示 · 不会发布</small></div>
        <div className="meta">
          <span><svg aria-hidden="true"><use href="#store" /></svg>星桥门店 · 推广示例</span>
          <span><svg aria-hidden="true"><use href="#time" /></svg>周五 17:30 · 小红书</span></div>
        <div className="post-preview"><img src="/scenes/0.webp" width="410" height="410" alt="" loading="lazy" /><p id="ad" className={revised ? "revised" : ""} aria-live="polite">{revised ? <>周末想来店里看看？<mark>营业到 21:00</mark></> : <>周末来店体验<mark>全城最好的服务</mark></>}，<span>欢迎提前预约。</span></p></div>
        <div className="advice"><svg aria-hidden="true"><use id="statusIcon" href={phase === 2 ? "#check" : "#spark"} /></svg>
          <p id="reviewStatus" role="status">{messages[compare ? 0 : phase]}</p></div>
        <div className="source"><svg aria-hidden="true"><use href="#document" /></svg>门店资料 <span>周末营业至 21:00，可提前预约</span></div>
        <div className="review-actions">
          <div id="progress"><i></i><i></i><i></i><small id="phase">{["检查用词", "核对文案", "已确认"][phase]}</small></div>
          <Button type="button" id="original" className="textlink" aria-pressed={compare} hidden={phase !== 1} onClick={() => toggle(!compare)}>{compare ? "看改写稿" : "对照原稿"}</Button>
          <a className="textlink" id="seePlans" href="#pricing" hidden={phase !== 2}>查看套餐 <svg className="down" aria-hidden="true"><use href="#arrow" /></svg></a>
          <Button type="button" className="btn primary" id="approve" disabled={compare} onClick={() => setPhase((phase + 1) % 3)}>{["查看 AI 改写", "模拟确认发布", "重新演示"][phase]}</Button>
        </div></div></div><div className="safeguards"><ul className="safety-pillars">
          <li aria-current={phase === 0 ? "step" : undefined}><svg aria-hidden="true"><use href="#document" /></svg><div><strong>先查用词</strong><span>标出难以证实的用词，给出改写建议。</span></div></li>
          <li aria-current={phase === 1 ? "step" : undefined}><svg aria-hidden="true"><use href="#shield" /></svg><div><strong>你来确认</strong><span>核对文案、账号和发布时间。</span></div></li>
          <li aria-current={phase === 2 ? "step" : undefined}><svg aria-hidden="true"><use href="#laptop" /></svg><div><strong>本机发布</strong><span>电脑助手用已登录的账号发布，记录可查。</span></div></li>
        </ul>
        <a className="textlink download" href={origin + "/settings/desktop"}>去工作台下载电脑助手 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
      </div></section>
  );
}
