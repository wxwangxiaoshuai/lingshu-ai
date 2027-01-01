import { Button } from '@lingshu/ui/button';
import { Tabs, Avatar } from './Tabs';
import { roles, shortNames, examples, scenes, search } from './examples';

function Partners({ names, select }: { names: string; select: (i: number) => void; }) {
  return names.split(' · ').map(name => {
    const i = roles.findIndex(role => role[0] === name);
    return <Button type="button" key={name} onClick={() => {
      select(i);
      document.getElementById('people-' + i)?.focus({ preventScroll: true });
    }}><Avatar index={i} />{shortNames[i]}</Button>;
  });
}

export function Squad({ industry, role, select }: {
  industry: number; role: number; select: (i: number) => void;
}) {
  const [name, job, group, partners] = roles[role]!;
  let [, question, answer] = examples[role]!;
  if (role === 1) {
    question = '怎么在推广里讲清门店特色？';
    answer = scenes[industry]![3][1];
  }
  if (role === 2) {
    question = search[industry]![0];
    answer = '针对这个问题，我会先核对' + search[industry]!.slice(3).join('、') + '，再请获客官写进推广稿。';
  }
  return (
    <section id="squad" data-role={role}><div className="wrap block">
      <div className="eyebrow">数字员工</div><h2>一个总管家，<span>七位专业搭档</span></h2>
      <p className="section-sub">点选一位员工，看它怎么解决门店难题。</p>
      <a className="team-offer textlink" href="#pricing">为我的门店选套餐 <svg aria-hidden="true"><use href="#arrow" /></svg></a>
      <Tabs id="people" selected={role} select={select} />
      <div className="profile" id="roleIntro" aria-labelledby={"people-" + role} role="tabpanel" aria-live="polite" aria-atomic="true">
        <div className="portrait" aria-hidden="true">
          <div className="platform"><i></i></div>
          <div className="projection"></div>
          <svg viewBox="0 0 440 320" className="traces">
            <ellipse cx="220" cy="168" rx="211" ry="78" transform="rotate(-19 220 168)" />
            <ellipse cx="220" cy="168" rx="210" ry="75" transform="rotate(21 220 168)" />
            <path d="M28 241Q-11 108 122 56M340 55Q454 128 412 229M45 188Q42 112 106 76" />
            <circle cx="50" cy="109" r="6" /><circle cx="413" cy="139" r="7" /><circle cx="45" cy="185" r="4" />
          </svg>
          <img className="crew" alt="" loading="lazy" id="face" src={"/crew/" + role + ".webp"} width="480" height="480" /></div>
        <svg className="relay" aria-hidden="true"><path /><path /><circle r="4" /></svg>
        <div className="bio">
          <span className="role-group-tag" id="roleGroup">{group}</span>
          <h3 id="name">{name}</h3>
          <p id="job">{job}</p>
          <div className="prompt" id="request">{question}</div>
          <div className="answer"><img className="crew" width="40" height="40" loading="lazy" alt="" src={"/crew/" + role + ".webp"} /><span id="answer">{answer}</span></div>
          <div className="handoff">协作搭档<span id="partners"><Partners names={partners} select={select} /></span></div></div>
      </div></div></section>
  );
}
