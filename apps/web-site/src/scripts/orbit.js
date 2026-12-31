export function initOrbit() {
// 玻璃核心内的波面与外侧八颗卫星共享时钟，暂停、离屏和切换标签页不改变相位。
  const canvas = document.querySelector('.art canvas');
  const motion = document.getElementById('motion');
  const mark = document.querySelector('.art .hub');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { sin, cos, PI } = Math;
  const tau = PI * 2;
  const radius = 238;
  const preference = matchMedia('(prefers-reduced-motion: reduce)');
  const stars = Array.from({ length: 440 }, (_, i) => [
    i * 2.39996, 246 + (i * 173 % 201), (i * 137 % 71) / 71
  ]);
  let pointer = 0, inclination = 0, visible = false, paused = preference.matches;
  let last = 0, frame = 0, time = 0;

  function ramp(gradient, stops) {
    for (const [at, color] of stops) gradient.addColorStop(at, color);
    return gradient;
  }
  function disc(x, y, r, fill) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, tau);
    ctx.fillStyle = fill;
    ctx.fill();
  }
  function glow(x, y, r, color) {
    disc(x, y, r, ramp(ctx.createRadialGradient(x,y,0,x,y,r), [[0,color],[1,'#ffffff00']]));
  }
  function arc(x, y, a, b, tilt, from, to, style, width) {
    ctx.beginPath();
    ctx.ellipse(x, y, a, b, tilt, from, to);
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  // 近侧与远侧分两次绘制，球壳遮住背面，轨道不会透过标志。
  function orbit(front) {
    const start = front ? 0 : PI;
    const angle = -.39 + .055 * sin(time * .5) + inclination;
    const b = 141 + 13 * sin(time * .64);
    ctx.save();
    ctx.rotate(angle);
    const colors = ramp(ctx.createLinearGradient(-408,0,408,0), [
      [0,'#46bfff'],[.12,'#007bff'],[.35,'#c1fcff'],[.47,'white'],
      [.68,'#28f7ff'],[.86,'#0073eb'],[1,'#24aaff']
    ]);
    for (let i = -13; i <= 13; i++) {
      ctx.globalAlpha = i % 6 ? .11 : .62;
      arc(0,0,397 + i * 2.7,b + i * .94,0,start,start+PI,colors, i % 6 ? 1.25 : 1.6);
    }
    ctx.globalAlpha = 1;
    arc(0,0,397,b,0,start,start+PI,'white',3.8);
    arc(0,0,397,b,0,start,start+PI,colors,1.5);
    for (let i = 0; i < 260; i++) {
      const a = (i * 2.4 + time * .26) % tau;
      if ((sin(a) > 0) !== front) continue;
      const offset = i * 71 % 107 - 53;
      disc((397 + offset) * cos(a), (b + offset * .5) * sin(a), i % 3 + .5, i % 2 ? '#ffffffea' : '#0085ff72');
    }
    for (let i = 0; i < 8; i++) {
      const a = .26 + i * tau / 8 + time * .26;
      if ((sin(a) > 0) !== front) continue;
      satellite(a, b, i);
    }
    ctx.restore();
  }

  function satellite(a,b,i) {
    const x = cos(a) * 397, y = sin(a) * b;
    const r = (i % 3 === 0 ? 21 : 13) * (1 + .22 * sin(a));
    const teal = i % 3 === 1;
    arc(0,0,397,b,0,a-.22,a,'#ffffffa0',5);
    glow(x,y,3.1*r,teal ? '#00efefb0' : '#0085ff90');
    disc(x,y,r+2,'#ffffffef');
    disc(x,y,r,ramp(ctx.createRadialGradient(x-r*.23,y-r*.55,0,x,y,r),[
      [0,'white'],[.28,teal?'#68fff7':'#4ecbff'],[.76,teal?'#00babf':'#0059df'],
      [.93,teal?'#40f9f4':'#52caff'],[1,'white']
    ]));
    disc(x-r*.24,y-r*.55,r*.16,'#fff');
  }

  function sphere() {
    glow(0,0,343,'#0073eb75');
    disc(0,0,radius,ramp(ctx.createLinearGradient(-88,-238,90,238),[
      [0,'#9acaff'],[.2,'#b9e6ff'],[.46,'#ecfbff'],[.6,'#80d9ff'],[.82,'#0065ef'],[1,'#51eff7']
    ]));
    glow(0,-42,219,'white');
    ctx.save();
    ctx.beginPath();
    ctx.arc(0,0,radius-5,0,tau);
    ctx.clip();
    for (let i = 0; i < 4; i++) wave(i);
    ctx.restore();
    // 球面边缘有更强的菲涅耳反射，保留多条锐利的折射色带。
    disc(0,0,radius,ramp(ctx.createRadialGradient(0,0,0,0,0,radius),[
      [0,'#ffffff00'],[.62,'#ffffff00'],[.79,'#b7fcff33'],[.88,'#0073eb35'],
      [.92,'#0a66df46'],[.956,'#ffffffa8'],[.974,'#48bcff65'],[.992,'#fff'],[1,'#6eaafd']
    ]));
    arc(0,0,240,240,0,0,tau,'#ffffffca',3.5);
    arc(0,0,226,226,0,3.4,5.1,'#ffffffaa',3);
    arc(0,0,230,230,0,.7,2.56,'#c6ffff',4);
    glow(-148,-165,53,'#fff');
    glow(131,177,62,'#88ffff');
    ctx.save();
    ctx.rotate(-.45);
    const light = ramp(ctx.createLinearGradient(0,-215,0,-48),[[0,'#fff'],[.72,'#ffffff50'],[1,'#ffffff00']]);
    ctx.beginPath();
    ctx.ellipse(0,-128,162,83,0,0,tau);
    ctx.fillStyle = light;
    ctx.fill();
    ctx.restore();
  }

  // 同一列光纤的横向相位固定，预计算三角函数，避免在每帧内逐点求值。
  const columns = Array.from({length:97}, (_,i) => {
    const x = i*5 - 240;
    // 在飞鸟下方收束振幅，保证波峰经过时仍能辨识尾翼轮廓。
    const gain = 1 - .48 * Math.exp(-(((x+50)/112)**2));
    return {x, gain, s:sin(x*.014), c:cos(x*.014), a:cos(x*.009), b:sin(x*.009)};
  });

  // 两组行波按相位差相叠，控制波峰、线距和高光方向。
  function wave(layer) {
    const phase = time * (.83 + layer * .08) + layer * 1.82;
    const colors = ramp(ctx.createLinearGradient(-235,0,235,0),[
      [0,'#003cda'],[.22,'#00a1ff'],[.51,'#024dec'],[.74,'#00e1e7'],[1,'#0073ef']
    ]);
    for (let j = 0; j < 36; j++) {
      const u = j / 36;
      const p = phase + u*2, q = -.73*phase + u;
      const sp = sin(p)*32, cp = cos(p)*32, sq = sin(q)*47, cq = cos(q)*47;
      const baseline = 72 + layer*29 + (u-.5)*54;
      ctx.beginPath();
      for (const {x,gain,s,c,a,b} of columns) {
        const y = baseline - x*.23 + gain*(s*cp + c*sp + a*cq - b*sq);
        ctx.lineTo(x,y);
      }
      ctx.lineWidth = j % 6 ? 2.6 : 1;
      ctx.strokeStyle = j % 6 ? colors : 'white';
      ctx.globalAlpha = j % 6 ? .31 : .72;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function backdrop() {
    arc(0,0,350,287,-.7,0,tau,'#1584eb35',1);
    arc(0,0,339,234,.72,0,tau,'#1584eb38',1.3);
    ctx.setLineDash([1,6]);
    arc(0,0,318,318,0,0,tau,'#0073eb78',1.8);
    ctx.setLineDash([]);
    for (const [angle,r,weight] of stars) {
      const t = angle + .03 * time;
      const x = r*cos(t), y = r*sin(t)*.79;
      disc(x,y,.6 + 2.2*weight*weight,weight > .6 ? '#ffffff' : '#0073eb58');
    }
    for (let i = 0; i < 4; i++) {
      const t = time * .14 + i * PI/2 + .42;
      disc(cos(t)*318,sin(t)*318,4.4,'#4ea9fc');
    }
  }
  function paint() {
    const lift = -14 + 8 * sin(time * 1.1);
    ctx.clearRect(0,0,900,760);
    ctx.save();
    ctx.translate(450,380+lift);
    backdrop();
    orbit(false);
    sphere();
    orbit(true);
    ctx.restore();
    mark.style.transform = 'translate(-50%,'+(-50 + (lift + 14) / 2.16)+'%)';
  }
  function resize() {
    const scale = Math.min(1.8, Math.max(1, canvas.clientWidth * devicePixelRatio / 900));
    canvas.width = Math.round(900 * scale);
    canvas.height = Math.round(760 * scale);
    ctx.scale(scale,scale);
    paint();
  }
  function animate(now) {
    if (now - last >= 1000/35) {
      time += Math.min(80,now-last) / 1000;
      last = now;
      inclination += (pointer - inclination) * .12;
      paint();
    }
    frame = requestAnimationFrame(animate);
  }
  function sync() {
    cancelAnimationFrame(frame);
    motion.setAttribute('aria-label',paused ? '播放星轨动画' : '暂停星轨动画');
    motion.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
    if (visible && !paused && !document.hidden) {
      last = performance.now();
      frame = requestAnimationFrame(animate);
    }
  }
  const stage = canvas.closest('.art');
  stage.addEventListener('pointermove', e => {
    const box = stage.getBoundingClientRect();
    pointer = ((e.clientY - box.top)/box.height - .5) * .35;
  });
  stage.addEventListener('pointerleave', () => { pointer = 0; });
  motion.hidden = false;
  motion.onclick = () => { paused = !paused; sync(); };
  preference.onchange = () => { paused = preference.matches; sync(); };
  document.addEventListener('visibilitychange', sync);
  new ResizeObserver(resize).observe(stage);
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }).observe(stage);
  sync();
}
