import { useEffect, useMemo, useRef, useState } from 'react';
import type { MapLeadRadarCardProps } from '@lingshu/shared';
import { Check, CheckCircle2, ChevronDown, ChevronUp, Copy, Lock, MapPin, Phone, PhoneOff } from 'lucide-react';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { InlineCallout } from '../banner.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  useOptionalLiquidActionDispatch,
} from './liquid-action-button.js';
import { A2uiMeta, A2uiStats } from './a2ui-card-chrome.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface MapLeadRadarCardRenderProps extends MapLeadRadarCardProps {
  readonly readonlyMode?: boolean;
}

type ScriptMode = 'call' | 'visit';
type LeadFilterMode = 'all' | 'has_phone' | 'no_phone' | 'near';

function formatDistanceLabel(meters: number): string {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)}km`;
  return `${meters}m`;
}

/**
 * Feature 923 B2B《地图找客与扫街路线卡》（lingshu.business 受信任轨道）
 * 严格遵循 A2UI 五类动作（LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE / DIRECT_API），零 fetch、零外链、零紫色、零抽屉
 */
function MapLeadRadarCardInner({
  batchId,
  city,
  districtLabel,
  industryKeyword,
  radiusMeters,
  batchTag,
  totalCount,
  stats,
  items,
  isTrialPlan,
  lockedCount,
  importedPoiKeys,
  readonlyMode = false,
}: MapLeadRadarCardRenderProps) {
  const [scriptModes, setScriptModes] = useState<Record<string, ScriptMode>>({});
  const [expandedScripts, setExpandedScripts] = useState<Record<string, boolean>>(() => {
    const firstUnlocked = items.find((it) => !it.locked);
    return firstUnlocked ? { [firstUnlocked.poiFingerprint]: true } : {};
  });
  const [filterMode, setFilterMode] = useState<LeadFilterMode>('all');
  const [deselectedSet, setDeselectedSet] = useState<Set<string>>(() => new Set());
  const [copiedFp, setCopiedFp] = useState<string | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string>('');
  const copyTimerRef = useRef<number | null>(null);
  const liquidCtx = useOptionalLiquidActionDispatch();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const importedSet = useMemo(() => new Set(importedPoiKeys), [importedPoiKeys]);
  const unlockedItems = useMemo(() => items.filter((it) => !it.locked), [items]);
  const unimportedUnlockedItems = useMemo(
    () => unlockedItems.filter((it) => !importedSet.has(it.poiFingerprint)),
    [unlockedItems, importedSet],
  );
  const selectedFingerprints = useMemo(
    () =>
      unimportedUnlockedItems
        .filter((it) => !deselectedSet.has(it.poiFingerprint))
        .map((it) => it.poiFingerprint),
    [unimportedUnlockedItems, deselectedSet],
  );
  const allImported = unlockedItems.length > 0 && unimportedUnlockedItems.length === 0;

  const phoneCount = useMemo(() => items.filter((it) => !it.noPublicPhone).length, [items]);
  const noPhoneCount = useMemo(() => items.filter((it) => it.noPublicPhone).length, [items]);
  const nearby = useMemo(() => items.filter((it) => it.distanceMeters <= 1000), [items]);
  const visibleItems = useMemo(() => {
    if (filterMode === 'near') return nearby;
    if (filterMode === 'has_phone') return items.filter((it) => !it.noPublicPhone);
    if (filterMode === 'no_phone') return items.filter((it) => it.noPublicPhone);
    return items;
  }, [items, filterMode, nearby]);

  const toggleSelect = (poiFingerprint: string, checked: boolean) => {
    setDeselectedSet((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(poiFingerprint);
      else next.add(poiFingerprint);
      return next;
    });
  };

  const handleCopyScript = async (poiFingerprint: string, text: string) => {
    let copiedOk = true;
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      copiedOk = false;
    }
    liquidCtx?.dispatch({ kind: 'LOCAL_UI', op: 'copy', payload: { text } });
    setCopiedFp(copiedOk ? poiFingerprint : null);
    setCopyFeedback(copiedOk ? '已复制破冰话术到剪贴板' : '剪贴板写入受限，请手动复制话术');
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedFp(null);
      setCopyFeedback('');
    }, 1800);
  };

  if (items.length === 0 && !isTrialPlan) {
    return <LiquidSurfaceFrame state="converged" convergedTone="neutral"
      convergedSummary={`${districtLabel} · 当前范围内暂无符合条件的${industryKeyword}商户`} />;
  }

  const footerActions = (
    <div className="flex flex-wrap items-center justify-between gap-2 w-full">
      {!isTrialPlan && !allImported && <LiquidActionButton
        label={`查看扫街路线（${totalCount} 家）`}
        variant="secondary"
        action={{
          kind: 'INSPECT_NAV',
          target: { modalKind: 'map_route_planner', refId: batchId },
        }}
      />}
      {isTrialPlan ? (
        <LiquidActionButton
          label="查看升级方案"
          variant="primary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
        />
      ) : allImported ? (
        <div className="flex items-center gap-2">

          <LiquidActionButton
            label="前往线索池跟进"
            variant="secondary"
            action={{
              kind: 'INSPECT_NAV',
              target: { routePath: '/crm?viewFilter=MAP_PROSPECT' },
            }}
          />
        </div>
      ) : (
        <LiquidActionButton
          label={`一键入线索池（${selectedFingerprints.length} 家）`}
          variant="primary"
          disabled={readonlyMode || selectedFingerprints.length === 0}
          action={{
            kind: 'DIRECT_API',
            handlerKey: 'map.batch_import_leads',
            payload: {
              batchId,
              poiFingerprints: selectedFingerprints,
            },
            idempotencyKey: `map_import_card_${batchId}_${selectedFingerprints.length}`,
          }}
        />
      )}
    </div>
  );

  if (isTrialPlan && lockedCount > 0 && unlockedItems.length === 0) {
    return (
      <LiquidSurfaceFrame state="interactive" title={industryKeyword} footerActions={footerActions}>
        <InlineCallout tone="warn">当前有 {lockedCount} 家商户待解锁，升级套餐后可查看商户详情。</InlineCallout>
      </LiquidSurfaceFrame>
    );
  }

  return (
    <LiquidSurfaceFrame
      state={allImported ? 'converged' : 'interactive'}
      title={`${city} · ${districtLabel} · ${industryKeyword}`}
      convergedSummary={`已入池 ${importedSet.size} 家 · ${batchTag}`}
      convergedAction={allImported ? footerActions : undefined}
      footerActions={footerActions}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <A2uiMeta
              items={[
                `批次：${batchTag}`,
                `半径 ${formatDistanceLabel(radiusMeters)}`,
                `有效候选 ${totalCount} 家`,
              ]}
            />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge tone="gray">排强连锁 {stats.chainFiltered}</StatusBadge>
            <StatusBadge tone="gray">避老客 {stats.existingFiltered}</StatusBadge>
            {stats.noPhoneCount > 0 ? (
              <StatusBadge tone="orange">无电话 {stats.noPhoneCount}</StatusBadge>
            ) : null}
          </div>
        </div>

        <A2uiStats
          items={[
            { label: '有效候选', value: totalCount },
            { label: '有公开电话', value: phoneCount },
            { label: '顺路登门', value: noPhoneCount },
          ]}
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="商户筛选">
            <Button
              size="sm"
              variant={filterMode === 'all' ? 'primary' : 'ghost'}
              aria-pressed={filterMode === 'all'}
              onClick={() => setFilterMode('all')}
            >
              全部（{items.length}）
            </Button>
            <Button
              size="sm"
              variant={filterMode === 'has_phone' ? 'primary' : 'ghost'}
              aria-pressed={filterMode === 'has_phone'}
              onClick={() => setFilterMode('has_phone')}
            >
              有公开电话（{phoneCount}）
            </Button>
            <Button
              size="sm"
              variant={filterMode === 'no_phone' ? 'primary' : 'ghost'}
              aria-pressed={filterMode === 'no_phone'}
              onClick={() => setFilterMode('no_phone')}
            >
              顺路登门（{noPhoneCount}）
            </Button>
            <Button size="sm" variant={filterMode === 'near' ? 'primary' : 'ghost'}
              aria-pressed={filterMode === 'near'} onClick={() => setFilterMode('near')}>
              1 公里内（{nearby.length}）
            </Button>
          </div>
          <span className="sr-only" aria-live="polite">
            {copyFeedback}
          </span>
        </div>

        <div className="a2ui-intel-list">
          {visibleItems.map((item) => {
            const mode = scriptModes[item.poiFingerprint] ?? (item.noPublicPhone ? 'visit' : 'call');
            const scriptText = mode === 'call' ? item.callScriptPreview : item.visitScriptPreview;
            const isImported = importedSet.has(item.poiFingerprint);
            const isSelectable = !item.locked && !isImported && !isTrialPlan;
            const isSelected = isSelectable && !deselectedSet.has(item.poiFingerprint);

            return (
              <div key={item.poiFingerprint} className="a2ui-intel-row">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {isSelectable ? (
                      <Checkbox
                        aria-label={`选择${item.name}入池`}
                        checked={isSelected}
                        disabled={readonlyMode}
                        onCheckedChange={(checked) => toggleSelect(item.poiFingerprint, checked)}
                      />
                    ) : null}
                    <span className="text-body font-medium text-content truncate">{item.name}</span>
                    <span className="text-caption font-mono tabular-nums text-content-muted shrink-0">
                      {formatDistanceLabel(item.distanceMeters)}
                    </span>
                    {item.rating !== null ? (
                      <StatusBadge tone="blue">{item.rating.toFixed(1)} 分</StatusBadge>
                    ) : null}
                    {isImported ? (
                      <StatusBadge tone="green">
                        <CheckCircle2 className="size-3 mr-1 inline" aria-hidden="true" />
                        已入池
                      </StatusBadge>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.locked ? (
                      <StatusBadge tone="orange">
                        <Lock className="size-3 mr-1 inline" aria-hidden="true" />
                        升级解锁
                      </StatusBadge>
                    ) : item.noPublicPhone ? (
                      <StatusBadge tone="gray">
                        <PhoneOff className="size-3 mr-1 inline" aria-hidden="true" />
                        暂无公开电话 · 适合顺路登门
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="gray">
                        <Phone className="size-3 mr-1 inline" aria-hidden="true" />
                        <span className="font-mono tabular-nums">{item.publicPhone}</span>
                      </StatusBadge>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 text-caption text-content-muted">
                  <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.address || '地址待到店核实'}</span>
                </div>

                {!item.locked ? (
                  expandedScripts[item.poiFingerprint] ? (
                    <div className="flex flex-col gap-1.5 rounded-md bg-surface-subtle p-2.5 border border-border-subtle">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          <Button
                            size="sm"
                            variant={mode === 'call' ? 'primary' : 'ghost'}
                            aria-pressed={mode === 'call'}
                            onClick={() =>
                              setScriptModes((prev) => ({ ...prev, [item.poiFingerprint]: 'call' }))
                            }
                          >
                            电联破冰
                          </Button>
                          <Button
                            size="sm"
                            variant={mode === 'visit' ? 'primary' : 'ghost'}
                            aria-pressed={mode === 'visit'}
                            onClick={() =>
                              setScriptModes((prev) => ({ ...prev, [item.poiFingerprint]: 'visit' }))
                            }
                          >
                            到店破冰
                          </Button>
                        </div>
                        <div className="flex items-center gap-1">
                          {!isTrialPlan ? (
                            <LiquidActionButton
                              label="摸底网上口碑"
                              variant="link"
                              disabled={readonlyMode}
                              action={{
                                kind: 'AGENT_CONTINUE',
                                actionName: 'map.inspect_store',
                                readableIntent: `请帮我摸底商户「${item.name}」的网上口碑并升级破冰话术`,
                                formValues: { batchId, poiFingerprint: item.poiFingerprint, storeName: item.name },
                              }}
                            />
                          ) : null}
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => handleCopyScript(item.poiFingerprint, scriptText)}
                            aria-label={`复制${item.name}破冰话术`}
                          >
                            {copiedFp === item.poiFingerprint ? (
                              <>
                                <Check className="size-3.5 mr-1" aria-hidden="true" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="size-3.5 mr-1" aria-hidden="true" />
                                复制话术
                              </>
                            )}
                          </Button>
                          <Button
                            size="sm"
                            variant="link"
                            onClick={() =>
                              setExpandedScripts((prev) => ({ ...prev, [item.poiFingerprint]: false }))
                            }
                          >
                            <ChevronUp className="size-3.5" aria-hidden="true" />
                            收起
                          </Button>
                        </div>
                      </div>
                      <p className="text-caption text-content leading-relaxed">{scriptText}</p>
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="link"
                        onClick={() =>
                          setExpandedScripts((prev) => ({ ...prev, [item.poiFingerprint]: true }))
                        }
                      >
                        <ChevronDown className="size-3.5" aria-hidden="true" />
                        查看破冰话术
                      </Button>
                      {!isTrialPlan ? (
                        <LiquidActionButton
                          label="摸底网上口碑"
                          variant="link"
                          disabled={readonlyMode}
                          action={{
                            kind: 'AGENT_CONTINUE',
                            actionName: 'map.inspect_store',
                            readableIntent: `请帮我摸底商户「${item.name}」的网上口碑并升级破冰话术`,
                            formValues: { batchId, poiFingerprint: item.poiFingerprint, storeName: item.name },
                          }}
                        />
                      ) : null}
                    </div>
                  )
                ) : null}
              </div>
            );
          })}
        </div>

        {isTrialPlan && lockedCount > 0 ? (
          <InlineCallout tone="info">
            体验版已解锁 {unlockedItems.length} 家商户，另有 {lockedCount} 家待解锁。升级轻量获客组及以上套餐，即可解锁全部商户地址、公开电话与一键批量入线索池。
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function MapLeadRadarCard(props: Parameters<typeof MapLeadRadarCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="map_lead_radar">
      <MapLeadRadarCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
