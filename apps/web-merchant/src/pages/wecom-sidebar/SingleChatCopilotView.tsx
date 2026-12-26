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
  FormField,
  InlineCallout,
  Modal,
  SidebarBriefBanner,
  SidebarCapsuleRow,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { CommentSoftAttributionBanner } from '../crm/CommentSoftAttributionBanner';
import { sendWecomChatMessage } from './wecom-jssdk';
import { wecomSidebarApi } from './wecom-sidebar.api';

export interface SingleChatCopilotViewProps {
  readonly externalUserId: string;
  readonly brief: SidebarSingleBriefDto;
  readonly mockMode?: boolean;
  readonly onRefreshBrief: () => void;
}

/** 企微侧边栏单聊副驾视图：紧凑客户档案 + 未入池轻提示 + 情景胶囊 + 双模 AI 帮回/改写 + 934 名片 + 一键推进与跨切窗 5 分钟撤回 */
export function SingleChatCopilotView({
  externalUserId,
  brief,
  mockMode = false,
  onRefreshBrief,
}: SingleChatCopilotViewProps) {
  const [aiMode, setAiMode] = useState<'REPLY' | 'POLISH'>('REPLY');
  const [inputText, setInputText] = useState('');
  const [activeCapsuleKey, setActiveCapsuleKey] = useState<string | undefined>(undefined);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<SidebarAiAssistResultDto | null>(null);
  const [filledIdx, setFilledIdx] = useState<number | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [lastProgress, setLastProgress] = useState<{
    readonly activityId: string;
    readonly label: string;
    readonly undoDeadlineIso: string;
  } | null>(null);
  const [wonModalOpen, setWonModalOpen] = useState(false);
  const [dealYuan, setDealYuan] = useState('');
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

  // P0-8：合并本地与服务端返回的可撤回动作，切换客户再切回不丢失 5 分钟撤回条
  const serverUndoable =
    brief.lastUndoableAction && new Date(brief.lastUndoableAction.expiresAt).getTime() > Date.now()
      ? {
          activityId: brief.lastUndoableAction.activityId,
          label: brief.lastUndoableAction.actionLabel,
          undoDeadlineIso: brief.lastUndoableAction.expiresAt,
        }
      : null;
  const activeUndoable = lastProgress ?? serverUndoable;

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
        mode: capsuleKey ? 'REPLY' : aiMode,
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
            mode: aiMode,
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
    extra?: { readonly dealAmountCents?: number },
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
        ...(action === 'SET_FOLLOW_UP'
          ? { nextFollowUpAt: new Date(Date.now() + 24 * 3600_000).toISOString() }
          : {}),
        ...(extra?.dealAmountCents !== undefined ? { dealAmountCents: extra.dealAmountCents } : {}),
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
          {brief.promisedOffer && (
            <Text size="label" tone="default">
              已承诺权益：{brief.promisedOffer}
            </Text>
          )}
          {brief.briefLines.length > 0 && (
            <div className="flex flex-col gap-1">
              {brief.briefLines.slice(0, 3).map((line, i) => (
                <Text key={i} as="p" size="label" tone="muted">
                  · {line}
                </Text>
              ))}
            </div>
          )}
          <SidebarCapsuleRow
            items={brief.corpTags.map((t) => ({ id: t.tagId, label: t.name, tone: 'gray' }))}
            emptyText="暂无企微客户标签"
          />
        </div>
      </SidebarBriefBanner>

      {!mockMode && brief.contact.leadId && brief.contact.displayName ? (
        <CommentSoftAttributionBanner
          leadId={brief.contact.leadId}
          customerName={brief.contact.displayName}
          canFollow
          onMerged={onRefreshBrief}
        />
      ) : null}

      {activeUndoable && (
        <InlineCallout tone="info">
          <div className="flex items-center justify-between gap-2">
            <Text size="label">{activeUndoable.label}（5 分钟内可撤回）</Text>
            <Button variant="ghost" size="sm" onClick={() => void handleUndo()}>
              撤回
            </Button>
          </div>
        </InlineCallout>
      )}

      {quotaExhausted ? (
        <InlineCallout tone="warn">
          <Text size="label">
            本月侧边栏 AI 助攻免费额度已用完（{brief.aiQuotaState.used}/{brief.aiQuotaState.limit}），
            {brief.aiQuotaState.canUpgradeHint ? '请前往工作台升级标准版解锁不限量助攻。' : '请联系店长或老板升级套餐。'}
          </Text>
        </InlineCallout>
      ) : quotaLow ? (
        <InlineCallout tone="info">
          <Text size="label">
            本月侧边栏 AI 助攻免费额度仅剩 <Text mono>{brief.aiQuotaState.remaining}</Text> 次。
          </Text>
        </InlineCallout>
      ) : null}

      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <Text size="body" weight="semibold">
              AI 聊单副驾
            </Text>
            <div className="flex items-center gap-1" role="group" aria-label="切换 AI 辅助模式">
              <Button
                variant={aiMode === 'REPLY' ? 'primary' : 'ghost'}
                size="sm"
                aria-pressed={aiMode === 'REPLY'}
                onClick={() => setAiMode('REPLY')}
              >
                AI 帮回
              </Button>
              <Button
                variant={aiMode === 'POLISH' ? 'primary' : 'ghost'}
                size="sm"
                aria-pressed={aiMode === 'POLISH'}
                onClick={() => setAiMode('POLISH')}
              >
                帮我改写
              </Button>
            </div>
          </div>

          {aiMode === 'REPLY' && brief.presetCapsules.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {brief.presetCapsules.map((cap) => (
                <Button
                  key={cap.key}
                  variant="secondary"
                  size="sm"
                  disabled={aiLoading || quotaExhausted}
                  onClick={() => void handleAiAssist(cap.key)}
                >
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
          <div className="flex items-center justify-between gap-2">
            <Button variant="secondary" size="sm" loading={mediaBusy} onClick={() => void handleSendBrandCard()}>
              发品牌名片
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={aiLoading}
              disabled={quotaExhausted}
              onClick={() => void handleAiAssist()}
            >
              {aiMode === 'REPLY' ? '生成合规回复' : '一键合规润色'}
            </Button>
          </div>
        </div>
      </Surface>

      {aiResult && (
        <div className="flex flex-col gap-2">
          {aiResult.candidates.map((cand, idx) => (
            <Surface key={`${cand.styleLabel}-${idx}`} tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge tone="blue">{cand.styleLabel}</StatusBadge>
                  <Button
                    variant={filledIdx === idx ? 'secondary' : 'primary'}
                    size="sm"
                    onClick={() => void handleSendCandidate(idx, cand.text)}
                  >
                    {filledIdx === idx ? '已填入发送框' : '填入发送框'}
                  </Button>
                </div>
                <Text as="p" size="label" className="whitespace-pre-wrap break-words">
                  {cand.text}
                </Text>
              </div>
            </Surface>
          ))}
        </div>
      )}

      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <div className="flex flex-col gap-2">
          <Text size="label" weight="semibold">
            一键推进商机
          </Text>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              loading={progressLoading}
              onClick={() => void handleProgress('SET_FOLLOW_UP')}
            >
              预约跟进
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={progressLoading}
              onClick={() => setWonModalOpen(true)}
            >
              {isWon ? '加成交' : '标记成交'}
            </Button>
            {!isWon && (
              <Button
                variant="ghost"
                size="sm"
                loading={progressLoading}
                onClick={() => void handleProgress('MARK_LOST')}
              >
                暂不考虑
              </Button>
            )}
          </div>
        </div>
      </Surface>

      <Modal
        open={wonModalOpen}
        onOpenChange={setWonModalOpen}
        title={isWon ? '追加成交金额' : '登记成交金额'}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setWonModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                const amount = Number(dealYuan);
                const cents = Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : undefined;
                if (isWon && !cents) {
                  toast.error('请输入大于 0 的追加成交金额');
                  return;
                }
                setWonModalOpen(false);
                setDealYuan('');
                void handleProgress(isWon ? 'APPEND_DEAL_AMOUNT' : 'MARK_WON', {
                  dealAmountCents: cents,
                });
              }}
            >
              {isWon ? '确认追加' : '确认成交'}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-2">
          <FormField
            label={isWon ? '本次追加成交金额（元）' : '本次成交金额（元，选填）'}
            description="将自动折算整数分回写线索转化报表，支持 5 分钟内撤回。"
          >
            {(field) => (
              <TextInput
                {...field}
                name="dealAmountYuan"
                type="number"
                inputMode="decimal"
                autoComplete="off"
                value={dealYuan}
                onChange={(e) => setDealYuan(e.target.value)}
                placeholder="例如：1980…"
              />
            )}
          </FormField>
        </div>
      </Modal>
    </div>
  );
}
