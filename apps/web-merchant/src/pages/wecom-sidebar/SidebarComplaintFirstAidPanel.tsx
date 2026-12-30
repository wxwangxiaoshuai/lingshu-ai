import { useState } from 'react';
import {
  LEGAL_COPY,
  WECOM_COMPLAINT_SCENES,
  WECOM_COMPLAINT_SCENE_LABELS,
  type SidebarComplaintFirstAidResultDto,
  type StoreId,
  type WecomComplaintScene,
} from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { AlertTriangle, ShieldAlert, Sparkles } from 'lucide-react';
import { sendWecomChatMessage } from './wecom-jssdk';
import { wecomSidebarApi } from './wecom-sidebar.api';

/** 前端断网/异常时的本地兜底防线（保证 340px 侧边栏 100% 永不白屏） */
const CLIENT_FALLBACK: SidebarComplaintFirstAidResultDto = {
  degraded: true,
  degradedNotice: LEGAL_COPY.SIDEBAR_DEGRADED_NOTICE,
  forbiddenPhrases: [
    '千万别在文字里承认“产品有问题/过期/我们违约/赔钱私了”',
    '千万别说“概不退换”“随便你去投诉”刺激升级',
  ],
  safeScripts: [
    {
      styleLabel: '稳妥降温版',
      text: '您好，非常理解您的心情，请您先别着急。您反馈的情况我已记录，麻烦先发一下订单凭证，我们马上安排负责人为您仔细核实处理。',
      compliancePassed: true,
    },
    {
      styleLabel: '转线下核实版',
      text: '为了更快帮您妥善解决，请问您现在方便接听门店负责人的电话沟通吗？我们第一时间为您跟进。',
      compliancePassed: true,
    },
  ],
  evidenceTips: [
    '截图保存完整聊天记录与消费核销凭证，切勿撤回或删改',
    '如遇严重威胁请立刻点击下方「一键上报老板并留档」',
  ],
  disclaimer: LEGAL_COPY.DISCLAIMER_INLINE,
  quotaRemaining: null,
};

export interface SidebarComplaintFirstAidPanelProps {
  readonly externalUserId: string;
  readonly storeId: StoreId | null;
  readonly quotaExhausted: boolean;
  readonly mockMode?: boolean;
}

/** Feature 903：927 企微侧边栏（340px）单聊副驾第 3 模式「客诉急救」 */
export function SidebarComplaintFirstAidPanel({
  externalUserId,
  storeId,
  quotaExhausted,
  mockMode = false,
}: SidebarComplaintFirstAidPanelProps) {
  const [scene, setScene] = useState<WecomComplaintScene>('THREAT_12315');
  const [customerMessage, setCustomerMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SidebarComplaintFirstAidResultDto | null>(null);
  const [filledIdx, setFilledIdx] = useState<number | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [escalated, setEscalated] = useState(false);

  const handleGenerate = async () => {
    if (quotaExhausted) {
      toast.error('本月侧边栏 AI 助攻免费额度已用完，请联系老板升级套餐');
      return;
    }
    const trimmed = customerMessage.trim();
    if (!trimmed) {
      toast.error('请先粘贴或输入顾客原话');
      return;
    }
    setLoading(true);
    setFilledIdx(null);
    setEscalated(false);
    try {
      if (mockMode) {
        setResult({ ...CLIENT_FALLBACK, degraded: false, degradedNotice: undefined });
        return;
      }
      const res = await wecomSidebarApi.runSingleComplaintFirstAid({
        externalUserId,
        ...(storeId ? { storeId } : {}),
        scene,
        customerMessage: trimmed,
        idempotencyKey: `sb_aid_${externalUserId}_${Date.now()}`,
      });
      setResult(res);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED' || code === 'BILLING_INSUFFICIENT_CREDITS') {
        toast.error(err instanceof Error ? err.message : LEGAL_COPY.INSUFFICIENT_CREDITS);
      } else {
        setResult(CLIENT_FALLBACK);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleFillScript = async (idx: number, text: string) => {
    const sent = await sendWecomChatMessage({ msgtype: 'text', text: { content: text } }, { mockMode });
    if (sent.ok) {
      setFilledIdx(idx);
      toast.success(sent.via === 'clipboard' ? '已复制话术，请核对后粘贴发送' : '已填入发送框（未自动发送）');
    } else {
      toast.error('填入发送框失败，请手动复制话术');
    }
  };

  const handleEscalate = async () => {
    const trimmed = customerMessage.trim();
    if (!trimmed) return;
    setEscalating(true);
    try {
      if (!mockMode) {
        const res = await wecomSidebarApi.escalateSingleComplaint({
          externalUserId,
          ...(storeId ? { storeId } : {}),
          scene,
          customerMessage: trimmed,
          firstAidPayload: result
            ? {
                forbiddenPhrases: [...result.forbiddenPhrases],
                safeScripts: [...result.safeScripts],
                evidenceTips: [...result.evidenceTips],
                degraded: result.degraded,
              }
            : undefined,
        });
        toast.success(res.message);
      } else {
        toast.success(LEGAL_COPY.SIDEBAR_ESCALATE_SUCCESS);
      }
      setEscalated(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '上报老板失败，请稍后重试');
    } finally {
      setEscalating(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="选择客诉场景">
        {WECOM_COMPLAINT_SCENES.map((s) => (
          <Button
            key={s}
            variant={scene === s ? 'primary' : 'secondary'}
            size="sm"
            aria-pressed={scene === s}
            onClick={() => setScene(s)}
          >
            {WECOM_COMPLAINT_SCENE_LABELS[s]}
          </Button>
        ))}
      </div>

      <Textarea
        name="complaintCustomerMessage"
        value={customerMessage}
        onChange={(e) => setCustomerMessage(e.target.value)}
        rows={3}
        aria-label="顾客客诉原话"
        placeholder="粘贴顾客刚才发的投诉/威胁原话（如“不退钱我就打12315举报你们”）…"
      />

      <div className="flex items-center justify-between gap-2">
        <Text size="label" tone="muted">复用侧边栏日额度，不另扣法务积分</Text>
        <Button
          variant="primary"
          size="sm"
          loading={loading}
          disabled={quotaExhausted}
          onClick={() => void handleGenerate()}
        >
          <Sparkles size={14} aria-hidden="true" />
          生成急救方案
        </Button>
      </div>

      {result && (
        <div className="flex flex-col gap-2.5" aria-live="polite">
          {result.degraded && result.degradedNotice && (
            <InlineCallout tone="warn">
              <Text size="label">{result.degradedNotice}</Text>
            </InlineCallout>
          )}

          <InlineCallout tone="error">
            <div className="flex flex-col gap-1">
              <div className="flex items-center gap-1.5">
                <ShieldAlert size={14} aria-hidden="true" />
                <Text size="label" weight="semibold">{LEGAL_COPY.SIDEBAR_FORBIDDEN_TITLE}</Text>
              </div>
              {result.forbiddenPhrases.map((phrase, i) => (
                <Text key={i} as="p" size="label">· {phrase}</Text>
              ))}
            </div>
          </InlineCallout>

          <div className="flex flex-col gap-2">
            {result.safeScripts.map((script, idx) => (
              <Surface key={`${script.styleLabel}-${idx}`} tone="plain" border="hairline" radius="lg" padding="md">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge tone="blue">{script.styleLabel}</StatusBadge>
                    <Button
                      variant={filledIdx === idx ? 'secondary' : 'primary'}
                      size="sm"
                      onClick={() => void handleFillScript(idx, script.text)}
                    >
                      {filledIdx === idx ? '已填入输入框' : '一键填入输入框'}
                    </Button>
                  </div>
                  <Text as="p" size="label" className="whitespace-pre-wrap break-words">
                    {script.text}
                  </Text>
                </div>
              </Surface>
            ))}
          </div>

          {result.evidenceTips.length > 0 && (
            <Surface tone="plain" border="hairline" radius="lg" padding="sm">
              <div className="flex flex-col gap-1">
                <Text size="label" weight="semibold">现场取证提醒</Text>
                {result.evidenceTips.map((tip, idx) => (
                  <Text key={idx} as="p" size="label" tone="muted">· {tip}</Text>
                ))}
              </div>
            </Surface>
          )}

          <Button
            variant="secondary"
            size="sm"
            loading={escalating}
            disabled={escalated}
            onClick={() => void handleEscalate()}
          >
            <AlertTriangle size={14} aria-hidden="true" />
            {escalated ? '已上报老板 · 10分钟内防重复' : '严重？一键上报老板并留档'}
          </Button>

          <Text size="label" tone="muted">{result.disclaimer}</Text>
        </div>
      )}
    </div>
  );
}
