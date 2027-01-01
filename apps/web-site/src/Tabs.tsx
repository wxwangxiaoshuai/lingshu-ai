import type { KeyboardEvent } from 'react';
import { Button } from '@lingshu/ui/button';
import { scenes, stages, team, roles, examples, shortNames } from './examples';

export function Avatar({ index }: { index: number; }) {
  return <img className="crew" width="96" height="96" alt="" loading="lazy" src={'/crew/' + index + '.webp'} />;
}

// 渠道网格按实际列数跨行，普通标签栏按文档顺序循环。
export function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const group = event.currentTarget;
  const buttons = Array.from(group.querySelectorAll('button'));
  const index = buttons.findIndex(item => item === event.target);
  if (index < 0) return;
  const moves: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buttons.length - 1 };
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const columns = group.getAttribute('role') === 'tablist' ? 1 : buttons.filter(item => item.offsetTop === buttons[0]!.offsetTop).length;
    if (columns === buttons.length) return;
    moves[event.key] = index + (event.key === 'ArrowUp' ? -columns : columns);
  }
  if (!Object.hasOwn(moves, event.key)) return;
  const next = moves[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const target = buttons[(next + buttons.length) % buttons.length]!;
  target.focus();
  target.click();
}

const groups = {
  people: { label: '选择数字员工', panel: 'roleIntro', items: roles.map(r => r[0]) },
  steps: { label: '切换任务阶段', panel: 'task', items: stages },
  industries: { label: '选择行业', panel: 'preview', items: scenes.map(s => s[0]) },
};

export function Tabs({ id, selected, select }: {
  id: keyof typeof groups; selected: number; select: (index: number) => void;
}) {
  const { label, panel, items } = groups[id];
  return <div id={id} role="tablist" aria-label={label} onKeyDown={moveFocus}>
    {items.map((name, i) => <Button type="button" key={name} id={id + '-' + i} role="tab"
      aria-label={id === 'people' ? name : undefined} aria-controls={panel} aria-selected={selected === i}
      tabIndex={i === selected ? 0 : -1} data-done={id === 'steps' ? i < selected : undefined} onClick={() => select(i)}>
      {id === 'industries' && name}
      {id === 'people' && <><Avatar index={i} /><span className="person-info">
        <span className="person-name">{shortNames[i]}</span>
        <span className="person-duty">{examples[i]![0]}</span>
      </span></>}
      {id === 'steps' && <><Avatar index={team[i]!} /><span className="step-text">
        <span className="step-title">{name}</span><small>{roles[team[i]!]![0]}</small>
      </span><span className="step-status">{i < selected ? '已完成' : i === selected ? '查看中' : '待交接'}</span></>}
    </Button>)}
  </div>;
}
