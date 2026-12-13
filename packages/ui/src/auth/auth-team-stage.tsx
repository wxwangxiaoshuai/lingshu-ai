import { BrandMark } from '../brand-logo.js';
import { AgentMechaAvatar } from '../ai/agent-mecha-avatar.js';

const TEAM_PARTNERS = [
  { role: 'acquisition' as const, name: '获客官', duty: '策划到店活动' },
  { role: 'wecom_basic' as const, name: '企微客服', duty: '接待客户咨询' },
  { role: 'voice_outbound' as const, name: 'AI 外呼专员', duty: '回访意向客户' },
] as const;

const CONNECTOR_PATHS = [
  'M197 161H175Q166 161 160 152L139 124H97',
  'M358 151H382Q390 151 396 143L422 101H462',
  'M353 239H383Q390 239 396 249L420 277H465',
] as const;

/**
 * 商家身份入口左侧数字团队舞台（1:1 复刻 960 冻结原型 auth.html）：
 * - 顶部品牌标识 + 居中总管家机甲与三位协作搭档连线舞台 + 底部品牌主张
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
          <g stroke="var(--color-mecha-accent)" strokeOpacity="0.45" strokeWidth="1.5">
            {CONNECTOR_PATHS.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <g stroke="var(--color-hue-turquoise)" strokeWidth="3" strokeLinecap="round">
            {CONNECTOR_PATHS.map((d) => (
              <path key={`p-${d}`} className="auth-team-pulse" d={d} />
            ))}
          </g>
        </svg>

        <div className="auth-team-hero">
          <AgentMechaAvatar roleCode="orchestrator" size="hero" className="h-full w-full" />
        </div>

        {TEAM_PARTNERS.map((partner) => (
          <span key={partner.role} className="auth-team-card">
            <AgentMechaAvatar roleCode={partner.role} size="sm" className="auth-team-card-avatar" />
            <b>{partner.name}</b>
            <small>{partner.duty}</small>
          </span>
        ))}
      </div>

      <h2 className="auth-team-headline">
        一个目标，<em className="text-ai-gradient not-italic">一支数字团队</em>
      </h2>
      <p className="auth-team-desc">说出你的经营目标，AI 经营总管家来分工。</p>
    </aside>
  );
}
