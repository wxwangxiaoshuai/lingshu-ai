import { useState } from 'react';
import {
  LEAD_STATUS_LABELS,
  type LeadActivityId,
  type LeadStatus,
  type SidebarAiAssistResultDto,
  type SidebarSingleBriefDto,
} from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  SidebarBriefBanner,
  SidebarCapsuleRow,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { CommentSoftAttributionBanner } from '../crm/CommentSoftAttributionBanner';
import { SidebarAssetPickerPanel, SidebarProgressPanel } from './SidebarSinglePanels';
import { SidebarComplaintFirstAidPanel } from './SidebarComplaintFirstAidPanel';
import { sendWecomChatMessage } from './wecom-jssdk';
import { wecomSidebarApi } from './wecom-sidebar.api';

export interface SingleChatCopilotViewProps {
  readonly externalUserId: string;
  readonly brief: SidebarSingleBriefDto;
  readonly mockMode?: boolean;
  readonly onRefreshBrief: () => void;
}

/** 企微侧边栏单聊副驾：档案与历史轨迹 + 发门店实拍图 + 双模 AI 帮回/改写（换一批） + 灵活商机推进 */
export function SingleChatCopilotView({
  externalUserId,
  brief,
  mockMode = false,
  onRefreshBrief,
}: SingleChatCopilotViewProps) {
  const [aiMode, setAiMode] = useState<'REPLY' | 'POLISH' | 'COMPLAINT_AID'>('REPLY');
  const [inputText, setInputText] = useState('');
  const [activeCapsuleKey, setActiveCapsuleKey] = useState<string | undefined>(undefined);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<SidebarAiAssistResultDto | null>(null);
  const [filledIdx, setFilledIdx] = useState<number | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [lastProgress, setLastProgress] = useState<{
    readonly activityId: string;
    readonly label: string;
    readonly undoDeadlineIso: string;
  } | null>(null);
  const [progressLoading, setProgressLoading] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);

  const isWon = brief.stage === 'WON';
  const quotaExhausted =
    brief.aiQuotaState.limited &&
    brief.aiQuotaState.remaining !== null &&
    brief.aiQuotaState.remaining <= 0;
  const quotaLow =
    brief.aiQuotaState.limited &&
    brief.aiQuotaState.remaining !== null &&
    brief.aiQuotaState.remaining > 0 &&
    brief.aiQuotaState.remaining <= 5;

  const serverUndoable =
    brief.lastUndoableAction && new Date(brief.lastUndoableAction.expiresAt).getTime() > Date.now()
      ? {
          activityId: brief.lastUndoableAction.activityId,
          label: brief.lastUndoableAction.actionLabel,
          undoDeadlineIso: brief.lastUndoableAction.expiresAt,
        }
      : null;
  const activeUndoable = lastProgress ?? serverUndoable;
  const recentActivities = brief.historyDetail?.recentActivities ?? [];

  const stageLabel =
    brief.stage && brief.stage in LEAD_STATUS_LABELS
      ? LEAD_STATUS_LABELS[brief.stage as LeadStatus]
      : brief.archived
        ? '跟进中'
        : '未建档';

  const handleQuickArchive = async () => {
    setArchiving(true);
    try {
      if (!mockMode) {
        await wecomSidebarApi.archiveSingleContact({
          externalUserId,
          ...(brief.contact.storeId ? { storeId: brief.contact.storeId } : {}),
        });
      }
      toast.success('已完成 1 秒建档入池');
      onRefreshBrief();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '建档入池失败');
    } finally {
      setArchiving(false);
    }
  };

  const handleAiAssist = async (capsuleKey?: string) => {
    if (quotaExhausted) {
      toast.error('本月侧边栏 AI 助攻免费额度已用完，请联系老板升级套餐');
      return;
    }
    const trimmed = inputText.trim();
    if (!capsuleKey && !trimmed) {
      toast.error(aiMode === 'REPLY' ? '请输入客户刚才问的问题或点选上方情景胶囊' : '请输入您想润色的草稿');
      return;
    }
    setActiveCapsuleKey(capsuleKey);
    setFilledIdx(null);
    setAiLoading(true);
    try {
      if (mockMode) {
        setAiResult({
          cached: false,
          candidates: [
            {
              styleLabel: '简洁专业',
              text: '您好，我们周末 09:00-20:00 正常营业，到店可免费体验一次基础检测，我帮您预留周日下午档期可以吗？',
              compliancePassed: true,
            },
            {
              styleLabel: '亲切自然',
              text: '亲，周末门店正常营业哦～提前预约到店不用排队，您看周六还是周日方便，我帮您安排专属顾问接待。',
              compliancePassed: true,
            },
          ],
          quotaRemaining: 17,
        });
        return;
      }
      const res = await wecomSidebarApi.runSingleAiAssist({
        externalUserId,
        ...(brief.contact.storeId ? { storeId: brief.contact.storeId } : {}),
        mode: capsuleKey ? 'REPLY' : aiMode === 'POLISH' ? 'POLISH' : 'REPLY',
        ...(capsuleKey ? { capsuleKey } : {}),
        ...(aiMode === 'POLISH' && !capsuleKey
          ? { draftText: trimmed }
          : trimmed
            ? { customerMessage: trimmed }
            : {}),
        idempotencyKey: `sb_ai_${externalUserId}_${Date.now()}`,
      });
      setAiResult(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 生成失败，请稍后重试');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSendCandidate = async (candidateIndex: number, text: string) => {
    const sent = await sendWecomChatMessage({ msgtype: 'text', text: { content: text } }, { mockMode });
    if (sent.ok) {
      setFilledIdx(candidateIndex);
      toast.success(sent.via === 'clipboard' ? '已复制到剪贴板，请粘贴发送' : '已填入发送框');
      if (!mockMode) {
        void wecomSidebarApi
          .recordAiAdopt({
            externalUserId,
            mode: aiMode === 'POLISH' ? 'POLISH' : 'REPLY',
            ...(activeCapsuleKey ? { capsuleKey: activeCapsuleKey } : {}),
            candidateIndex,
          })
          .catch(() => undefined);
      }
    }
  };

  const handleSendBrandCard = async () => {
    setMediaBusy(true);
    try {
      if (mockMode) {
        toast.success('演练模式：已将门店品牌名片卡片填入发送框');
        return;
      }
      const prepared = await wecomSidebarApi.prepareMedia({
        kind: 'BRAND_CARD',
        storeId: brief.contact.storeId ?? undefined,
        externalUserId,
      });
      if (prepared.news) {
        await sendWecomChatMessage({ msgtype: 'news', news: prepared.news });
        toast.success('已填入品牌名片卡片');
      } else {
        toast.error('当前门店尚未发布品牌名片页');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '发送品牌名片失败');
    } finally {
      setMediaBusy(false);
    }
  };

  const handleProgress = async (
    action: 'SET_FOLLOW_UP' | 'MARK_WON' | 'APPEND_DEAL_AMOUNT' | 'MARK_LOST',
    extra?: { readonly dealAmountCents?: number; readonly nextFollowUpAt?: string; readonly note?: string },
  ) => {
    setProgressLoading(true);
    try {
      const labelMap = {
        SET_FOLLOW_UP: '已预约下次跟进',
        MARK_WON: '已标记成交',
        APPEND_DEAL_AMOUNT: '已追加成交金额',
        MARK_LOST: '已标记暂不考虑',
      } as const;
      if (mockMode) {
        setLastProgress({
          activityId: 'lct_mock_001',
          label: labelMap[action],
          undoDeadlineIso: new Date(Date.now() + 5 * 60_000).toISOString(),
        });
        toast.success('演练模式：客户跟进状态已更新（5 分钟内可撤回）');
        return;
      }
      const res = await wecomSidebarApi.recordProgress({
        externalUserId,
        ...(brief.contact.storeId ? { storeId: brief.contact.storeId } : {}),
        action,
        ...(extra?.nextFollowUpAt ? { nextFollowUpAt: extra.nextFollowUpAt } : {}),
        ...(extra?.dealAmountCents !== undefined ? { dealAmountCents: extra.dealAmountCents } : {}),
        ...(extra?.note ? { note: extra.note } : {}),
        idempotencyKey: `sb_prog_${action}_${Date.now()}`,
      });
      setLastProgress(
        res.lastUndoableAction
          ? {
              activityId: res.lastUndoableAction.activityId,
              label: res.lastUndoableAction.summary,
              undoDeadlineIso: res.lastUndoableAction.expiresAt,
            }
          : {
              activityId: res.activityId,
              label: labelMap[action],
              undoDeadlineIso: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
      );
      toast.success('已同步更新线索状态');
      onRefreshBrief();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新跟进状态失败');
    } finally {
      setProgressLoading(false);
    }
  };

  const handleUndo = async () => {
    if (!activeUndoable) return;
    try {
      if (!mockMode) {
        await wecomSidebarApi.undoProgress({
          externalUserId,
          activityId: activeUndoable.activityId as LeadActivityId,
          idempotencyKey: `sb_undo_${activeUndoable.activityId}_${Date.now()}`,
        });
      }
      setLastProgress(null);
      toast.success('已撤回上一条跟进状态');
      onRefreshBrief();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '撤回失败，可能已超过 5 分钟窗口');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {!brief.archived && (
        <InlineCallout tone="info">
          <div className="flex items-center justify-between gap-2">
            <Text size="label">该好友尚未入池，点一下立即建档沉淀私域</Text>
            <Button variant="primary" size="sm" loading={archiving} onClick={() => void handleQuickArchive()}>
              1 秒入池
            </Button>
          </div>
        </InlineCallout>
      )}

      <SidebarBriefBanner
        title={brief.contact.displayName}
        subtitle={
          brief.archived
            ? `${brief.contact.storeName ?? '品牌通用'} · ${brief.contact.sourceChannelLabel ?? '企微私域'}`
            : '暂未建档外部联系人'
        }
        badgeLabel={stageLabel}
        badgeTone={isWon ? 'green' : brief.archived ? 'blue' : 'gray'}
      >
        <div className="flex flex-col gap-2">
          {brief.promisedOffer && <Text size="label" tone="default">已承诺权益：{brief.promisedOffer}</Text>}
          {brief.briefLines.length > 0 && (
            <div className="flex flex-col gap-1">
              {brief.briefLines.slice(0, 3).map((line, i) => (
                <Text key={i} as="p" size="label" tone="muted">· {line}</Text>
              ))}
            </div>
          )}
          <SidebarCapsuleRow
            items={brief.corpTags.map((t) => ({ id: t.tagId, label: t.name, tone: 'gray' }))}
            emptyText="暂无企微客户标签"
          />
          {recentActivities.length > 0 && (
            <div className="flex flex-col gap-1">
              <Button variant="link" size="sm" aria-expanded={historyOpen} className="self-start" onClick={() => setHistoryOpen((v) => !v)}>
                {historyOpen ? '收起跟进记录' : `查看最近 ${recentActivities.length} 条跟进记录`}
              </Button>
              {historyOpen && (
                <div className="flex flex-col gap-1">
                  {recentActivities.slice(0, 5).map((act, idx) => (
                    <Text key={idx} size="label" tone="muted">
                      · {act.summary}
                    </Text>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </SidebarBriefBanner>

      {!mockMode && brief.contact.leadId && brief.contact.displayName ? (
        <CommentSoftAttributionBanner leadId={brief.contact.leadId} customerName={brief.contact.displayName} canFollow onMerged={onRefreshBrief} />
      ) : null}

      {activeUndoable && (
        <InlineCallout tone="info">
          <div className="flex items-center justify-between gap-2">
            <Text size="label">{activeUndoable.label}（5 分钟内可撤回）</Text>
            <Button variant="ghost" size="sm" onClick={() => void handleUndo()}>撤回</Button>
          </div>
        </InlineCallout>
      )}

      {quotaExhausted ? (
        <InlineCallout tone="warn">
          <Text size="label">
            本月侧边栏 AI 助攻免费额度已用完（{brief.aiQuotaState.used}/{brief.aiQuotaState.limit}），
            {brief.aiQuotaState.canUpgradeHint ? '请前往工作台升级全能增长小队解锁不限量助攻。' : '请联系店长或老板升级套餐。'}
          </Text>
        </InlineCallout>
      ) : quotaLow ? (
        <InlineCallout tone="info">
          <Text size="label">本月侧边栏 AI 助攻免费额度仅剩 <Text mono>{brief.aiQuotaState.remaining}</Text> 次。</Text>
        </InlineCallout>
      ) : null}

      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <Text size="body" weight="semibold">AI 聊单副驾</Text>
            <div className="flex items-center gap-1" role="group" aria-label="切换 AI 辅助模式">
              <Button variant={aiMode === 'REPLY' ? 'primary' : 'ghost'} size="sm" aria-pressed={aiMode === 'REPLY'} onClick={() => setAiMode('REPLY')}>
                帮回
              </Button>
              <Button variant={aiMode === 'POLISH' ? 'primary' : 'ghost'} size="sm" aria-pressed={aiMode === 'POLISH'} onClick={() => setAiMode('POLISH')}>
                改写
              </Button>
              <Button variant={aiMode === 'COMPLAINT_AID' ? 'primary' : 'ghost'} size="sm" aria-pressed={aiMode === 'COMPLAINT_AID'} onClick={() => setAiMode('COMPLAINT_AID')}>
                客诉急救
              </Button>
            </div>
          </div>

          {aiMode === 'COMPLAINT_AID' ? (
            <SidebarComplaintFirstAidPanel
              externalUserId={externalUserId}
              storeId={brief.contact.storeId}
              quotaExhausted={quotaExhausted}
              mockMode={mockMode}
            />
          ) : (
            <>
              {aiMode === 'REPLY' && brief.presetCapsules.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {brief.presetCapsules.map((cap) => (
                    <Button key={cap.key} variant="secondary" size="sm" disabled={aiLoading || quotaExhausted} onClick={() => void handleAiAssist(cap.key)}>
                      {cap.label}
                    </Button>
                  ))}
                </div>
              )}

              <Textarea
                name="sidebarAiInput"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                rows={3}
                aria-label={aiMode === 'REPLY' ? '客户提问内容' : '待润色回复草稿'}
                placeholder={
                  aiMode === 'REPLY'
                    ? '粘贴客户刚才问的问题，AI 结合知识库生成合规回复…'
                    : '输入您的回复草稿，AI 帮您润色并做合规复核…'
                }
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Button variant="secondary" size="sm" aria-expanded={assetPickerOpen} onClick={() => setAssetPickerOpen((v) => !v)}>
                    发实拍图
                  </Button>
                  <Button variant="secondary" size="sm" loading={mediaBusy} onClick={() => void handleSendBrandCard()}>
                    发名片
                  </Button>
                </div>
                <Button variant="primary" size="sm" loading={aiLoading} disabled={quotaExhausted} onClick={() => void handleAiAssist()}>
                  {aiMode === 'REPLY' ? '生成合规回复' : '一键合规润色'}
                </Button>
              </div>
              {assetPickerOpen && (
                <SidebarAssetPickerPanel
                  externalUserId={externalUserId}
                  storeId={brief.contact.storeId}
                  mockMode={mockMode}
                  onClose={() => setAssetPickerOpen(false)}
                />
              )}
            </>
          )}
        </div>
      </Surface>

      {aiMode !== 'COMPLAINT_AID' && aiResult && (
        <div className="flex flex-col gap-2" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <Text size="label" tone="muted">推荐合规回复</Text>
            <Button variant="link" size="sm" loading={aiLoading} onClick={() => void handleAiAssist(activeCapsuleKey)}>
              换一批
            </Button>
          </div>
          {aiResult.candidates.map((cand, idx) => (
            <Surface key={`${cand.styleLabel}-${idx}`} tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge tone="blue">{cand.styleLabel}</StatusBadge>
                  <Button variant={filledIdx === idx ? 'secondary' : 'primary'} size="sm" onClick={() => void handleSendCandidate(idx, cand.text)}>
                    {filledIdx === idx ? '已填入发送框' : '填入发送框'}
                  </Button>
                </div>
                <Text as="p" size="label" className="whitespace-pre-wrap break-words">{cand.text}</Text>
              </div>
            </Surface>
          ))}
        </div>
      )}

      <SidebarProgressPanel isWon={isWon} loading={progressLoading} onSubmit={(a, extra) => void handleProgress(a, extra)} />
    </div>
  );
}
