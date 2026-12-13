import { BrandMark } from '../brand-logo.js';
import { AgentMechaAvatar } from '../ai/agent-mecha-avatar.js';

const TEAM_PARTNERS = [
  { key: 'acquisition', name: '获客官', duty: '策划到店活动', color: 'var(--ref-mecha-mini-c0)' },
  { key: 'wecom', name: '企微客服', duty: '接待客户咨询', color: 'var(--ref-mecha-mini-c1)' },
  { key: 'voice', name: 'AI 外呼专员', duty: '回访意向客户', color: 'var(--ref-mecha-mini-c2)' },
] as const;

const CONNECTOR_PATHS = [
  'M197 161H175Q166 161 160 152L139 124H97',
  'M358 151H382Q390 151 396 143L422 101H462',
  'M353 239H383Q390 239 396 249L420 277H465',
] as const;

/** 1:1 复刻 auth.html 搭档浮卡 40×40 半身机甲图标（全 Token 驱动） */
function PartnerMiniMecha({ kind, color }: { readonly kind: 'acquisition' | 'wecom' | 'voice'; readonly color: string }) {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" className="auth-team-card-avatar">
      <path d="M6 38Q7 28 20 28T34 38Z" fill={color} />
      <path d="M12 30L16 38H24L28 30" fill="var(--ref-mecha-mini-collar)" />
      <rect x="1" y="15" width="38" height="10" rx="4" fill={color} />
      <rect x="5" y="8" width="30" height="22" rx="10" fill="var(--ref-mecha-mini-shell)" stroke="var(--ref-mecha-mini-edge)" />
      <rect x="8" y="12" width="24" height="14" rx="7" fill="var(--ref-mecha-mini-visor)" />
      {kind === 'wecom' ? (
        <path
          d="M12 20q3-6 6 0M22 20q3-6 6 0"
          fill="none"
          stroke="var(--ref-mecha-mini-eye-smile)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      ) : (
        <>
          <rect x="13" y="16" width="3" height="6" rx="1.5" fill="var(--ref-mecha-mini-eye)" />
          <rect x="24" y="16" width="3" height="6" rx="1.5" fill="var(--ref-mecha-mini-eye)" />
        </>
      )}
      {kind === 'acquisition' ? (
        <>
          <path d="M5 13Q9 2 22 4Q31 5 34 12H5Z" fill="var(--ref-mecha-mini-cap)" />
          <path d="M3 13H25" stroke="var(--ref-mecha-mini-cap-brim)" strokeWidth="3" strokeLinecap="round" />
        </>
      ) : kind === 'wecom' ? (
        <>
          <path
            d="M3 21V17C3 -2 37 -2 37 17V21M36 22Q36 29 25 29"
            fill="none"
            stroke="var(--ref-mecha-mini-c1)"
            strokeWidth="2.5"
          />
          <rect x="22" y="27" width="6" height="4" rx="2" fill="var(--ref-mecha-mini-c1)" />
        </>
      ) : (
        <>
          <path d="M20 9V4" stroke="var(--ref-mecha-mini-ant)" strokeWidth="2" />
          <circle cx="20" cy="4" r="3" fill="var(--ref-mecha-mini-dot)" />
          <path
            d="M34 25L31 29H26"
            fill="none"
            stroke="var(--ref-mecha-mini-mic)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}

/**
 * 商家身份入口左侧数字团队舞台（1:1 复刻 957 冻结原型 auth.html）：
 * - 顶部品牌标识 + 居中 480×480 Canvas 动态眨眼总管家机甲 + 三位协作搭档连线脉冲与 9s 轮亮舞台 + 底部品牌主张
 * - ≤ 850px 自动收拢为顶部紧凑横幅（品牌 + 主标题居左，总管家机甲居右）
 */
export function AuthTeamStage() {
  return (
    <aside aria-label="灵枢 AI 数字团队" className="auth-team-aside">
      <header className="auth-team-brand" translate="no">
        <BrandMark size={26} title="" />
        <span>灵枢 AI</span>
      </header>

      <div className="auth-team-scene" aria-hidden="true">
        <svg className="auth-team-layer" viewBox="0 0 560 361" fill="none">
          <g stroke="var(--ref-mecha-stage-line)" strokeWidth="1.5">
            {CONNECTOR_PATHS.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <g stroke="var(--ref-mecha-stage-pulse)" strokeWidth="3" strokeLinecap="round">
            {CONNECTOR_PATHS.map((d) => (
              <path key={`p-${d}`} className="auth-team-pulse" d={d} />
            ))}
          </g>
        </svg>

        <div className="auth-team-hero">
          <AgentMechaAvatar roleCode="orchestrator" size="hero" animated className="h-full w-full" />
        </div>

        {TEAM_PARTNERS.map((partner) => (
          <span key={partner.key} className="auth-team-card">
            <PartnerMiniMecha kind={partner.key} color={partner.color} />
            <b>{partner.name}</b>
            <small>{partner.duty}</small>
          </span>
        ))}
      </div>

      <h1 className="auth-team-headline">
        一个目标，<em className="text-ai-gradient not-italic">一支数字团队</em>
      </h1>
      <p className="auth-team-desc">说出你的经营目标，AI 经营总管家来分工。</p>
    </aside>
  );
}
