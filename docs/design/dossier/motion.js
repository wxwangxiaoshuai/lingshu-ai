function eyelid(t){
 const ease=v=>v*v*(3-2*v)
 if(t<=0||t>=560)return 0
 if(t<180)return ease(t/180)
 if(t<=280)return 1
 return 1-ease((t-280)/280)
}
;(()=>{
const media=matchMedia('(prefers-reduced-motion: reduce)')
const dialog=q('dialog'), head=q('.head canvas')
let paused=media.matches
const jobs=new Map()
const visible=c=>c.getClientRects().length&&c.getBoundingClientRect().bottom>0&&c.getBoundingClientRect().top<innerHeight
function stop(c){
 const job=jobs.get(c)
 if(!job)return
 clearTimeout(job.timer);cancelAnimationFrame(job.frame);jobs.delete(c)
 teamArt.paint(c,job.id)
}
function run(c,id,delay,wake=false){
 stop(c)
 const job={id,hover:false}
 jobs.set(c,job)
 function draw(t){
  job.frame=0
  const dt=t-job.start
  const x=dt-(job.wake?150:0)
  const blink=eyelid(x)
  const lift=job.wake&&dt<600?Math.sin(Math.PI*Math.max(0,dt)/600)**2:0
  const h=Math.max(0,Math.min(1,(t-job.changed)/180))
  job.level=job.from+(Number(job.hover)-job.from)*h
  teamArt.paint(c,id,1,blink,Math.max(lift,job.level))
  if(x<560||h<1)job.frame=requestAnimationFrame(draw)
 }
 function request(){if(!job.frame)job.frame=requestAnimationFrame(draw)}
 function play(wake=false){
  job.start=performance.now();job.wake=wake;request()
 }
 Object.assign(job,{level:0,from:0,changed:-500,start:-1000,play})
 job.tilt=on=>{
  if(paused||job.hover===on)return
  job.from=job.level;job.changed=performance.now();job.hover=on;request()
 }
 function schedule(ms){
  job.timer=setTimeout(()=>{
   if(!paused&&!document.hidden&&dialog.open===(c===head)&&visible(c))play()
   schedule(4800+Math.random()*2900)
  },ms)
 }
 if(!paused){if(wake)play(true);schedule(delay)}
}
const portraits=cards.map(a=>a.querySelector('canvas'))
function start(){
 portraits.forEach((c,i)=>run(c,profiles[i][0],850+i*940))
 q('#pauseBlink').textContent=paused?'开启动效':'暂停动效'
 if(dialog.open)window.wakeAgent()
}
window.wakeAgent=()=>run(head,current[0],3400,true)
cards.forEach((a,i)=>{
 const tilt=on=>jobs.get(portraits[i])?.tilt(on)
 a.addEventListener('pointerenter',()=>tilt(true));a.addEventListener('pointerleave',()=>tilt(false))
 a.addEventListener('focusin',()=>tilt(true));a.addEventListener('focusout',()=>tilt(false))
})
q('#pauseBlink').onclick=()=>{paused=!paused;start()}
q('#demoBlink').onclick=()=>{const c=portraits.find(visible);if(c)jobs.get(c).play()}
q('#replayBlink').onclick=()=>jobs.get(head)?.play()
dialog.addEventListener('close',()=>stop(head))
media.addEventListener('change',()=>{paused=media.matches;start()})
start()
})()
