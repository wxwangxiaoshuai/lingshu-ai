import { useState } from 'react';
import { Copy, Sparkles } from 'lucide-react';
import {
  COMPLIANCE_DECISION_LABELS,
  COMPLIANCE_REWRITE_MODE_LABELS,
  COMPLIANCE_REWRITE_MODES,
  COMPLIANCE_REWRITE_PROVIDER_LABELS,
  COMPLIANCE_SEVERITY_LABELS,
  type ComplianceCheckResult,
  type ComplianceHit,
  type ComplianceRewriteMode,
  type ComplianceRewriteResult,
  type RewriteChangeSummary,
  type RewriteFeedbackAction,
} from '@lingshu/shared';
import {
  Button,
  Card,
  Divider,
  EmptyState,
  Heading,
  InlineCallout,
  SegmentedControl,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  TextMark,
  toast,
} from '@lingshu/ui';
import { buildHighlightSegments, resolveFieldTextByPath } from './highlight-segments';

const REWRITE_MODE_OPTIONS = COMPLIANCE_REWRITE_MODES.map((m) => ({
  value: m,
  label: COMPLIANCE_REWRITE_MODE_LABELS[m],
}));

const FIELD_PATH_LABELS: Readonly<Record<string, string>> = {
  text: '正文内容',
  title: '标题',
  body: '正文',
};

function formatFieldPathLabel(path: string): string {
  if (FIELD_PATH_LABELS[path]) return FIELD_PATH_LABELS[path]!;
  const tagMatch = /^tags\[(\d+)\]$/.exec(path);
  if (tagMatch) return `标签 #${Number(tagMatch[1]) + 1}`;
  return path;
}

function copyToClipboard(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    void navigator.clipboard.writeText(text).then(
      () => toast.success('已复制文案到剪贴板'),
      () => toast.error('复制失败，请手动选中复制'),
    );
  }
}

export interface PlaygroundResultPanelProps {
  readonly inputSnapshot: {
    readonly text?: string;
    readonly fields?: Record<string, string | readonly string[]>;
  } | null;
  readonly checkResult: ComplianceCheckResult | null;
  readonly rewriteMode: ComplianceRewriteMode;
  readonly onRewriteModeChange: (mode: ComplianceRewriteMode) => void;
  readonly rewriting: boolean;
  readonly rewriteError?: string | null;
  readonly onRunRewrite: () => Promise<void>;
  readonly rewriteResult: ComplianceRewriteResult | null;
  readonly feedbackMap: ReadonlyMap<string, RewriteFeedbackAction>;
  readonly onSubmitFeedback: (
    change: RewriteChangeSummary,
    action: RewriteFeedbackAction,
    manualReplacement?: string,
  ) => Promise<void>;
}

export function PlaygroundResultPanel({
  inputSnapshot,
  checkResult,
  rewriteMode,
  onRewriteModeChange,
  rewriting,
  rewriteError,
  onRunRewrite,
  rewriteResult,
  feedbackMap,
  onSubmitFeedback,
}: PlaygroundResultPanelProps) {
  const [selectedHitKey, setSelectedHitKey] = useState<string | null>(null);
  const [manualDraftKey, setManualDraftKey] = useState<string | null>(null);
  const [manualText, setManualText] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);

  if (!checkResult || !inputSnapshot) {
    return (
      <Card padding="lg">
        <EmptyState
          title="等待开始检测"
          description="在左侧输入营销文案或选择投放渠道，点击「开始合规检测」即可实时排查违禁词并试跑改写。"
        />
      </Card>
    );
  }

  const allHits: Array<{ key: string; fieldPath: string; hit: ComplianceHit }> = [];
  for (const f of checkResult.fields) {
    f.hits.forEach((hit, idx) => {
      allHits.push({ key: `${f.fieldPath}:${idx}`, fieldPath: f.fieldPath, hit });
    });
  }
  const activeHit = allHits.find((h) => h.key === selectedHitKey) ?? allHits[0] ?? null;
  const fieldHitCount = checkResult.fields.reduce((sum, field) => sum + field.hits.length, 0);
  const scheduleBlocked = Boolean(checkResult.scheduleCheck && !checkResult.scheduleCheck.allowed);
  const canRewrite = fieldHitCount > 0 || rewriteMode === 'full_polish';

  const rewrittenDisplayText = rewriteResult?.rewrittenText
    ? rewriteResult.rewrittenText
    : rewriteResult?.rewrittenFields
      ? Object.entries(rewriteResult.rewrittenFields)
          .map(([k, v]) => `${formatFieldPathLabel(k)}：${Array.isArray(v) ? v.join(' / ') : v}`)
          .join('\n')
      : '';

  const handleFeedback = async (
    key: string,
    change: RewriteChangeSummary,
    action: RewriteFeedbackAction,
  ) => {
    if (action === 'MANUAL_EDITED') {
      const trimmed = manualText.trim();
      if (trimmed.length < 1 || trimmed.length > 64) {
        setManualError('自定义替换词须为 1–64 字');
        return;
      }
      setManualError(null);
      setSubmittingKey(key);
      try {
        await onSubmitFeedback(change, action, trimmed);
        setManualDraftKey(null);
        setManualText('');
      } finally {
        setSubmittingKey(null);
      }
      return;
    }

    setSubmittingKey(key);
    try {
      await onSubmitFeedback(change, action);
    } finally {
      setSubmittingKey(null);
    }
  };

  return (
    <Card padding="lg" className="space-y-5">
      <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Heading level={3} size="section">
            检测诊断结果
          </Heading>
          <StatusBadge
            tone={
              checkResult.decision === 'PASS'
                ? 'green'
                : checkResult.decision === 'WARN'
                  ? 'orange'
                  : 'red'
            }
          >
            {COMPLIANCE_DECISION_LABELS[checkResult.decision]}
          </StatusBadge>
        </div>
        <div className="flex items-center gap-2">
          <Tag tone={checkResult.blockCount > 0 ? 'red' : 'gray'}>
            拦截 <Text mono>{checkResult.blockCount}</Text>
          </Tag>
          <Tag tone={checkResult.warnCount > 0 ? 'orange' : 'gray'}>
            预警 <Text mono>{checkResult.warnCount}</Text>
          </Tag>
        </div>
      </div>

      {checkResult.scheduleCheck ? (
        <InlineCallout tone={checkResult.scheduleCheck.allowed ? 'info' : 'error'}>
          {checkResult.scheduleCheck.allowed ? '触达时段校验通过：' : '计划触达时段越界：'}
          {checkResult.scheduleCheck.reason ?? '当前计划时间处于企业允许的东八区触达窗口内。'}
        </InlineCallout>
      ) : null}

      {scheduleBlocked && fieldHitCount === 0 ? (
        <InlineCallout tone="warn">
          这条拦截来自发送时间，改写文案不会解除它。请把计划触达时间改到允许时段内。
        </InlineCallout>
      ) : null}

      {checkResult.aiDisclosureCheck ? (
        <InlineCallout
          tone={
            checkResult.aiDisclosureCheck.decision === 'PASS'
              ? 'info'
              : checkResult.aiDisclosureCheck.decision === 'WARN'
                ? 'warn'
                : 'error'
          }
        >
          {checkResult.aiDisclosureCheck.decision === 'PASS'
            ? 'AI 标识校验通过：'
            : 'AI 标识未满足法定要求：'}
          {checkResult.aiDisclosureCheck.reason ??
            checkResult.aiDisclosureCheck.standardDisclosureText ??
            '当前场景符合平台 AI 标识规范。'}
        </InlineCallout>
      ) : null}

      <div className="space-y-3">
        <Text size="label" tone="muted">
          原文命中高亮（点击高亮词查看法规依据与建议替换词）
        </Text>
        {checkResult.fields.map((field) => {
          const sourceText = resolveFieldTextByPath(inputSnapshot, field.fieldPath);
          const segments = buildHighlightSegments(sourceText, field.hits);
          return (
            <Surface
              key={field.fieldPath}
              tone="subtle"
              border="hairline"
              radius="md"
              padding="sm"
              className="space-y-1.5"
            >
              <Text as="div" size="label" tone="muted" weight="medium">
                {formatFieldPathLabel(field.fieldPath)}
              </Text>
              <div className="whitespace-pre-wrap break-words leading-relaxed">
                {segments.map((seg) =>
                  seg.hit !== undefined && seg.hitIndex !== undefined ? (
                    <TextMark
                      key={seg.key}
                      tone={seg.hit.severity === 'BLOCK' ? 'danger' : 'warning'}
                      active={activeHit?.key === `${field.fieldPath}:${seg.hitIndex}`}
                      title={`${COMPLIANCE_SEVERITY_LABELS[seg.hit.severity]}：${seg.hit.category}`}
                      onClick={() => setSelectedHitKey(`${field.fieldPath}:${seg.hitIndex}`)}
                    >
                      {seg.text}
                    </TextMark>
                  ) : (
                    <Text key={seg.key} size="body">
                      {seg.text}
                    </Text>
                  ),
                )}
              </div>
            </Surface>
          );
        })}
      </div>

      {activeHit ? (
        <Surface tone="plain" border="hairline" radius="md" padding="sm" className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={activeHit.hit.severity === 'BLOCK' ? 'red' : 'orange'}>
              {COMPLIANCE_SEVERITY_LABELS[activeHit.hit.severity]}
            </StatusBadge>
            <Text size="body" weight="medium">
              {activeHit.hit.word}
            </Text>
            <Tag tone="gray">{activeHit.hit.category}</Tag>
          </div>
          <Text as="p" size="label" tone="muted">
            法规依据：{activeHit.hit.legalBasis}
          </Text>
          <Text as="p" size="label">
            建议替换词：{activeHit.hit.suggestedReplacement ?? '暂无静态建议，可使用一键改写生成'}
          </Text>
        </Surface>
      ) : null}

      <Divider />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="合规改写模式"
          value={rewriteMode}
          onValueChange={onRewriteModeChange}
          options={REWRITE_MODE_OPTIONS}
        />
        <div className="flex items-center gap-2">
          {fieldHitCount === 0 && inputSnapshot.text ? (
            <Button
              variant="secondary"
              onClick={() => copyToClipboard(inputSnapshot.text!)}
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              复制原文
            </Button>
          ) : null}
          <Button
            variant="ai"
            disabled={!canRewrite}
            loading={rewriting}
            onClick={() => void onRunRewrite()}
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            一键合规改写
          </Button>
        </div>
      </div>

      {rewriteError ? <InlineCallout tone="error">{rewriteError}</InlineCallout> : null}

      {rewriteResult ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Text size="body" weight="medium">
                改写后文案
              </Text>
              <Tag tone="blue">{COMPLIANCE_REWRITE_PROVIDER_LABELS[rewriteResult.providerMode]}</Tag>
              <StatusBadge
                tone={rewriteResult.providerMode === 'none' ? 'gray' : rewriteResult.passed ? 'green' : 'orange'}
              >
                {rewriteResult.providerMode === 'none'
                  ? '未改写'
                  : rewriteResult.passed
                    ? '复检通过'
                    : '仍有残留风险'}
              </StatusBadge>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => copyToClipboard(rewrittenDisplayText)}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              一键复制
            </Button>
          </div>

          {rewriteResult.providerMode === 'none' ? (
            <InlineCallout tone="info">
              文案没有需要替换的敏感词，因此没有调用改写模型。选择「全文深度润色」会请模型润色整段文案。
            </InlineCallout>
          ) : null}

          <Surface tone="subtle" border="hairline" radius="md" padding="sm">
            <Text as="p" size="body" className="whitespace-pre-wrap break-words">
              {rewrittenDisplayText}
            </Text>
          </Surface>

          {rewriteResult.changes.length > 0 ? (
            <div className="space-y-2">
              <Text size="label" tone="muted">
                逐条替换明细（您的反馈将沉淀至企业专属改写记忆，加速后续零成本静态替换）
              </Text>
              {rewriteResult.changes.map((chg, idx) => {
                const key = `${chg.fieldPath}:${chg.normalizedWord}:${chg.replacement}:${idx}`;
                const doneAction = feedbackMap.get(key);
                const isManualOpen = manualDraftKey === key;
                return (
                  <Surface
                    key={key}
                    tone="plain"
                    border="hairline"
                    radius="md"
                    padding="sm"
                    className="space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Tag tone="red">{chg.originalWord}</Tag>
                        <Text size="label" tone="muted">
                          →
                        </Text>
                        <Tag tone="green">{chg.replacement}</Tag>
                        <Tag tone="gray">{COMPLIANCE_REWRITE_PROVIDER_LABELS[chg.provider]}</Tag>
                      </div>

                      {doneAction ? (
                        <StatusBadge tone="green">已反馈</StatusBadge>
                      ) : (
                        <div className="flex items-center gap-1">
                          <Button
                            variant="text"
                            size="sm"
                            loading={submittingKey === key}
                            onClick={() => void handleFeedback(key, chg, 'ACCEPTED')}
                          >
                            采纳
                          </Button>
                          <Button
                            variant="text"
                            size="sm"
                            loading={submittingKey === key}
                            onClick={() => void handleFeedback(key, chg, 'REJECTED')}
                          >
                            不合适
                          </Button>
                          <Button
                            variant="text"
                            size="sm"
                            onClick={() => {
                              setManualDraftKey(isManualOpen ? null : key);
                              setManualText(chg.replacement);
                              setManualError(null);
                            }}
                          >
                            手动修改
                          </Button>
                        </div>
                      )}
                    </div>

                    {isManualOpen && !doneAction ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2">
                          <TextInput
                            aria-label="自定义替换词"
                            placeholder="输入 1–64 字企业偏好替换词"
                            value={manualText}
                            onChange={(e) => setManualText(e.target.value)}
                          />
                          <Button
                            variant="primary"
                            size="sm"
                            loading={submittingKey === key}
                            onClick={() => void handleFeedback(key, chg, 'MANUAL_EDITED')}
                          >
                            提交反馈
                          </Button>
                        </div>
                        {manualError ? (
                          <Text size="label" tone="danger">
                            {manualError}
                          </Text>
                        ) : null}
                      </div>
                    ) : null}
                  </Surface>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
