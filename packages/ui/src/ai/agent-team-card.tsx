import { useState, type ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Button } from '../button.js';
import { Tag } from '../tag.js';
import { AgentAvatar } from './agent-avatar.js';

export interface AgentTeamCardFeaturedSkill {
  readonly skillCode: string;
  readonly title: string;
  readonly isPinned?: boolean;
}

export interface AgentTeamCardProps {
  readonly roleCode: string;
  readonly icon?: string | null;
  readonly name: string;
  readonly roleCategoryLabel?: string;
  readonly description: string;
  readonly availability: 'ready' | 'metered' | 'unavailable';
  /** Top 3 精选招式标签 */
  readonly featuredSkills?: readonly AgentTeamCardFeaturedSkill[];
  readonly actionLabel?: string;
  readonly actionAriaLabel?: string;
  readonly onAction?: () => void;
  /** 点击卡片或「查看档案」打开 4 Tab 职业档案弹窗 */
  readonly onInspect?: () => void;
  readonly inspectLabel?: string;
  /** 机甲自然眨眼错峰序号 */
  readonly staggerIndex?: number;
  /** 弹窗打开时暂停背景卡片眨眼 */
  readonly paused?: boolean;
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

/** 团队成员卡：自然眨眼机甲头像、姓名与编制状态、职责描述、Top 3 精选招式与查看档案/安排入口 */
export function AgentTeamCard({
  roleCode,
  icon,
  name,
  roleCategoryLabel,
  description,
  availability,
  featuredSkills,
  actionLabel = '让总管家安排',
  actionAriaLabel,
  onAction,
  onInspect,
  inspectLabel = '查看档案',
  staggerIndex = 0,
  paused = false,
  staticHint,
  extra,
}: AgentTeamCardProps) {
  const [lifted, setLifted] = useState(false);
  const statusMeta = AVAILABILITY_META[availability];

  return (
    <article
      className="team-member-card"
      data-role={roleCode}
      onPointerEnter={() => setLifted(true)}
      onPointerLeave={() => setLifted(false)}
      onFocus={() => setLifted(true)}
      onBlur={() => setLifted(false)}
    >
      <div className="team-member-profile">
        <AgentAvatar
          roleCode={roleCode}
          icon={icon}
          size="card"
          animated
          staggerIndex={staggerIndex}
          lifted={lifted}
          paused={paused}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <h4>{name}</h4>
            {roleCategoryLabel ? <Tag tone="gray">{roleCategoryLabel}</Tag> : null}
          </div>
          <div className={statusMeta.className}>{statusMeta.label}</div>
        </div>
      </div>
      <p>{description}</p>
      {featuredSkills && featuredSkills.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" aria-label={`${name}精选招式`}>
          {featuredSkills.slice(0, 3).map((skill) => (
            <Tag key={skill.skillCode} tone={skill.isPinned ? 'blue' : 'gray'}>
              {skill.title}
            </Tag>
          ))}
        </div>
      ) : null}
      {extra ? <div className="team-member-extra">{extra}</div> : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3">
        {onInspect ? (
          <Button
            type="button"
            variant={onAction ? 'ghost' : 'secondary'}
            size="sm"
            aria-label={`${inspectLabel}：${name}`}
            onClick={onInspect}
          >
            {inspectLabel}
          </Button>
        ) : null}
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
      </div>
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
