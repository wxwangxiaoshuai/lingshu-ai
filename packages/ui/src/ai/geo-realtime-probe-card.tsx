import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { GeoRealtimeProbeCardProps } from '@lingshu/shared';
import { Compass } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface GeoRealtimeProbeCardRenderProps extends GeoRealtimeProbeCardProps {
  readonly canGenerate?: boolean;
  readonly readonlyMode?: boolean;
}

const STATUS_BADGE = {
  MENTIONED: { label: '已提及本店', tone: 'green' as const },
  NOT_MENTIONED: { label: '暂未提及', tone: 'orange' as const },
  FAILED: { label: '本次未完成', tone: 'gray' as const },
};

/**
 * 925 AI 搜店真机实测卡（UI-03 · lingshu.business 受信任轨道）
 * 支持豆包 / DeepSeek / 腾讯元宝多引擎 Tab 切换与存证截屏弹窗查看。
 */
export function GeoRealtimeProbeCard({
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
      ? '本机真实提问结果'
      : mode === 'QUOTA_EXCEEDED'
        ? '已达套餐实测上限'
        : mode === 'UNAVAILABLE'
          ? '当前门店已停用'
          : '需要在线桌面执行端';

  return (
    <LiquidSurfaceFrame state="interactive">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Compass className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <div className="min-w-0">
              <div className="truncate text-body font-semibold text-content-primary">
                AI 搜店实测 · 「{keyword}」
              </div>
              <div className="text-label text-content-muted">{subtitle}</div>
            </div>
          </div>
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
              <span className="text-label text-content-secondary">
                {noticeMessage ?? '当前暂无在线桌面端，无法执行真机实测。'}
              </span>
              {!readonlyMode ? (
                <div className="flex flex-wrap items-center gap-2">
                  {showBindDesktopCta ? (
                    <LiquidActionButton
                      label="去绑定桌面端"
                      variant="primary"
                      size="sm"
                      action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
                    />
                  ) : null}
                  {showCloudQuickCheckCta ? (
                    <LiquidActionButton
                      label="改用云端快检"
                      variant="secondary"
                      size="sm"
                      action={{
                        kind: 'AGENT_CONTINUE',
                        actionName: 'geo.cloud_quick_check',
                        readableIntent: `请改用云端 GEO 诊断快检「${keyword}」的品牌曝光情况`,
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
              className="space-y-2 rounded-lg border border-border-default p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
            >
              {current.status === 'FAILED' ? (
                <div className="text-label text-content-muted">
                  {current.errorMessage ?? '该引擎本次实测未完成，请稍后重试'}
                </div>
              ) : (
                <>
                  <div className="text-body text-content-secondary whitespace-pre-wrap">
                    {current.answerSummary || '引擎未返回可见文本摘要，可查看存证截屏核对。'}
                  </div>

                  {current.competitorNames.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-caption text-content-muted">同屏提及竞品：</span>
                      {current.competitorNames.map((name) => (
                        <StatusBadge key={name} tone="gray">
                          {name}
                        </StatusBadge>
                      ))}
                    </div>
                  ) : null}

                  {current.citedDomains.length > 0 ? (
                    <div className="text-caption text-content-muted">
                      引用信源：{current.citedDomains.join(' · ')}
                    </div>
                  ) : null}
                </>
              )}

              {current.evidenceFileId ? (
                <div className="pt-1">
                  <LiquidActionButton
                    label="查看存证截屏"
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

            {canWriteAction ? (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <LiquidActionButton
                  label="纳入 GEO 监控并写反超稿"
                  variant="primary"
                  size="sm"
                  action={{
                    kind: 'AGENT_CONTINUE',
                    actionName: 'geo.adopt_and_draft',
                    readableIntent: `请将「${keyword}」纳入 GEO 重点词监控，并针对本次实测结果起草一篇反超内容稿`,
                  }}
                />
                <LiquidActionButton
                  label="设每周自动实测"
                  variant="secondary"
                  size="sm"
                  action={{
                    kind: 'AGENT_CONTINUE',
                    actionName: 'geo.schedule_weekly_probe',
                    readableIntent: `请为「${keyword}」创建每周自动 AI 搜店实测托管任务`,
                  }}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
