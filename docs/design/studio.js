;(()=>{
 const root=document.documentElement
 function apply(mode){root.dataset.look=mode==='base'?'base':'studio'}
 apply(new URLSearchParams(location.search).get('look'))
 addEventListener('message',e=>{if(e.source===parent&&e.data?.look)apply(e.data.look)})
 // 由同一组曲线构成工作台的左右声波，中心留出人物和输入区。
 function wave(){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox','0 0 1200 280')
  svg.setAttribute('preserveAspectRatio','none')
  svg.setAttribute('aria-hidden','true')
  svg.classList.add('wave')
  let lines=''
  for(let i=0;i<36;i++){
   const t=i/35
   const path='M-10 '+(50+t*150)+' C200 '+(310-350*t)+' 306 '+(20+280*t)+' 550 155 S850 '+(320-t*345)+' 950 '+(154-60*t)+' S1140 '+(45+t*256)+' 1220 '+(74+110*t)
   lines+='<path d="'+path+'" stroke-width="'+(i%8===0?1.4:.75)+'" opacity="'+(.17+.25*t)+'"/>'
  }
  svg.innerHTML='<defs><linearGradient id="ribbon"><stop stop-color="#0085ff"/><stop offset=".46" stop-color="#64dafa"/><stop offset=".78" stop-color="#04d6bf"/><stop offset="1" stop-color="#0099ee"/></linearGradient></defs><g fill="none" stroke="url(#ribbon)">'+lines+'</g>'
  return svg
 }
 document.querySelector('.home .hero .art')?.prepend(wave())
})()
