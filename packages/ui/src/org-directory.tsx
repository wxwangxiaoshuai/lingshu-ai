import type { ReactNode } from 'react';

export interface SettingsPageTitleProps {
  readonly title: string;
  readonly description?: string;
}

/** 设置页单行标题：名称与一句说明同一基线，避免再套一层卡片说明 */
export function SettingsPageTitle({ title, description }: SettingsPageTitleProps) {
  return (
    <h1 className="settings-title">
      {title}
      {description ? <small>{description}</small> : null}
    </h1>
  );
}

export function DirectoryToolbar(props: { readonly leading: ReactNode; readonly actions?: ReactNode }) {
  return (
    <div className="org-toolbar">
      <div className="org-toolbar-lead">{props.leading}</div>
      {props.actions ? <div className="org-actions">{props.actions}</div> : null}
    </div>
  );
}

export function DirectoryCount(props: { readonly label: string; readonly value: ReactNode; readonly unit: string }) {
  return (
    <p className="org-count">
      {props.label} <b>{props.value}</b> {props.unit}
    </p>
  );
}

export function DirectoryNotice(props: { readonly children: ReactNode }) {
  return <div className="org-notice" role="status">{props.children}</div>;
}

export type DirectoryVariant = 'stores' | 'people' | 'people-compact';

export function DirectorySheet(props: {
  readonly label: string;
  readonly variant: DirectoryVariant;
  readonly columns: readonly string[];
  readonly children: ReactNode;
}) {
  return (
    <div className="org-sheet" data-variant={props.variant} role="table" aria-label={props.label} tabIndex={0}>
      <div role="row" className="org-line is-head">
        {props.columns.map((column) => (
          <span role="columnheader" key={column}>{column}</span>
        ))}
      </div>
      {props.children}
    </div>
  );
}

export function DirectoryRow(props: { readonly children: ReactNode }) {
  return <div role="row" className="org-line">{props.children}</div>;
}

export function DirectoryCell(props: { readonly children: ReactNode; readonly ops?: boolean }) {
  return <div role="cell" className={props.ops ? 'org-ops' : undefined}>{props.children}</div>;
}

export function DirectoryIdentity(props: {
  readonly mark: ReactNode;
  readonly title: ReactNode;
  readonly meta?: ReactNode;
  readonly badge?: ReactNode;
  readonly shape?: 'tile' | 'circle';
}) {
  return (
    <div className="org-id">
      <span className={props.shape === 'circle' ? 'org-mark is-circle' : 'org-mark'} aria-hidden="true">
        {props.mark}
      </span>
      <div className="org-id-copy">
        <strong>
          <span>{props.title}</span>
          {props.badge ? <span className="org-badge">{props.badge}</span> : null}
        </strong>
        {props.meta ? <small>{props.meta}</small> : null}
      </div>
    </div>
  );
}

export type StatusMarkTone = 'live' | 'dim' | 'warn' | 'alert';

export function StatusMark(props: { readonly tone: StatusMarkTone; readonly children: ReactNode }) {
  return <span className={`org-status is-${props.tone}`}>{props.children}</span>;
}

export function DirectoryBlank(props: { readonly title: string; readonly action?: ReactNode }) {
  return (
    <div className="org-blank">
      <p>{props.title}</p>
      {props.action}
    </div>
  );
}
