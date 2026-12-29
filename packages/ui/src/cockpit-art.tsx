import { memo, useId } from 'react';

export type CockpitStepArtKind = 'connect' | 'engine' | 'brief';

const paint = (uid: string, name: string) => `url(#${uid}-${name})`;

/** 经营驾驶舱首屏精密科技轨道图腾（纯 Token 驱动、零十六进制硬编码） */
export const CockpitHeroOrb = memo(function CockpitHeroOrb({
  urgent = false,
}: {
  readonly urgent?: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  return (
    <div className={urgent ? 'cockpit-orb is-urgent' : 'cockpit-orb'} aria-hidden="true">
      <i className="cockpit-orb-ring" />
      <i className="cockpit-orb-ring" />
      <i className="cockpit-orb-ring" />
      <span className="cockpit-orb-node" />
      <span className="cockpit-orb-node" />
      <span className="cockpit-orb-node" />
      <div className="cockpit-orb-core">
        <svg viewBox="0 0 40 40" width="32" height="32" fill="none">
          <defs>
            <linearGradient id={`${uid}-beam`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="var(--ref-white)" />
              <stop offset="1" stopColor="var(--color-brand-subtle)" />
            </linearGradient>
          </defs>
          <path
            d="M8 26L15 19L21 23L31 12"
            stroke={paint(uid, 'beam')}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M25 12H31V18"
            stroke={paint(uid, 'beam')}
            strokeWidth="2.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="15" cy="19" r="2.2" fill="var(--ref-white)" />
          <circle cx="21" cy="23" r="2.2" fill="var(--color-accent)" />
        </svg>
      </div>
    </div>
  );
});

/** 冷启动 3 步定制瓷釉科技矢量插画（对齐 workbench-scene-art 质感，纯 Token 变量） */
export const CockpitStepArt = memo(function CockpitStepArt({
  kind,
}: {
  readonly kind: CockpitStepArtKind;
}) {
  const uid = useId().replace(/:/g, '');
  return (
    <svg
      className="cockpit-step-art"
      viewBox="0 0 48 48"
      width="42"
      height="42"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}-blue`} x1=".15" y1=".05" x2=".85" y2="1">
          <stop offset="0" stopColor="var(--ref-sky-highlight)" />
          <stop offset="0.55" stopColor="var(--color-brand)" />
          <stop offset="1" stopColor="var(--ref-blue-700)" />
        </linearGradient>
        <linearGradient id={`${uid}-mint`} x1=".1" y1=".1" x2=".9" y2="1">
          <stop offset="0" stopColor="var(--ref-hue-turquoise-bg)" />
          <stop offset="0.55" stopColor="var(--color-accent)" />
          <stop offset="1" stopColor="var(--ref-hue-turquoise)" />
        </linearGradient>
        <linearGradient id={`${uid}-glass`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--ref-white)" />
          <stop offset="1" stopColor="var(--color-brand-subtle)" />
        </linearGradient>
      </defs>

      {kind === 'connect' ? (
        <>
          <rect
            x="5"
            y="10"
            width="24"
            height="24"
            rx="8"
            fill={paint(uid, 'glass')}
            stroke="var(--color-outline)"
            strokeWidth="1.5"
          />
          <rect x="19" y="14" width="24" height="24" rx="8" fill={paint(uid, 'blue')} />
          <path
            d="M15 22H31M27 18L31 22L27 26"
            stroke="var(--ref-white)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="13" cy="22" r="3" fill={paint(uid, 'mint')} />
        </>
      ) : kind === 'engine' ? (
        <>
          <rect x="6" y="26" width="8" height="14" rx="3" fill={paint(uid, 'glass')} stroke="var(--color-outline)" strokeWidth="1.2" />
          <rect x="19" y="19" width="8" height="21" rx="3" fill={paint(uid, 'mint')} />
          <rect x="32" y="11" width="9" height="29" rx="3.5" fill={paint(uid, 'blue')} />
          <path
            d="M9 19L20 11L27 14L38 6"
            stroke="var(--color-brand)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="38" cy="6" r="2.6" fill="var(--color-accent)" />
        </>
      ) : (
        <>
          <rect
            x="7"
            y="8"
            width="28"
            height="34"
            rx="7"
            fill={paint(uid, 'glass')}
            stroke="var(--color-outline)"
            strokeWidth="1.5"
          />
          <path
            d="M14 18H28M14 25H24M14 32H20"
            stroke="var(--color-brand)"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="35" cy="14" r="8" fill={paint(uid, 'blue')} />
          <path
            d="M35 10.5L36.2 13L38.8 14L36.2 15L35 17.5L33.8 15L31.2 14L33.8 13Z"
            fill="var(--ref-white)"
          />
        </>
      )}
    </svg>
  );
});
