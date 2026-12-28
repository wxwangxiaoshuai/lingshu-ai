import { memo, useId } from 'react';

// 手绘矢量沿用工作台的颜色令牌。每个图标独立命名，避免多画布的渐变、滤镜相互覆盖。
const paint = (uid: string, name: string) => `url(#${uid}-${name})`;

function sparkArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-sea"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-jade-0)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="1" stopColor="var(--ref-wb-ribbon-3)"/></linearGradient>
      <symbol id={uid + "-gleam"} viewBox="-10 -10 20 20"><path d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z"/></symbol>
      </defs>
      <defs>
      <linearGradient id={uid + "-spark"} x1=".25" y1=".92" x2=".64" y2=".04">
      <stop stopColor="var(--color-brand-hover)"/><stop offset=".52" stopColor="var(--ref-wb-ribbon-0)"/>
      <stop offset="1" stopColor="var(--ref-wb-ribbon-1)"/>
      </linearGradient>
      </defs>
      <path fill={paint(uid, "spark")} d="M14 5C16 5 14 16 26 18Q29 19 26 20C15 22 16 33 14 33S13 22 2 20Q-1 19 2 18C13 16 12 5 14 5Z"/>
      <use href={"#" + uid + "-gleam"} x="20" y="0" width="15" height="15" fill={paint(uid, "sea")}/>
      <use href={"#" + uid + "-gleam"} x="24" y="22" width="10" height="10" fill="var(--ref-wb-cobalt-1)"/>
    </>
  );
}

function shopPaint(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-porcelain"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-line-paper)"/></linearGradient>
      <linearGradient id={uid + "-glass"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-wash-sky)"/><stop offset="0.6666666666666666" stopColor="var(--ref-wb-line-mist)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-1)"/></linearGradient>
      <linearGradient id={uid + "-lapis"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="0.6666666666666666" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-azure"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-cobalt-0)"/><stop offset="0.5" stopColor="var(--ref-wb-composer-b)"/><stop offset="1" stopColor="var(--color-brand-hover)"/></linearGradient>
      <linearGradient id={uid + "-ice"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-cobalt-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-1)"/></linearGradient>
      <linearGradient id={uid + "-glaze"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-sky)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-white)"/></linearGradient>
      <linearGradient id={uid + "-mint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-2)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      <linearGradient id={uid + "-sign"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-cobalt-1)"/><stop offset="0.5" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-snow"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-line-sky)"/></linearGradient>
      <filter id={uid + "-soft"} x="-.6" y="-.65" width="2.2" height="2.4"><feGaussianBlur stdDeviation="4"/></filter>
      <filter id={uid + "-lift"} x="-.5" y="-.5" width="2" height="2">
      <feDropShadow dx="0" dy="4" stdDeviation="3" floodColor="var(--ref-wb-cobalt-2)" floodOpacity=".19"/>
      </filter>
      <symbol id={uid + "-gleam"} viewBox="-10 -10 20 20"><path d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z"/></symbol>
      <symbol id={uid + "-pin"} viewBox="0 0 52 64">
      <path id={uid + "-drop"} fillRule="evenodd" d="M25 61C17 54 2 37 2 24a23 23 0 0 1 46 0c0 13-15 30-23 37ZM25 34a10 10 0 1 0 0-20 10 10 0 1 0 0 20Z" fill={paint(uid, "lapis")}/>
      <path d="M25 61Q34 48 43 33C51 16 38 2 25 1C46-1 56 19 49 34Q43 46 28 61Z" fill={paint(uid, "sign")}/>
      <path d="M5 22Q8 6 24 4" stroke="var(--ref-white)" strokeOpacity=".76" strokeWidth="2" fill="none" strokeLinecap="round"/>
      <path d="M25 34A10 10 0 0 1 25 14C17 17 17 30 25 34" fill={paint(uid, "ice")}/>
      </symbol>
      </defs>
      <defs>
      <linearGradient id={uid + "-city"} x2="0" y2="1"><stop stopColor="var(--ref-wb-line-sky)"/><stop offset="1" stopColor="var(--ref-white)" stopOpacity="0"/></linearGradient>
      <radialGradient id={uid + "-land"}><stop stopColor="var(--ref-wb-line-sky)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-0)" stopOpacity="0"/></radialGradient>
      </defs>
    </>
  );
}

function storefront(uid: string) {
  return (
    <g filter={paint(uid, "lift")}>
      <path fill={paint(uid, "ice")} d="M205 49 235 29 333 43 333 130 303 153 204 136Z"/>
      <path fill={paint(uid, "porcelain")} d="M204 49 303 64V153L204 139Z"/>
      <path d="M303 64 333 43V131L303 153Z" fill={paint(uid, "glass")}/>
      <path d="M310 95 327 82V125L310 138Z" fill={paint(uid, "sign")} stroke="var(--ref-white)" strokeWidth="2"/>
      <path d="M310 110 327 88V109L310 131Z" fill={paint(uid, "ice")} opacity=".52"/>
      <g transform="translate(204 49) skewY(8)">
      <rect x="7" y="36" width="83" height="47" rx="2" fill={paint(uid, "sign")}/>
      <rect x="8" y="40" width="48" height="39" fill={paint(uid, "ice")}/>
      <path d="M8 79 32 40H41L17 79ZM23 79 47 40H51L27 79Z" fill="var(--ref-white)" opacity=".45"/>
      <path d="M62 86V39H90V86" fill={paint(uid, "azure")} stroke="var(--ref-white)" strokeWidth="3"/>
      <path d="M65 81 85 41H89V59L75 81Z" fill="var(--ref-wb-cobalt-0)" opacity=".44"/>
      <path d="M33 39V80M69 63v6" fill="none" stroke="var(--ref-white)" strokeWidth="2.8" strokeLinecap="round"/>
      <rect x="4" y="78" width="55" height="5" rx="2" fill={paint(uid, "porcelain")}/>
      <path d="M59 87H93L86 92H52Z" fill="var(--ref-white)"/><path d="M52 92H86V96H52Z" fill={paint(uid, "glass")}/>
      <path d="M86 92 93 87v4l-7 5Z" fill="var(--ref-wb-cobalt-1)"/>
      </g>
      <path d="M202 54Q200 51 204 48L232 28Q235 26 240 27L334 40 333 47 306 68Z" fill={paint(uid, "ice")}/>
      <path d="M202 51 232 28Q235 26 240 27L334 40 305 65Z" fill={paint(uid, "porcelain")} stroke="var(--ref-white)"/>
      <path d="M210 50 236 31 325 43 301 60Z" fill={paint(uid, "glaze")}/>
      <path d="M202 51 305 65V77L202 62Z" fill={paint(uid, "snow")}/>
      <path d="M202 83 299 97V109L204 97Z" fill="var(--ref-wb-cobalt-2)" opacity=".3" filter={paint(uid, "soft")}/>
      <g transform="translate(202 57) skewY(8)">
      <path d="M100 0 126 -21 127 19 102 39 83 39Z" fill={paint(uid, "sign")}/>
      {Array.from({ length: 9 }, (_, i) => (
        <g key={i} transform={`translate(${11.5 * i} 0)`}>
          <path d="M0 0H11.7L-3 25H-14.7Z" fill={paint(uid, i % 2 ? "porcelain" : "lapis")} />
          <path d="M-14.7 24.7H-3v5.7a5.87 5.87 0 0 1-11.7 0Z" fill={paint(uid, i % 2 ? "glass" : "sign")} />
          <path d="M-14.6 25H-3.2" stroke="var(--ref-white)" opacity=".64" />
        </g>
      ))}
      </g>
      </g>
  );
}

function shopArt(uid: string) {
  return (
    <>
      {shopPaint(uid)}
      <g opacity=".38" fill={paint(uid, "city")}>
      <rect x="100" y="94" width="23" height="63" rx="4"/><rect x="125" y="78" width="17" height="79" rx="4"/><rect x="146" y="103" width="20" height="54" rx="4"/><rect x="170" y="87" width="29" height="70" rx="4"/><rect x="342" y="90" width="22" height="67" rx="4"/><rect x="381" y="73" width="17" height="84" rx="4"/><rect x="400" y="97" width="19" height="60" rx="4"/><rect x="423" y="110" width="26" height="47" rx="4"/>
      </g>
      <ellipse cx="258" cy="152" rx="206" ry="41" fill={paint(uid, "land")} opacity=".6"/>
      <path d="M94 139 224 104 428 134 285 188Z" fill="var(--ref-white)" opacity=".58"/>
      <path d="M113 139 216 113 402 136 291 179Z" fill={paint(uid, "glaze")}/>
      <path d="M133 127 331 166M202 161 331 121M363 134 318 151 388 162M131 155 230 126" stroke="var(--ref-white)" strokeWidth="4"/>
      <path d="M205 148 279 163 239 175 165 159Z" fill="var(--ref-wb-jade-0)" opacity=".54"/>
      <path d="M202 131C129 166 80 136 110 100S355 8 403 69Q432 103 350 124" stroke="var(--ref-wb-cobalt-1)" strokeDasharray="2 5" strokeWidth="1.5" strokeLinecap="round" opacity=".68"/>
      <ellipse cx="262" cy="138" rx="85" ry="15" fill="var(--color-brand)" opacity=".17" filter={paint(uid, "soft")}/>
      <g transform="translate(340 132) scale(0.97)">
      <ellipse rx="15" ry="4" fill="var(--color-brand)" opacity=".17" filter={paint(uid, "soft")}/>
      <path d="M-11-16H11L8-2q-8 4-16 0Z" fill={paint(uid, "glass")}/>
      <ellipse cy="-16" rx="11" ry="3.2" fill="var(--ref-white)"/>
      <path d="M0-16V-36" stroke="var(--ref-wb-jade-2)" strokeWidth="3"/>
      <path d="M-14-34C-16-44-9-63 0-64 11-65 18-38 13-31Q9-25 0-25T-14-34" fill={paint(uid, "mint")}/>
      <path d="M-3-57Q-10-49-10-39" fill="none" stroke="var(--ref-wb-jade-0)" strokeWidth="2" strokeLinecap="round"/>
      </g>
      {storefront(uid)}
      <g transform="translate(205 143) scale(0.62)">
      <ellipse rx="15" ry="4" fill="var(--color-brand)" opacity=".17" filter={paint(uid, "soft")}/>
      <path d="M-11-16H11L8-2q-8 4-16 0Z" fill={paint(uid, "glass")}/>
      <ellipse cy="-16" rx="11" ry="3.2" fill="var(--ref-white)"/>
      <path d="M0-16V-36" stroke="var(--ref-wb-jade-2)" strokeWidth="3"/>
      <path d="M-14-34C-16-44-9-63 0-64 11-65 18-38 13-31Q9-25 0-25T-14-34" fill={paint(uid, "mint")}/>
      <path d="M-3-57Q-10-49-10-39" fill="none" stroke="var(--ref-wb-jade-0)" strokeWidth="2" strokeLinecap="round"/>
      </g>
      <ellipse cx="157" cy="139" rx="18" ry="6" stroke="var(--ref-wb-orbit-mint)" fill="var(--ref-wb-line-mint)"/>
      <ellipse cx="157" cy="139" rx="9" ry="3" fill="var(--ref-wb-jade-1)"/>
      <use href={"#" + uid + "-pin"} x="133" y="71" width="50" height="62" filter={paint(uid, "lift")} transform="rotate(-9 157 130)"/>
      <g transform="translate(317 22) rotate(-9)" filter={paint(uid, "lift")}>
      <path d="M0 8Q0 0 8 0H60Q68 0 68 8V23Q68 31 60 31H26L15 39V31H8Q0 31 0 23Z" fill={paint(uid, "porcelain")} stroke="var(--ref-white)" strokeWidth="1.8"/>
      <path transform="translate(15 15)" d="M0-8 2.7-3 8-2 4 2 5 7 0 4.7-5 7-4 2-8-2-2.7-3Z" fill="var(--ref-wb-sun)"/><path transform="translate(34 15)" d="M0-8 2.7-3 8-2 4 2 5 7 0 4.7-5 7-4 2-8-2-2.7-3Z" fill="var(--ref-wb-sun)"/><path transform="translate(53 15)" d="M0-8 2.7-3 8-2 4 2 5 7 0 4.7-5 7-4 2-8-2-2.7-3Z" fill="var(--ref-wb-sun)"/>
      </g>
      <use href={"#" + uid + "-gleam"} x="185" y="28" width="18" height="18" fill="var(--ref-wb-ribbon-1)"/><use href={"#" + uid + "-gleam"} x="390" y="83" width="18" height="18" fill="var(--ref-wb-jade-1)"/><use href={"#" + uid + "-gleam"} x="101" y="78" width="12" height="12" fill="var(--ref-wb-cobalt-1)"/>
      <use href={"#" + uid + "-gleam"} x="283" y="16" width="8" height="8" fill="var(--ref-wb-sun)"/><use href={"#" + uid + "-gleam"} x="362" y="118" width="10" height="10" fill="var(--ref-wb-sun)"/>
    </>
  );
}


export const WorkbenchShop = memo(function WorkbenchShop() {
  const uid = useId();
  return (
    <svg className="workbench-shop" width="480" height="200" viewBox="0 0 480 200" fill="none" aria-hidden="true">
      {shopArt(uid)}
    </svg>
  );
});

export function GreetingSpark() {
  const uid = useId();
  return <svg width="24" height="24" viewBox="0 0 36 36" aria-hidden="true">{sparkArt(uid)}</svg>;
}
