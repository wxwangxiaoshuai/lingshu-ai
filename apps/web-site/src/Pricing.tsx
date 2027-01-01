import { Button } from '@lingshu/ui/button';
import { useEffect, useState } from 'react';

function openGuide() {
  const guide = document.querySelector<HTMLDetailsElement>('#planGuide');
  if (guide) guide.open = true;
}

function usePlanDetails() {
  const [compact, setCompact] = useState(false);
  const [expanded, setExpanded] = useState<number[]>([]);
  useEffect(() => {
    const media = matchMedia('(max-width:960px)');
    const layout = () => { setCompact(media.matches); setExpanded([]); };
    layout();
    media.addEventListener('change', layout);
    if (location.hash === '#planGuide') openGuide();
    return () => media.removeEventListener('change', layout);
  }, []);
  const open = (i: number) => !compact || expanded.includes(i);
  function toggle(i: number, name: string) {
    const label = open(i) ? '收起权益' : '查看权益';
    return <Button type="button" hidden={!compact} aria-expanded={open(i)} aria-controls={'plan' + i}
      aria-label={label + ' · ' + name} onClick={() => setExpanded(current => current.includes(i) ? current.filter(v => v !== i) : [...current, i])}>{label}</Button>;
  }
  return { compact, open, toggle };
}

// 推荐只改变视觉重点，始终保留三个方案与独立权益开关供对照。
const needs = [
  ['先试效果', '推荐面试体验礼包，30 天内试写推广稿、模拟接待。', 'spark'],
  ['经营单店', '推荐轻量获客组，适合日常推广和跟进老客。', 'store'],
  ['管理多店', '推荐全能增长小队，最多巡检 10 家店，按店分流咨询。', 'pin'],
] as const;

function PlanPicker({ selected, choose }: { selected: number; choose: (i: number) => void; }) {
  return <>
    <div className="plan-picker" role="group" aria-label="按经营需求推荐套餐">
      {needs.map(([label, , icon], i) =>
        <Button type="button" key={label} aria-pressed={selected === i}
          aria-controls="plans" onClick={() => choose(i)}>
          <svg aria-hidden="true"><use href={'#' + icon} /></svg>{label}
        </Button>)}
    </div>
    <p role="status" className="plan-reason">{needs[selected]![1]}</p>
  </>;
}

function PlanCards({ origin, selected }: { origin: string; selected: number }) {
  const { compact, open, toggle } = usePlanDetails();
  const cards = [
    <article key={0} data-plan={0} className={selected === 0 ? "plan-card featured" : "plan-card"}><div className="plan-head">
          <img className="plan-art" src="/welcome.webp" alt="" width="360" height="360" loading="lazy" />
          <div><span className="intent">初次体验</span><h3>面试体验礼包</h3></div>
          <div className="price">¥9.9 <small>一次性</small></div><p><span>5,000 积分，</span>试写推广稿，体验模拟接待</p></div>
          <div className="perks">{toggle(0, "面试体验礼包")}<ul className="plan-features" id="plan0" hidden={!open(0)}>
            <li><svg aria-hidden="true"><use href="#credits" /></svg><span><strong>5,000 积分</strong>，30 天有效</span></li>
            <li><svg aria-hidden="true"><use href="#laptop" /></svg><span><strong>1 台电脑</strong> · <strong>3 个账号</strong> · <strong>2 GB</strong> 素材</span></li>
            <li><svg aria-hidden="true"><use href="#search" /></svg><span>1 次搜店诊断，1 份优化草稿</span></li>
            <li><svg aria-hidden="true"><use href="#pin" /></svg><span>地图找客累计 <strong>2 次</strong>，不按月重置</span></li>
            <li><svg aria-hidden="true"><use href="#chat" /></svg><span>企微模拟接待，体验回复流程</span></li>
          </ul>
            <a className={selected === 0 ? "btn primary" : "btn secondary"} href={origin + "/register"}>注册选购体验包 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
            <small>注册 30 天内未付费商家限购 1 次</small></div></article>,
    <article key={1} data-plan={1} className={selected === 1 ? "plan-card featured" : "plan-card"}><div className="plan-head">
          <img className="plan-art" src="/shop.webp" alt="" width="360" height="360" loading="lazy" />
          <div><span className="intent">单店经营</span><h3>轻量获客组</h3></div>
          <div className="price">¥199 <small>/ 月</small></div><p><span>每月 15,000 积分，</span>写推广、接咨询、跟进老客</p></div>
          <div className="perks">{toggle(1, "轻量获客组")}<ul className="plan-features" id="plan1" hidden={!open(1)}>
            <li><svg aria-hidden="true"><use href="#credits" /></svg><span>每月 <strong>15,000 积分</strong></span></li>
            <li><svg aria-hidden="true"><use href="#laptop" /></svg><span><strong>3 台电脑</strong> · <strong>15 个账号</strong> · <strong>20 GB</strong> 素材</span></li>
            <li><svg aria-hidden="true"><use href="#search" /></svg><span>AI 搜店收录 <strong>1 家</strong>，手动巡检</span></li>
            <li><svg aria-hidden="true"><use href="#pin" /></svg><span>地图找客 <strong>30 次/月</strong>，支持竞品巡店</span></li>
            <li><svg aria-hidden="true"><use href="#chat" /></svg><span>企微绑定、客服接待与老客唤醒</span></li>
          </ul>
            <a className={selected === 1 ? "btn primary" : "btn secondary"} href={origin + "/register"}>注册选购单店套餐 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
            <small>升级套餐时按剩余天数折算</small></div></article>,
    <article key={2} data-plan={2} className={selected === 2 ? "plan-card featured" : "plan-card"}><div className="plan-head">
          <img className="plan-art" src="/chain.webp" alt="" width="360" height="360" loading="lazy" />
          <div><span className="intent">多店协作</span><h3>全能增长小队</h3></div>
          <div className="price">¥599 <small>/ 月</small></div><p><span>每月 55,000 积分，</span>定期查多家店，按门店分配咨询</p></div>
          <div className="perks">{toggle(2, "全能增长小队")}<ul className="plan-features" id="plan2" hidden={!open(2)}>
            <li><svg aria-hidden="true"><use href="#credits" /></svg><span>每月 <strong>55,000 积分</strong>，购买加油包 85 折</span></li>
            <li><svg aria-hidden="true"><use href="#laptop" /></svg><span><strong>15 台电脑</strong> · <strong>60 个账号</strong> · <strong>100 GB</strong> 素材</span></li>
            <li><svg aria-hidden="true"><use href="#search" /></svg><span>AI 搜店收录 <strong>10 家</strong>，定期巡检</span></li>
            <li><svg aria-hidden="true"><use href="#pin" /></svg><span>地图找客 <strong>150 次/月</strong>，支持商圈巡检</span></li>
            <li><svg aria-hidden="true"><use href="#chat" /></svg><span>企微多店分流，侧边栏不限次数</span></li>
          </ul>
            <a className={selected === 2 ? "btn primary" : "btn secondary"} href={origin + "/register"}>注册选购多店套餐 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
            <small>支持按老板、店长和运营分配权限</small></div></article>,
  ];
  // 移动端优先展示匹配方案，阅读和键盘顺序与屏幕一致。权益展开状态始终跟随套餐。
  const ordered = compact ? [cards[selected], ...cards.filter((_, i) => i !== selected)] : cards;
  return <div className="plan-cards" id="plans">{ordered}</div>;
}

export function Pricing({ origin }: { origin: string; }) {
  const [selected, choose] = useState(1);
  return (
    <section id="pricing" className="wrap block">
      <div className="eyebrow">套餐价格</div><h2>你的门店<span>适合哪一档？</span></h2>
      <PlanPicker selected={selected} choose={choose} />
      <PlanCards origin={origin} selected={selected} />
      <small className="pricing-note"><span>积分按用量扣减，配额以工作台为准。</span><a className="textlink" href="#planGuide" onClick={openGuide}>单店和多店怎么选？<svg className="down" aria-hidden="true"><use href="#arrow" /></svg></a><a className="textlink" href="#discover">首次搜店诊断免费</a></small></section>
  );
}

export function Questions({ origin }: { origin: string; }) {
  return (
    <div className="outro" id="faq"><section className="wrap faq-wrap">
      <div className="copy">
        <div className="eyebrow">常见问题</div><h2>开通前，<br />你可能想问</h2>
        <div className="ask"><img className="crew" alt="" loading="lazy" data-crew="0" src="/crew/0.webp" aria-hidden="true" width="192" height="192" /></div></div>
      <div className="faq-list">
        <details open><summary>首次搜店诊断要付费吗？</summary><p>不用。登录并拥有门店管理权限，就能免费做首次搜店诊断。想试写推广稿和模拟企微接待，可选 ¥9.9 体验包，含 5,000 积分，30 天有效。注册 30 天内未付费的商家限购一次。</p></details>
        <details id="planGuide"><summary>单店和多店怎么选？</summary><p>只需为一家店做搜店巡检、跟进顾客，可选轻量获客组。需要定期巡检多家店或把咨询分给不同门店，可选全能增长小队，支持 AI 搜店收录 10 家门店。<a href="#pricing" className="textlink">对比套餐权益</a></p></details>
        <details><summary>没有专职运营，怎么开始？</summary><p>填好门店资料，告诉总管家“这周想多接些新客”。AI 会准备推广稿和咨询回复，供你核对。</p></details>
        <details><summary>积分怎么扣？用不完怎么办？</summary><p>生成文案、配图和搜店诊断各自按用量扣积分，无法固定换算成篇数。积分不足可购买加油包。轻量获客组和全能增长小队每月赠送的积分，用不完的部分可结转 50% 至下月。</p></details>
        <details><summary>用电脑助手发布会被封号吗？</summary><p>平台会根据内容和账号行为独立判断，无法保证账号不受限制。电脑助手使用你在本机登录的账号，发布前请核对文案并遵守平台规则。</p></details>
        <details><summary>外出时也能审批吗？</summary><p>登录网页工作台即可查看报告、审核文案。要在本机发布内容或同步素材，需要保持电脑助手在线。</p></details>
      </div></section>
      <section className="wrap closing">
        <img className="evening" src="/evening.webp" width="1774" height="887" loading="lazy" alt="" />
        <h2><span>下一位顾客，</span><br />能在 AI 里找到你吗？</h2>
        <p>用顾客的一句提问，看看门店资料还缺什么。</p>
        <div className="actions">
          <a className="btn primary" href={origin + "/geo"}><svg aria-hidden="true"><use href="#spark" /></svg>免费诊断我的店</a>
          <a className="textlink" href={origin + "/register"}>注册账号 <svg className="out" aria-hidden="true"><use href="#arrow" /></svg></a>
        </div>
        <small>首次诊断免费，需登录并有门店管理权限</small></section></div>
  );
}

export function Footer({ origin }: { origin: string; }) {
  return (
    <footer className="site-footer"><div className="wrap footer-grid">
      <div className="footer-brand">
        <a className="logo" href="#top" translate="no"><svg aria-hidden="true"><use href="#cyj-mark" /></svg>畅营家</a>
        <p>门店和小企业的 AI 获客助手</p>
        <a className="textlink footer-demo" href="#studio">体验行业演示 <svg aria-hidden="true"><use href="#arrow" /></svg></a></div>
      <div className="footer-col"><h3>了解产品</h3>
        <a href="#compare">经营对比</a>
        <a href="#channels">渠道能力</a><a href="#discover">AI 搜店</a><a href="#studio">行业演示</a><a href="#squad">数字员工</a></div>
      <div className="footer-col"><h3>工作台</h3>
        <a href={origin + "/login"}>商家登录</a><a href={origin + "/register"}>免费注册</a><a href={origin + "/settings/desktop"}>电脑助手</a></div>
      <div className="footer-col"><h3>选购帮助</h3>
        <a href="#planGuide" onClick={openGuide}>选购指南</a>
        <a href="#pricing">套餐价格</a><a href="#vision">发布确认</a><a href="#faq">常见问题</a><a href="#top">返回顶部 <svg className="up" aria-hidden="true"><use href="#arrow" /></svg></a></div></div>
      <div className="wrap footer-bottom">
        <small translate="no">© 畅营家 · CYJHUB.COM</small>
        <small>演示数据均为示例，实际功能与配额以工作台为准</small></div></footer>
  );
}
