import { Passage } from './Passage';
import { Button } from '@lingshu/ui/button';
import { useState } from 'react';
import { scenes, search } from './examples';
import { Badge, platforms } from './catalog';

export function Discover({ origin, industry, selectRole }: {
  origin: string; industry: number; selectRole: (i: number) => void;
}) {
  const [after, setAfter] = useState(true);
  const [question, before, answer, ...items] = search[industry]!;
  const name = scenes[industry]![1].split(' · ')[0]!;
  return (
    <section className="geo-band" id="discover"><div className="wrap block geo-grid">
      <div className="copy">
        <div className="eyebrow">AI 搜店诊断</div><h2>顾客问 AI，<br />能找到<span>你的店</span>吗？</h2>
        <p>对比门店资料补齐前后，AI 会怎么回答。</p>
        <ul className="engines" aria-label="支持搜店诊断的平台">
          {platforms.map(([title, groups], i) => groups.includes(3) && <li key={title}><Badge index={i} />{title}</li>)}
        </ul></div>
      <div className="geo-card" id="geoCard" data-state={after ? 'after' : 'before'}>
        <div className="street">
          <img className="district" src="/district.webp" srcSet="/district-small.webp 900w, /district.webp 1620w" sizes="(max-width: 960px) 600px, 50vw" alt="" width="1620" height="540" loading="lazy" />
          <div className="radar" aria-hidden="true"><i></i><i></i><div><b></b></div></div>
          <div className="geo-switch" role="group" aria-label="对比补齐资料前后的回答示例">
            <Button type="button" id="geoBefore" aria-pressed={!after} onClick={() => setAfter(false)}>补齐资料前</Button><Button type="button" id="geoAfter" aria-pressed={after} onClick={() => setAfter(true)}>补齐资料后</Button></div>
          <span id="geoPin"><svg aria-hidden="true"><use href="#pin" /></svg><strong id="geoBadge">{after ? name : '未提及' + name}</strong></span></div>
        <div className="geo-body" aria-live="polite">
          <h3><svg aria-hidden="true"><use href="#search" /></svg><span id="geoQuery">{question}</span></h3>
          <div className="finding"><svg aria-hidden="true"><use href={after ? "#check" : "#search"} /></svg>
            {after ? "示例回答提到了门店" : "示例回答未提及门店"}</div>
          <p id="geoSnippet">{after ? answer : before}</p>
          <ul id="geoChecks">{items.map(item => <li key={item} aria-label={item + (after ? '已补齐' : '待核对')}>{item}</li>)}</ul>
          <small>仅为示例，实际回答因平台、位置和提问而异。</small></div>
        <a id="geoCrew" onClick={() => selectRole(2)} href="#squad"><img className="crew" alt="" loading="lazy" width="80" height="80" aria-hidden="true" data-crew="2" src="/crew/2.webp" />看 GEO 专员会核对哪些资料<svg aria-hidden="true"><use href="#arrow" /></svg></a>
      </div>
      <div className="geo-actions">
        <a className="btn primary" href={origin + "/geo"}><svg aria-hidden="true"><use href="#spark" /></svg> 免费诊断我的店</a>
        <small>首次诊断免费，需登录并有门店管理权限</small>
      </div></div>
      <Passage side="entry" /><Passage side="exit" />
    </section>
  );
}
