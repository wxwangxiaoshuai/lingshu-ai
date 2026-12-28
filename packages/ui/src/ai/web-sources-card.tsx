import { isSafeExternalHttpUrl, type WebSourcesCardProps } from '@lingshu/shared';
import { AlertTriangle, ChevronDown, ChevronUp, ExternalLink, Globe } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../button.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export type WebSourcesCardComponentProps = Omit<WebSourcesCardProps, 'defaultExpanded'> & {
  readonly defaultExpanded?: boolean;
};

/**
 * 945 / 929 联网搜索参考来源卡片（web_sources · lingshu.business）
 * - 默认折叠为紧凑白底胶囊「联网来源 · N 篇」，点击展开紧凑列表（无套娃卡片）；
 * - 支持 ZERO_HIT（零命中）与 SEARCH_ERROR（检索故障）轻量非打断提示条；
 * - 严格经 isSafeExternalHttpUrl 校验外链协议，使用声明式 <a>（零 window.open / 零 fetch，满足 U8）。
 */
function WebSourcesCardInner({
  querySummary,
  items,
  defaultExpanded = false,
  status,
  statusMessage,
}: WebSourcesCardComponentProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const count = items.length;
  const effectiveStatus = status ?? (count > 0 ? 'CITED' : 'ZERO_HIT');

  if (effectiveStatus === 'SEARCH_ERROR' && count === 0) {
    return (
      <LiquidSurfaceFrame state="interactive" compact>
        <div className="flex items-center gap-2 text-label text-warning">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{statusMessage ?? '联网搜索暂时不可用，请稍后重试'}</span>
        </div>
      </LiquidSurfaceFrame>
    );
  }

  if (effectiveStatus === 'ZERO_HIT' && count === 0) {
    return (
      <LiquidSurfaceFrame state="interactive" compact>
        <div className="flex items-center gap-2 text-label text-content-muted">
          <Globe className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" />
          <span>{statusMessage ?? '未检索到可用的公开网页资料'}</span>
        </div>
      </LiquidSurfaceFrame>
    );
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      compact={count === 0}
      title={count > 0 ? '联网来源引用' : undefined}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="h-auto px-1.5 py-0.5 text-label font-medium text-content"
        >
          <Globe className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
          <span>
            联网来源 · <span className="font-mono tabular-nums">{count}</span> 篇
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
          )}
        </Button>
        {querySummary && expanded ? (
          <span className="truncate text-label text-content-muted">检索：{querySummary}</span>
        ) : null}
      </div>

      {expanded ? (
        <ol className="a2ui-cite-list">
          {items.map((item, idx) => {
            const safe = isSafeExternalHttpUrl(item.url);
            return (
              <li key={`${item.sourceKey ?? item.url}-${idx}`} className="a2ui-list-item">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-label text-content-subtle tabular-nums">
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
                    <div className="flex flex-wrap items-center gap-2 text-label text-content-muted">
                      {item.siteName ? <span>{item.siteName}</span> : null}
                      {item.publishedAt ? (
                        <>
                          {item.siteName ? <span aria-hidden="true">·</span> : null}
                          <span className="font-mono tabular-nums">{item.publishedAt}</span>
                        </>
                      ) : null}
                    </div>
                    {item.snippet ? (
                      <p className="line-clamp-2 text-label leading-relaxed text-content-muted">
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


export function WebSourcesCard(props: Parameters<typeof WebSourcesCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="web_sources">
      <WebSourcesCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
