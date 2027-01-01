import { Button } from '@lingshu/ui/button';
import { useState } from 'react';
import { Badge, platforms, tasks } from './catalog';
import { moveFocus } from './Tabs';

function Routes({ task, chosen }: { task: number; chosen: number; }) {
  return <div className="channel-links" aria-hidden="true">
    <svg viewBox="0 0 800 180" preserveAspectRatio="none">{platforms.map(([name, groups], i) => {
      const x = 50 + (i % 8) * 100, y = i < 8 ? 4 : 176, dy = i < 8 ? -1 : 1;
      const path = 'M400 90 C' + [400 + (x - 400) * .5, 90 + dy * 12, x, 90 + dy * 9, x, y].join(' ');
      const active = chosen < 0 ? groups.includes(task) : i === chosen;
      return <g key={name} className={active ? 'lit' : task || chosen >= 0 ? 'muted' : ''}>
        <path d={path} /><g className="packet"><circle r="9" /><circle r="3.5" /></g>
        <circle cx={x} cy={y} r="3" />
      </g>;
    })}</svg>
    <span><svg><use href="#cyj-mark" /></svg></span>
  </div>;
}

// 切换经营任务时，同步展示一条店主可以实际提出的需求。
const requests = [
  '周末有空位，怎么让附近的顾客知道？',
  '把这组门店照片写成一篇周末推广稿。',
  '评论里哪些人在问价格、地址和预约？',
  '顾客问周末去哪吃饭，AI 会提到我的店吗？',
  '帮我查查附近有哪些可以合作的商家。',
  '哪些老顾客问过价格，还没约时间？',
];

export function Channels() {
  const [task, setTask] = useState(0);
  const [chosen, choose] = useState(-1);
  const [label, description] = tasks[task]!;
  const count = platforms.filter(([, groups]) => groups.includes(task)).length;
  const title = task ? label + ' · ' + count + ' 个入口' : '渠道概览';
  const platform = platforms[chosen];
  return (
    <section id="channels" aria-labelledby="channelTitle">
      <div className="wrap coverage"><div className="copy">
        <div className="eyebrow" id="reach">渠道能力 · {tasks.length - 1} 类经营任务</div>
        <h2 id="channelTitle">{platforms.length} 个渠道，<br /><span>能帮你做什么？</span></h2>
        <p>先选经营任务，再点开高亮的平台。</p>
        <div className="request-sample">
          <span><svg aria-hidden="true"><use href="#chat" /></svg>你可以这样问</span>
          <p>{requests[task]}</p>
        </div>
        <a className="textlink" href="#compare">看门店一天的工作安排 <svg className="down" aria-hidden="true"><use href="#arrow" /></svg></a>
      </div>
        <div className="network" data-route={task + "-" + chosen}><div id="purposes" role="group" aria-label="按经营任务点亮平台" onKeyDown={moveFocus}>
          {tasks.map(([name], i) => <Button type="button" key={name} aria-controls="capability"
            aria-pressed={task === i} onClick={() => { setTask(i); choose(-1); }}>{name}</Button>)}
        </div>
          <Routes task={task} chosen={chosen} />
          <div id="destinations" role="group" aria-label="选择渠道查看支持的操作" onKeyDown={moveFocus}>
            {platforms.map(([name, groups], i) => {
              const match = !task || groups.includes(task);
              return <Button type="button" key={name} aria-controls="capability" aria-pressed={chosen === i}
                aria-label={name + (task && match ? '，支持' + label : '')}
                className={!match ? 'quiet' : task ? 'supported' : ''}
                onClick={() => { if (!match) setTask(0); choose(i); }}>
                <Badge index={i} />{name}
              </Button>;
            })}
          </div>
          <div className="explain" role="status" aria-atomic="true">
            <svg aria-hidden="true"><use href="#spark" /></svg><strong id="sourceName">{platform?.[0] ?? title}</strong><span id="capability">{platform?.[2] ?? description}</span>
          </div>
        </div></div></section>
  );
}
