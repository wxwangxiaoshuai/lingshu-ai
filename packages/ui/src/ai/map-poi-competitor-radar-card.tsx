import { useEffect, useRef, useState } from 'react';
import type { MapPoiCompetitorRadarCardProps } from '@lingshu/shared';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Lock,
  Sparkles,
} from 'lucide-react';
import { Button } from '../button.js';
import { InlineCallout } from '../banner.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  useOptionalLiquidActionDispatch,
} from './liquid-action-button.js';
import { A2uiMeta, A2uiStats } from './a2ui-card-chrome.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface MapPoiCompetitorRadarCardRenderProps extends MapPoiCompetitorRadarCardProps {
  readonly readonlyMode?: boolean;
}

const AUDIT_STATUS_MAP = {
  CONSISTENT: { label: '一致', tone: 'green' as const },
  MISMATCH: { label: '信息有偏差', tone: 'orange' as const },
  NOT_FOUND: { label: '未认领收录', tone: 'red' as const },
};

/**
 * Feature 923 C 端《门店 POI 体检与 3km/5km 竞品雷达卡》（lingshu.business 受信任轨道）
 * 严格遵循 A2UI 五类动作（LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE），零 fetch、零外链、零紫色、零抽屉
 */
function MapPoiCompetitorRadarCardInner({
  storeName,
  storeAddress,
  healthScore,
  actualRadiusMeters,
  expandedTo5km,
  desktopEnhanced,
  enhancementStatus,
  canEnablePatrol,
  ownPoiItems,
  competitors,
  readonlyMode = false,
}: MapPoiCompetitorRadarCardRenderProps) {
  const [expandedPlatform, setExpandedPlatform] = useState<string | null>(null);
  const [showAllCompetitors, setShowAllCompetitors] = useState(false);
  const [copiedPlatform, setCopiedPlatform] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string>('');
  const copyTimerRef = useRef<number | null>(null);
  const liquidCtx = useOptionalLiquidActionDispatch();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyFixPack = async (platform: string, text: string) => {
    let copiedOk = true;
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      copiedOk = false;
    }
    liquidCtx?.dispatch({ kind: 'LOCAL_UI', op: 'copy', payload: { text } });
    setCopiedPlatform(copiedOk ? platform : null);
    setCopyFeedback(copiedOk ? '已复制修改文案到剪贴板' : '剪贴板写入受限，请手动复制文案');
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedPlatform(null);
      setCopyFeedback('');
    }, 1800);
  };

  const firstPain = competitors.find((c) => !c.locked && c.painPoints.length > 0)?.painPoints[0];

  const footerActions = (
    <div className="flex flex-wrap items-center justify-between gap-2 w-full">
      <div className="flex flex-wrap items-center gap-2">
        <LiquidActionButton
          label="同步到官方门店名片"
          variant="secondary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/geo' } }}
        />
        {canEnablePatrol ? (
          <LiquidActionButton
            label="开启每月自动巡检"
            variant="link"
            disabled={readonlyMode}
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'map.enable_district_patrol',
              readableIntent: `为「${storeName}」开启每月一次的定期商圈门店竞品巡检，有异动再提醒我`,
            }}
          />
        ) : null}
      </div>
      <LiquidActionButton
        label="按痛点拍条追爆视频"
        variant="primary"
        disabled={readonlyMode}
        action={{
          kind: 'AGENT_CONTINUE',
          actionName: 'map.create_counter_viral',
          readableIntent: firstPain
            ? `结合周边竞品软肋「${firstPain.weakness}」，按「${firstPain.counterAngle}」帮「${storeName}」策划一条同城追爆短视频脚本`
            : `结合「${storeName}」周边商圈竞品痛点，帮我策划一条差异化同城追爆短视频脚本`,
        }}
      />
    </div>
  );

  const visibleCompetitors = showAllCompetitors ? competitors : competitors.slice(0, 3);

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`${storeName} · 门店地图信息体检与周边同行分析`}
      footerActions={footerActions}
    >
      <div className="flex flex-col gap-4">
        <span className="sr-only" aria-live="polite">
          {copyFeedback}
        </span>
        {/* 上半区：自家门店 4 平台 POI 一致性健康分 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <A2uiMeta items={[storeAddress]} />
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge tone={healthScore >= 80 ? 'green' : healthScore >= 50 ? 'orange' : 'red'}>
              健康分 <span className="font-mono tabular-nums font-semibold ml-0.5">{healthScore}</span>
            </StatusBadge>
            {enhancementStatus === 'PENDING' ? (
              <StatusBadge tone="blue">电脑助手深度口碑核验中…</StatusBadge>
            ) : desktopEnhanced ? (
              <StatusBadge tone="green">电脑助手已核验</StatusBadge>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {ownPoiItems.map((poi) => {
            const st = AUDIT_STATUS_MAP[poi.auditStatus];
            const isExpanded = expandedPlatform === poi.platform;
            const hasGuide = poi.auditStatus !== 'CONSISTENT' && Boolean(poi.claimSteps?.length || poi.fixCopyPack);

            return (
              <div
                key={poi.platform}
                className="a2ui-syn-row flex-col items-stretch"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-body font-medium text-content">{poi.platformLabel}</span>
                    <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    {poi.diffSummary ? (
                      <span className="text-caption text-content-muted truncate">{poi.diffSummary}</span>
                    ) : null}
                  </div>
                  {hasGuide ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setExpandedPlatform(isExpanded ? null : poi.platform)}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? (
                        <>
                          收起指引
                          <ChevronUp className="size-3.5 ml-1" aria-hidden="true" />
                        </>
                      ) : (
                        <>
                          修复指引
                          <ChevronDown className="size-3.5 ml-1" aria-hidden="true" />
                        </>
                      )}
                    </Button>
                  ) : null}
                </div>

                {isExpanded && hasGuide ? (
                  <div className="rounded-md bg-surface-subtle p-2.5 flex flex-col gap-2 border border-border-subtle">
                    {poi.claimSteps && poi.claimSteps.length > 0 ? (
                      <ol className="list-decimal list-inside text-caption text-content space-y-1">
                        {poi.claimSteps.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>
                    ) : null}
                    {poi.fixCopyPack ? (
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-border-subtle">
                        <span className="text-caption text-content-muted truncate">
                          标准修正资料已备好，可直接复制粘贴至官方后台
                        </span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => handleCopyFixPack(poi.platform, poi.fixCopyPack!)}
                        >
                          {copiedPlatform === poi.platform ? (
                            <>
                              <Check className="size-3.5 mr-1" aria-hidden="true" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="size-3.5 mr-1" aria-hidden="true" />
                              复制标准资料
                            </>
                          )}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>

        {/* 下半区：3km/5km 竞品口碑软肋与反杀卖点 */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-body font-medium text-content">
              <Compass className="size-4 text-brand" aria-hidden="true" />
              <span>周边 {(actualRadiusMeters / 1000).toFixed(0)} 公里商圈竞品雷达</span>
            </div>
            {expandedTo5km ? (
              <StatusBadge tone="blue">3km 同类较少，已自动扩圈至 5km</StatusBadge>
            ) : null}
          </div>

          <A2uiStats
            items={[
              { label: `周边 ${(actualRadiusMeters / 1000).toFixed(0)} 公里竞品`, value: `${competitors.length} 家` },
              {
                label: '高频痛点',
                value: firstPain?.weakness ?? '暂无',
              },
              {
                label: '建议切入',
                value: firstPain?.counterAngle ?? '持续观察',
              },
            ]}
          />

          <div className="flex flex-col gap-2">
            {visibleCompetitors.map((comp, idx) => (
              <div
                key={`${comp.name}_${idx}`}
                className="a2ui-intel-row"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-body font-medium text-content">{comp.name}</span>
                    <span className="text-caption font-mono tabular-nums text-content-muted">
                      {comp.distanceMeters >= 1000
                        ? `${(comp.distanceMeters / 1000).toFixed(1)}km`
                        : `${comp.distanceMeters}m`}
                    </span>
                    {comp.rating !== null ? (
                      <StatusBadge tone="gray">{comp.rating.toFixed(1)} 分</StatusBadge>
                    ) : null}
                  </div>
                  {comp.locked ? (
                    <StatusBadge tone="orange">
                      <Lock className="size-3 mr-1 inline" aria-hidden="true" />
                      升级解锁深度分析
                    </StatusBadge>
                  ) : comp.sourceLabel ? (
                    <StatusBadge tone="gray">{comp.sourceLabel}</StatusBadge>
                  ) : null}
                </div>

                {!comp.locked && comp.painPoints.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {comp.painPoints.map((pt, pIdx) => (
                      <div
                        key={pIdx}
                        className="rounded-md bg-surface-subtle p-2 border border-border-subtle flex flex-col gap-1"
                      >
                        <p className="text-caption text-content">
                          <span className="font-medium text-danger">差评软肋：</span>
                          {pt.weakness}
                        </p>
                        <p className="text-caption text-content">
                          <Sparkles className="size-3 text-brand inline mr-1" aria-hidden="true" />
                          <span className="font-medium text-brand">反杀卖点：</span>
                          {pt.counterAngle}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
          {competitors.length > 3 ? (
            <div>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => setShowAllCompetitors((prev) => !prev)}
              >
                {showAllCompetitors ? '收起至前 3 家同行' : `展开其余 ${competitors.length - 3} 家周边同行`}
              </Button>
            </div>
          ) : null}
        </div>

        {!desktopEnhanced && enhancementStatus !== 'PENDING' ? (
          <InlineCallout tone="info">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                连接畅营家电脑助手可解锁大众点评/抖音门店真实评价核验（当前基于公开地图信息生成首版）。
              </span>
              <LiquidActionButton
                label="前往电脑助手设置"
                variant="secondary"
                action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
              />
            </div>
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function MapPoiCompetitorRadarCard(props: Parameters<typeof MapPoiCompetitorRadarCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="map_poi_competitor_radar">
      <MapPoiCompetitorRadarCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
