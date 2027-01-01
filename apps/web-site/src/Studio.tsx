import { Button } from '@lingshu/ui/button';
import { useLayoutEffect, useState, useRef, type CSSProperties } from 'react';
import { Tabs } from './Tabs';
import { scenes, variants, metrics, roles, team, channels, outcome } from './examples';

function Graph({ industry, hidden }: { industry: number; hidden: boolean; }) {
  if (hidden) return <div id="graph" aria-hidden="true" hidden />;
  const [from, total, to, number] = metrics[industry]!;
  const metric = (n: number, label: string) => <div><b>{n}<small>{label[0]}</small></b>{label.slice(1)}</div>;
  return <div id="graph" aria-hidden="true" hidden={hidden} style={{ '--portion': number / total * 360 + 'deg' } as CSSProperties}>
    {metric(total, from)}<svg><use href="#arrow" /></svg>{metric(number, to)}<i />
  </div>;
}

export interface Demo {
  industry: number; step: number; revised: boolean[];
}

function Delivery({ demo }: { demo: Demo; }) {
  const { industry, step, revised } = demo;
  const scene = scenes[industry]!;
  const role = team[step]!;
  const [title, body, note] = [scene[3], scene[4], scene[5]][step]!;
  const [alternate, draft, reply] = variants[industry]!;
  return <>
    <div className="by">
      <img className="crew" alt="" loading="lazy" aria-hidden="true" id="avatar" src={"/crew/" + role + ".webp"} width="96" height="96" />
      <div><strong id="author">{roles[role]![0]}</strong><small id="kind">{['推广草稿 · 待确认', '顾客咨询 · 建议回复', '经营复盘 · 示例数据'][step]}</small></div>
      <span className="channel-badge" id="channelBadge">{channels[step]}</span></div>
    <div id="delivery" className={["draft", "conversation", "report"][step]} aria-live="polite" aria-atomic="true">
      <div className="headline"><h3 id="subject">{!step && revised[0] ? alternate : title}</h3>
        <img id="scenePhoto" src={"/scenes/" + industry + ".webp"} className="artwork" alt="" width="410" height="410" loading="lazy" /></div>
      <Graph industry={industry} hidden={step !== 2} />
      <p id="result">{revised[step] ? [draft, reply][step] : body}</p>
      <div className="note"><svg aria-hidden="true"><use href="#spark" /></svg><span id="note">{note}</span></div></div>
  </>;
}

function Industries({ industry, choose }: { industry: number; choose: (i: number) => void }) {
  const [expanded, expand] = useState(false);
  const picker = useRef<HTMLDivElement>(null);

  // 只移动行业栏，不改变页面纵向位置。折叠、切行业或旋转屏幕后都能看到所选项。
  useLayoutEffect(() => {
    const list = picker.current!.querySelector<HTMLElement>('#industries')!;
    const reveal = () => {
      if (expanded || list.scrollWidth <= list.clientWidth) return;
      const tab = list.querySelector<HTMLElement>('[aria-selected=true]')!;
      list.scrollLeft = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [industry, expanded]);

  return <div className="industry-picker" ref={picker} data-expanded={expanded}>
    <Tabs id="industries" selected={industry} select={choose} />
    <Button type="button" className="industry-more" aria-expanded={expanded}
      aria-controls="industries" aria-label={expanded ? '收起行业列表' : '展开全部行业'}
      onClick={() => expand(!expanded)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </Button>
  </div>;
}

export function Studio({ demo, update }: { demo: Demo; update: (value: Demo) => void; }) {
  const { industry, step, revised } = demo;
  const choose = (index: number) => update({ industry: index, step: 0, revised: [false, false] });
  const selectStep = (index: number) => update({ ...demo, step: index });
  const revise = () => step === 2 ? choose(industry) : update({ ...demo, revised: revised.map((v, i) => i === step ? !v : v) });
  const link = useRef<HTMLAnchorElement>(null);
  const advance = () => {
    selectStep(step + 1);
    if (step === 1) requestAnimationFrame(() => link.current?.focus({ preventScroll: true }));
  };
  const scene = scenes[industry]!;
  const split = scene[2].indexOf('，') + 1;
  return (
    <section className="wrap block" id="studio" data-example={[industry, step, !!revised[step]].join("-")}>
      <div className="eyebrow">行业演示</div><h2>从一句话到<span id="outcome">{outcome[industry]}</span></h2>
      <p className="section-sub">选个行业，试写推广稿、回咨询、看复盘。</p>
      <Industries industry={industry} choose={choose} />
      <div className="workbench" id="preview" aria-labelledby={"industries-" + industry} role="tabpanel">
        <div className="wb-chrome">
          <div className="wb-dots"><i></i><i></i><i></i></div>
          <div className="wb-title"><svg aria-hidden="true"><use href="#cyj-mark" /></svg><span id="wbStore">{scene[1] + ' · AI 经营工作台'}</span></div>
          <span className="wb-pill"><i></i>演示中</span></div>
        <div className="demo">
          <svg className="dispatch" aria-hidden="true"><path /><path /><circle r="4" /></svg>
          <div className="brief">
            <div className="goal-bubble"><small>老板说</small><h3 id="goal">{scene[2].slice(0, split)}<span>{scene[2].slice(split)}</span></h3></div>
            <div className="rail-label">总管家分配的任务</div>
            <Tabs id="steps" selected={step} select={selectStep} /></div>
          <div className="desk" id="task" aria-labelledby={"steps-" + step} role="tabpanel">
            <Delivery demo={demo} />
            <div className="desk-bar">
              <span className="step-count" aria-label={"第 " + (step + 1) + " 步，共 3 步"}><b>0{step + 1}</b> / 03</span>
              <Button type="button" className="btn secondary" id="revise" onClick={revise}>{revised[step] ? '对照原稿' : ['换个写法', '精简回复', '重看演示'][step]}</Button>
              <Button type="button" className="btn primary" id="next" hidden={step === 2} onClick={advance}>{step ? '看复盘结果 →' : '看顾客咨询 →'}</Button>
              <a href="#discover" id="toSearch" className="btn primary" ref={link} hidden={step !== 2}>看顾客怎么搜店 <svg className="down" aria-hidden="true"><use href="#arrow" /></svg></a>
            </div></div>
        </div></div>
      <small className="demo-hint">演示使用示例数据，不会发布内容或联系顾客</small></section>
  );
}
