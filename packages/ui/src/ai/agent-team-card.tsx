import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '../button.js';
import { AgentAvatar } from './agent-avatar.js';

export interface AgentTeamCardProps {
  readonly roleCode: string;
  readonly icon?: string | null;
  readonly name: string;
  readonly description: string;
  readonly availability: 'ready' | 'metered';
  readonly onWork: () => void;
  readonly extra?: ReactNode;
}

/** 团队成员卡：头像、姓名与待命方式、两行职责、底部动作对齐 */
export function AgentTeamCard({ roleCode, icon, name, description, availability, onWork, extra }: AgentTeamCardProps) {
  const metered = availability === 'metered';
  return (
    <article className="team-member-card" data-role={roleCode}>
      <div className="team-member-profile">
        <AgentAvatar roleCode={roleCode} icon={icon} size="card" animated={false} />
        <div className="min-w-0">
          <h4>{name}</h4>
          <div className={metered ? 'team-status is-paid' : 'team-status'}>{metered ? '按次雇佣' : '随时待命'}</div>
        </div>
      </div>
      <p>{description}</p>
      {extra ? <div className="team-member-extra">{extra}</div> : null}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="team-member-cta"
        aria-label={`找${name}干活`}
        onClick={onWork}
      >
        <span>找 TA 干活</span>
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </article>
  );
}

export interface AgentTeamBoardProps {
  /** 全员包含在套餐时的一句说明；有按次雇佣时不合并套餐文案 */
  readonly subtitle?: string;
  readonly children: ReactNode;
}

/** 「我的团队」标题与 3/2/1 列卡片阵 */
export function AgentTeamBoard({ subtitle, children }: AgentTeamBoardProps) {
  return (
    <section className="team-board" aria-label="我的团队">
      <div className="team-subtitle">
        <h3>我的团队</h3>
        {subtitle ? <small>{subtitle}</small> : null}
      </div>
      <div className="team-member-grid">{children}</div>
    </section>
  );
}
