import { isSafeExternalHttpUrl, type WebSourcesCardProps } from '@lingshu/shared';
import { ChevronDown, ChevronUp, ExternalLink, Globe } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../button.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export type WebSourcesCardComponentProps = Omit<WebSourcesCardProps, 'defaultExpanded'> & {
  readonly defaultExpanded?: boolean;
};

/**
 * 945 联网搜索参考来源卡片（web_sources · lingshu.business）
 * - 默认折叠为紧凑白底胶囊「参考来源 · N 篇」，点击展开紧凑列表（无套娃卡片）；
 * - 严格经 isSafeExternalHttpUrl 校验外链协议，使用声明式 <a>（零 window.open / 零 fetch，满足 U8）。
 */
export function WebSourcesCard({
  querySummary,
  items,
  defaultExpanded = false,
}: WebSourcesCardComponentProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const count = items.length;

  return (
    <LiquidSurfaceFrame state="interactive" compact={!expanded}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="h-auto px-1.5 py-0.5 text-label font-medium text-content"
        >
          <Globe className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
          <span>
            参考来源 · <span className="mono tabular-nums">{count}</span> 篇
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
          )}
        </Button>
        {querySummary && expanded ? (
          <span className="truncate text-caption text-content-muted">检索：{querySummary}</span>
        ) : null}
      </div>

      {expanded ? (
        <ol className="divide-y divide-hairline border-t border-hairline pt-1">
          {items.map((item, idx) => {
            const safe = isSafeExternalHttpUrl(item.url);
            return (
              <li key={`${item.url}-${idx}`} className="py-2.5 first:pt-2 last:pb-0.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="mono text-caption text-content-subtle tabular-nums">
                        [{idx + 1}]
                      </span>
                      {safe ? (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-w-0 items-center gap-1 rounded-sm text-label font-medium text-content underline-offset-2 hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                        >
                          <span className="truncate">{item.title}</span>
                          <ExternalLink className="h-3 w-3 shrink-0 text-content-muted" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="truncate text-label font-medium text-content">{item.title}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-caption text-content-muted">
                      <span>{item.siteName}</span>
                      {item.publishedAt ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="mono tabular-nums">{item.publishedAt}</span>
                        </>
                      ) : null}
                    </div>
                    {item.snippet ? (
                      <p className="line-clamp-2 text-caption leading-relaxed text-content-muted">
                        {item.snippet}
                      </p>
                    ) : null}
                  </div>
                  {safe ? (
                    <LiquidActionButton
                      variant="ghost"
                      size="sm"
                      label="复制链接"
                      action={{ kind: 'LOCAL_UI', op: 'copy', payload: item.url }}
                    />
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </LiquidSurfaceFrame>
  );
}
