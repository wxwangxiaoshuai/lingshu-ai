import { useEffect, useMemo, useState } from 'react';
import {
  LEGAL_COPY,
  validateTemplateHardRules,
  type LegalTemplateDraftDto,
  type LegalTemplateMetaDto,
  type TemplateClauseBlock,
} from '@lingshu/shared';
import {
  Button,
  Heading,
  InlineCallout,
  Modal,
  SelectInput,
  StatusBadge,
  Surface,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
} from '@lingshu/ui';
import { BookCheck, Download, Sparkles } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';

export interface TemplateDraftModalProps {
  readonly template: LegalTemplateMetaDto | null;
  readonly prefillVars?: Record<string, string>;
  readonly onClose: () => void;
  readonly onLedgerCreated?: (ledgerId: string) => void;
}

/** 903 15 套高频模板居中双栏问答起草弹窗（左 42% 问答表单 + 右 58% 纸感实时预览 + 法定硬红线校验 + 微调重导） */
export function TemplateDraftModal({
  template,
  prefillVars,
  onClose,
  onLedgerCreated,
}: TemplateDraftModalProps) {
  const [vars, setVars] = useState<Record<string, string>>({});
  const [useAiCustom, setUseAiCustom] = useState(false);
  const [specialRequirement, setSpecialRequirement] = useState('');
  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [converting, setConverting] = useState(false);
  const [draft, setDraft] = useState<LegalTemplateDraftDto | null>(null);
  const [editableClauses, setEditableClauses] = useState<TemplateClauseBlock[]>([]);
  const [dirtyClauses, setDirtyClauses] = useState(false);

  useEffect(() => {
    if (!template) return;
    const init: Record<string, string> = {};
    for (const f of template.fields) {
      init[f.key] = prefillVars?.[f.key] ?? f.defaultValue ?? '';
    }
    setVars(init);
    setUseAiCustom(false);
    setSpecialRequirement('');
    setDraft(null);
    setEditableClauses([]);
    setDirtyClauses(false);
  }, [template, prefillVars]);

  const hardIssues = useMemo(
    () => (template ? validateTemplateHardRules(template.code, vars) : []),
    [template, vars],
  );
  const blockingIssues = hardIssues.filter((i) => i.severity === 'BLOCK');
  const warningIssues = hardIssues.filter((i) => i.severity === 'WARN');

  const livePreviewClauses = useMemo(() => {
    if (!template) return [];
    if (draft && editableClauses.length > 0) return editableClauses;
    return template.baseClauses.map((c) => {
      let body = c.body;
      for (const f of template.fields) {
        const val = vars[f.key]?.trim() || `【${f.label}】`;
        body = body.replaceAll(`{{${f.key}}}`, val);
      }
      return { ...c, body };
    });
  }, [template, vars, draft, editableClauses]);

  if (!template) return null;

  const handleGenerate = async () => {
    if (blockingIssues.length > 0) {
      toast.error(blockingIssues[0]!.message);
      return;
    }
    for (const f of template.fields) {
      if (f.required && !vars[f.key]?.trim()) {
        toast.error(`请先填写「${f.label}」`);
        return;
      }
    }
    setGenerating(true);
    try {
      const created = await merchantLegalApi.createTemplateDraft(template.code, {
        variables: vars,
        mode: useAiCustom ? 'AI_CUSTOM' : 'STANDARD',
        specialRequirement: useAiCustom ? specialRequirement.trim() || undefined : undefined,
        idempotencyKey: `tpl_${template.code}_${Date.now()}`,
      });
      setDraft(created);
      setEditableClauses([...created.renderedClauses]);
      setDirtyClauses(false);
      toast.success(
        useAiCustom
          ? `AI 定制合同已生成（消耗 ${created.chargedPoints} 积分），可在右侧微调后免费导出`
          : '标准合同已生成（0 积分），可直接导出 Word 或转入履约台账',
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '生成合同失败');
    } finally {
      setGenerating(false);
    }
  };

  const handleExportDocx = async () => {
    if (!draft) return;
    setExporting(true);
    try {
      if (dirtyClauses) {
        const saved = await merchantLegalApi.patchTemplateDraft(draft.id, {
          clauses: editableClauses,
        });
        setDraft(saved);
        setDirtyClauses(false);
      }
      const res = await merchantLegalApi.exportTemplateDraftDocx(draft.id);
      const a = document.createElement('a');
      a.href = res.downloadUrl;
      a.download = res.fileName;
      a.click();
      toast.success(`已导出 ${res.fileName}（0 积分）`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出 Word 失败');
    } finally {
      setExporting(false);
    }
  };

  const handleConvertToLedger = async () => {
    if (!draft) return;
    setConverting(true);
    try {
      const ledger = await merchantLegalApi.createLedger({
        sourceType: 'TEMPLATE_903',
        sourceDraftId: draft.id,
        title: draft.title,
        contractType: draft.contractType,
        counterpartyName:
          vars.partyB?.trim() || vars.employeeName?.trim() || vars.customerName?.trim() || '签约相对方',
        effectiveDate: vars.startDate?.trim() || null,
        expiryDate: vars.endDate?.trim() || null,
        autoRenew: false,
      });
      toast.success('已一键转入合同履约台账（0 积分），到期前将自动提醒');
      onLedgerCreated?.(ledger.id);
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '转入台账失败');
    } finally {
      setConverting(false);
    }
  };

  return (
    <Modal
      open={Boolean(template)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`起草：${template.name}`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {draft ? (
              <>
                <Button variant="secondary" loading={converting} onClick={() => void handleConvertToLedger()}>
                  <BookCheck size={14} aria-hidden="true" />
                  一键转入履约台账（0 分）
                </Button>
                <Button variant="primary" loading={exporting} onClick={() => void handleExportDocx()}>
                  <Download size={14} aria-hidden="true" />
                  {dirtyClauses ? '保存微调并导出 Word（0 分）' : '导出规范 Word（0 分）'}
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                loading={generating}
                disabled={blockingIssues.length > 0}
                onClick={() => void handleGenerate()}
              >
                {useAiCustom && <Sparkles size={14} aria-hidden="true" />}
                {useAiCustom ? 'AI 定制并生成合同' : '免费生成标准版合同（0 分）'}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* 左栏（42% -> 5/12）：5-8 项核心问答表单 + AI 定制开关 */}
        <div className="space-y-3 lg:col-span-5">
          <Text size="label" tone="muted">{template.pitfallSummary}</Text>

          {blockingIssues.map((issue, idx) => (
            <InlineCallout key={idx} tone="error">
              <Text size="label">{issue.message}</Text>
            </InlineCallout>
          ))}
          {warningIssues.map((issue, idx) => (
            <InlineCallout key={idx} tone="warn">
              <Text size="label">{issue.message}</Text>
            </InlineCallout>
          ))}

          <div className="space-y-2.5">
            {template.fields.map((field) => (
              <div key={field.key} className="space-y-1">
                <Text size="label" weight="medium">
                  {field.label}
                  {field.required ? ' *' : ''}
                </Text>
                {field.type === 'select' && field.options ? (
                  <SelectInput
                    aria-label={field.label}
                    value={vars[field.key] ?? ''}
                    onValueChange={(v) => setVars((prev) => ({ ...prev, [field.key]: v }))}
                    options={[...field.options]}
                  />
                ) : field.type === 'textarea' ? (
                  <Textarea
                    name={`tpl_${field.key}`}
                    aria-label={field.label}
                    rows={2}
                    value={vars[field.key] ?? ''}
                    onChange={(e) => setVars((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                  />
                ) : (
                  <TextInput
                    controlSize="md"
                    name={`tpl_${field.key}`}
                    aria-label={field.label}
                    autoComplete="off"
                    type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
                    value={vars[field.key] ?? ''}
                    onChange={(e) => setVars((prev) => ({ ...prev, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                  />
                )}
              </div>
            ))}
          </div>

          <Surface tone="plain" border="hairline" radius="md" padding="sm">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Text size="label" weight="semibold">结合企业法务底线并由 AI 定制补强</Text>
                <Switch
                  checked={useAiCustom}
                  onCheckedChange={(v) => {
                    setUseAiCustom(v);
                    setDraft(null);
                  }}
                  aria-label="开启 AI 定制补强"
                />
              </div>
              <Text size="label" tone="muted">{LEGAL_COPY.TEMPLATE_AI_CUSTOM_HINT}</Text>
              {useAiCustom && (
                <Textarea
                  name="tplSpecialRequirement"
                  aria-label="本次交易特殊要求"
                  rows={2}
                  value={specialRequirement}
                  onChange={(e) => setSpecialRequirement(e.target.value)}
                  placeholder="补充本次交易特殊要求（如：房东是二房东，需要加转租同意书约束）…"
                />
              )}
            </div>
          </Surface>
        </div>

        {/* 右栏（58% -> 7/12）：纸感白底实时条款预览与生成后行内微调 */}
        <div className="space-y-3 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <Heading level={4}>{draft ? '已生成合同条款（可直接微调，0 分重导）' : '实时合同条款预览'}</Heading>
            <StatusBadge tone={draft ? 'green' : 'blue'}>
              {draft ? (draft.mode === 'AI_CUSTOM' ? 'AI 定制版' : '标准填表版') : '实时同步中'}
            </StatusBadge>
          </div>

          {draft?.customSummary && (
            <InlineCallout tone="info">
              <div className="space-y-1">
                <Text size="label" weight="medium">{draft.customSummary}</Text>
                {draft.appliedPlaybookTitles.length > 0 && (
                  <Text size="label" tone="muted">
                    已落地企业底线：{draft.appliedPlaybookTitles.join(' · ')}
                  </Text>
                )}
              </div>
            </InlineCallout>
          )}

          <Surface tone="plain" border="hairline" radius="lg" padding="md">
            <div className="space-y-3">
              {livePreviewClauses.map((clause, idx) => (
                <div key={clause.clauseId} className="space-y-1">
                  <Text size="body" weight="semibold">{clause.heading}</Text>
                  {draft ? (
                    <Textarea
                      name={`tplClause_${clause.clauseId}`}
                      aria-label={`编辑 ${clause.heading}`}
                      rows={3}
                      value={clause.body}
                      onChange={(e) => {
                        const next = [...editableClauses];
                        next[idx] = { ...clause, body: e.target.value };
                        setEditableClauses(next);
                        setDirtyClauses(true);
                      }}
                    />
                  ) : (
                    <Text as="p" size="label" className="whitespace-pre-wrap">
                      {clause.body}
                    </Text>
                  )}
                </div>
              ))}
              <Text size="label" tone="muted">{LEGAL_COPY.DISCLAIMER_INLINE}</Text>
            </div>
          </Surface>
        </div>
      </div>
    </Modal>
  );
}
