// 设计稿沿用 V4 飞燕、丝绸徽标和图标光源。门店场景及卡片共用同一组玻璃高光。
const $ = selector => document.querySelector(selector)
const icon = (name, size = 16) =>
  `<svg width="${size}" height="${size}" class="icon" aria-hidden="true"><use href="#i${name}"/></svg>`
const repeat = (n, render) => Array.from({length:n}, (_, i) => render(i)).join('')
const gleam = (x,y,r,color='line-sky') =>
  `<use href="#gleam" x="${x-r}" y="${y-r}" width="${r*2}" height="${r*2}" fill="var(--ref-wb-${color})"/>`

function preparePictures(){
  serviceGlyph(4)
  const palette = {
    porcelain:['paper','ref-wb-shell-1','ref-wb-line-paper'],
    glass:['paper','ref-wb-wash-sky','ref-wb-line-mist','ref-wb-cobalt-1'],
    lapis:['ref-wb-ribbon-1','signal','brand','ref-wb-cobalt-2'],
    azure:['ref-wb-cobalt-0','ref-wb-composer-b','action'],
    ice:['ref-wb-line-mint','ref-wb-cobalt-0','ref-wb-cobalt-1'],
    glaze:['ref-wb-line-sky','ref-wb-shell-1','paper'],
    mint:['ref-wb-line-mint','ref-wb-ribbon-2','ref-wb-jade-2'],
    sea:['ref-wb-jade-0','ref-wb-ribbon-1','ref-wb-ribbon-3'],
    sign:['ref-wb-cobalt-1','brand','ref-wb-cobalt-2'],
    snow:['paper','ref-wb-shell-1','ref-wb-line-sky']
  }
  $('#marks').insertAdjacentHTML('beforeend',`<defs>
    ${Object.entries(palette).map(([id,colors])=>homeStops(id,colors)).join('')}
    <filter id="soft" x="-.6" y="-.65" width="2.2" height="2.4"><feGaussianBlur stdDeviation="4"/></filter>
    <filter id="lift" x="-.5" y="-.5" width="2" height="2">
      <feDropShadow dx="0" dy="4" stdDeviation="3" flood-color="var(--ref-wb-cobalt-2)" flood-opacity=".19"/>
    </filter>
    <symbol id="gleam" viewBox="-10 -10 20 20"><path d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z"/></symbol>
    <symbol id="pin" viewBox="0 0 52 64">
      <path id="drop" fill-rule="evenodd" d="M25 61C17 54 2 37 2 24a23 23 0 0 1 46 0c0 13-15 30-23 37ZM25 34a10 10 0 1 0 0-20 10 10 0 1 0 0 20Z" fill="url(#lapis)"/>
      <path d="M25 61Q34 48 43 33C51 16 38 2 25 1C46-1 56 19 49 34Q43 46 28 61Z" fill="url(#sign)"/>
      <path d="M5 22Q8 6 24 4" stroke="var(--paper)" stroke-opacity=".76" stroke-width="2" fill="none" stroke-linecap="round"/>
      <path d="M25 34A10 10 0 0 1 25 14C17 17 17 30 25 34" fill="url(#ice)"/>
    </symbol>
  </defs>`)
}

// 推篷前沿向街面伸出，每片篷布有独立的褶边和折光。
function awning(){
  return `<g transform="translate(202 57) skewY(8)">
    <path d="M100 0 126 -21 127 19 102 39 83 39Z" fill="url(#sign)"/>
    ${repeat(9, i=>`<g transform="translate(${11.5*i} 0)">
      <path d="M0 0H11.7L-3 25H-14.7Z" fill="url(#${i%2?'porcelain':'lapis'})"/>
      <path d="M-14.7 24.7H-3v5.7a5.87 5.87 0 0 1-11.7 0Z" fill="url(#${i%2?'glass':'sign'})"/>
      <path d="M-14.6 25H-3.2" stroke="var(--paper)" opacity=".64"/>
    </g>`)}
  </g>`
}

function shop(){
  return `<g filter="url(#lift)">
    <path fill="url(#ice)" d="M205 49 235 29 333 43 333 130 303 153 204 136Z"/>
    <path fill="url(#porcelain)" d="M204 49 303 64V153L204 139Z"/>
    <path d="M303 64 333 43V131L303 153Z" fill="url(#glass)"/>
    <path d="M310 95 327 82V125L310 138Z" fill="url(#sign)" stroke="var(--paper)" stroke-width="2"/>
    <path d="M310 110 327 88V109L310 131Z" fill="url(#ice)" opacity=".52"/>
    <g transform="translate(204 49) skewY(8)">
      <rect x="7" y="36" width="83" height="47" rx="2" fill="url(#sign)"/>
      <rect x="8" y="40" width="48" height="39" fill="url(#ice)"/>
      <path d="M8 79 32 40H41L17 79ZM23 79 47 40H51L27 79Z" fill="var(--paper)" opacity=".45"/>
      <path d="M62 86V39H90V86" fill="url(#azure)" stroke="var(--paper)" stroke-width="3"/>
      <path d="M65 81 85 41H89V59L75 81Z" fill="var(--ref-wb-cobalt-0)" opacity=".44"/>
      <path d="M33 39V80M69 63v6" fill="none" stroke="var(--paper)" stroke-width="2.8" stroke-linecap="round"/>
      <rect x="4" y="78" width="55" height="5" rx="2" fill="url(#porcelain)"/>
      <path d="M59 87H93L86 92H52Z" fill="var(--paper)"/><path d="M52 92H86V96H52Z" fill="url(#glass)"/>
      <path d="M86 92 93 87v4l-7 5Z" fill="var(--ref-wb-cobalt-1)"/>
    </g>
    <path d="M202 54Q200 51 204 48L232 28Q235 26 240 27L334 40 333 47 306 68Z" fill="url(#ice)"/>
    <path d="M202 51 232 28Q235 26 240 27L334 40 305 65Z" fill="url(#porcelain)" stroke="var(--paper)"/>
    <path d="M210 50 236 31 325 43 301 60Z" fill="url(#glaze)"/>
    <path d="M202 51 305 65V77L202 62Z" fill="url(#snow)"/>
    <path d="M202 83 299 97V109L204 97Z" fill="var(--ref-wb-cobalt-2)" opacity=".3" filter="url(#soft)"/>
    ${awning()}
  </g>`
}

function plant(x,y,s){
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <ellipse rx="15" ry="4" fill="var(--brand)" opacity=".17" filter="url(#soft)"/>
    <path d="M-11-16H11L8-2q-8 4-16 0Z" fill="url(#glass)"/>
    <ellipse cy="-16" rx="11" ry="3.2" fill="var(--paper)"/>
    <path d="M0-16V-36" stroke="var(--ref-wb-jade-2)" stroke-width="3"/>
    <path d="M-14-34C-16-44-9-63 0-64 11-65 18-38 13-31Q9-25 0-25T-14-34" fill="url(#mint)"/>
    <path d="M-3-57Q-10-49-10-39" fill="none" stroke="var(--ref-wb-jade-0)" stroke-width="2" stroke-linecap="round"/>
  </g>`
}

function street(){
  return `<svg class="street" viewBox="0 0 480 200" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="city" x2="0" y2="1"><stop stop-color="var(--ref-wb-line-sky)"/><stop offset="1" stop-color="var(--paper)" stop-opacity="0"/></linearGradient>
      <radialGradient id="land"><stop stop-color="var(--ref-wb-line-sky)"/><stop offset="1" stop-color="var(--ref-wb-cobalt-0)" stop-opacity="0"/></radialGradient>
    </defs>
    <g opacity=".38" fill="url(#city)">
      ${[[100,94,23],[125,78,17],[146,103,20],[170,87,29],[342,90,22],[381,73,17],[400,97,19],[423,110,26]].map(
        ([x,y,w])=>`<rect x="${x}" y="${y}" width="${w}" height="${157-y}" rx="4"/>`).join('')}
    </g>
    <ellipse cx="258" cy="152" rx="206" ry="41" fill="url(#land)" opacity=".6"/>
    <path d="M94 139 224 104 428 134 285 188Z" fill="var(--paper)" opacity=".58"/>
    <path d="M113 139 216 113 402 136 291 179Z" fill="url(#glaze)"/>
    <path d="M133 127 331 166M202 161 331 121M363 134 318 151 388 162M131 155 230 126" stroke="var(--paper)" stroke-width="4"/>
    <path d="M205 148 279 163 239 175 165 159Z" fill="var(--ref-wb-jade-0)" opacity=".54"/>
    <path d="M202 131C129 166 80 136 110 100S355 8 403 69Q432 103 350 124" stroke="var(--ref-wb-cobalt-1)" stroke-dasharray="2 5" stroke-width="1.5" stroke-linecap="round" opacity=".68"/>
    <ellipse cx="262" cy="138" rx="85" ry="15" fill="var(--brand)" opacity=".17" filter="url(#soft)"/>
    ${plant(340,132,.97)}${shop()}${plant(205,143,.62)}
    <ellipse cx="157" cy="139" rx="18" ry="6" stroke="var(--ref-wb-orbit-mint)" fill="var(--ref-wb-line-mint)"/>
    <ellipse cx="157" cy="139" rx="9" ry="3" fill="var(--ref-wb-jade-1)"/>
    <use href="#pin" x="133" y="71" width="50" height="62" filter="url(#lift)" transform="rotate(-9 157 130)"/>
    <g transform="translate(317 22) rotate(-9)" filter="url(#lift)">
      <path d="M0 8Q0 0 8 0H60Q68 0 68 8V23Q68 31 60 31H26L15 39V31H8Q0 31 0 23Z" fill="url(#porcelain)" stroke="var(--paper)" stroke-width="1.8"/>
      ${repeat(3,i=>`<path transform="translate(${15+i*19} 15)" d="M0-8 2.7-3 8-2 4 2 5 7 0 4.7-5 7-4 2-8-2-2.7-3Z" fill="var(--ref-wb-sun)"/>`)}
    </g>
    ${gleam(194,37,9,'ribbon-1')}${gleam(399,92,9,'jade-1')}${gleam(107,84,6,'cobalt-1')}
    ${gleam(287,20,4,'sun')}${gleam(367,123,5,'sun')}
  </svg>`
}

function vignette(type){
  const art = {
    search:`<g transform="rotate(-6 24 24)">
      <path d="M30 30 43 43" stroke="url(#sign)" stroke-width="8"/>
      <circle cx="21" cy="21" r="16" fill="url(#snow)" stroke="url(#sign)" stroke-width="6"/>
      <circle cx="20" cy="19" r="16" stroke="url(#lapis)" stroke-width="4.5"/>
      ${gleam(20,19,10,'ribbon-2')}${gleam(41,7,5,'cobalt-1')}</g>`,
    map:`<path d="m3 17 15-5 14 6 11-4 4 26-15 5-15-5-16 6Z" fill="url(#mint)"/>
      <path d="m18 12 14 6v27l-15-5Z" fill="url(#porcelain)"/>
      <path d="M3 36 17 28 32 34 45 27" stroke="var(--paper)" stroke-width="2.5" opacity=".75"/>
      <use href="#pin" x="13" y="0" width="27" height="34" filter="url(#lift)"/>`,
    talk:`<rect x="12" y="13" width="34" height="25" rx="9" fill="url(#mint)"/><path d="m39 35 2 9-12-9" fill="var(--ref-wb-jade-2)"/>
      <path d="M4 12Q4 5 11 5H30Q38 5 38 12V25Q38 32 30 32H18L8 39 9 32Q4 31 4 25Z" fill="url(#lapis)"/>
      ${repeat(3,i=>`<circle cx="${12+i*9}" cy="18" r="2.5" fill="var(--paper)"/>`)}`,
    pen:`<rect x="4" y="4" width="32" height="40" rx="5" fill="url(#glass)" stroke="var(--ref-wb-line-sky)"/>
      <path d="M11 14h15m-15 7h9" stroke="var(--ref-wb-cobalt-1)" stroke-width="3"/>
      <path d="m22 30 18-20 6 6-18 20-9 3Z" fill="url(#lapis)"/>${gleam(41,5,5,'jade-1')}`
  }
  const content = art[type] ?? `<g transform="scale(1.2)">${skillPictures[type]}</g>`
  return `<svg class="picture" width="46" height="46" viewBox="0 0 48 48" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${content}</svg>`
}
preparePictures()
