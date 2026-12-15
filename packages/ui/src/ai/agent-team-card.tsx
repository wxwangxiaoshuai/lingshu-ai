import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '../button.js';
import { AgentAvatar } from './agent-avatar.js';

export interface AgentTeamCardProps {
  readonly roleCode: string;
  readonly icon?: string | null;
  readonly name: string;
  readonly description: string;
  readonly availability: 'ready' | 'metered' | 'unavailable';
  readonly actionLabel?: string;
  readonly actionAriaLabel?: string;
  readonly onAction?: () => void;
  readonly staticHint?: string;
  readonly extra?: ReactNode;
}

const AVAILABILITY_META: Readonly<
  Record<AgentTeamCardProps['availability'], { readonly className: string; readonly label: string }>
> = {
  ready: { className: 'team-status', label: '随时待命' },
  metered: { className: 'team-status is-paid', label: '按次雇佣' },
  unavailable: { className: 'team-status is-unavailable', label: '未包含' },
};

/** 团队成员卡：头像、姓名与编制状态（随时待命/按次雇佣/未包含）、两行职责、底部声明式动作对齐 */
export function AgentTeamCard({
  roleCode,
  icon,
  name,
  description,
  availability,
  actionLabel = '让总管家安排',
  actionAriaLabel,
  onAction,
  staticHint,
  extra,
}: AgentTeamCardProps) {
  const statusMeta = AVAILABILITY_META[availability];
  return (
    <article className="team-member-card" data-role={roleCode}>
      <div className="team-member-profile">
        <AgentAvatar roleCode={roleCode} icon={icon} size="card" animated={false} />
        <div className="min-w-0">
          <h4>{name}</h4>
          <div className={statusMeta.className}>{statusMeta.label}</div>
        </div>
      </div>
      <p>{description}</p>
      {extra ? <div className="team-member-extra">{extra}</div> : null}
      {onAction ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="team-member-cta"
          aria-label={actionAriaLabel ?? `${actionLabel}${name}`}
          onClick={onAction}
        >
          <span>{actionLabel}</span>
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      ) : staticHint ? (
        <span className="team-member-hint">{staticHint}</span>
      ) : null}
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
