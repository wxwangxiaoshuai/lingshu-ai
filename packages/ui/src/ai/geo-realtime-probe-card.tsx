import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { GeoRealtimeProbeCardProps } from '@lingshu/shared';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface GeoRealtimeProbeCardRenderProps extends GeoRealtimeProbeCardProps {
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
}

const STATUS_BADGE = {
  MENTIONED: { label: '提到了我', tone: 'green' as const },
  NOT_MENTIONED: { label: '没提我', tone: 'orange' as const },
  FAILED: { label: '没查到', tone: 'gray' as const },
};

/**
 * 925 AI 搜店真机实测卡（UI-03 · lingshu.business 受信任轨道）
 * 支持豆包 / DeepSeek / 腾讯元宝多引擎 Tab 切换与存证截屏弹窗查看。
 */
function GeoRealtimeProbeCardInner({
  mode,
  keyword,
  results,
  noticeMessage,
  showBindDesktopCta = false,
  showCloudQuickCheckCta = false,
  canGenerate = true,
  readonlyMode = false,
}: GeoRealtimeProbeCardRenderProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const tabIdPrefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = results[activeIndex] ?? results[0];
  const canWriteAction = canGenerate && !readonlyMode;

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const count = results.length;
    if (count <= 1) return;
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % count;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + count) % count;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = count - 1;
    if (nextIdx === null) return;
    event.preventDefault();
    setActiveIndex(nextIdx);
    tabRefs.current[nextIdx]?.focus();
  };

  const subtitle =
    mode === 'VERIFIED'
      ? '店内电脑真实提问结果'
      : mode === 'QUOTA_EXCEEDED'
        ? '本月免费实查次数已用完'
        : mode === 'UNAVAILABLE'
          ? '当前门店暂不可用'
          : '需要在线的店内电脑助手';

  const footerActions =
    mode === 'VERIFIED' && current && canWriteAction ? (
      <>
        <LiquidActionButton
          label="每周自动复查"
          variant="secondary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'geo.schedule_weekly_probe',
            readableIntent: `请为「${keyword}」开启每周自动 AI 搜店复查任务`,
          }}
        />
        <LiquidActionButton
          label="加入重点监测并写文章"
          variant="primary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'geo.adopt_and_draft',
            readableIntent: `请把「${keyword}」加入重点监测问题，并针对本次查询结果写一篇抢推荐的文章`,
          }}
        />
      </>
    ) : undefined;

  return (
    <LiquidSurfaceFrame state="interactive" title={`AI 搜店实查 · 「${keyword}」`} footerActions={footerActions}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <A2uiMeta items={[subtitle]} />
          {mode === 'VERIFIED' ? (
            <div className="flex flex-wrap gap-1.5">
              {results.map((r) => (
                <StatusBadge key={r.engine} tone={STATUS_BADGE[r.status].tone}>
                  {r.engineLabel} · {STATUS_BADGE[r.status].label}
                </StatusBadge>
              ))}
            </div>
          ) : null}
        </div>

        {mode !== 'VERIFIED' ? (
          <InlineCallout tone="warn">
            <div className="flex flex-col gap-2">
              <span className="text-label text-content-muted">
                {noticeMessage ?? (mode === 'QUOTA_EXCEEDED' ? '本月免费实查次数已用完。'
                  : mode === 'UNAVAILABLE' ? '实查暂不可用，请稍后重试。' : '店内电脑助手当前离线，暂无法免费实查。')}
              </span>
              {!readonlyMode ? (
                <div className="flex flex-wrap items-center gap-2">
                  {mode === 'QUOTA_EXCEEDED' && (
                    <LiquidActionButton label="前往升级套餐" variant="primary" size="sm"
                      action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }} />
                  )}
                  {showBindDesktopCta ? (
                    <LiquidActionButton
                      label="去绑定电脑助手"
                      variant="primary"
                      size="sm"
                      action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
                    />
                  ) : null}
                  {showCloudQuickCheckCta ? (
                    <LiquidActionButton
                      label="改用云端快速抽查"
                      variant="secondary"
                      size="sm"
                      action={{
                        kind: 'AGENT_CONTINUE',
                        actionName: 'geo.cloud_quick_check',
                        readableIntent: `请改用云端快速抽查「${keyword}」的 AI 推荐情况`,
                      }}
                    />
                  ) : null}
                </div>
              ) : null}
            </div>
          </InlineCallout>
        ) : current ? (
          <>
            {results.length > 1 ? (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="AI 引擎实测结果切换">
                {results.map((item, idx) => {
                  const selected = idx === activeIndex;
                  return (
                    <Button
                      key={item.engine}
                      ref={(el) => {
                        tabRefs.current[idx] = el;
                      }}
                      id={`${tabIdPrefix}-tab-${item.engine}`}
                      type="button"
                      role="tab"
                      tabIndex={selected ? 0 : -1}
                      aria-selected={selected}
                      aria-controls={`${tabIdPrefix}-panel-${item.engine}`}
                      variant={selected ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => setActiveIndex(idx)}
                      onKeyDown={(e) => handleTabKeyDown(e, idx)}
                    >
                      {item.engineLabel}
                    </Button>
                  );
                })}
              </div>
            ) : null}

            <div
              id={results.length > 1 ? `${tabIdPrefix}-panel-${current.engine}` : undefined}
              role={results.length > 1 ? 'tabpanel' : undefined}
              aria-labelledby={results.length > 1 ? `${tabIdPrefix}-tab-${current.engine}` : undefined}
              tabIndex={results.length > 1 ? 0 : undefined}
              className="space-y-2 rounded-lg border border-hairline p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
            >
              {current.status === 'FAILED' ? (
                <div className="text-label text-content-muted">
                  {current.errorMessage ?? '该引擎本次实测未完成，请稍后重试'}
                </div>
              ) : (
                <>
                  <div className="text-body text-content-muted whitespace-pre-wrap">
                    {current.answerSummary || '暂未提取到文字摘要，可点击下方查看原始截图。'}
                  </div>

                  {current.competitorNames.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-caption text-content-muted">顺带提到的同行：</span>
                      {current.competitorNames.map((name) => (
                        <StatusBadge key={name} tone="gray">
                          {name}
                        </StatusBadge>
                      ))}
                    </div>
                  ) : null}

                  {current.citedDomains.length > 0 ? (
                    <div className="text-caption text-content-muted">
                      AI 引用的网站：{current.citedDomains.join(' · ')}
                    </div>
                  ) : null}
                </>
              )}

              {current.evidenceFileId ? (
                <div className="pt-1">
                  <LiquidActionButton
                    label="查看原始截图"
                    variant="ghost"
                    size="sm"
                    action={{
                      kind: 'INSPECT_NAV',
                      target: { modalKind: 'image', refId: current.evidenceFileId },
                    }}
                  />
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function GeoRealtimeProbeCard(props: Parameters<typeof GeoRealtimeProbeCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="geo_realtime_probe_card">
      <GeoRealtimeProbeCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
