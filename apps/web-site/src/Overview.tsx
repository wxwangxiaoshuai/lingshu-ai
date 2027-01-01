import { platforms } from './catalog';
import { roles, scenes } from './examples';
import { Neighborhood } from './Neighborhood';
import { Button } from '@lingshu/ui/button';
import { ShopScene } from './ShopScene';
import { useShopScene } from './scripts/shop-scene';

type TaskLink = { selectStep: (step: number) => void; };

export function Hero({ origin, selectStep }: TaskLink & { origin: string; }) {
  const scene = useShopScene();
  return (
    <section id="hero"><div className="wrap stage">
      <div className="intro">
        <div className="kicker"><svg aria-hidden="true"><use href="#spark" /></svg> 门店和小企业的 AI 获客助手</div>
        <h1 aria-label="你专心做生意，AI 帮你找新客">你专心做生意<br /><em>AI 帮你找新客</em></h1>
        <p className="lead">顾客问 AI 时，能找到你的店吗？<span>补齐门店资料，让 AI 写推广稿、拟回复。</span></p>
        <div className="actions">
          <a className="btn primary" href={origin + "/geo"}><svg aria-hidden="true"><use href="#spark" /></svg> 免费诊断我的店</a>
          <a className="btn secondary" id="start" onClick={() => selectStep(0)} href="#studio"><svg aria-hidden="true"><use href="#play" /></svg>看行业演示</a></div>
        <small className="hero-proof"><svg aria-hidden="true"><use href="#shield" /></svg>首次免费，需登录并拥有门店管理权限</small></div>
      <div ref={scene.art} className={scene.running ? "art running" : "art"}>
        <Neighborhood />
        <img ref={scene.image} className="storefront" src="/store.webp" srcSet="/store-small.webp 760w, /store.webp 1402w"
          sizes="(max-width: 960px) min(88vw, 480px), (orientation: portrait) 78vw, min(48vw, 800px)"
          width="1402" height="1122" alt="" fetchPriority="high" />
        <ShopScene />
        <div className="signal query" aria-hidden="true"><svg><use href="#search" /></svg>附近哪家咖啡店适合办公？</div>
        <div className="signal response" aria-hidden="true"><img src="/crew/0.webp" alt="" width="48" height="48" />
          <div><strong>AI 经营总管家</strong><span>建议补充 Wi-Fi 和插座信息</span></div>
        </div>
        <Button type="button" id="motion" aria-label={scene.label} title={scene.label}
          hidden={!scene.ready} className={scene.paused ? "paused" : undefined} onClick={scene.toggle}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6v12M16 6v12" strokeWidth="3" /><use href="#play" /></svg>
        </Button>
      </div>
      <div className="tour" role="group" aria-label="快速了解畅营家">
        <a href="#channels"><b>{platforms.length}</b> 个渠道入口<svg aria-hidden="true"><use href="#arrow" /></svg></a>
        <a href="#studio"><b>{scenes.length - 1}</b> 个行业示例<svg aria-hidden="true"><use href="#arrow" /></svg></a>
        <a href="#squad"><b>{roles.length}</b> 位数字员工<svg aria-hidden="true"><use href="#arrow" /></svg></a>
      </div></div></section>
  );
}

export function Comparison({ selectStep }: TaskLink) {
  return (
    <section className="wrap block" id="compare">
      <div className="eyebrow">日常经营</div><h2>开店一天，<span>AI 能分担什么？</span></h2>
      <p className="section-sub">点开时段，查看文案、回复和复盘。</p><div className="day">
        <div className="day-heading"><span>店里忙的事</span><span><svg aria-hidden="true"><use href="#cyj-mark" /></svg>畅营家准备好的内容</span></div>
        <div className="moment"><time dateTime="09:00"><i aria-hidden="true"></i>09:00</time>
          <p><img src="/scenes/day-0.webp" alt="" loading="lazy" width="480" height="240" />开店前，想今天发什么</p>
          <a className="day-task" onClick={() => selectStep(0)} href="#studio"><img className="crew" alt="" loading="lazy" width="96" height="96" aria-hidden="true" data-crew="1" src="/crew/1.webp" /><div><strong>获客官</strong>写推广稿，给配图建议</div><span>看推广稿</span><svg aria-hidden="true"><use href="#arrow" /></svg></a></div>
        <div className="moment"><time dateTime="14:00"><i aria-hidden="true"></i>14:00</time>
          <p><img src="/scenes/day-1.webp" alt="" loading="lazy" width="480" height="240" />接待中，顾客来问预约</p>
          <a className="day-task" onClick={() => selectStep(1)} href="#studio"><img className="crew" alt="" loading="lazy" width="96" height="96" aria-hidden="true" data-crew="3" src="/crew/3.webp" /><div><strong>企微私域管家</strong>查门店资料，拟好回复</div><span>看回复</span><svg aria-hidden="true"><use href="#arrow" /></svg></a></div>
        <div className="moment"><time dateTime="21:00"><i aria-hidden="true"></i>21:00</time>
          <p><img src="/scenes/day-2.webp" alt="" loading="lazy" width="480" height="240" />打烊后，查漏回的消息</p>
          <a className="day-task" onClick={() => selectStep(2)} href="#studio"><img className="crew" alt="" loading="lazy" width="96" height="96" aria-hidden="true" data-crew="6" src="/crew/6.webp" /><div><strong>经营分析大脑</strong>复盘咨询，列跟进清单</div><span>看复盘</span><svg aria-hidden="true"><use href="#arrow" /></svg></a></div>
      </div></section>
  );
}
