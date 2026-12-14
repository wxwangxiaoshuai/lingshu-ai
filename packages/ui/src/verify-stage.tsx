import type { ReactNode } from 'react';

export type VerifyStepStatus = 'pending' | 'active' | 'done' | 'blocked';

export interface VerifyStep {
  readonly id: string;
  readonly label: string;
  readonly status: VerifyStepStatus;
}

const STEP_CLASS: Record<VerifyStepStatus, string> = {
  pending: '',
  active: 'is-active',
  done: 'is-done',
  blocked: 'is-blocked',
};

/** 认证页顶栏横幅：色块徽标 + 标题 + 一句现状 */
export function VerifyHero(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly tone?: 'brand' | 'warn';
}) {
  const warn = props.tone === 'warn';
  return (
    <div className={warn ? 'verify-hero is-warn' : 'verify-hero'}>
      <div className="verify-badge" aria-hidden="true">{props.icon}</div>
      <div>
        <h2>{props.title}</h2>
        <p>{props.description}</p>
      </div>
    </div>
  );
}

/** 企业认证三步进度：已完成打勾，当前步高亮 */
export function VerifyRail(props: { readonly label: string; readonly steps: readonly VerifyStep[] }) {
  return (
    <ol className="verify-rail" aria-label={props.label}>
      {props.steps.map((step, index) => (
        <li
          key={step.id}
          className={STEP_CLASS[step.status]}
          aria-current={step.status === 'active' ? 'step' : undefined}
        >
          <b>{step.status === 'done' ? '✓' : index + 1}</b>
          <span>{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

export function VerifyTip(props: { readonly tone?: 'info' | 'warn'; readonly children: ReactNode }) {
  return <div className={props.tone === 'warn' ? 'verify-tip is-warn' : 'verify-tip'} role="status">{props.children}</div>;
}

export function RecordLines(props: {
  readonly items: readonly { readonly label: string; readonly value: ReactNode }[];
}) {
  return (
    <dl className="verify-kv">
      {props.items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function VerifyEnds(props: { readonly hint?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="verify-ends">
      {props.hint ? <div className="verify-ends-hint">{props.hint}</div> : null}
      {props.children}
    </div>
  );
}

/** 法人核身：居中标题、二维码与恢复动作 */
export function FaceStage(props: {
  readonly title: string;
  readonly caption?: ReactNode;
  readonly qr: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="verify-face">
      <h2>{props.title}</h2>
      <div className="verify-qr">{props.qr}</div>
      {props.caption ? <p>{props.caption}</p> : null}
      {props.actions ? <div className="verify-face-actions">{props.actions}</div> : null}
    </div>
  );
}

export function VerifyRecord(props: {
  readonly icon: ReactNode;
  readonly title: string;
  /** 次行文案；可传多个 `<small>` 以对齐流水双行（企业 / 时间） */
  readonly meta: ReactNode;
  readonly status: ReactNode;
  readonly action?: ReactNode;
  /** 通过态用成功色，其余保持正文色 */
  readonly statusTone?: 'default' | 'done';
}) {
  const statusClass = props.statusTone === 'done'
    ? 'verify-record-status is-done'
    : 'verify-record-status';
  return (
    <div className="verify-record">
      <span className="verify-record-icon" aria-hidden="true">{props.icon}</span>
      <div className="verify-record-copy">
        <strong>{props.title}</strong>
        {props.meta}
      </div>
      <span className={statusClass}>{props.status}</span>
      {props.action}
    </div>
  );
}
