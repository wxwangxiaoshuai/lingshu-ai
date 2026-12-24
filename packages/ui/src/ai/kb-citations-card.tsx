import type { KbCitationsCardProps } from '@lingshu/shared';
import { AlertTriangle, BookOpen, ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export type KbCitationsCardComponentProps = Omit<KbCitationsCardProps, 'defaultExpanded'> & {
  readonly defaultExpanded?: boolean;
};

/**
 * 企业知识引用业务卡（kb_citations · lingshu.business · FR-10 / AC-10）
 * - 清晰区分五态：未检索 / 零命中（COPY-11）/ 命中未采用 / 确实引用 / 检索故障；
 * - 与联网来源（web_sources）分区独立；
 * - 点击有权限片段走 INSPECT_NAV 唤起居中 Modal，无权/删除/过期不展示原文并说明原因；
 * - 严禁展示 documentId / chunkId 等内部编号。
 */
export function KbCitationsCard({
  status,
  querySummary,
  statusMessage,
  items,
  defaultExpanded = false,
}: KbCitationsCardComponentProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const count = items.length;
  const canExpand = count > 0 && (status === 'CITED' || status === 'HIT_UNUSED');

  const headerLabel = (() => {
    switch (status) {
      case 'NOT_SEARCHED':
        return statusMessage || '本轮未检索企业资料';
      case 'ZERO_HIT':
        return statusMessage || '未找到可引用的企业资料';
      case 'HIT_UNUSED':
        return `检索到 ${count} 份企业资料（本轮未采用）`;
      case 'SEARCH_ERROR':
        return statusMessage || '企业资料检索暂时不可用';
      case 'CITED':
      default:
        return count > 0 ? `企业资料引用 · ${count} 条` : statusMessage || '暂无可引用的企业资料';
    }
  })();

  const statusTone = (() => {
    switch (status) {
      case 'CITED':
        return 'blue' as const;
      case 'SEARCH_ERROR':
        return 'orange' as const;
      case 'ZERO_HIT':
      case 'HIT_UNUSED':
      case 'NOT_SEARCHED':
      default:
        return 'gray' as const;
    }
  })();

  return (
    <LiquidSurfaceFrame state="interactive" compact={!expanded}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {canExpand ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="h-auto px-1.5 py-0.5 text-label font-medium text-content"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
            <span className="tabular-nums">{headerLabel}</span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
            )}
          </Button>
        ) : (
          <div className="inline-flex min-w-0 items-center gap-2 px-1 py-0.5 text-label text-content-muted">
            {status === 'SEARCH_ERROR' ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
            ) : (
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" />
            )}
            <span className="truncate font-medium text-content">{headerLabel}</span>
            <StatusBadge tone={statusTone}>
              {status === 'ZERO_HIT'
                ? '零命中'
                : status === 'SEARCH_ERROR'
                  ? '检索故障'
                  : status === 'NOT_SEARCHED'
                    ? '未检索'
                    : status === 'HIT_UNUSED'
                      ? '未采用'
                      : '无引用'}
            </StatusBadge>
          </div>
        )}
        {querySummary && expanded ? (
          <span className="min-w-0 truncate text-label text-content-muted">检索：{querySummary}</span>
        ) : null}
      </div>

      {expanded && canExpand ? (
        <ol className="divide-y divide-hairline border-t border-hairline pt-1">
          {items.map((item, idx) => {
            const locationParts = [
              typeof item.pageNo === 'number' ? `第 ${item.pageNo} 页` : null,
              item.sectionPath && item.sectionPath.length > 0 ? item.sectionPath.join(' / ') : null,
            ].filter(Boolean);
            const hasReadableSnippet = Boolean(item.snippet?.trim()) && !item.excerptUnavailableReason;

            return (
              <li key={`${item.citationKey}-${idx}`} className="py-2.5 first:pt-2 last:pb-0.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="font-mono text-label text-content-subtle tabular-nums">
                        [{idx + 1}]
                      </span>
                      <FileText className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
                      <span className="truncate text-label font-medium text-content">
                        {item.documentTitle}
                      </span>
                    </div>
                    {locationParts.length > 0 ? (
                      <div className="text-label text-content-muted">
                        {locationParts.join(' · ')}
                      </div>
                    ) : null}
                    {item.excerptUnavailableReason ? (
                      <p className="text-label text-content-subtle">
                        {item.excerptUnavailableReason}
                      </p>
                    ) : item.snippet ? (
                      <p className="line-clamp-2 text-label leading-relaxed text-content-muted">
                        {item.snippet}
                      </p>
                    ) : (
                      <p className="text-label text-content-subtle">
                        当前无权查看或该资料片段已失效
                      </p>
                    )}
                  </div>
                  {hasReadableSnippet ? (
                    <LiquidActionButton
                      variant="ghost"
                      size="sm"
                      label="查看片段"
                      action={{
                        kind: 'INSPECT_NAV',
                        target: {
                          modalKind: 'kb_citation_snippet',
                          refId: item.citationKey,
                        },
                      }}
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
