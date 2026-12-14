import type { ReactNode } from 'react';
import { Plug } from 'lucide-react';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

export type ConnectorStampHue = 'blue' | 'turquoise' | 'wathet' | 'orange' | 'green';

export interface ConnectorAccessHeroProps {
  readonly hue: ConnectorStampHue;
  readonly icon?: ReactNode;
  readonly title: string;
  readonly description: string;
}

/** 连接器详情抽屉顶部：归属范围与连接状态，图标与员工形象分开 */
export function ConnectorAccessHero({ hue, icon, title, description }: ConnectorAccessHeroProps) {
  return (
    <div className="team-access-hero" data-hue={hue}>
      <span className="team-stamp" data-hue={hue} aria-hidden="true">{icon ?? <Plug />}</span>
      <div>
        <b>{title}</b>
        <p>{description}</p>
      </div>
    </div>
  );
}

export interface ConnectorAuthBridgeProps {
  readonly title: string;
  readonly description: string;
  /** page：整页居中；card：只渲染结果卡，供画廊嵌套 */
  readonly layout?: 'page' | 'card';
  readonly children?: ReactNode;
}

/** OAuth 回调页：总管家与连接器之间的授权桥，成功/失败文案由调用方决定 */
export function ConnectorAuthBridge({ title, description, layout = 'page', children }: ConnectorAuthBridgeProps) {
  const card = (
    <section className="team-callback-card" role="status" aria-live="polite">
      <div className="team-auth-bridge" aria-hidden="true">
        <AgentMechaAvatar roleCode="orchestrator" size="bridge" animated={false} />
        <i className="team-auth-pulse" />
        <span className="team-stamp">
          <Plug />
        </span>
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {children ? <div className="team-callback-actions">{children}</div> : null}
    </section>
  );
  if (layout === 'card') return card;
  return <div className="team-callback-shell">{card}</div>;
}
