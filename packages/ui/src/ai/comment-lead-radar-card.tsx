import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  isSafeExternalHttpUrl,
  type CommentLeadRadarCardProps,
  type CommentLeadRadarItem,
} from '@lingshu/shared';
import {
  Check,
  Copy,
  ExternalLink,
  Lock,
  MapPin,
  MoreHorizontal,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../dropdown-menu.js';
import { Textarea } from '../textarea.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  useOptionalLiquidActionDispatch,
} from './liquid-action-button.js';
import { A2uiLetter, A2uiMeta, A2uiStats } from './a2ui-card-chrome.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface CommentLeadRadarCardRenderProps extends CommentLeadRadarCardProps {
  readonly readonlyMode?: boolean;
}

type ScriptToneTab = 'friendly' | 'professional' | 'private';
type GroupFilterTab = 'ALL' | 'LOCAL' | 'HIGH' | 'MEDIUM' | 'IGNORED';

function getActiveScript(item: CommentLeadRadarItem, tab: ScriptToneTab): string {
  if (tab === 'friendly') return item.editedReplyText ?? item.publicReplyFriendly ?? '';
  if (tab === 'professional') return item.publicReplyProfessional ?? item.publicReplyFriendly ?? '';
  return item.privateReplyScript ?? '';
}

/**
 * 924 公域评论区高意向线索雷达卡（lingshu.business 受信任轨道）
 * - 严格遵守四类动作收口（LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE / DIRECT_API），零 fetch、零 window.open、零紫色、零抽屉
 * - 顶栏明确「安全只读 · 不自动发送」提示；外链使用 isSafeExternalHttpUrl 校验的 <a> 并具备可见焦点环
 */
function CommentLeadRadarCardInner({
  cardMode,
  batchId,
  scanMode,
  platformLabel,
  workTitle,
  workUrl,
  totalScanned,
  highIntentCount,
  localHighCount,
  showLocalFilter,
  riskCircuitOpen,
  replyMode,
  canTogglePrefill,
  lockedCount,
  atmosphereSummary,
  hookSuggestion,
  quotaBlockReasonZh,
  items,
  readonlyMode = false,
}: CommentLeadRadarCardRenderProps) {
  const [requestedTab, setGroupTab] = useState<GroupFilterTab>(
    showLocalFilter && localHighCount > 0 ? 'LOCAL' : 'ALL',
  );
  const [scriptTabs, setScriptTabs] = useState<Record<string, ScriptToneTab>>({});
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draftTexts, setDraftTexts] = useState<Record<string, string>>({});
  const copyTimerRef = useRef<number | null>(null);
  const liquidCtx = useOptionalLiquidActionDispatch();

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const ignoredCount = items.filter((item) => item.actionStatus === 'IGNORED').length;
  const visibleGroupTabs: GroupFilterTab[] = showLocalFilter
    ? ['LOCAL', 'ALL', 'HIGH', 'MEDIUM']
    : ['ALL', 'HIGH', 'MEDIUM'];

  if (ignoredCount) visibleGroupTabs.push('IGNORED');
  const groupTab = visibleGroupTabs.includes(requestedTab) ? requestedTab : 'ALL';
  const handleTabListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const curIdx = visibleGroupTabs.indexOf(groupTab);
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const nextTab = visibleGroupTabs[(curIdx + delta + visibleGroupTabs.length) % visibleGroupTabs.length];
    if (!nextTab) return;
    setGroupTab(nextTab);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[visibleGroupTabs.indexOf(nextTab)]?.focus();
  };

  const safeWorkUrl = workUrl && isSafeExternalHttpUrl(workUrl) ? workUrl : null;
  const unlockedItems = items.filter((i) => !i.isLockedByPlan);
  const uningestedHighIds = unlockedItems
    .filter((i) => i.intentLevel === 'A' && !i.leadId && i.actionStatus !== 'IGNORED')
    .map((i) => i.itemId);

  const filteredItems = items.filter((item) => {
    if (groupTab === 'IGNORED') return item.actionStatus === 'IGNORED';
    if (groupTab === 'LOCAL') return item.intentLevel === 'A' && item.isLocalMatch;
    if (groupTab === 'HIGH') return item.intentLevel === 'A';
    if (groupTab === 'MEDIUM') return item.intentLevel === 'B';
    return true;
  });

  const handleCopyScript = async (item: CommentLeadRadarItem, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
    } catch {
      // 剪贴板不可用时静默降级
    }
    setCopiedItemId(item.itemId);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedItemId((cur) => (cur === item.itemId ? null : cur));
      copyTimerRef.current = null;
    }, 1500);

    // 同行爆款复制话术时顺手幂等入 944 线索池为 CONTACTING（FR-04 / AC-03）
    if (
      !readonlyMode &&
      cardMode === 'REAL_RESULT' &&
      scanMode === 'TARGET_WORK' &&
      !item.leadId &&
      !item.isLockedByPlan &&
      liquidCtx
    ) {
      void liquidCtx
        .dispatch({
          kind: 'DIRECT_API',
          handlerKey: 'comment_mining.ingest_lead',
          payload: { itemIds: [item.itemId], initialStatus: 'CONTACTING' },
        })
        .catch(() => {});
    }
  };

  const footerActions = !readonlyMode ? (
    <>
      {cardMode === 'DEMO_DRILL' ? (
        <LiquidActionButton
          label="连接电脑助手，开始巡检真实评论"
          variant="primary"
          size="sm"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
        />
      ) : null}

      {cardMode === 'QUOTA_BLOCKED' ? (
        <LiquidActionButton
          label="升级套餐解锁更高额度"
          variant="primary"
          size="sm"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
        />
      ) : null}

      {cardMode === 'REAL_RESULT' ? (
        <LiquidActionButton
          label="去线索池查看"
          variant="link"
          size="sm"
          className="mr-auto"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/crm?viewFilter=SOCIAL_COMMENT' } }}
        />
      ) : null}

      {cardMode === 'REAL_RESULT' && canTogglePrefill ? (
        <LiquidActionButton
          label={replyMode === 'DESKTOP_PREFILL' ? '切回轻路径复制' : '开启电脑助手预填'}
          variant="link"
          size="sm"
          action={
            replyMode === 'DESKTOP_PREFILL'
              ? {
                  kind: 'DIRECT_API',
                  handlerKey: 'comment_mining.update_reply_mode',
                  payload: { replyMode: 'LIGHT_COPY' },
                }
              : {
                  kind: 'INSPECT_NAV',
                  target: { modalKind: 'comment_prefill_risk_confirm', refId: batchId ?? 'prefill_risk' },
                }
          }
        />
      ) : null}

      {cardMode === 'REAL_RESULT' && lockedCount > 0 ? (
        <LiquidActionButton
          label={`升级解锁全部 ${lockedCount} 条`}
          variant="secondary"
          size="sm"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
        />
      ) : null}

      {cardMode === 'REAL_RESULT' && scanMode === 'TARGET_WORK' && uningestedHighIds.length > 0 && batchId ? (
        <LiquidActionButton
          label={`全部加入线索池（${uningestedHighIds.length}）`}
          variant="primary"
          size="sm"
          action={{
            kind: 'DIRECT_API',
            handlerKey: 'comment_mining.ingest_lead',
            payload: { batchId, itemIds: uningestedHighIds, initialStatus: 'NEW' },
          }}
        />
      ) : null}

      {cardMode === 'ZERO_INTENT' ? (
        <LiquidActionButton
          label="优化下期引导话术"
          variant="primary"
          size="sm"
          action={{
            kind: 'AGENT_CONTINUE',
            actionName: 'comment_mining.optimize_hook',
            readableIntent: `结合《${workTitle}》本次评论区氛围，帮我优化下期作品的引导转化话术`,
            formValues: {
              platform: platformLabel,
              workTitle,
              atmosphereSummary: atmosphereSummary ?? '',
            },
          }}
        />
      ) : null}
    </>
  ) : undefined;

  return (
    <LiquidSurfaceFrame state="interactive" title="评论区到店意向雷达" footerActions={footerActions}>
      <span className="sr-only" aria-live="polite">
        {copiedItemId ? '回复话术已复制到剪贴板' : ''}
      </span>
      <div className="flex flex-col gap-3">
        {/* 顶栏：可读作品标题 + 安全只读标识 */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {safeWorkUrl ? (
                <a
                  href={safeWorkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`打开原作品：${workTitle}`}
                  className="inline-flex min-w-0 items-center gap-1 rounded-xs text-body font-semibold text-content-primary underline-offset-2 hover:text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
                >
                  <span className="truncate">{workTitle}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
                </a>
              ) : (
                <span className="truncate text-body font-semibold text-content-primary">{workTitle}</span>
              )}
            </div>
            <A2uiMeta
              items={[
                platformLabel,
                scanMode === 'OWN_WORKS' ? '自家作品自动盯梢' : '同行/同城爆款深挖',
              ]}
            />
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {cardMode === 'DEMO_DRILL' ? (
              <StatusBadge tone="orange">行业模拟演练 · 0 积分</StatusBadge>
            ) : (
              <StatusBadge tone="green">
                <ShieldCheck className="mr-1 inline h-3 w-3" aria-hidden="true" />
                安全只读 · 不自动发送
              </StatusBadge>
            )}
          </div>
        </div>

        <A2uiStats
          items={[
            { label: '已扫评论', value: totalScanned },
            { label: '高意向', value: highIntentCount },
            ...(showLocalFilter ? [{ label: '同城', value: localHighCount }] : []),
          ]}
        />

        {/* 风控熔断部分成功保底提示（COPY-05） */}
        {riskCircuitOpen ? (
          <InlineCallout tone="warn">
            <span className="text-label text-content-secondary">
              {platformLabel}触发平台频率保护，已立即停止翻页保护账号安全，以下为您保留已采集到的高意向评论。
            </span>
          </InlineCallout>
        ) : null}

        {/* 套餐额度拦截态 */}
        {cardMode === 'QUOTA_BLOCKED' ? (
          <InlineCallout tone="warn">
            <span className="text-label text-content-secondary">
              {quotaBlockReasonZh ?? '当前套餐评论巡检次数已达上限，升级套餐即可继续挖掘高意向客户。'}
            </span>
          </InlineCallout>
        ) : null}

        {/* 0 意向空态 + 氛围摘要 + 931 转化钩子建议 */}
        {cardMode === 'ZERO_INTENT' ? (
          <A2uiLetter>
            <p className="font-medium text-content-primary">本轮未发现新增高意向询盘评论</p>
            {atmosphereSummary ? <p className="mt-1 text-content-muted">{atmosphereSummary}</p> : null}
            {hookSuggestion ? (
              <p className="mt-2 flex items-start gap-1.5 text-brand">
                <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>转化钩子建议：{hookSuggestion}</span>
              </p>
            ) : null}
          </A2uiLetter>
        ) : null}

        {/* 分组筛选轻胶囊（无原生 button，使用 @lingshu/ui Button） */}
        {cardMode !== 'QUOTA_BLOCKED' && items.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="tablist"
            aria-label="评论意向分组"
            onKeyDown={handleTabListKeyDown}
          >
            {showLocalFilter ? (
              <Button
                type="button"
                role="tab"
                aria-selected={groupTab === 'LOCAL'}
                variant={groupTab === 'LOCAL' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setGroupTab('LOCAL')}
              >
                同城高意向（{localHighCount}）
              </Button>
            ) : null}
            <Button
              type="button"
              role="tab"
              aria-selected={groupTab === 'ALL'}
              variant={groupTab === 'ALL' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setGroupTab('ALL')}
            >
              全部线索（{items.length}）
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={groupTab === 'HIGH'}
              variant={groupTab === 'HIGH' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setGroupTab('HIGH')}
            >
              A 级高意向（{highIntentCount}）
            </Button>
            <Button
              type="button"
              role="tab"
              aria-selected={groupTab === 'MEDIUM'}
              variant={groupTab === 'MEDIUM' ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setGroupTab('MEDIUM')}
            >
              一般咨询（{items.filter((i) => i.intentLevel === 'B').length}）
            </Button>
            {ignoredCount > 0 && (
              <Button role="tab" size="sm" aria-selected={groupTab === 'IGNORED'}
                variant={groupTab === 'IGNORED' ? 'secondary' : 'ghost'} onClick={() => setGroupTab('IGNORED')}>
                已忽略（{ignoredCount}）
              </Button>
            )}
          </div>
        ) : null}

        {/* 评论线索列表 */}
        {cardMode !== 'QUOTA_BLOCKED' && filteredItems.length > 0 ? (
          <ul
            role="tabpanel"
            aria-label="评论线索列表"
            className="a2ui-intel-list"
          >
            {filteredItems.map((item) => {
              const activeTab = scriptTabs[item.itemId] ?? 'friendly';
              const scriptText = getActiveScript(item, activeTab);
              const isEditing = editingItemId === item.itemId;
              const safeItemUrl = isSafeExternalHttpUrl(item.targetCommentUrl) ? item.targetCommentUrl : null;

              if (item.isLockedByPlan) {
                return (
                  <li key={item.itemId} className="a2ui-intel-row flex-row items-center justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-body font-medium text-content-secondary">
                        <Lock className="h-3.5 w-3.5 shrink-0 text-content-muted" aria-hidden="true" />
                        <span>{item.authorNickname}</span>
                        {item.ipLocation ? (
                          <span className="text-caption text-content-muted">{item.ipLocation}</span>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-label text-content-muted">{item.commentText}</p>
                    </div>
                    {!readonlyMode ? (
                      <LiquidActionButton
                        label="解锁查看"
                        variant="secondary"
                        size="sm"
                        action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/billing' } }}
                      />
                    ) : null}
                  </li>
                );
              }

              return (
                <li key={item.itemId} className="a2ui-intel-row">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-body font-semibold text-content-primary">{item.authorNickname}</span>
                      {item.isLocalMatch ? (
                        <StatusBadge tone="blue">
                          <MapPin className="mr-0.5 inline h-3 w-3" aria-hidden="true" />
                          同城{item.ipLocation ? ` · ${item.ipLocation}` : ''}
                        </StatusBadge>
                      ) : item.ipLocation ? (
                        <span className="text-caption text-content-muted">{item.ipLocation}</span>
                      ) : null}
                      {item.intentTags.map((tag) => (
                        <StatusBadge key={tag} tone={item.intentLevel === 'A' ? 'green' : 'gray'}>
                          {tag}
                        </StatusBadge>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {item.leadId ? <StatusBadge tone="green">已入线索池</StatusBadge> : null}
                      {item.actionStatus === 'REPLIED' ? <StatusBadge tone="blue">已回复</StatusBadge> : null}
                      {item.actionStatus === 'IGNORED' ? <StatusBadge tone="gray">已忽略</StatusBadge> : null}
                    </div>
                  </div>

                  <p className="text-body text-content-primary">{item.commentText}</p>

                  {/* 话术区（亲切版 / 专业版 / 私信版） */}
                  {scriptText ? (
                    <div className="rounded-md border border-border-subtle px-3 py-2">
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1">
                          {(
                            [
                              ['friendly', '亲切回复'],
                              ['professional', '专业回复'],
                              ['private', '私信承接'],
                            ] as const
                          ).map(([key, label]) => (
                            <Button
                              key={key}
                              type="button"
                              aria-pressed={activeTab === key}
                              variant={activeTab === key ? 'secondary' : 'ghost'}
                              size="sm"
                              onClick={() =>
                                setScriptTabs((prev) => ({ ...prev, [item.itemId]: key }))
                              }
                            >
                              {label}
                            </Button>
                          ))}
                        </div>
                        {item.compliancePassed ? (
                          <span className="text-caption text-content-muted">已过防吞评与合规检测</span>
                        ) : (
                          <StatusBadge tone="orange">待微调复检</StatusBadge>
                        )}
                      </div>

                      {isEditing ? (
                        <div className="flex flex-col gap-2">
                          <Textarea
                            name={`comment-reply-draft-${item.itemId}`}
                            aria-label={`编辑给 ${item.authorNickname} 的回复话术`}
                            value={draftTexts[item.itemId] ?? scriptText}
                            onChange={(e) =>
                              setDraftTexts((prev) => ({ ...prev, [item.itemId]: e.target.value }))
                            }
                            rows={2}
                          />
                          <div className="flex items-center gap-1.5">
                            <LiquidActionButton
                              label="保存并复检防吞评"
                              variant="primary"
                              size="sm"
                              action={{
                                kind: 'DIRECT_API',
                                handlerKey: 'comment_mining.recheck_reply',
                                payload: {
                                  itemId: item.itemId,
                                  replyText: draftTexts[item.itemId] ?? scriptText,
                                },
                              }}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setEditingItemId(null)}
                            >
                              取消
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-label text-content-secondary">{scriptText}</p>
                      )}
                    </div>
                  ) : null}

                  {/* 单条交互操作栏：外露仅保留「复制话术」+「去评论区/电脑助手预填」，其余次级操作收进 ··· 更多 */}
                  {!readonlyMode ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCopyScript(item, scriptText)}
                        >
                          {copiedItemId === item.itemId ? (
                            <>
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              已复制
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                              复制话术
                            </>
                          )}
                        </Button>

                        {replyMode === 'DESKTOP_PREFILL' && cardMode === 'REAL_RESULT' ? (
                          <LiquidActionButton
                            label="电脑助手预填"
                            variant="secondary"
                            size="sm"
                            action={{
                              kind: 'DIRECT_API',
                              handlerKey: 'comment_mining.prefill_reply',
                              payload: { itemId: item.itemId, replyText: scriptText },
                            }}
                          />
                        ) : safeItemUrl ? (
                          <a
                            href={safeItemUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`前往评论区回复 ${item.authorNickname}`}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-border-default px-2.5 text-label font-medium text-content-primary hover:border-brand hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30"
                          >
                            去评论区
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        ) : null}
                      </div>

                      {cardMode === 'REAL_RESULT' ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`更多操作：${item.authorNickname}`}
                            >
                              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {!isEditing ? (
                              <DropdownMenuItem
                                onSelect={() => {
                                  setDraftTexts((prev) => ({ ...prev, [item.itemId]: scriptText }));
                                  setEditingItemId(item.itemId);
                                }}
                              >
                                微调话术
                              </DropdownMenuItem>
                            ) : null}
                            {!item.leadId ? (
                              <DropdownMenuItem
                                onSelect={() => {
                                  void liquidCtx?.dispatch({
                                    kind: 'DIRECT_API',
                                    handlerKey: 'comment_mining.ingest_lead',
                                    payload: { itemIds: [item.itemId], initialStatus: 'NEW' },
                                  });
                                }}
                              >
                                加入线索池
                              </DropdownMenuItem>
                            ) : null}
                            {item.actionStatus !== 'REPLIED' ? (
                              <DropdownMenuItem
                                onSelect={() => {
                                  void liquidCtx?.dispatch({
                                    kind: 'DIRECT_API',
                                    handlerKey: 'comment_mining.mark_replied',
                                    payload: { itemId: item.itemId },
                                  });
                                }}
                              >
                                标为已回复
                              </DropdownMenuItem>
                            ) : null}
                            {item.actionStatus === 'PENDING' ? (
                              <DropdownMenuItem
                                onSelect={() => {
                                  void liquidCtx?.dispatch({
                                    kind: 'DIRECT_API',
                                    handlerKey: 'comment_mining.ignore_item',
                                    payload: { itemId: item.itemId },
                                  });
                                }}
                              >
                                忽略此条
                              </DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function CommentLeadRadarCard(props: Parameters<typeof CommentLeadRadarCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="comment_lead_radar">
      <CommentLeadRadarCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
