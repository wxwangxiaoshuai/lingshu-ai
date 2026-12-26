import { useState } from 'react';
import {
  DESKTOP_PLATFORM_LABELS,
  isSafeExternalHttpUrl,
  type PublicContentIntelCardProps,
} from '@lingshu/shared';
import { ChevronDown, ChevronUp, ExternalLink, Flame } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface PublicContentIntelCardRenderProps extends PublicContentIntelCardProps {
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
}

function formatMetric(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return value.toLocaleString('zh-CN');
}

/**
 * 925 公域爆款情报卡（UI-01 · lingshu.business 受信任轨道）
 * 全部交互收口于 LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE，零 fetch、零 window.open、零紫色。
 */
export function PublicContentIntelCard({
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
  const [expanded, setExpanded] = useState(false);
  const visibleItems = expanded ? items : items.slice(0, 5);
  const canWriteAction = canGenerate && !readonlyMode;

  const badge =
    mode === 'DESKTOP_VERIFIED'
      ? { label: platformLabel ? `${platformLabel}站内实采` : '站内实采', tone: 'green' as const }
      : mode === 'DEGRADED_OPEN_WEB'
        ? { label: '公开网页参考', tone: 'orange' as const }
        : { label: '暂未获取到结果', tone: 'gray' as const };

  const footerActions =
    !readonlyMode && (otherOnlinePlatforms.length > 0 || canWriteAction) ? (
      <>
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
            }}
          />
        ))}
        {canWriteAction ? (
          <LiquidActionButton
            label="每天自动盯这类爆款"
            variant="ghost"
            size="sm"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'intel.setup_routine',
              readableIntent: `请帮我为关键词「${keyword}」设置每天自动巡检爆款的定时托管任务`,
            }}
          />
        ) : null}
      </>
    ) : undefined;

  return (
    <LiquidSurfaceFrame state="interactive" footerActions={footerActions}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Flame className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <div className="min-w-0">
              <div className="truncate text-body font-semibold text-content">
                「{keyword}」爆款情报
              </div>
              <div className="truncate text-label text-content-muted">
                {accountLabel ? `采集账号：${accountLabel}` : '公域高赞内容线索'}
                {items.length > 0 ? ` · 共 ${items.length} 条` : ''}
              </div>
            </div>
          </div>
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        </div>

        {visibleItems.length > 0 ? (
          <ul className="divide-y divide-hairline rounded-lg border border-hairline">
            {visibleItems.map((item, idx) => {
              const safeUrl = isSafeExternalHttpUrl(item.url) ? item.url : null;
              return (
                <li key={item.workId} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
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
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        {mode === 'DESKTOP_VERIFIED' ? (
                          <LiquidActionButton
                            label="深挖"
                            variant="ghost"
                            size="sm"
                            action={{
                              kind: 'AGENT_CONTINUE',
                              actionName: 'intel.inspect_work',
                              readableIntent: `请帮我深挖这条爆款作品并拆解钩子与评论痛点：${item.url}`,
                            }}
                          />
                        ) : null}
                        {safeUrl && canWriteAction ? (
                          <LiquidActionButton
                            label="挖评论线索"
                            variant="ghost"
                            size="sm"
                            action={{
                              kind: 'AGENT_CONTINUE',
                              actionName: 'comment_mining.scan_target_work',
                              readableIntent: `请帮我只读扫描这条爆款作品的评论区，挖出高意向准客户：${item.url}`,
                            }}
                          />
                        ) : null}
                        {canWriteAction ? (
                          <LiquidActionButton
                            label="一键追爆"
                            variant="secondary"
                            size="sm"
                            action={{
                              kind: 'AGENT_CONTINUE',
                              actionName: 'intel.chase_viral',
                              readableIntent: `请以「${item.title}」（${item.url}）为参考，启动追爆拆解并生成适合我们门店的原创稿件`,
                            }}
                          />
                        ) : null}
                        {canWriteAction && item.authorProfileUrl ? (
                          <LiquidActionButton
                            label="盯博主"
                            variant="ghost"
                            size="sm"
                            action={{
                              kind: 'AGENT_CONTINUE',
                              actionName: 'intel.watch_author',
                              readableIntent: `请将博主「${item.authorName}」（${item.authorProfileUrl}）加入追爆对标账号监控`,
                            }}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-lg border border-hairline px-3 py-4 text-center text-label text-content-muted">
            暂未检索到匹配的高赞爆款作品
          </div>
        )}

        {items.length > 5 ? (
          <div>
            <Button
              type="button"
              variant="ghost"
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

        {degradedNotice ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-label text-content-muted">{degradedNotice}</span>
              {showBindDesktopCta && !readonlyMode ? (
                <LiquidActionButton
                  label="去绑定桌面端"
                  variant="secondary"
                  size="sm"
                  action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
                />
              ) : null}
            </div>
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
