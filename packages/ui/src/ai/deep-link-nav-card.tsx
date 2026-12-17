import type { DeepLinkNavCardProps } from '@lingshu/shared';
import { Compass } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

/** 权限感知站内深链直达横条卡片（UI-05：仅经白名单路由跳转，严禁外链） */
export function DeepLinkNavCard({
  pageTitle,
  contextBadge,
  reason,
  ctaLabel,
  routePath,
}: DeepLinkNavCardProps) {
  return (
    <LiquidSurfaceFrame state="interactive">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <Compass className="h-4 w-4 text-brand mt-0.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-body font-semibold text-content">{pageTitle}</p>
              {contextBadge ? <StatusBadge tone="blue">{contextBadge}</StatusBadge> : null}
            </div>
            <p className="mt-0.5 text-caption text-content-muted break-words">{reason}</p>
          </div>
        </div>
        <div className="shrink-0">
          <LiquidActionButton
            label={ctaLabel}
            variant="secondary"
            size="sm"
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath },
            }}
          />
        </div>
      </div>
    </LiquidSurfaceFrame>
  );
}
