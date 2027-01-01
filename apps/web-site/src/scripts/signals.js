// 预采样 SVG 本地坐标，缩放时随 viewBox 一起变化，不在滚动或逐帧回调中求点。
const paths = new WeakMap();
function packetFrames(path) {
  if (paths.has(path)) return paths.get(path);
  const length = path.getTotalLength();
  const frames = Array.from({length:25},(_,i) => {
    const {x,y} = path.getPointAtLength(length*i/24);
    return {transform:`translate(${x}px,${y}px)`,opacity:Math.min(1,i/4,(24-i)/2)};
  });
  paths.set(path,frames);
  return frames;
}

// 两条椭圆与头像共用坐标系。只走靠近两侧的弧段，避免光点穿过面部。
function orbit(dot,i) {
  const right = i === 1;
  const tilt = (right ? 21 : -19)*Math.PI/180;
  const start = [2.85,.1,3.48][i];
  const frames = Array.from({length:33},(_,k) => {
    const phase = start + (right ? -1 : 1)*.94*Math.sin(Math.PI*k/32);
    const x = (right ? 210 : 211)*Math.cos(phase);
    const y = (right ? 75 : 78)*Math.sin(phase);
    const dx = x*Math.cos(tilt)-y*Math.sin(tilt);
    const dy = x*Math.sin(tilt)+y*Math.cos(tilt);
    return {transform:`translate(${dx}px,${dy}px)`};
  });
  dot.setAttribute('cx',220);
  dot.setAttribute('cy',168);
  dot.style.transform = frames[0].transform;
  return frames;
}

export function createSignals(play,rise) {
  const $ = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const glide = 'cubic-bezier(.42,0,.58,1)';
  const dots = all('.traces circle').map((dot,i) => [dot,orbit(dot,i)]);
  const icons = all('#destinations span');
  const wires = all('.channel-links>svg>g');

  function transmit(old) {
    const quick = old !== undefined;
    const compact = !$('.channel-links').clientWidth;
    if (!compact) {
      play($('.channel-links span'),[{scale:'1'},{scale:'1.08'},{scale:'1'}],quick?440:880,0,glide);
    }
    wires.forEach((wire,i) => {
      if (wire.classList.contains('muted')) return;
      const tier = Math.abs(i%8-3.5)-.5;
      const delay = quick ? 0 : compact ? Math.floor(i/4)*140 : tier*350+(i>=8?120:0);
      const duration = quick ? 390 : 680+tier*110;
      if (!compact) {
        play(wire.querySelector('.packet'),packetFrames(wire.firstElementChild),duration,delay,'linear');
      }
      play(icons[i],[{scale:'1'},{scale:'1.09'},{scale:'1'}],quick?270:440,
        delay+(compact?0:duration-150),glide);
    });
  }

  function project(direction) {
    play($('.projection'),[{opacity:.16,transform:'scaleY(.3)'},{opacity:1,transform:'scaleY(1)'}],740);
    play($('.platform i'),[{opacity:1},{opacity:.36},{opacity:1}],3200,0,glide);
    play($('#face'),[
      {opacity:.58,transform:`translate(${direction*10}px,6px)`},
      {opacity:1,transform:'translate(0,0)',offset:.14,easing:glide},
      {transform:'translateY(-2.6%)',offset:.54,easing:glide},
      {transform:'translateY(0)'},
    ],3600,40);
    dots.forEach(([dot,frames],i) => play(dot,frames,3360,120*i,glide));
  }

  function locate(old) {
    const quick = old !== undefined;
    const found = $('#geoCard').dataset.state === 'after';
    const duration = quick ? 880 : 2200;
    play($('.radar b'),[
      {rotate:'-60deg',opacity:0},{opacity:.94,offset:.14},
      {opacity:.85,offset:.8},{rotate:'300deg',opacity:0},
    ],duration,0,'linear');
    all('.radar i').forEach((ring,i) => {
      play(ring,[{scale:found?'.42':'1.24',opacity:0},{opacity:.96,offset:.55},{scale:'1'}],
        duration*.72,i*duration*.16,glide);
    });
    const lock = quick ? 90 : 660;
    play($('#geoPin'),[
      {translate:'0 -10px',opacity:.62},{translate:'0 2px',offset:.68},{translate:'0 0',opacity:1},
    ],quick?390:680,lock,glide);
    rise($('#geoSnippet'),lock+110,5,330);
    all('#geoChecks li').forEach((el,i) => rise(el,lock+200+i*(quick?70:160),5,280));
  }

  return { transmit, project, locate };
}
