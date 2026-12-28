import { useState } from 'react';
import {
  isSafeExternalHttpUrl,
  type ContentInspectCardProps,
} from '@lingshu/shared';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { A2uiMeta, A2uiStats } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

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
function ContentInspectCardInner({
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
          label="盯这个博主"
          variant="link"
          size="sm"
          className="mr-auto"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'intel.monitor_inspected_author',
            readableIntent: `请将作者「${authorName}」加入同行对标监控`,
            formValues: { authorName, ...(safeAuthorUrl ? { authorProfileUrl: safeAuthorUrl } : {}) },
          }}
        />
        {safeUrl ? (
          <LiquidActionButton
            label="挖评论客户"
            variant="secondary"
            size="sm"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'comment_mining.scan_inspected_work',
              readableIntent: `请帮我扫一下「${title}」的评论区，挑出问价和有到店意向的顾客`,
              formValues: { workUrl: safeUrl, title },
            }}
          />
        ) : null}
        <LiquidActionButton
          label="照着拍同款"
          variant="primary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'intel.chase_inspected_work',
            readableIntent: `请基于刚深挖的爆款「${title}」，帮我生成适合我们门店的原创同款稿件`,
            formValues: { ...(safeUrl ? { workUrl: safeUrl } : {}), title },
          }}
        />
      </>
    ) : undefined;

  return (
    <LiquidSurfaceFrame state="interactive" title={title} footerActions={footerActions}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <A2uiMeta items={[platformLabel, authorName, publishedAtLabel ?? '']} />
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
            <A2uiStats
              items={[
                { label: '播放', value: fmtNum(metrics.plays) },
                { label: '点赞', value: fmtNum(metrics.likes) },
                { label: '收藏', value: fmtNum(metrics.collects) },
                { label: '评论', value: fmtNum(metrics.comments) },
              ]}
            />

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


export function ContentInspectCard(props: Parameters<typeof ContentInspectCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="content_inspect_card">
      <ContentInspectCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
