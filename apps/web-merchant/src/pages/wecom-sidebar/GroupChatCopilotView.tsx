import { useState } from 'react';
import type { SidebarAiAssistResultDto, WecomGroupHealthStatus } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  FormField,
  SidebarBriefBanner,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { openWecomUserProfile, sendWecomChatMessage } from './wecom-jssdk';
import { wecomSidebarApi, type SidebarGroupOverviewDto } from './wecom-sidebar.api';

const GROUP_HEALTH_LABELS: Readonly<Record<WecomGroupHealthStatus, string>> = {
  HEALTHY: '健康活跃',
  NEAR_FULL: '接近满员',
  URGENT_ROTATE: '末槽待换码',
  DORMANT: '连续沉寂',
};

export interface GroupChatCopilotViewProps {
  readonly chatId: string;
  readonly overview: SidebarGroupOverviewDto;
  readonly mockMode?: boolean;
}

/**
 * 企微侧边栏客户群副驾（340px 窄窗优化：面板内二级视图替代居中 Modal）：
 * - 展示近 7 天进退群与距上次群发天数；
 * - AI 群回复支持一键带入「沉淀好问答」；
 * - 严守防错发全群红线：高意向名单仅允许 openUserProfile 转私聊与纯剪贴板复制破冰。
 */
export function GroupChatCopilotView({ chatId, overview, mockMode = false }: GroupChatCopilotViewProps) {
  const [subView, setSubView] = useState<'main' | 'high_intent' | 'kb_submit'>('main');
  const [question, setQuestion] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<SidebarAiAssistResultDto | null>(null);
  const [copiedExtId, setCopiedExtId] = useState<string | null>(null);
  const [kbQuestion, setKbQuestion] = useState('');
  const [kbAnswer, setKbAnswer] = useState('');
  const [kbSaving, setKbSaving] = useState(false);

  const healthLabel = GROUP_HEALTH_LABELS[overview.group.healthStatus] ?? '健康活跃';

  const handleGroupAiAssist = async () => {
    const trimmed = question.trim();
    if (!trimmed) {
      toast.error('请输入群内客户提问内容');
      return;
    }
    setAiLoading(true);
    try {
      if (mockMode) {
        setAiResult({
          cached: false,
          candidates: [
            {
              styleLabel: '群内公开答复',
              text: '大家晚上好，本周末门店团购名额还剩最后 6 席，需要预留档期的朋友可以私聊群主备注「周末预约」。',
              compliancePassed: true,
            },
          ],
          quotaRemaining: 16,
        });
        return;
      }
      const res = await wecomSidebarApi.runGroupAiAssist({
        chatId,
        questionText: trimmed,
        idempotencyKey: `sb_grp_ai_${chatId}_${Date.now()}`,
      });
      setAiResult(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成群回复失败');
    } finally {
      setAiLoading(false);
    }
  };

  const handleSubmitKb = async () => {
    if (!kbQuestion.trim() || !kbAnswer.trim()) {
      toast.error('请填写客户高频问题与标准答复');
      return;
    }
    setKbSaving(true);
    try {
      if (!mockMode) {
        await wecomSidebarApi.submitGroupKbCandidate({
          chatId,
          question: kbQuestion.trim(),
          answer: kbAnswer.trim(),
          idempotencyKey: `sb_kb_${Date.now()}`,
        });
      }
      toast.success('已推荐至私域反哺池，待审核沉淀至知识库');
      setKbQuestion('');
      setKbAnswer('');
      setSubView('main');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '提交好问答失败');
    } finally {
      setKbSaving(false);
    }
  };

  const handleCopyIcebreaker = async (externalUserId: string, text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedExtId(externalUserId);
      toast.success('已复制私聊破冰话术，请点「去私聊」后粘贴发送');
    } catch {
      toast.error('复制失败，请手动长按复制');
    }
  };

  const handleOpenPrivateChat = async (externalUserId: string) => {
    const res = await openWecomUserProfile(externalUserId, { mockMode });
    if (res.ok) {
      toast.success(mockMode ? '演练模式：已唤起客户私聊资料卡' : '已打开客户资料卡，请发起单聊跟进');
    } else {
      toast.error('请在企微群成员列表点击该客户发起单聊');
    }
  };

  if (subView === 'high_intent') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => setSubView('main')}>
            <span aria-hidden="true">←</span> 返回群聊
          </Button>
          <Text size="body" weight="semibold">群内高意向客户（{overview.highIntentLeads.length}）</Text>
        </div>
        <Text size="label" tone="muted">
          为避免在群聊误发私密内容，请先复制破冰话术，再点「去私聊」发起 1v1 跟进。
        </Text>
        {overview.highIntentLeads.length === 0 ? (
          <EmptyState title="暂无识别到的高意向客户" description="客户在私域产生互动或建档后将自动汇总至此。" />
        ) : (
          overview.highIntentLeads.map((m) => (
            <Surface key={m.externalUserId} tone="plain" border="hairline" radius="md" padding="sm">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <Text size="body" weight="semibold" truncate>{m.customerName}</Text>
                    <Text size="label" tone="muted" truncate>
                      {m.followMemberName ? `顾问：${m.followMemberName}` : '待认领'}
                      {m.promisedOffer ? ` · 权益：${m.promisedOffer}` : ''}
                    </Text>
                    {m.summaryLines[0] && (
                      <Text as="p" size="label" tone="muted" truncate>{m.summaryLines[0]}</Text>
                    )}
                  </div>
                  {m.intentLevel && <StatusBadge tone="orange">{m.intentLevel} 级</StatusBadge>}
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  <Button variant="ghost" size="sm" onClick={() => void handleCopyIcebreaker(m.externalUserId, m.icebreakerCopy)}>
                    {copiedExtId === m.externalUserId ? '已复制话术' : '复制破冰话术'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => void handleOpenPrivateChat(m.externalUserId)}>
                    去私聊
                  </Button>
                </div>
              </div>
            </Surface>
          ))
        )}
      </div>
    );
  }

  if (subView === 'kb_submit') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => setSubView('main')}>
            <span aria-hidden="true">←</span> 返回群聊
          </Button>
          <Text size="body" weight="semibold">推荐好问答至知识库</Text>
        </div>
        <FormField label="客户高频问题">
          {(field) => (
            <TextInput
              {...field}
              name="kbQuestion"
              autoComplete="off"
              value={kbQuestion}
              onChange={(e) => setKbQuestion(e.target.value)}
              placeholder="例如：洗牙含不含抛光？…"
            />
          )}
        </FormField>
        <FormField label="推荐标准答复">
          {(field) => (
            <Textarea
              {...field}
              name="kbAnswer"
              value={kbAnswer}
              onChange={(e) => setKbAnswer(e.target.value)}
              rows={4}
              placeholder="请输入推荐给门店复用的标准答复内容…"
            />
          )}
        </FormField>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => setSubView('main')}>取消</Button>
          <Button variant="primary" size="sm" loading={kbSaving} onClick={() => void handleSubmitKb()}>
            提交推荐
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <SidebarBriefBanner
        title={overview.group.name}
        subtitle={`群主 ${overview.group.ownerName} · 成员 ${overview.group.memberCount}/${overview.group.capacity} 人`}
        badgeLabel={healthLabel}
        badgeTone={overview.group.healthStatus === 'HEALTHY' ? 'green' : 'orange'}
      >
        <div className="flex flex-col gap-1.5">
          <Text size="label" tone="muted" mono>
            近 7 天入群 +{overview.group.joins7d} / 退群 -{overview.group.leaves7d}
            {overview.group.daysSinceLastBroadcast !== null ? ` · 距上次群发 ${overview.group.daysSinceLastBroadcast} 天` : ''}
          </Text>
          <div className="flex items-center justify-between gap-2">
            <Text size="label" tone="muted">
              群内高意向客户：<Text mono>{overview.highIntentLeads.length}</Text> 位
            </Text>
            <Button variant="secondary" size="sm" onClick={() => setSubView('high_intent')}>
              查看高意向名单
            </Button>
          </div>
        </div>
      </SidebarBriefBanner>

      <Surface tone="plain" border="hairline" radius="lg" padding="md">
        <div className="flex flex-col gap-2.5">
          <Text size="body" weight="semibold">群聊 AI 帮回</Text>
          <Textarea
            name="groupQuestion"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            rows={3}
            aria-label="群内客户提问"
            placeholder="粘贴群里客户关心的问题，生成适合公开回复的合规文案…"
          />
          <div className="flex items-center justify-between gap-2">
            <div>
              {overview.canSubmitKbCandidate && (
                <Button variant="ghost" size="sm" onClick={() => setSubView('kb_submit')}>
                  沉淀好问答
                </Button>
              )}
            </div>
            <Button variant="primary" size="sm" loading={aiLoading} onClick={() => void handleGroupAiAssist()}>
              生成群回复
            </Button>
          </div>
        </div>
      </Surface>

      {aiResult && (
        <div className="flex flex-col gap-2" aria-live="polite">
          {aiResult.candidates.map((cand, idx) => (
            <Surface key={`${cand.styleLabel}-${idx}`} tone="plain" border="hairline" radius="lg" padding="md">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge tone="blue">{cand.styleLabel}</StatusBadge>
                  <div className="flex items-center gap-1">
                    {overview.canSubmitKbCandidate && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setKbQuestion(question.trim());
                          setKbAnswer(cand.text);
                          setSubView('kb_submit');
                        }}
                      >
                        沉淀问答
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={async () => {
                        await sendWecomChatMessage({ msgtype: 'text', text: { content: cand.text } }, { mockMode });
                        toast.success('已填入当前群聊发送框');
                      }}
                    >
                      填入发送框
                    </Button>
                  </div>
                </div>
                <Text as="p" size="label" className="whitespace-pre-wrap break-words">{cand.text}</Text>
              </div>
            </Surface>
          ))}
        </div>
      )}
    </div>
  );
}
