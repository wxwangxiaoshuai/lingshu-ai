import { createSignals } from './signals.js';

export function initMotion() {
// 沿用首屏的双轨线与蓝青色光点。两个交界只在视口内、且滚动时采样。
  const controller = new AbortController();
  const {signal} = controller;
  const watchers = [];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const playing = new Map();
  const visible = new Set();
  const pending = new Map();
  const arrivals = new Map();
  const ease = 'cubic-bezier(.2,.78,.23,1)';

  function play(el,frames,duration=400,delay=0,easing=ease) {
    if (!el || reduce.matches || document.hidden || !el.animate) return;
    playing.get(el)?.cancel();
    const motion = el.animate(frames,{duration,delay,easing,fill:'backwards'});
    playing.set(el,motion);
    const release = () => {
      if (playing.get(el) === motion) playing.delete(el);
    };
    motion.onfinish = motion.oncancel = release;
  }
  // 使用可见的起始帧。阅读、键盘导航及无动画偏好均不依赖入场完成。
  function rise(el,delay=0,y=12,duration=440) {
    play(el,[{opacity:.73,transform:'translateY('+y+'px)'},{opacity:1,transform:'translateY(0)'}],duration,delay);
  }
  function group(selector,gap=70) {
    all(selector).forEach((el,i) => rise(el,i*gap));
  }
  // 以实际内容的可见面积为准，快速跨屏时保留未播放的入场，返回后仍可看到。
  const repeat = new Map();
  function stop(el) {
    for (const [target,motion] of playing) {
      if (!el || el.contains(target)) motion.cancel();
    }
  }
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) stop();
    else visible.forEach(el => repeat.get(el)?.());
  },{signal});
  function arrive(el) {
    arrivals.delete(el);
    visible.add(el);
    (pending.get(el) ?? repeat.get(el))?.();
    pending.delete(el);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const el = entry.target;
      clearTimeout(arrivals.get(el));
      arrivals.delete(el);
      if (entry.intersectionRatio < .28) {
        if (visible.delete(el)) stop(el);
        continue;
      }
      arrivals.set(el,setTimeout(() => arrive(el),el.matches('.intro') ? 0 : 110));
    }
  },{rootMargin:'-64px 0px 0px',threshold:.28});
  function entrance(selector,action,replay=false) {
    const el = $(selector);
    (replay ? repeat : pending).set(el,action);
    observer.observe(el);
  }
  // 锚点跳转在目标区到达后再播放，只保留最后一次选择。
  function update(selector,attribute,action,target = selector) {
    const el = $(target);
    const source = $(selector);
    const watcher = new MutationObserver(records => {
      const old = records[0].oldValue;
      if (old === source.getAttribute(attribute)) return;
      const run = () => action(old);
      if (visible.has(el)) run();
      else pending.set(el,run);
    });
    watchers.push(watcher);
    watcher.observe(source,{attributes:true,attributeOldValue:true,attributeFilter:[attribute]});
  }

  function passage(side) {
    const band = $('.passage.'+side);
    const path = band.querySelector('.stream');
    const marker = path.nextElementSibling;
    const length = path.getTotalLength();
    return [band,() => {
      const rect = band.getBoundingClientRect();
      if (rect.top > innerHeight || rect.bottom < 0) return;
      const ratio = 1-(rect.top+rect.height*.5)/innerHeight;
      const p = Math.max(.02,Math.min(.98,ratio*1.12-.055));
      const point = path.getPointAtLength(p*length);
      path.setAttribute('stroke-dashoffset',.08-p);
      marker.setAttribute('transform','translate('+point.x+' '+point.y+')');
    }];
  }
  // 交界光带进入视口才订阅绘制，其他章节滚动时不读取布局。
  const bands = new Map([passage('entry'),passage('exit')]);
  const active = new Set();
  const edges = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) active.add(entry.target);
      else active.delete(entry.target);
    }
    scrollFrame();
  });
  bands.forEach((_,band) => edges.observe(band));
  let frame = 0;
  function scrollFrame() {
    if (frame || !active.size || document.hidden || reduce.matches) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      active.forEach(band => bands.get(band)());
    });
  }
  window.addEventListener('scroll',scrollFrame,{passive:true,signal});
  reduce.addEventListener('change',() => {
    if (reduce.matches) stop();
    scrollFrame();
  },{signal});

  // 根据当前卡片、头像的实际位置画线，窄屏使用横向任务栏。
  function route(selector,d,x,y,animate) {
    const svg = $(selector);
    const [base,pulse,end] = svg.children;
    base.setAttribute('d',d);
    pulse.setAttribute('d',d);
    end.setAttribute('cx',x);
    end.setAttribute('cy',y);
    if (!animate || reduce.matches) return;
    const length = base.getTotalLength();
    const dash = Math.min(56,length*.42);
    pulse.style.strokeDasharray = dash+' '+(length+dash);
    play(pulse,[{strokeDashoffset:dash,opacity:.15},{opacity:1,offset:.18},{strokeDashoffset:-length,opacity:.9}],700);
    play(end,[{opacity:.25,r:'3px'},{opacity:1,r:'6px'},{opacity:1,r:'4px'}],300,290);
  }
  const box = selector => $(selector).getBoundingClientRect();
  function workRoute(animate=false) {
    const area = box('.demo');
    const btn = box('#steps [aria-selected=true]');
    const card = box('.desk');
    const mobile = innerWidth<=960;
    const x = (mobile ? btn.x+btn.width/2 : btn.right)-area.x;
    const y = (mobile ? btn.bottom : btn.y+btn.height/2)-area.y;
    const endX = mobile ? card.x-area.x+36 : card.left-area.left;
    const avatar = box('#avatar');
    const endY = mobile ? card.top-area.top : avatar.top-area.top+avatar.height/2;
    const mx = (x+endX)/2, my = (y+endY)/2;
    const curve = mobile ? [x,my,endX,my] : [mx,y,mx,endY];
    route('.dispatch','M'+[x,y]+'C'+[...curve,endX,endY],endX,endY,animate);
  }
  function crewRoute(animate=false) {
    const tab = box('#people [aria-selected=true]');
    const panel = box('.profile');
    const pad = box('.platform');
    const mobile = innerWidth<=960;
    const x = tab.left+tab.width/2-panel.left;
    const y = (mobile ? box('#people').bottom : tab.top)-panel.top;
    const endX = pad.left+pad.width/2-panel.left;
    const endY = (mobile ? box('.portrait').top : pad.bottom)-panel.top;
    const mid = mobile ? y/2 : (panel.height+y)/2;
    route('.relay','M'+[x,y]+'C'+[x,mid,endX,mid,endX,endY],endX,endY,animate);
  }
  const resize = new ResizeObserver(() => {
    workRoute();
    crewRoute();
    scrollFrame();
  });
  ['.demo','#industries','.profile','#people','body'].forEach(s => resize.observe($(s)));
  window.addEventListener('resize',scrollFrame,{signal});
  document.fonts?.ready?.then(() => { if(signal.aborted)return; workRoute(); crewRoute(); });
  scrollFrame();

  function deliver(old='') {
    const current = $('#studio').dataset.example;
    const change = old.split('-')[0] !== current.split('-')[0];
    if (change) {
      rise($('#goal'),0,6,290);
      rise($('#outcome'),0,4,260);
    }
    if (old.slice(0,3) !== current.slice(0,3)) {
      workRoute(true);
      rise($('#steps [aria-selected=true] .step-status'),90,4,280);
    }
    const wait = change ? 90 : 0;
    rise($('.by .crew'),wait,5,250);
    rise($('#delivery .headline'),wait,8,290);
    rise($('#result'),wait+50,8,300);
    rise($('#delivery .note'),wait+120,5,280);
    if (change && $('#delivery').className === 'draft') rise($('#scenePhoto'),wait,4,290);
  }

  const { transmit, locate, project } = createSignals(play,rise);
  function present(old='') {
    crewRoute(true);
    project(Number(old)>Number($('#squad').dataset.role) ? -1 : 1);
    rise($('#name'),0,5,260);
    rise($('.prompt'),95,6,280);
    rise($('.answer'),180,6,280);
    rise($('#partners'),230,5,280);
  }

  entrance('.intro',() => group('.kicker,.intro h1,.intro .lead,.intro .actions',55));
  function connect(old) {
    if (reduce.matches || document.hidden) return;
    stop($('.network'));
    transmit(old);
    if (old !== undefined) rise($("#capability"),0,4,210);
  }
  entrance('.network',connect,true);
  update('.network','data-route',connect);
  entrance('.day',() => {
    $('.day').classList.add('connected');
    group('.moment .day-task',95);
    all('.moment time i').forEach((el,i) => play(el,[{opacity:.3,scale:'.57'},{scale:'1.1',offset:.7},{scale:'1',opacity:1}],390,i*130));
  });
  entrance('.demo',() => {
    rise($('.workbench'),0,15,520);
    group('#steps button');
    deliver();
  });
  entrance('#geoCard',locate,true);
  entrance('.profile',present,true);
  update('#studio','data-example',deliver,'.demo');
  update('#geoCard','data-state',locate);
  update('#squad','data-role',present,'.profile');
  entrance('.sheet',() => {
    group('.safety-pillars li',95);
    play($('.sheet'),[{transform:'translateY(16px) rotate(-2deg)'},{transform:'none'}],520);
    rise($('.advice'),170);
    rise($('.advice svg'),360,5,330);
  });
  update('.sheet','data-phase',() => {
    rise($('#ad'),0,4,270);
    rise($('.advice'),75,6,290);
    rise($('.advice svg'),185,5,260);
    if ($('#ad').matches('.revised')) rise($('.source span'),100,4,260);
  });
  entrance('.plan-cards',() => group('.plan-art',85));
  all('.faq-list details').forEach(el => el.addEventListener('toggle',() => {
    if (!el.open) return;
    rise(el.querySelector('p'),0,4,250);
    play($('.ask'),[{rotate:'0deg'},{rotate:'7deg'},{rotate:'0deg'}],440);
  },{signal}));
  return () => {
    controller.abort();
    observer.disconnect();
    resize.disconnect();
    edges.disconnect();
    watchers.forEach(watcher => watcher.disconnect());
    arrivals.forEach(timer => clearTimeout(timer));
    cancelAnimationFrame(frame);
    stop();

  };
}
