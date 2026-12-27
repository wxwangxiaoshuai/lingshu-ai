const silk=(n,draw)=>Array.from({length:n},(_,i)=>draw(i/(n-1),i)).join('')
// 首屏与回复进度复用同一个矢量标记。波面只用于新会话，避免干扰长对话。
const homeStops=(name,colors,direction='x1=".2" y1=".05" x2=".7" y2="1"')=>
  `<linearGradient id="${name}" ${direction}>${colors.map((token,i)=>`<stop offset="${i/(colors.length-1)}" stop-color="var(--${token})"/>`).join('')}</linearGradient>`
let signatureMark
function signature(){
  if(signatureMark)return signatureMark
  const strands=silk(78,(t,i)=>{
    const d=silk(127,(u,j)=>{
      const a=u*Math.PI*2, q=t*Math.PI*2
      const r=52+8*Math.cos(2*a+q)+6*Math.sin(a*3+q*.5)+2*Math.sin(3*a+t*2)
      const x=80+r*Math.cos(a)+5*Math.sin(2*a+q),y=80+r*Math.sin(a)-5*Math.cos(2*a+q)
      return (j?'L':'M')+x.toFixed(2)+' '+y.toFixed(2)
    })
    return `<path d="${d}Z" opacity="${(.25+.48*t).toFixed(3)}" stroke-width="${i%6===0?1.25:.8}"/>`
  })
  $('#marks').insertAdjacentHTML('beforeend',`<symbol id="flowMark" viewBox="0 0 160 160" fill="none">
    <defs>
      ${homeStops('silk',['ref-wb-cobalt-2','brand','signal','ref-wb-ribbon-1','ref-wb-ribbon-2'],'x1=".15" y1=".84" x2=".82" y2=".12"')}
      <radialGradient id="skyLight" cx=".45" cy=".37" r=".66">
        <stop stop-color="var(--paper)"/><stop offset=".53" stop-color="var(--ref-wb-shell-1)" stop-opacity=".84"/>
        <stop offset=".8" stop-color="var(--ref-wb-ribbon-1)" stop-opacity=".6"/>
        <stop offset=".96" stop-color="var(--signal)" stop-opacity=".65"/><stop offset="1" stop-color="var(--paper)"/>
      </radialGradient>
    </defs>
    <circle cx="80" cy="80" r="51" fill="url(#skyLight)"/>
    <g stroke="url(#silk)">${strands}</g>
  </symbol>`)
  return signatureMark='<div class="orbit" aria-hidden="true"><svg viewBox="0 0 160 160"><use href="#flowMark"/><use class="wing" href="#logo1" x="51" y="51" width="58" height="58"/></svg></div>'
}
let skyRibbon
function horizon(){
  if(skyRibbon)return skyRibbon
  const beam=silk(44,(t,i)=>`<path stroke="url(#waveColour)" opacity="${.16+t*.31}" stroke-width="${i%9 ? .59 : .95}"
    d="M-5 ${106+42*t} C 206 ${68-180*t} 281 ${283-130*t} 487 ${105+20*t}
     C 577 ${61+59*t} 617 ${82+64*t} 697 ${103+21*t} S 843 ${217-217*t} 1011 ${94-54*t} S 1225 ${40+195*t} 1332 ${119-23*t}"/>`)
  const dust=silk(120,(t,i)=>{
    const x=115+t*1090
    const y=111+35*Math.sin(t*18-1)+22*Math.sin(t*543)+15*Math.sin(t*175)
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${i%7 ? .68 : 1.35}" fill="var(--${t<.5?'signal':'ref-wb-jade-1'})" opacity="${.22+.3*Math.cos(i*3)**2}"/>`
  })
  return skyRibbon=`<svg class="tide" aria-hidden="true" viewBox="0 0 1320 220" fill="none" preserveAspectRatio="none">
   <defs>${homeStops('waveColour',['ref-wb-cobalt-1','signal','ref-wb-ribbon-1','ref-wb-ribbon-2','ref-wb-ribbon-3'],'x2="1" y2="0"')}</defs>
   ${beam}${dust}</svg>`
}

// 统一 40 × 40 画板与光源，小尺寸用不同轮廓帮助快速辨别。
const skillPictures=[
  `<rect x="4" y="22" width="8" height="13" rx="2.5" fill="url(#picIce)"/>
   <rect x="16" y="15" width="8" height="20" rx="2.5" fill="url(#picMint)"/>
   <rect x="28" y="10" width="8" height="25" rx="2.5" fill="url(#picBlue)"/>
   <path d="M6 15 16 7l6 2L30 3m-6 .5L30 3l-.8 5" fill="none" stroke="var(--brand)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  `<g transform="rotate(-8 20 20)">
   <rect x="4" y="7" width="31" height="28" rx="6" fill="url(#picMint)"/>
   <rect x="5" y="13" width="29" height="20" rx="5" fill="url(#picGlass)" stroke="var(--ref-wb-line-ice)"/>
   <path d="M12 5v6m14-6v6" stroke="var(--ref-wb-jade-2)" stroke-width="3.4" stroke-linecap="round"/>
   <path d="M11 20h6m-6 6h3" stroke="var(--ref-wb-jade-2)" stroke-width="2.6" stroke-linecap="round"/></g>
   <circle cx="28" cy="26.5" r="9" fill="url(#picBlue)"/>
   <path d="M28 21v6l3 2" fill="none" stroke="var(--paper)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`,
  `<g transform="rotate(-11 20 20)">
   <path d="m5 15 12-10q3-3 6 0l12 10v16q0 3-4 3H9q-4 0-4-3" fill="var(--ref-wb-cobalt-2)"/>
   <rect x="9" y="7" width="22" height="21" rx="3" fill="url(#picGlass)"/>
   <path d="M14 12h12m-12 5h8" stroke="var(--ref-wb-cobalt-1)" stroke-width="2.3" stroke-linecap="round"/>
   <path d="M4 15 20 25 36 15v15q0 5-5 5H9q-5 0-5-5Z" fill="url(#picBlue)"/>
   <path d="m4 30 16-8 16 8q0 5-5 5H9q-5 0-5-5" fill="url(#picSky)"/></g>
   <path d="M33 1q.5 6 6 7-5.5 1-6 7-1-6-6-7 5-1 6-7" fill="var(--ref-wb-sun)"/>`,
  `<path d="M18 4a16 16 0 1 0 16.8 17H19a1 1 0 0 1-1-1Z" fill="url(#picMint)"/>
   <path d="M22 3a15 15 0 0 1 15 15H22Z" fill="url(#picBlue)"/>
   <path d="M18 20 5 29Q10 38 22 36q11-2 13-15Z" fill="url(#picSky)"/>
   <circle cx="19" cy="20" r="7" fill="var(--paper)"/>`,
  `<g transform="rotate(8 20 21)">
   <rect x="5" y="4" width="25" height="32" rx="5" fill="url(#picBlue)"/>
   <rect x="6" y="3" width="24" height="31" rx="5" fill="url(#picGlass)" stroke="var(--ref-wb-line-sky)"/>
   <path d="M11 10h13M11 16h9m-9 6h4" stroke="var(--ref-wb-cobalt-1)" stroke-width="2.8" stroke-linecap="round"/></g>
   <path d="m27 14 11 4q0 14-11 19-11-5-11-19Z" fill="url(#picMint)"/>
   <path d="m22 25 3 3 6-7" fill="none" stroke="var(--paper)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`
]
function serviceGlyph(index){
  if(!$('#picBlue')){
    const defs=[
      homeStops('picBlue',['ref-wb-line-mist','signal','ref-wb-cobalt-2']),
      homeStops('picIce',['ref-wb-line-mint','ref-wb-line-sky','ref-wb-cobalt-1']),
      homeStops('picMint',['ref-wb-jade-0','ref-wb-jade-1','ref-wb-jade-2']),
      homeStops('picGlass',['paper','ref-wb-shell-1','ref-wb-shell-2']),
      homeStops('picSky',['ref-wb-line-mist','ref-wb-cobalt-1','brand'])
    ]
    $('#marks').insertAdjacentHTML('beforeend',`<defs>${defs.join('')}</defs>`)
  }
  return `<svg width="31" height="31" viewBox="0 0 40 40" aria-hidden="true">${skillPictures[index]}</svg>`
}
