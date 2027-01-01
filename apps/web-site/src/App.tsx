import { useState } from 'react';
import { Symbols } from './Symbols';
import { Header } from './Header';
import { Comparison, Hero } from './Overview';
import { Channels } from './Channels';
import { Studio, type Demo } from './Studio';
import { Discover } from './Discover';
import { Squad } from './Squad';
import { Review } from './Review';
import { Pricing, Questions, Footer } from './Pricing';

// 行业贯穿工作台、搜店示例和数字员工。跨区跳转只切换任务，保留访客的改写版本。
export function App({ origin }: { origin: string; }) {
  const [demo, update] = useState<Demo>({ industry: 0, step: 0, revised: [false, false] });
  const [role, selectRole] = useState(0);
  const selectStep = (step: number) => update(previous => ({ ...previous, step }));
  return <>
    <a className="skip" href="#hero">跳至正文</a>
    <Symbols />
    <Header origin={origin} />
    <main>
      <Hero origin={origin} selectStep={selectStep} />
      <Channels />
      <Comparison selectStep={selectStep} />
      <Studio demo={demo} update={update} />
      <Discover origin={origin} industry={demo.industry} selectRole={selectRole} />
      <Squad industry={demo.industry} role={role} select={selectRole} />
      <Review origin={origin} />
      <Pricing origin={origin} />
      <Questions origin={origin} />
    </main>
    <Footer origin={origin} />
  </>;
}
