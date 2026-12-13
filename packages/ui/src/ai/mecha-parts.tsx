import type { ReactNode } from 'react';

export type AgentMechaRole =
  | 'orchestrator'
  | 'acquisition'
  | 'wecom_basic'
  | 'legal'
  | 'geo'
  | 'radar'
  | 'growth_trial'
  | 'voice_outbound'
  | 'live_host'
  | 'multi_store_brain'
  | 'private_skill';

export interface MechaPalette {
  readonly label: string;
  readonly accent: string;
  readonly glow: string;
  readonly eyeStyle: 'pill' | 'smile' | 'bar';
  readonly hasMouthSmile?: boolean;
  readonly squareHead?: boolean;
}

/** 11 位官方数字员工机甲视觉配置（全部经语义 CSS Token 表达，零十六进制字面量） */
export const MECHA_ROLE_PALETTES: Readonly<Record<AgentMechaRole, MechaPalette>> = {
  orchestrator: {
    label: 'AI 经营总管家',
    accent: 'var(--color-brand)',
    glow: 'var(--color-mecha-glow)',
    eyeStyle: 'pill',
    hasMouthSmile: true,
  },
  acquisition: {
    label: '获客官',
    accent: 'var(--color-brand-action)',
    glow: 'var(--color-hue-wathet)',
    eyeStyle: 'pill',
  },
  wecom_basic: {
    label: '企微基础客服',
    accent: 'var(--color-hue-turquoise)',
    glow: 'var(--color-accent)',
    eyeStyle: 'smile',
    hasMouthSmile: true,
  },
  legal: {
    label: 'AI 法务官',
    accent: 'var(--color-brand-strong)',
    glow: 'var(--color-accent)',
    eyeStyle: 'bar',
    squareHead: true,
  },
  geo: {
    label: 'GEO 专员',
    accent: 'var(--color-brand-hover)',
    glow: 'var(--color-hue-wathet)',
    eyeStyle: 'pill',
  },
  radar: {
    label: '评论截流雷达',
    accent: 'var(--color-hue-wathet-fg)',
    glow: 'var(--color-accent)',
    eyeStyle: 'pill',
  },
  growth_trial: {
    label: '体验数字员工',
    accent: 'var(--color-mecha-amber)',
    glow: 'var(--color-mecha-amber-glow)',
    eyeStyle: 'smile',
    hasMouthSmile: true,
  },
  voice_outbound: {
    label: 'AI 外呼专员',
    accent: 'var(--color-brand)',
    glow: 'var(--color-hue-wathet)',
    eyeStyle: 'pill',
  },
  live_host: {
    label: '数字人直播场控',
    accent: 'var(--color-hue-turquoise-fg)',
    glow: 'var(--color-accent)',
    eyeStyle: 'pill',
  },
  multi_store_brain: {
    label: '多店经营大脑',
    accent: 'var(--color-brand-action)',
    glow: 'var(--color-mecha-glow)',
    eyeStyle: 'pill',
  },
  private_skill: {
    label: '销冠私有技能',
    accent: 'var(--color-mecha-amber)',
    glow: 'var(--color-mecha-amber-glow)',
    eyeStyle: 'pill',
  },
};

export function isKnownMechaRole(code: string): code is AgentMechaRole {
  return Object.prototype.hasOwnProperty.call(MECHA_ROLE_PALETTES, code);
}

/** 渲染各角色专属头饰/面罩配件（按轮廓区分，不依赖颜色识别） */
export function renderMechaRoleGear(role: AgentMechaRole, p: MechaPalette): ReactNode {
  switch (role) {
    case 'orchestrator':
      return (
        <g>
          <path d="M32 10V15.5" stroke={p.accent} strokeWidth="2.4" strokeLinecap="round" />
          <circle cx="32" cy="8" r="3.4" fill={p.glow} stroke={p.accent} strokeWidth="1.2" />
          <circle cx="31" cy="7" r="1.1" fill="var(--color-surface)" opacity="0.9" />
        </g>
      );
    case 'acquisition':
      return (
        <g>
          <path d="M12 24C16 10 47 10 53 23Q35 17 12 24Z" fill={p.accent} />
          <path d="M14 23Q35 16 57 22Q59 24 53 25Q38 22 14 26Z" fill="var(--color-brand-strong)" />
          <path d="M29 17.5L32 15L35 17" stroke="var(--color-surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case 'wecom_basic':
      return (
        <g>
          <path d="M9 32C7 6 57 6 55 30" stroke={p.accent} strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M9 33Q8 46 27 42" stroke="var(--color-mecha-visor)" strokeWidth="2" strokeLinecap="round" fill="none" />
          <rect x="23" y="40" width="8" height="4" rx="2" fill={p.accent} />
        </g>
      );
    case 'legal':
      return (
        <g>
          <rect x="19" y="27" width="11.5" height="9" rx="3" fill={p.glow} fillOpacity="0.16" stroke={p.glow} strokeWidth="1.3" />
          <rect x="33.5" y="27" width="11.5" height="9" rx="3" fill={p.glow} fillOpacity="0.16" stroke={p.glow} strokeWidth="1.3" />
          <path d="M30.5 31H33.5" stroke={p.glow} strokeWidth="1.3" />
          <path d="M28.5 14L32 12.5L35.5 14Q35.5 18.5 32 20Q28.5 18.5 28.5 14Z" fill={p.accent} />
          <path d="M30.4 16.2L31.6 17.4L33.8 15" stroke="var(--color-surface)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );
    case 'geo':
      return (
        <g>
          <rect x="14.5" y="25" width="35" height="12.5" rx="5" fill={p.accent} fillOpacity="0.32" stroke={p.glow} strokeWidth="1.4" />
          <path d="M20 27.5H31" stroke="var(--color-surface)" strokeWidth="1.3" strokeLinecap="round" opacity="0.85" />
          <path d="M16 18Q25 10 39 14" stroke={p.accent} strokeWidth="2" strokeLinecap="round" fill="none" />
        </g>
      );
    case 'radar':
      return (
        <g>
          <path d="M17 19L11.5 10.5" stroke={p.accent} strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="11" cy="9.5" r="2.8" fill={p.accent} />
          <circle cx="40" cy="31" r="7.2" fill={p.glow} fillOpacity="0.18" stroke={p.glow} strokeWidth="1.6" />
          <circle cx="40" cy="31" r="4.5" stroke={p.glow} strokeOpacity="0.6" strokeWidth="0.9" fill="none" />
          <path d="M45 36L50 41" stroke={p.accent} strokeWidth="2.4" strokeLinecap="round" />
        </g>
      );
    case 'growth_trial':
      return (
        <g>
          <rect x="13" y="8" width="6.5" height="12" rx="3.2" transform="rotate(-18 16 14)" fill={p.accent} />
          <rect x="14.8" y="10" width="3" height="6.5" rx="1.5" transform="rotate(-18 16 14)" fill={p.glow} />
          <rect x="44.5" y="8" width="6.5" height="12" rx="3.2" transform="rotate(18 48 14)" fill={p.accent} />
          <rect x="46.2" y="10" width="3" height="6.5" rx="1.5" transform="rotate(18 48 14)" fill={p.glow} />
        </g>
      );
    case 'voice_outbound':
      return (
        <g>
          <rect x="26" y="34.5" width="1.6" height="3.2" rx="0.8" fill={p.glow} />
          <rect x="28.8" y="32.5" width="1.6" height="7" rx="0.8" fill={p.glow} />
          <rect x="31.6" y="31" width="1.6" height="10" rx="0.8" fill={p.glow} />
          <rect x="34.4" y="32.5" width="1.6" height="7" rx="0.8" fill={p.glow} />
          <rect x="37.2" y="34.5" width="1.6" height="3.2" rx="0.8" fill={p.glow} />
          <path d="M52 24Q59 32 52 42L43 43.5" stroke={p.accent} strokeWidth="2" strokeLinecap="round" fill="none" />
          <rect x="39.5" y="41.5" width="6.5" height="3.6" rx="1.8" fill={p.accent} />
        </g>
      );
    case 'live_host':
      return (
        <g>
          <rect x="22" y="8" width="20" height="8.5" rx="3" fill={p.accent} />
          <circle cx="32" cy="12.2" r="3.4" fill="var(--color-mecha-visor)" stroke={p.glow} strokeWidth="1.2" />
          <circle cx="31" cy="11.2" r="1" fill="var(--color-surface)" />
        </g>
      );
    case 'multi_store_brain':
      return (
        <g>
          <path d="M32 16L22 9.5M32 16V9M32 16L42 9.5" stroke={p.accent} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="22" cy="9" r="2.5" fill={p.accent} />
          <circle cx="32" cy="8.2" r="2.5" fill={p.glow} stroke={p.accent} strokeWidth="1" />
          <circle cx="42" cy="9" r="2.5" fill={p.accent} />
          <path d="M20 38.5L25 36L30 39L36 35L43 38" stroke={p.glow} strokeWidth="1.2" strokeLinecap="round" fill="none" />
        </g>
      );
    case 'private_skill':
      return (
        <g>
          <path d="M21 15L27 19L32 10.5L37 19L43 15L40 23H24Z" fill={p.accent} stroke={p.glow} strokeWidth="1.2" strokeLinejoin="round" />
          <circle cx="32" cy="18.2" r="1.4" fill="var(--color-surface)" />
        </g>
      );
  }
}
