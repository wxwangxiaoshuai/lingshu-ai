import type { DeepLinkNavCardProps } from '@lingshu/shared';
import { ArrowUpRight, Compass, UsersRound } from 'lucide-react';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

/** 权限感知站内深链直达横条卡片（UI-05：仅经白名单路由跳转，严禁外链） */
function DeepLinkNavCardInner({
  pageTitle,
  contextBadge,
  reason,
  ctaLabel,
  routePath,
}: DeepLinkNavCardProps) {
  const Icon = routePath.startsWith('/settings/team') ? UsersRound : Compass;
  return (
    <LiquidSurfaceFrame state="interactive" className="destination-card">
      <LiquidActionButton
        variant="ghost"
        aria-label={ctaLabel}
        title={ctaLabel}
        className="destination-link"
        label={
          <span className="flex min-w-0 items-center gap-exhibit-identity">
            <span className="agent-seal"><Icon size={22} aria-hidden="true" /></span>
            <span className="min-w-0">
              <b className="block text-base">{pageTitle}</b>
              <span className="mt-exhibit-caption block text-label font-normal text-content-muted">
                {contextBadge && <><span>{contextBadge}</span>　/　</>}{reason}
              </span>
            </span>
            <ArrowUpRight size={20} className="ml-auto shrink-0 text-brand-action" aria-hidden="true" />
          </span>
        }
        action={{ kind: 'INSPECT_NAV', target: { routePath } }}
      />
    </LiquidSurfaceFrame>
  );
}

export function DeepLinkNavCard(props: Parameters<typeof DeepLinkNavCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="deep_link_nav">
      <DeepLinkNavCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
