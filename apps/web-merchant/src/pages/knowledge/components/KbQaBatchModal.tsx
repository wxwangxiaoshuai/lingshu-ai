import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Download } from 'lucide-react';
import type { KbId, KbQaItemInput } from '@lingshu/shared';
import {
  KB_QA_IMPORT_CSV_FILENAME,
  KB_QA_IMPORT_JSON_FILENAME,
  buildKbQaImportCsvTemplate,
  buildKbQaImportJsonTemplate,
  parseKbQaImportCsv,
  prettyKbQaImportJson,
  previewKbQaImport,
  validateKbQaImportRecords,
} from '@lingshu/shared/kb-labels';
import {
  Button,
  DateRange,
  FormField,
  InlineCallout,
  LocalFilePicker,
  Modal,
  QaImportPreview,
  SegmentedControl,
  Surface,
  Text,
  Textarea,
  TextInput,
  toast,
  type DateRangeValue,
} from '@lingshu/ui';
import { merchantKbApi, type KbParentChunkDto } from '../../../api/kb-api';
import { dateRangeFromIso, isBillingBlockError, toShanghaiEndIso, toShanghaiStartIso, triggerBlobDownload } from '../kb-permissions';

type QaEntryMode = 'SINGLE' | 'BATCH';

interface KbQaBatchModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly editingChunk?: KbParentChunkDto | null;
  readonly onSaved: () => void;
}

/** 标准问答单条录入/编辑 + Excel/CSV 优先三步批量导入弹窗（JSON 退居次要切换） */
export function KbQaBatchModal(props: KbQaBatchModalProps) {
  const navigate = useNavigate();
  const isEdit = Boolean(props.editingChunk);
  const [billingBlocked, setBillingBlocked] = useState<string | null>(null);
  const [mode, setMode] = useState<QaEntryMode>('SINGLE');
  const [question, setQuestion] = useState('');
  const [similarRaw, setSimilarRaw] = useState('');
  const [answer, setAnswer] = useState('');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });

  const [batchTitle, setBatchTitle] = useState('');
  const [batchFormat, setBatchFormat] = useState<'csv' | 'json'>('csv');
  const [batchRaw, setBatchRaw] = useState('');
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<readonly string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [itemOverrides, setItemOverrides] = useState<readonly KbQaItemInput[] | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setValidationErrors([]);
    setBillingBlocked(null);
    setPickedFileName(null);
    if (props.editingChunk) {
      setMode('SINGLE');
      setQuestion(props.editingChunk.qaQuestion ?? '');
      setSimilarRaw((props.editingChunk.qaSimilarQuestions ?? []).join('\n'));
      setAnswer(props.editingChunk.qaAnswer ?? props.editingChunk.content);
      setRange(dateRangeFromIso(props.editingChunk.effectiveFrom, props.editingChunk.expiresAt));
    } else {
      setMode('SINGLE');
      setQuestion('');
      setSimilarRaw('');
      setAnswer('');
      setRange({ from: null, to: null });
      setBatchTitle('');
      setBatchFormat('csv');
      setBatchRaw('');
      setItemOverrides(null);
      setShowSource(false);
    }
  }, [props.open, props.editingChunk]);

  useEffect(() => {
    setItemOverrides(null);
  }, [batchRaw, batchFormat]);

  const handleDownloadTemplate = () => {
    const isCsv = batchFormat === 'csv';
    const blob = new Blob([isCsv ? buildKbQaImportCsvTemplate() : buildKbQaImportJsonTemplate()], {
      type: isCsv ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
    });
    triggerBlobDownload(blob, isCsv ? KB_QA_IMPORT_CSV_FILENAME : KB_QA_IMPORT_JSON_FILENAME);
  };

  const handleFilePicked = async (file: File) => {
    setPickedFileName(file.name);
    setValidationErrors([]);
    const text = await file.text();
    setBatchRaw(batchFormat === 'json' ? prettyKbQaImportJson(text) : text);
  };

  const switchBatchFormat = (next: 'csv' | 'json') => {
    setBatchFormat(next);
    setPickedFileName(null);
    setBatchRaw('');
    setValidationErrors([]);
    setShowSource(false);
  };

  const parseBatchItems = (): KbQaItemInput[] | null => {
    if (itemOverrides) {
      const invalid = itemOverrides.findIndex((item) => !item.question.trim() || !item.answer.trim());
      if (invalid >= 0) {
        setValidationErrors([`第 ${invalid + 1} 条的标准问和标准答复均不能为空。`]);
        return null;
      }
      return itemOverrides.map((item) => ({ ...item, question: item.question.trim(), answer: item.answer.trim() }));
    }
    const trimmed = batchRaw.trim();
    if (!trimmed) {
      setValidationErrors(['请先上传填好的表格文件，或展开原文区粘贴内容。']);
      return null;
    }
    if (batchFormat === 'csv') {
      const res = parseKbQaImportCsv(trimmed);
      if (res.errors.length > 0) { setValidationErrors(res.errors.slice(0, 10)); return null; }
      return res.items;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) { setValidationErrors(['JSON 最外层必须为数组格式。']); return null; }
      const res = validateKbQaImportRecords(parsed);
      if (res.errors.length > 0) { setValidationErrors(res.errors.slice(0, 10)); return null; }
      return res.items;
    } catch {
      setValidationErrors(['JSON 格式无法解析，请核对括号与引号，或直接改用 Excel/CSV 表格模板。']);
      return null;
    }
  };

  const handleSubmit = async () => {
    setValidationErrors([]);
    if (isEdit && props.editingChunk) {
      if (!question.trim() || !answer.trim()) { setValidationErrors(['标准问与标准答复均不能为空。']); return; }
      setSubmitting(true);
      try {
        await merchantKbApi.updateChunk(props.kbId, props.editingChunk.id, {
          qaQuestion: question.trim(),
          qaSimilarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
          qaAnswer: answer.trim(),
          effectiveFrom: toShanghaiStartIso(range.from),
          expiresAt: toShanghaiEndIso(range.to),
        });
        toast.success('标准问答已更新');
        props.onSaved();
        props.onOpenChange(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '更新失败';
        if (isBillingBlockError(err)) setBillingBlocked(msg);
        else setValidationErrors([msg]);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    let items: KbQaItemInput[];
    if (mode === 'SINGLE') {
      if (!question.trim() || !answer.trim()) { setValidationErrors(['标准问与标准答复均不能为空。']); return; }
      items = [{
        question: question.trim(),
        similarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
        answer: answer.trim(),
        attachmentFileIds: [],
        effectiveFrom: toShanghaiStartIso(range.from),
        expiresAt: toShanghaiEndIso(range.to),
      }];
    } else {
      const parsed = parseBatchItems();
      if (!parsed) return;
      items = parsed;
    }

    setSubmitting(true);
    try {
      await merchantKbApi.submitQaBatch(props.kbId, {
        title: batchTitle.trim() || undefined,
        sourceChannel: 'manual_upload',
        items,
      });
      toast.success(mode === 'SINGLE' ? '标准问答已录入' : `已提交 ${items.length} 条标准问答批量学习`);
      props.onSaved();
      props.onOpenChange(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '提交失败，请稍后重试';
      if (isBillingBlockError(err)) setBillingBlocked(msg);
      else setValidationErrors([msg]);
    } finally {
      setSubmitting(false);
    }
  };

  const previewItems = batchRaw.trim() ? (itemOverrides ?? previewKbQaImport(batchRaw, batchFormat).items) : [];

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title={isEdit ? '编辑标准问答' : '新增标准问答'}
      description="遇到高频客户问题时，AI 会优先采用这里设置的标准答复，保证口径统一。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>取消</Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存更改' : mode === 'BATCH' && previewItems.length > 0 ? `确认导入 ${previewItems.length} 条` : '提交保存'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isEdit ? (
          <SegmentedControl
            aria-label="选择问答录入方式"
            value={mode}
            onValueChange={(v) => { setMode(v as QaEntryMode); setValidationErrors([]); }}
            options={[
              { value: 'SINGLE', label: '单条录入' },
              { value: 'BATCH', label: '表格批量导入（最多 500 条）' },
            ]}
          />
        ) : null}

        {billingBlocked ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{billingBlocked}</span>
              <Button type="button" variant="primary" size="sm" onClick={() => { props.onOpenChange(false); void navigate('/settings/billing'); }}>
                前往订阅与账本
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {validationErrors.length > 0 ? (
          <InlineCallout tone="error">
            <div className="space-y-1">
              {validationErrors.map((msg) => <Text as="p" key={msg} size="label" tone="danger">{msg}</Text>)}
            </div>
          </InlineCallout>
        ) : null}

        {mode === 'SINGLE' || isEdit ? (
          <>
            <FormField label="客户常问的问题">
              {(control) => <TextInput {...control} value={question} maxLength={500} autoComplete="off" placeholder="例如：门店营业时间是几点到几点？" onChange={(e) => setQuestion(e.target.value)} />}
            </FormField>
            <FormField label="其他常见问法（选填，每行一条）">
              {(control) => <Textarea {...control} value={similarRaw} rows={3} placeholder={'你们几点开门\n晚上几点打烊'} onChange={(e) => setSimilarRaw(e.target.value)} />}
            </FormField>
            <FormField label="标准答复话术">
              {(control) => <Textarea {...control} value={answer} rows={5} placeholder="输入希望 AI 回复客户的标准答案…" onChange={(e) => setAnswer(e.target.value)} />}
            </FormField>
            <FormField label="生效周期（选填）">
              {() => <DateRange value={range} onChange={setRange} placeholder="长期有效" ariaLabel="问答生效周期" />}
            </FormField>
          </>
        ) : (
          <div className="space-y-4">
            <Surface tone="subtle" radius="md" border="hairline" padding="sm" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body" weight="medium">第一步：下载表格模板（可用 Excel 直接打开填写）</Text>
                <Button type="button" variant="secondary" size="sm" onClick={handleDownloadTemplate}>
                  <Download className="size-3.5" aria-hidden="true" />
                  {batchFormat === 'csv' ? '下载 Excel / CSV 模板' : '下载 JSON 模板'}
                </Button>
              </div>
              <Text as="p" size="label" tone="muted">
                按模板里的「标准问、相似问法、标准答」三列填写即可，多个相似问法用竖线 | 隔开。
              </Text>
            </Surface>

            <div className="space-y-2">
              <Text size="body" weight="medium">第二步：上传填好的文件</Text>
              <LocalFilePicker
                label={batchFormat === 'csv' ? '选择填好的 CSV / 表格文件' : '选择 JSON 文件'}
                hint={batchFormat === 'csv' ? '支持 .csv 文件（Excel 另存为 CSV UTF-8）' : '支持 .json 文件'}
                accept={batchFormat === 'csv' ? ['.csv', 'text/csv', 'application/vnd.ms-excel'] : ['.json', 'application/json']}
                selectedFileName={pickedFileName}
                onSelect={(f) => void handleFilePicked(f)}
                onClear={() => { setPickedFileName(null); setBatchRaw(''); }}
              />
            </div>

            {previewItems.length > 0 ? (
              <div className="space-y-2">
                <Text size="body" weight="medium">第三步：核对导入内容（共 {previewItems.length} 条，支持逐条微调）</Text>
                <QaImportPreview
                  items={previewItems}
                  onItemsChange={(next) =>
                    setItemOverrides(
                      next.map((item) => ({
                        question: item.question,
                        similarQuestions: [...(item.similarQuestions ?? [])],
                        answer: item.answer,
                        attachmentFileIds: [],
                        effectiveFrom: item.effectiveFrom ?? null,
                        expiresAt: item.expiresAt ?? null,
                      })),
                    )
                  }
                />
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="text" size="sm" aria-expanded={showSource} onClick={() => setShowSource((v) => !v)}>
                {showSource ? '收起文本粘贴区' : '也可以直接粘贴文本内容'}
              </Button>
              <Button type="button" variant="text" size="sm" onClick={() => switchBatchFormat(batchFormat === 'csv' ? 'json' : 'csv')}>
                {batchFormat === 'csv' ? '技术用户：切换为 JSON 导入' : '返回 Excel / CSV 表格导入'}
              </Button>
            </div>

            {showSource ? (
              <div className="space-y-3">
                <FormField label="批次名称（选填）">
                  {(control) => <TextInput {...control} value={batchTitle} maxLength={200} autoComplete="off" placeholder="例如：2026 夏季高频客服问答" onChange={(e) => setBatchTitle(e.target.value)} />}
                </FormField>
                <FormField label={batchFormat === 'csv' ? '表格文本内容' : 'JSON 原文'}>
                  {(control) => (
                    <Textarea
                      {...control}
                      value={batchRaw}
                      rows={6}
                      placeholder={batchFormat === 'csv' ? '标准问,相似问法,标准答\n门店几点营业,你们几点开门,每日 09:30 至 21:30' : '[{"标准问":"门店几点营业？","标准答":"每日 09:30 至 21:30。"}]'}
                      onChange={(e) => setBatchRaw(e.target.value)}
                      onBlur={() => { if (batchFormat === 'json' && batchRaw.trim()) setBatchRaw(prettyKbQaImportJson(batchRaw)); }}
                    />
                  )}
                </FormField>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Modal>
  );
}
