import { memo, useId } from 'react';
import type { IntentStarterIcon } from './workbench-home.js';

// 手绘矢量沿用工作台的颜色令牌。每个图标独立命名，避免多画布的渐变、滤镜相互覆盖。
const paint = (uid: string, name: string) => `url(#${uid}-${name})`;

function searchArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-lapis"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="0.6666666666666666" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-sign"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-cobalt-1)"/><stop offset="0.5" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-snow"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-line-sky)"/></linearGradient>
      <symbol id={uid + "-gleam"} viewBox="-10 -10 20 20"><path d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z"/></symbol>
      </defs>
      <g transform="rotate(-6 24 24)">
      <path d="M30 30 43 43" stroke={paint(uid, "sign")} strokeWidth="8"/>
      <circle cx="21" cy="21" r="16" fill={paint(uid, "snow")} stroke={paint(uid, "sign")} strokeWidth="6"/>
      <circle cx="20" cy="19" r="16" stroke={paint(uid, "lapis")} strokeWidth="4.5"/>
      <use href={"#" + uid + "-gleam"} x="10" y="9" width="20" height="20" fill="var(--ref-wb-ribbon-2)"/><use href={"#" + uid + "-gleam"} x="36" y="2" width="10" height="10" fill="var(--ref-wb-cobalt-1)"/></g>
    </>
  );
}

function storeArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-porcelain"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-line-paper)"/></linearGradient>
      <linearGradient id={uid + "-lapis"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="0.6666666666666666" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-ice"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-cobalt-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-1)"/></linearGradient>
      <linearGradient id={uid + "-mint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-2)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      <linearGradient id={uid + "-sign"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-cobalt-1)"/><stop offset="0.5" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <filter id={uid + "-lift"} x="-.5" y="-.5" width="2" height="2">
      <feDropShadow dx="0" dy="4" stdDeviation="3" floodColor="var(--ref-wb-cobalt-2)" floodOpacity=".19"/>
      </filter>
      <symbol id={uid + "-pin"} viewBox="0 0 52 64">
      <path id={uid + "-drop"} fillRule="evenodd" d="M25 61C17 54 2 37 2 24a23 23 0 0 1 46 0c0 13-15 30-23 37ZM25 34a10 10 0 1 0 0-20 10 10 0 1 0 0 20Z" fill={paint(uid, "lapis")}/>
      <path d="M25 61Q34 48 43 33C51 16 38 2 25 1C46-1 56 19 49 34Q43 46 28 61Z" fill={paint(uid, "sign")}/>
      <path d="M5 22Q8 6 24 4" stroke="var(--ref-white)" strokeOpacity=".76" strokeWidth="2" fill="none" strokeLinecap="round"/>
      <path d="M25 34A10 10 0 0 1 25 14C17 17 17 30 25 34" fill={paint(uid, "ice")}/>
      </symbol>
      </defs>
      <path d="m3 17 15-5 14 6 11-4 4 26-15 5-15-5-16 6Z" fill={paint(uid, "mint")}/>
      <path d="m18 12 14 6v27l-15-5Z" fill={paint(uid, "porcelain")}/>
      <path d="M3 36 17 28 32 34 45 27" stroke="var(--ref-white)" strokeWidth="2.5" opacity=".75"/>
      <use href={"#" + uid + "-pin"} x="13" y="0" width="27" height="34" filter={paint(uid, "lift")}/>
    </>
  );
}

function messageArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-lapis"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="0.6666666666666666" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-mint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-2)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      </defs>
      <rect x="12" y="13" width="34" height="25" rx="9" fill={paint(uid, "mint")}/><path d="m39 35 2 9-12-9" fill="var(--ref-wb-jade-2)"/>
      <path d="M4 12Q4 5 11 5H30Q38 5 38 12V25Q38 32 30 32H18L8 39 9 32Q4 31 4 25Z" fill={paint(uid, "lapis")}/>
      <circle cx="12" cy="18" r="2.5" fill="var(--ref-white)"/><circle cx="21" cy="18" r="2.5" fill="var(--ref-white)"/><circle cx="30" cy="18" r="2.5" fill="var(--ref-white)"/>
    </>
  );
}

function noteArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-glass"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-wash-sky)"/><stop offset="0.6666666666666666" stopColor="var(--ref-wb-line-mist)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-1)"/></linearGradient>
      <linearGradient id={uid + "-lapis"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-ribbon-1)"/><stop offset="0.3333333333333333" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="0.6666666666666666" stopColor="var(--color-brand)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <symbol id={uid + "-gleam"} viewBox="-10 -10 20 20"><path d="M0-10Q1-1 10 0Q1 1 0 10Q-1 1-10 0Q-1-1 0-10Z"/></symbol>
      </defs>
      <rect x="4" y="4" width="32" height="40" rx="5" fill={paint(uid, "glass")} stroke="var(--ref-wb-line-sky)"/>
      <path d="M11 14h15m-15 7h9" stroke="var(--ref-wb-cobalt-1)" strokeWidth="3"/>
      <path d="m22 30 18-20 6 6-18 20-9 3Z" fill={paint(uid, "lapis")}/><use href={"#" + uid + "-gleam"} x="36" y="0" width="10" height="10" fill="var(--ref-wb-jade-1)"/>
    </>
  );
}

function scissorsArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-picBlue"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-picIce"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mint)"/><stop offset="0.5" stopColor="var(--ref-wb-line-sky)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-1)"/></linearGradient>
      <linearGradient id={uid + "-picMint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-jade-0)"/><stop offset="0.5" stopColor="var(--ref-wb-jade-1)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      </defs>
      <g transform="scale(1.2)"><rect x="4" y="22" width="8" height="13" rx="2.5" fill={paint(uid, "picIce")}/>
      <rect x="16" y="15" width="8" height="20" rx="2.5" fill={paint(uid, "picMint")}/>
      <rect x="28" y="10" width="8" height="25" rx="2.5" fill={paint(uid, "picBlue")}/>
      <path d="M6 15 16 7l6 2L30 3m-6 .5L30 3l-.8 5" fill="none" stroke="var(--color-brand)" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"/></g>
    </>
  );
}

function campaignArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-picBlue"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-picMint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-jade-0)"/><stop offset="0.5" stopColor="var(--ref-wb-jade-1)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      <linearGradient id={uid + "-picGlass"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-shell-2)"/></linearGradient>
      </defs>
      <g transform="scale(1.2)"><g transform="rotate(-8 20 20)">
      <rect x="4" y="7" width="31" height="28" rx="6" fill={paint(uid, "picMint")}/>
      <rect x="5" y="13" width="29" height="20" rx="5" fill={paint(uid, "picGlass")} stroke="var(--ref-wb-line-ice)"/>
      <path d="M12 5v6m14-6v6" stroke="var(--ref-wb-jade-2)" strokeWidth="3.4" strokeLinecap="round"/>
      <path d="M11 20h6m-6 6h3" stroke="var(--ref-wb-jade-2)" strokeWidth="2.6" strokeLinecap="round"/></g>
      <circle cx="28" cy="26.5" r="9" fill={paint(uid, "picBlue")}/>
      <path d="M28 21v6l3 2" fill="none" stroke="var(--ref-white)" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"/></g>
    </>
  );
}

function sendArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-picBlue"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-picGlass"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-shell-2)"/></linearGradient>
      <linearGradient id={uid + "-picSky"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-cobalt-1)"/><stop offset="1" stopColor="var(--color-brand)"/></linearGradient>
      </defs>
      <g transform="scale(1.2)"><g transform="rotate(-11 20 20)">
      <path d="m5 15 12-10q3-3 6 0l12 10v16q0 3-4 3H9q-4 0-4-3" fill="var(--ref-wb-cobalt-2)"/>
      <rect x="9" y="7" width="22" height="21" rx="3" fill={paint(uid, "picGlass")}/>
      <path d="M14 12h12m-12 5h8" stroke="var(--ref-wb-cobalt-1)" strokeWidth="2.3" strokeLinecap="round"/>
      <path d="M4 15 20 25 36 15v15q0 5-5 5H9q-5 0-5-5Z" fill={paint(uid, "picBlue")}/>
      <path d="m4 30 16-8 16 8q0 5-5 5H9q-5 0-5-5" fill={paint(uid, "picSky")}/></g>
      <path d="M33 1q.5 6 6 7-5.5 1-6 7-1-6-6-7 5-1 6-7" fill="var(--ref-wb-sun)"/></g>
    </>
  );
}

function analyticsArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-picBlue"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-picMint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-jade-0)"/><stop offset="0.5" stopColor="var(--ref-wb-jade-1)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      <linearGradient id={uid + "-picSky"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-cobalt-1)"/><stop offset="1" stopColor="var(--color-brand)"/></linearGradient>
      </defs>
      <g transform="scale(1.2)"><path d="M18 4a16 16 0 1 0 16.8 17H19a1 1 0 0 1-1-1Z" fill={paint(uid, "picMint")}/>
      <path d="M22 3a15 15 0 0 1 15 15H22Z" fill={paint(uid, "picBlue")}/>
      <path d="M18 20 5 29Q10 38 22 36q11-2 13-15Z" fill={paint(uid, "picSky")}/>
      <circle cx="19" cy="20" r="7" fill="var(--ref-white)"/></g>
    </>
  );
}

function complianceArt(uid: string) {
  return (
    <>
      <defs>
      <linearGradient id={uid + "-picBlue"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-line-mist)"/><stop offset="0.5" stopColor="var(--ref-wb-ribbon-0)"/><stop offset="1" stopColor="var(--ref-wb-cobalt-2)"/></linearGradient>
      <linearGradient id={uid + "-picMint"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-wb-jade-0)"/><stop offset="0.5" stopColor="var(--ref-wb-jade-1)"/><stop offset="1" stopColor="var(--ref-wb-jade-2)"/></linearGradient>
      <linearGradient id={uid + "-picGlass"} x1=".2" y1=".05" x2=".7" y2="1"><stop offset="0" stopColor="var(--ref-white)"/><stop offset="0.5" stopColor="var(--ref-wb-shell-1)"/><stop offset="1" stopColor="var(--ref-wb-shell-2)"/></linearGradient>
      </defs>
      <g transform="scale(1.2)"><g transform="rotate(8 20 21)">
      <rect x="5" y="4" width="25" height="32" rx="5" fill={paint(uid, "picBlue")}/>
      <rect x="6" y="3" width="24" height="31" rx="5" fill={paint(uid, "picGlass")} stroke="var(--ref-wb-line-sky)"/>
      <path d="M11 10h13M11 16h9m-9 6h4" stroke="var(--ref-wb-cobalt-1)" strokeWidth="2.8" strokeLinecap="round"/></g>
      <path d="m27 14 11 4q0 14-11 19-11-5-11-19Z" fill={paint(uid, "picMint")}/>
      <path d="m22 25 3 3 6-7" fill="none" stroke="var(--ref-white)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/></g>
    </>
  );
}


const scenes: Record<IntentStarterIcon, (id: string) => React.ReactNode> = {
  campaign: campaignArt, analytics: analyticsArt, compliance: complianceArt, crm: storeArt,
  note: noteArt, leads: messageArt, video: scissorsArt, reply: messageArt, search: searchArt,
  send: sendArt, store: storeArt, message: messageArt, scissors: scissorsArt, file: campaignArt,
};

export const WorkbenchSceneArt = memo(function WorkbenchSceneArt({ kind }: { readonly kind: IntentStarterIcon }) {
  const uid = useId();
  return (
    <svg className="workbench-scene-art" width="41" height="41" viewBox="0 0 48 48"
      fill="none" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
      {scenes[kind](uid)}
    </svg>
  );
});
