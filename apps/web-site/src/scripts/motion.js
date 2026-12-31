export function initMotion() {
// 沿用首屏的双轨线与蓝青色光点。两个交界只在视口内、且滚动时采样。
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const playing = new Map();
  const visible = new Set();
  const pending = new Map();
  const arrivals = new Map();
  const ease = 'cubic-bezier(.2,.78,.23,1)';

  function play(el,frames,duration=400,delay=0) {
    if (!el || reduce.matches || document.hidden || !el.animate) return;
    playing.get(el)?.cancel();
    const motion = el.animate(frames,{duration,delay,easing:ease,fill:'backwards'});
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
  function arrive(el) {
    arrivals.delete(el);
    visible.add(el);
    pending.get(el)?.();
    pending.delete(el);
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const el = entry.target;
      clearTimeout(arrivals.get(el));
      arrivals.delete(el);
      if (entry.intersectionRatio < .28) {
        visible.delete(el);
        continue;
      }
      arrivals.set(el,setTimeout(() => arrive(el),el.matches('.intro') ? 0 : 110));
    }
  },{rootMargin:'-64px 0px 0px',threshold:.28});
  function entrance(selector,action) {
    const el = $(selector);
    pending.set(el,action);
    observer.observe(el);
  }
  // 锚点跳转在目标区到达后再播放，只保留最后一次选择。
  function update(selector,attribute,action,target = selector) {
    const el = $(target);
    const watcher = new MutationObserver(records => {
      const old = records[0].oldValue;
      if (old === el.getAttribute(attribute)) return;
      const run = () => action(old);
      if (visible.has(el)) run();
      else pending.set(el,run);
    });
    watcher.observe($(selector),{attributes:true,attributeOldValue:true,attributeFilter:[attribute]});
  }

  function passage(side) {
    const entering = side === 'entry';
    const colors = entering ? ['#0073eb','#00c5c8'] : ['#00c5c8','#0073eb'];
    const band = document.createElementNS('http://www.w3.org/2000/svg','svg');
    band.setAttribute('viewBox','0 0 1200 160');
    band.setAttribute('preserveAspectRatio','none');
    band.setAttribute('class','passage '+side);
    band.setAttribute('aria-hidden','true');
    const lines = Array.from({length:15},(_,i) => {
      const n = i-7;
      const d = 'M-4 '+(56+n*5)+' C340 '+(186-n*14)+' 850 '+(-28+n*5)+' 1204 '+(105+n*5);
      return '<path d="'+d+'" stroke="url(#'+side+')" opacity="'+(.21-Math.abs(n)*.019)+'"/>';
    });
    band.innerHTML = `<defs><linearGradient id="${side}">
      <stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/>
    </linearGradient></defs>
    <g transform="${entering?'':'translate(1200 0) scale(-1 1)'}">
      ${lines.join('')}
      <path class="stream" d="M-4 56 C340 186 850 -28 1204 105" stroke="url(#${side})" pathLength="1" stroke-dasharray=".08 1"/>
      <g><circle class="aura" r="11"/><circle class="particle" r="4"/></g>
    </g>`;
    $('#discover').append(band);
    const path = band.querySelector('.stream');
    const marker = path.nextElementSibling;
    const length = path.getTotalLength();
    return () => {
      const rect = band.getBoundingClientRect();
      if (rect.top > innerHeight || rect.bottom < 0) return;
      const ratio = 1-(rect.top+rect.height*.5)/innerHeight;
      const p = reduce.matches ? .48 : Math.max(.02,Math.min(.98,ratio*1.12-.055));
      const point = path.getPointAtLength(p*length);
      path.setAttribute('stroke-dashoffset',.08-p);
      marker.setAttribute('transform','translate('+point.x+' '+point.y+')');
    };
  }
  // 圆点沿两条倾斜椭圆行进。滚动停止时物理位置也随即停住。
  const stage = $('.portrait');
  const satellites = all('.traces circle');
  function followCrew() {
    const rect = stage.getBoundingClientRect();
    if (rect.top>innerHeight || rect.bottom<0) return;
    const fraction = reduce.matches ? .5 : (innerHeight-rect.top)/(innerHeight+rect.height);
    satellites.forEach((dot,i) => {
      const tilt = (i===1?21:-19)*Math.PI/180;
      const phase = [2.85,.1,3.48][i]+(fraction-.5)*(i===1?-1.6:1.6);
      const x = (i===1?210:211)*Math.cos(phase);
      const y = (i===1?75:78)*Math.sin(phase);
      dot.setAttribute('cx',220+x*Math.cos(tilt)-y*Math.sin(tilt));
      dot.setAttribute('cy',168+x*Math.sin(tilt)+y*Math.cos(tilt));
    });
  }
  const bands = [passage('entry'),passage('exit'),followCrew];
  let frame = 0;
  function scrollFrame() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      bands.forEach(draw => draw());
    });
  }
  window.addEventListener('scroll',scrollFrame,{passive:true});
  reduce.addEventListener('change',() => {
    if (reduce.matches) playing.forEach(motion => motion.cancel());
    scrollFrame();
  });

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
    const tab = $('#industries [aria-selected=true]');
    const list = $('#industries');
    list.style.setProperty('--tab-x',tab.offsetLeft+'px');
    list.style.setProperty('--tab-y',(tab.offsetTop+tab.offsetHeight-3)+'px');
    list.style.setProperty('--tab-size',tab.offsetWidth+'px');
    list.dataset.ready = '';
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
  window.addEventListener('resize',scrollFrame);
  document.fonts?.ready?.then(() => { workRoute(); crewRoute(); });
  scrollFrame();

  function deliver(old='') {
    const current = $('#studio').dataset.example;
    const change = old.split('-')[0] !== current.split('-')[0];
    if (change) {
      rise($('#goal'),0,6,290);
      rise($('#outcome'),0,4,260);
    }
    if (old.slice(0,3) !== current.slice(0,3)) workRoute(true);
    const wait = change ? 90 : 0;
    rise($('.by canvas'),wait,5,250);
    rise($('#delivery .headline'),wait,8,290);
    rise($('#result'),wait+50,8,300);
    rise($('#delivery .note'),wait+120,5,280);
    if ($('#delivery').className !== 'draft') return;
    const sketch = $('#sketch');
    const length = sketch.getTotalLength();
    play(sketch,[{strokeDasharray:length+' '+length,strokeDashoffset:length},{strokeDasharray:length+' '+length,strokeDashoffset:0}],570,wait);
  }

  function locate(old) {
    const replay = old !== undefined;
    const after = $('#geoCard').dataset.state === 'after';
    play($('.radar b'),[{rotate:'-45deg',opacity:0},{opacity:.9,offset:.2},{opacity:.8,offset:.8},{rotate:'315deg',opacity:0}],replay ? 650 : 1120,replay ? 0 : 90);
    const from = after ? .34 : 1.4;
    play($('.district'),[{transform:'scale(1.055)'},{transform:'scale(1)'}],replay ? 410 : 700);
    all('.radar i').forEach((ring,i) => {
      play(ring,[{transform:'scale('+from+')',opacity:.1},{opacity:1,offset:.6},{}],replay ? 610 : 1040,i*95);
    });
    play($('#geoPin'),[{translate:'0 -14px',opacity:.32},{translate:'0 2px',offset:.72},{translate:'0 0',opacity:1}],530,90);
    rise($('#geoSnippet'),155,6,340);
    all('#geoChecks li').forEach((el,i) => rise(el,180+i*65,5,250));
  }

  function present(old='') {
    crewRoute(true);
    const direction = Number(old)>Number($('#squad').dataset.role) ? -1 : 1;
    play($('.projection'),[{opacity:.1,transform:'scaleY(.2)'},{opacity:1,transform:'scaleY(1)'}],420);
    play($('.platform'),[{filter:'brightness(1)'},{filter:'brightness(1.16) saturate(1.6)'},{filter:'brightness(1)'}],580);
    play($('#face'),[{opacity:.35,transform:'translate('+direction*14+'px,8px) scale(.94)'},{opacity:1,transform:'none'}],490,60);
    all('.traces ellipse').forEach((el,i) => {
      play(el,[{strokeDashoffset:i?120:-95,opacity:.1},{strokeDashoffset:0,opacity:.58}],1260);
    });
    rise($('#name'),0,5,260);
    rise($('.prompt'),95,6,280);
    rise($('.answer'),180,6,280);
    rise($('#partners'),230,5,280);
  }

  entrance('.intro',() => group('.kicker,.intro h1,.example,.intro .lead,.intro .actions',55));
  entrance('.network',() => {
    $('.network').classList.add('linked');
    all('#destinations button').forEach((el,i) => rise(el,Math.abs(i%8-3.5)*45,7,360));
  });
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
  entrance('#geoCard',locate);
  entrance('.profile',present);
  update('#studio','data-example',deliver,'.demo');
  update('#geoCard','data-state',locate);
  update('#squad','data-role',present,'.profile');
  entrance('.sheet',() => {
    group('.safety-pillars li',95);
    play($('.sheet'),[{transform:'translateY(16px) rotate(-2deg)'},{transform:'none'}],520);
    rise($('.advice'),170);
  });
  update('.sheet','data-phase',() => {
    rise($('#ad'),0,4,270);
    rise($('.advice'),75,6,290);
    if ($('#ad').matches('.revised')) rise($('.source span'),100,4,260);
  });
  all('.plan-head').forEach((head,i) => {
    const stack = document.createElement('div');
    stack.className = 'capacity';
    stack.setAttribute('aria-hidden','true');
    stack.innerHTML = '<i></i>'.repeat(i+1);
    head.append(stack);
  });
  entrance('.plan-cards',() => {
    all('.capacity').forEach((stack,j) => {
      [...stack.children].forEach((el,i) => rise(el,85*j+i*75,9+i*13,460));
    });
  });
  all('.faq-list details').forEach(el => el.addEventListener('toggle',() => {
    if (!el.open) return;
    rise(el.querySelector('p'),0,4,250);
    play($('.ask'),[{rotate:'0deg'},{rotate:'7deg'},{rotate:'0deg'}],440);
  }));
  entrance('.closing',() => $('.closing').classList.add('lit'));
}
