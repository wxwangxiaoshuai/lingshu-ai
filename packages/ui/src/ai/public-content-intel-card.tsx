import { useState } from 'react';
import {
  DESKTOP_PLATFORM_LABELS,
  isSafeExternalHttpUrl,
  type PublicContentIntelCardProps,
} from '@lingshu/shared';
import { AlertTriangle, ArrowRight, Bell, ChevronDown, ChevronUp, ExternalLink, MoreHorizontal } from 'lucide-react';
import { Button } from '../button.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu.js';
import { StatusBadge } from '../tag.js';
import { A2uiListItem } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame, useLiquidActionDispatch } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface PublicContentIntelCardRenderProps extends PublicContentIntelCardProps {
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
}

function formatMetric(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return value.toLocaleString('zh-CN');
}

/**
 * 公域爆款情报卡（Feature 909：单条仅外露 2 主动作 + ··· 更多；空态去三层套框并隐藏无意义的定时盯盘）
 */
function PublicContentIntelCardInner({
  mode,
  keyword,
  platformLabel,
  accountLabel,
  items,
  otherOnlinePlatforms = [],
  degradedNotice,
  showBindDesktopCta = false,
  canGenerate = true,
  readonlyMode = false,
}: PublicContentIntelCardRenderProps) {
  const { dispatch } = useLiquidActionDispatch();
  const [expanded, setExpanded] = useState(false);
  const visibleItems = expanded ? items : items.slice(0, 5);
  const canWriteAction = canGenerate && !readonlyMode;
  const isEmptyUnavailable = items.length === 0 || mode === 'UNAVAILABLE';

  const badge =
    mode === 'DESKTOP_VERIFIED'
      ? { label: platformLabel ? `${platformLabel}站内实采` : '站内实采', tone: 'green' as const }
      : mode === 'DEGRADED_OPEN_WEB'
        ? { label: '公开网页参考', tone: 'orange' as const }
        : { label: '暂未获取到结果', tone: 'gray' as const };

  const cleanNotice = degradedNotice
    ?.replace(/门店电脑桌面端|桌面执行端|桌面端/g, '电脑助手')
    .replace(/桌面助手/g, '电脑助手');

  const footerActions = !readonlyMode && !isEmptyUnavailable ? (
    otherOnlinePlatforms.length > 0 || canWriteAction || showBindDesktopCta ? (
      <>
        {canWriteAction ? (
          <LiquidActionButton
            label={
              <span className="inline-flex items-center gap-1">
                <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                <span>每天自动盯这类爆款</span>
              </span>
            }
            variant="link"
            size="sm"
            className="mr-auto"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'intel.setup_routine',
              readableIntent: `请帮我为「${keyword}」设置每天自动盯这类爆款的定时任务`,
              formValues: { keyword },
            }}
          />
        ) : null}
        {otherOnlinePlatforms.map((p) => (
          <LiquidActionButton
            key={p}
            label={`再看看${DESKTOP_PLATFORM_LABELS[p]}`}
            variant="secondary"
            size="sm"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: `intel.switch_platform_${p}`,
              readableIntent: `请再帮我在${DESKTOP_PLATFORM_LABELS[p]}站内搜索「${keyword}」的近期爆款`,
              formValues: { keyword, platform: p },
            }}
          />
        ))}
        {showBindDesktopCta ? (
          <LiquidActionButton
            label="连接电脑助手看站内实采"
            variant="secondary"
            size="sm"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
          />
        ) : null}
      </>
    ) : undefined
  ) : undefined;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`「${keyword}」热门爆款情报`}
      headerExtra={
        isEmptyUnavailable ? (
          <span className="a2ui-status-dot-label">{badge.label}</span>
        ) : (
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        )
      }
      footerActions={footerActions}
    >
      <div className="flex flex-col gap-3">
        {isEmptyUnavailable ? (
          <div className="a2ui-empty-notice">
            <div className="a2ui-empty-notice-copy">
              <span className="a2ui-empty-notice-dot" aria-hidden="true" />
              <span>
                {cleanNotice || '暂未找到匹配的热门爆款作品。连接电脑助手后，可直接抓取抖音、小红书、知乎站内真实爆款。'}
              </span>
            </div>
            {!readonlyMode && showBindDesktopCta ? (
              <LiquidActionButton
                label="去连接电脑助手"
                endAdornment={<ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />}
                variant="primary"
                size="sm"
                action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
              />
            ) : null}
          </div>
        ) : (
          <>
            <p className="text-label text-content-muted">
              {accountLabel ? `采集账号：${accountLabel}` : '近期高互动热门作品'}
              {` · 共 ${items.length} 条`}
            </p>

            <ul className="a2ui-intel-list">
              {visibleItems.map((item, idx) => {
                const safeUrl = isSafeExternalHttpUrl(item.url) ? item.url : null;
                const hasMoreMenu =
                  !readonlyMode &&
                  (mode === 'DESKTOP_VERIFIED' || Boolean(canWriteAction && item.authorProfileUrl));

                return (
                  <A2uiListItem key={item.workId}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 basis-48">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-caption text-content-muted tabular-nums">
                            {idx + 1}.
                          </span>
                          {safeUrl ? (
                            <a
                              href={safeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-w-0 items-center gap-1 rounded-xs text-body font-medium text-content underline-offset-2 hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
                            >
                              <span className="truncate">{item.title}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 text-content-muted" aria-hidden="true" />
                            </a>
                          ) : (
                            <span className="truncate text-body font-medium text-content">
                              {item.title}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-label text-content-muted">
                          <span>{item.authorName}</span>
                          {item.publishedAtLabel ? <span>{item.publishedAtLabel}</span> : null}
                          <span className="font-mono tabular-nums">
                            赞 {formatMetric(item.likes)} · 藏 {formatMetric(item.collects)} · 评 {formatMetric(item.comments)}
                          </span>
                        </div>
                      </div>

                      {!readonlyMode ? (
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {canWriteAction ? (
                            <LiquidActionButton
                              label="照着拍同款"
                              variant="secondary"
                              size="sm"
                              action={{
                                kind: 'AGENT_CONTINUE',
                                actionName: 'intel.chase_viral',
                                readableIntent: `请参考爆款「${item.title}」，帮我拆解并起草一版适合我们门店的同款脚本`,
                                formValues: { workId: item.workId, workUrl: item.url, title: item.title },
                              }}
                            />
                          ) : null}
                          {safeUrl && canWriteAction ? (
                            <LiquidActionButton
                              label="挖评论客户"
                              variant="link"
                              size="sm"
                              action={{
                                kind: 'AGENT_CONTINUE',
                                actionName: 'comment_mining.scan_target_work',
                                readableIntent: `请帮我扫一下「${item.title}」的评论区，挑出问价和有到店意向的顾客`,
                                formValues: { workId: item.workId, workUrl: item.url, title: item.title },
                              }}
                            />
                          ) : null}
                          {hasMoreMenu ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  aria-label={`更多操作：${item.title}`}
                                >
                                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {mode === 'DESKTOP_VERIFIED' ? (
                                  <DropdownMenuItem
                                    onSelect={() => {
                                      void dispatch({
                                        kind: 'AGENT_CONTINUE',
                                        actionName: 'intel.inspect_work',
                                        readableIntent: `请帮我深挖爆款「${item.title}」的开头钩子和评论痛点`,
                                        formValues: { workId: item.workId, workUrl: item.url, title: item.title },
                                      });
                                    }}
                                  >
                                    深挖拆解详情
                                  </DropdownMenuItem>
                                ) : null}
                                {canWriteAction && item.authorProfileUrl ? (
                                  <DropdownMenuItem
                                    onSelect={() => {
                                      void dispatch({
                                        kind: 'AGENT_CONTINUE',
                                        actionName: 'intel.watch_author',
                                        readableIntent: `请把博主「${item.authorName}」加入同行对标监控`,
                                        formValues: {
                                          authorName: item.authorName,
                                          authorProfileUrl: item.authorProfileUrl,
                                        },
                                      });
                                    }}
                                  >
                                    盯这个博主
                                  </DropdownMenuItem>
                                ) : null}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </A2uiListItem>
                );
              })}
            </ul>

            {items.length > 5 ? (
              <div>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={() => setExpanded((v) => !v)}
                  aria-expanded={expanded}
                >
                  {expanded ? (
                    <>
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      收起至前 5 条
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      展开全部 {items.length} 条
                    </>
                  )}
                </Button>
              </div>
            ) : null}

            {cleanNotice ? (
              <div className="a2ui-empty-notice">
                <div className="a2ui-empty-notice-copy">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
                  <span>{cleanNotice}</span>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

export function PublicContentIntelCard(props: Parameters<typeof PublicContentIntelCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="public_content_intel_card">
      <PublicContentIntelCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
