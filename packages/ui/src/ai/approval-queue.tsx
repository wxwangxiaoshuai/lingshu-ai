import type { ReactNode } from 'react';
import { Button } from '../button.js';
import type { FeedbackArtTone } from '../feedback-art.js';
import { EmptyState } from '../state-views.js';
import { Switch } from '../switch.js';
import { cn } from '../utils/cn.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

export type ApprovalQueueTone = 'urgent' | 'good' | 'muted';

export interface ApprovalQueueRowData {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly roleCode: string;
  readonly actorName: string;
  readonly metric: string;
  readonly state: string;
  readonly tone: ApprovalQueueTone;
  readonly action: string;
  readonly onOpen: () => void;
}

export interface ApprovalRuleRowData {
  readonly id: string;
  readonly roleCode: string;
  readonly actorName: string;
  readonly action: string;
  readonly meta: string;
  readonly countLabel: string;
  readonly modeLabel: string;
  readonly modeTone: 'good' | 'muted';
  readonly enabled: boolean;
  readonly busy?: boolean;
  readonly onToggle: (next: boolean) => void;
}

export interface ApprovalQueueProps {
  readonly label: string;
  readonly variant?: 'approvals' | 'rules';
  readonly headers: readonly string[];
  readonly toolbar?: ReactNode;
  readonly note?: string;
  /** 有文案时不渲染表头。无数据走全站插画空态；加载中配合 blankPlain 保持单行 */
  readonly blank?: string;
  readonly blankDescription?: string;
  readonly blankIcon?: ReactNode;
  readonly blankTone?: FeedbackArtTone;
  /** 加载中等过渡说明不放图标 */
  readonly blankPlain?: boolean;
  /** 空态说明下方的恢复动作，例如规则加载失败后的重新加载 */
  readonly blankAction?: ReactNode;
  readonly loading?: boolean;
  readonly rows?: readonly ApprovalQueueRowData[];
  readonly rules?: readonly ApprovalRuleRowData[];
}

function Actor({ roleCode, name }: { readonly roleCode: string; readonly name: string }) {
  return (
    <span className="ops-person">
      <AgentMechaAvatar roleCode={roleCode} size="queue" animated={false} />
      <span>{name}</span>
    </span>
  );
}

function ApprovalLine({ row }: { readonly row: ApprovalQueueRowData }) {
  return (
    <div className="ops-entry" role="row">
      <div role="cell">
        <strong className="ops-strong">{row.title}</strong>
        <small className="ops-meta">{row.meta}</small>
      </div>
      <div role="cell">
        <Actor roleCode={row.roleCode} name={row.actorName} />
      </div>
      <div className="ops-metric" role="cell">{row.metric}</div>
      <div className={`ops-tone-${row.tone}`} role="cell">{row.state}</div>
      <div className="ops-action" role="cell">
        <Button type="button" variant="link" onClick={row.onOpen}>{row.action}</Button>
      </div>
    </div>
  );
}

function RuleLine({ row }: { readonly row: ApprovalRuleRowData }) {
  return (
    <div className="ops-entry" role="row">
      <div role="cell">
        <Actor roleCode={row.roleCode} name={row.actorName} />
      </div>
      <div role="cell">
        <span className="ops-strong">{row.action}</span>
        {row.meta ? <small className="ops-meta">{row.meta}</small> : null}
      </div>
      <div className="ops-metric" role="cell">{row.countLabel}</div>
      <div className={row.modeTone === 'good' ? 'ops-tone-good' : 'ops-tone-muted'} role="cell">{row.modeLabel}</div>
      <div className="ops-action" role="cell">
        <Switch
          aria-label={`${row.actorName}${row.action}自动执行`}
          checked={row.enabled}
          disabled={row.busy}
          onCheckedChange={row.onToggle}
        />
      </div>
    </div>
  );
}

/** 审批与自动授权的轻量队列：无数据用全站插画空态，不保留表头 */
export function ApprovalQueue({
  label,
  variant = 'approvals',
  headers,
  toolbar,
  note,
  blank,
  blankDescription,
  blankIcon,
  blankTone,
  blankPlain = false,
  blankAction,
  loading = false,
  rows = [],
  rules = [],
}: ApprovalQueueProps) {
  const ruleMode = variant === 'rules';
  return (
    <div className={cn('ops-queue', ruleMode && 'ops-rules')}>
      {toolbar ? <div className="ops-tools">{toolbar}</div> : null}
      {note ? <p className="ops-note">{note}</p> : null}
      {blank ? (
        blankPlain ? (
          <div className="ops-blank">
            <span role="status">{blank}</span>
            {blankAction}
          </div>
        ) : (
          <EmptyState
            tone={blankTone}
            icon={blankIcon}
            title={blank}
            description={blankDescription}
            action={blankAction}
          />
        )
      ) : (
        <div className="ops-sheet" role="table" aria-label={label} aria-busy={loading}>
          <div className="ops-entry ops-head" role="row">
            {headers.map((header, index) => (
              <span key={`${header}-${index}`} role="columnheader">{header}</span>
            ))}
          </div>
          {ruleMode
            ? rules.map((row) => <RuleLine key={row.id} row={row} />)
            : rows.map((row) => <ApprovalLine key={row.id} row={row} />)}
        </div>
      )}
    </div>
  );
}
