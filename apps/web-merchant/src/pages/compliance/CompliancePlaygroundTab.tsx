import { useEffect, useState } from 'react';
import {
  COMPLIANCE_AI_SCENE_LABELS,
  COMPLIANCE_AI_SCENES,
  COMPLIANCE_CHANNEL_LABELS,
  COMPLIANCE_CHANNELS,
  COMPLIANCE_LIMITS,
  formatMinuteOfDay,
  type ComplianceAiScene,
  type ComplianceChannel,
  type ComplianceCheckResult,
  type ComplianceRewriteMode,
  type ComplianceRewriteResult,
  type RewriteChangeSummary,
  type RewriteFeedbackAction,
} from '@lingshu/shared';
import {
  Button,
  Card,
  FormField,
  Heading,
  SegmentedControl,
  SelectInput,
  Switch,
  Text,
  TextInput,
  Textarea,
  TimePicker,
  toast,
} from '@lingshu/ui';
import { handleMerchantApiError } from '../../api-client';
import { merchantComplianceApi } from '../../api/compliance-api';
import { timeToAsiaShanghaiTodayIso } from './datetime-helpers';
import { PlaygroundResultPanel } from './PlaygroundResultPanel';

type InputMode = 'text' | 'fields';

const CHANNEL_OPTIONS = COMPLIANCE_CHANNELS.map((c) => ({
  value: c,
  label: COMPLIANCE_CHANNEL_LABELS[c],
}));

const SCENE_OPTIONS = [
  { value: '__none__', label: '不指定场景' },
  ...COMPLIANCE_AI_SCENES.map((s) => ({
    value: s,
    label: COMPLIANCE_AI_SCENE_LABELS[s],
  })),
];

export function CompliancePlaygroundTab() {
  const [channel, setChannel] = useState<ComplianceChannel>('GENERAL');
  const [scene, setScene] = useState<string>('public_publish');
  const [aiDisclosureIncluded, setAiDisclosureIncluded] = useState(true);
  const [scheduledTime, setScheduledTime] = useState<string | null>(null);
  const [windowStart, setWindowStart] = useState<number>(COMPLIANCE_LIMITS.DEFAULT_REACH_START_MINUTE);
  const [windowEnd, setWindowEnd] = useState<number>(COMPLIANCE_LIMITS.DEFAULT_REACH_END_MINUTE);
  const [rewriteError, setRewriteError] = useState<string | null>(null);

  const [inputMode, setInputMode] = useState<InputMode>('text');
  const [textValue, setTextValue] = useState('');
  const [titleValue, setTitleValue] = useState('');
  const [bodyValue, setBodyValue] = useState('');
  const [tagsValue, setTagsValue] = useState('');

  const [checking, setChecking] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [rewriteMode, setRewriteMode] = useState<ComplianceRewriteMode>('auto');

  const [inputSnapshot, setInputSnapshot] = useState<{
    text?: string;
    fields?: Record<string, string | readonly string[]>;
  } | null>(null);
  const [checkResult, setCheckResult] = useState<ComplianceCheckResult | null>(null);
  const [rewriteResult, setRewriteResult] = useState<ComplianceRewriteResult | null>(null);
  const [feedbackMap, setFeedbackMap] = useState<Map<string, RewriteFeedbackAction>>(
    () => new Map(),
  );
  const [formError, setFormError] = useState<string | null>(null);

  const buildPayloadContent = (): {
    text?: string;
    fields?: Record<string, string | string[]>;
  } | null => {
    if (inputMode === 'text') {
      if (!textValue.trim()) return null;
      return { text: textValue };
    }
    const fields: Record<string, string | string[]> = {};
    if (titleValue.trim()) fields.title = titleValue;
    if (bodyValue.trim()) fields.body = bodyValue;
    const tags = tagsValue
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tags.length > 0) fields.tags = tags;
    return Object.keys(fields).length > 0 ? { fields } : null;
  };

  useEffect(() => {
    let cancelled = false;
    void merchantComplianceApi.getPolicy().then(
      (policy) => {
        if (cancelled) return;
        setWindowStart(policy.reachStartMinute);
        setWindowEnd(policy.reachEndMinute);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCheck = async () => {
    const content = buildPayloadContent();
    if (!content) {
      setFormError('请输入待检测的文案内容');
      return;
    }
    let scheduledAtIso: string | undefined;
    if (scheduledTime) {
      const matched = /^(\d{2}):(\d{2})$/.exec(scheduledTime);
      if (!matched) {
        setFormError('请选择有效的触达时间');
        return;
      }
      scheduledAtIso = timeToAsiaShanghaiTodayIso(matched[1]!, matched[2]!);
    }

    setFormError(null);
    setChecking(true);
    setRewriteResult(null);
    setFeedbackMap(new Map());
    try {
      const res = await merchantComplianceApi.check({
        ...content,
        channel,
        scene: scene === '__none__' ? undefined : (scene as ComplianceAiScene),
        aiDisclosureIncluded: scene === '__none__' ? undefined : aiDisclosureIncluded,
        scheduledAt: scheduledAtIso,
      });
      setInputSnapshot(content);
      setCheckResult(res);
    } catch (err) {
      handleMerchantApiError(err);
    } finally {
      setChecking(false);
    }
  };

  const handleRewrite = async () => {
    if (!inputSnapshot) return;
    setRewriting(true);
    setRewriteError(null);
    setFeedbackMap(new Map());
    try {
      const fieldsPayload: Record<string, string | string[]> | undefined = inputSnapshot.fields
        ? Object.fromEntries(
            Object.entries(inputSnapshot.fields).map(([k, v]) => [
              k,
              typeof v === 'string' ? v : [...v],
            ]),
          )
        : undefined;
      const res = await merchantComplianceApi.rewrite({
        text: inputSnapshot.text,
        fields: fieldsPayload,
        channel,
        mode: rewriteMode,
      });
      setRewriteResult(res);
    } catch (err) {
      setRewriteError(err instanceof Error ? err.message : '改写没有完成，请稍后重试');
    } finally {
      setRewriting(false);
    }
  };

  const handleFeedback = async (
    change: RewriteChangeSummary,
    action: RewriteFeedbackAction,
    manualReplacement?: string,
  ) => {
    const idx = rewriteResult?.changes.indexOf(change) ?? 0;
    const key = `${change.fieldPath}:${change.normalizedWord}:${change.replacement}:${idx}`;
    try {
      await merchantComplianceApi.submitFeedback({
        normalizedWord: change.normalizedWord,
        candidateReplacement: change.replacement,
        action,
        ...(manualReplacement ? { manualReplacement } : {}),
      });
      setFeedbackMap((prev) => {
        const next = new Map(prev);
        next.set(key, action);
        return next;
      });
      toast.success('已同步至企业改写记忆');
    } catch (err) {
      handleMerchantApiError(err);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card padding="lg" className="space-y-4">
        <div className="space-y-1">
          <Heading level={3} size="section">
            文案与投放上下文
          </Heading>
          <Text as="p" size="label" tone="muted">
            输入营销文案并选择投放渠道与场景，实时联动平台三层词库与企业黑白名单。
          </Text>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField label="投放渠道">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="投放渠道"
                value={channel}
                onValueChange={(v) => setChannel(v as ComplianceChannel)}
                options={CHANNEL_OPTIONS}
              />
            )}
          </FormField>

          <FormField label="AI 标识场景（可选）">
            {(c) => (
              <SelectInput
                id={c.id}
                aria-label="AI 标识场景"
                value={scene}
                onValueChange={setScene}
                options={SCENE_OPTIONS}
              />
            )}
          </FormField>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField
            label="计划触达时间（可选，东八区）"
            description={`留空则不校验发送时间。当前允许 ${formatMinuteOfDay(windowStart)}–${formatMinuteOfDay(windowEnd)}。`}
          >
            {() => (
              <TimePicker
                value={scheduledTime}
                onChange={setScheduledTime}
                minMinute={windowStart}
                maxMinute={windowEnd}
                ariaLabel="计划触达时间"
              />
            )}
          </FormField>

          <div className="flex items-end pb-2">
            <Switch
              checked={aiDisclosureIncluded}
              disabled={scene === '__none__'}
              onCheckedChange={setAiDisclosureIncluded}
              label="文案/开场白已包含 AI 辅助标识"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <Text size="label" tone="muted">
            输入模式
          </Text>
          <SegmentedControl
            aria-label="待检文案输入模式"
            value={inputMode}
            onValueChange={setInputMode}
            options={[
              { value: 'text', label: '纯文本' },
              { value: 'fields', label: '多字段（标题/正文/标签）' },
            ]}
          />
        </div>

        {inputMode === 'text' ? (
          <FormField label="待检测文案" error={formError ?? undefined}>
            {(c) => (
              <Textarea
                {...c}
                rows={7}
                placeholder="粘贴待发布或外呼的营销文案，例如：本店全网第一口碑好店，限时特惠！"
                value={textValue}
                onChange={(e) => setTextValue(e.target.value)}
              />
            )}
          </FormField>
        ) : (
          <div className="space-y-3">
            <FormField label="标题" error={formError ?? undefined}>
              {(c) => (
                <TextInput
                  {...c}
                  placeholder="例如：春季新品全网第一推荐"
                  value={titleValue}
                  onChange={(e) => setTitleValue(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="正文">
              {(c) => (
                <Textarea
                  {...c}
                  rows={4}
                  placeholder="输入图文或短视频脚本正文"
                  value={bodyValue}
                  onChange={(e) => setBodyValue(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="话题标签（逗号或换行分隔）">
              {(c) => (
                <TextInput
                  {...c}
                  placeholder="例如：春日焕新, 美白淡斑"
                  value={tagsValue}
                  onChange={(e) => setTagsValue(e.target.value)}
                />
              )}
            </FormField>
          </div>
        )}

        <div className="flex justify-end pt-1">
          <Button variant="primary" loading={checking} onClick={() => void handleCheck()}>
            开始合规检测
          </Button>
        </div>
      </Card>

      <PlaygroundResultPanel
        inputSnapshot={inputSnapshot}
        checkResult={checkResult}
        rewriteMode={rewriteMode}
        onRewriteModeChange={setRewriteMode}
        rewriting={rewriting}
        rewriteError={rewriteError}
        onRunRewrite={handleRewrite}
        rewriteResult={rewriteResult}
        feedbackMap={feedbackMap}
        onSubmitFeedback={handleFeedback}
      />
    </div>
  );
}
