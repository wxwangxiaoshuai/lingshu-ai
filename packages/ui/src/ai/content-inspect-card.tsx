import { useState } from 'react';
import {
  isSafeExternalHttpUrl,
  type ContentInspectCardProps,
} from '@lingshu/shared';
import { ChevronDown, ChevronUp, ExternalLink, FileSearch } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface ContentInspectCardRenderProps extends ContentInspectCardProps {
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
}

function fmtNum(val: number | null): string {
  return val === null ? '—' : val.toLocaleString('zh-CN');
}

/**
 * 925 单条爆款深挖卡（UI-02 · lingshu.business 受信任轨道）
 */
export function ContentInspectCard({
  status,
  platformLabel,
  title,
  url,
  authorName,
  authorProfileUrl,
  publishedAtLabel,
  metrics,
  hookSummary,
  structureSummary,
  commentPainPoints = [],
  bodyText,
  unavailableReason,
  canGenerate = true,
  readonlyMode = false,
}: ContentInspectCardRenderProps) {
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const safeUrl = isSafeExternalHttpUrl(url) ? url : null;
  const safeAuthorUrl = authorProfileUrl && isSafeExternalHttpUrl(authorProfileUrl) ? authorProfileUrl : null;
  const canWriteAction = canGenerate && !readonlyMode;

  const footerActions =
    status !== 'UNAVAILABLE' && canWriteAction ? (
      <>
        <LiquidActionButton
          label="加入对标监控"
          variant="secondary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'intel.monitor_inspected_author',
            readableIntent: `请将作者「${authorName}」${safeAuthorUrl ? `（${safeAuthorUrl}）` : ''}加入追爆对标账号监控`,
          }}
        />
        {safeUrl ? (
          <LiquidActionButton
            label="挖评论线索"
            variant="secondary"
            size="sm"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'comment_mining.scan_inspected_work',
              readableIntent: `请帮我只读扫描这条作品「${title}」的评论区，挖出问价和咨询的高意向客户：${url}`,
            }}
          />
        ) : null}
        <LiquidActionButton
          label="一键追爆生成自家稿件"
          variant="primary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'intel.chase_inspected_work',
            readableIntent: `请基于刚深挖的爆款「${title}」（${url}）生成适合我们门店的原创追爆稿件`,
          }}
        />
      </>
    ) : undefined;

  return (
    <LiquidSurfaceFrame state="interactive" footerActions={footerActions}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileSearch className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <div className="min-w-0">
              {safeUrl ? (
                <a
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-w-0 items-center gap-1 rounded-xs text-body font-semibold text-content underline-offset-2 hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
                >
                  <span className="truncate">{title}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
                </a>
              ) : (
                <div className="truncate text-body font-semibold text-content">{title}</div>
              )}
              <div className="text-label text-content-muted">
                {platformLabel} · {authorName}
                {publishedAtLabel ? ` · ${publishedAtLabel}` : ''}
              </div>
            </div>
          </div>
          <StatusBadge tone={status === 'READY' ? 'green' : 'gray'}>
            {status === 'READY' ? '深挖完成' : '作品不可用'}
          </StatusBadge>
        </div>

        {status === 'UNAVAILABLE' ? (
          <InlineCallout tone="warn">
            <span className="text-label text-content-muted">
              {unavailableReason ?? '该作品已删除、设为私密或暂无法读取完整详情'}
            </span>
          </InlineCallout>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 rounded-lg border border-hairline px-3 py-2 sm:grid-cols-4">
              <div>
                <div className="text-caption text-content-muted">播放</div>
                <div className="font-mono text-body font-semibold text-content tabular-nums">
                  {fmtNum(metrics.plays)}
                </div>
              </div>
              <div>
                <div className="text-caption text-content-muted">点赞</div>
                <div className="font-mono text-body font-semibold text-content tabular-nums">
                  {fmtNum(metrics.likes)}
                </div>
              </div>
              <div>
                <div className="text-caption text-content-muted">收藏</div>
                <div className="font-mono text-body font-semibold text-content tabular-nums">
                  {fmtNum(metrics.collects)}
                </div>
              </div>
              <div>
                <div className="text-caption text-content-muted">评论</div>
                <div className="font-mono text-body font-semibold text-content tabular-nums">
                  {fmtNum(metrics.comments)}
                </div>
              </div>
            </div>

            {hookSummary ? (
              <div className="space-y-1">
                <div className="text-label font-medium text-content">开头钩子</div>
                <p className="text-body text-content-muted">{hookSummary}</p>
              </div>
            ) : null}

            {structureSummary ? (
              <div className="space-y-1">
                <div className="text-label font-medium text-content">内容结构拆解</div>
                <p className="text-body text-content-muted">{structureSummary}</p>
              </div>
            ) : null}

            {commentPainPoints.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-label font-medium text-content">评论区高频痛点</div>
                <div className="flex flex-wrap gap-1.5">
                  {commentPainPoints.map((pt) => (
                    <StatusBadge key={pt} tone="blue">
                      {pt}
                    </StatusBadge>
                  ))}
                </div>
              </div>
            ) : null}

            {bodyText ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setBodyExpanded((v) => !v)}
                    aria-expanded={bodyExpanded}
                  >
                    {bodyExpanded ? (
                      <>
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                        收起原文
                      </>
                    ) : (
                      <>
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                        查看完整原文
                      </>
                    )}
                  </Button>
                  <LiquidActionButton
                    label="复制原文"
                    variant="ghost"
                    size="sm"
                    action={{ kind: 'LOCAL_UI', op: 'copy', payload: bodyText }}
                  />
                </div>
                {bodyExpanded ? (
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-hairline p-2.5 text-label text-content-muted whitespace-pre-wrap">
                    {bodyText}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}
