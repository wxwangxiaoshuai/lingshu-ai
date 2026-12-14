import type { ReactNode } from 'react';
import { cn } from './utils/cn.js';

export type OpsStateTone = 'ok' | 'wait' | 'bad' | 'dim';

/** 管理端运营表首列实体标：取名称首字，奇偶行底色由 CSS 切换 */
export function OpsEntityMark(props: { readonly name: string; readonly className?: string }) {
  const mark = props.name.trim().charAt(0) || '·';
  return (
    <span className={cn('admin-ops-logo', props.className)} aria-hidden="true">
      {mark}
    </span>
  );
}

/** 商家名称 + 副标识（租户短码 / 脱敏手机）；KYB 等列表可关闭首字标 */
export function OpsEntityCell(props: {
  readonly name: ReactNode;
  readonly sub?: ReactNode;
  readonly markName: string;
  readonly showMark?: boolean;
  readonly className?: string;
}) {
  return (
    <div className={cn('admin-ops-entity', props.className)}>
      {props.showMark === false ? null : <OpsEntityMark name={props.markName} />}
      <div>
        <span className="admin-ops-entity-name">{props.name}</span>
        {props.sub != null && props.sub !== '' ? <small>{props.sub}</small> : null}
      </div>
    </div>
  );
}

/** 原型 `.state` 圆点状态：正常 / 待处理 / 异常 / 弱化 */
export function OpsStateDot(props: {
  readonly tone?: OpsStateTone;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const tone = props.tone ?? 'ok';
  return (
    <span
      className={cn(
        'admin-ops-state',
        tone !== 'ok' ? `is-${tone}` : undefined,
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}
