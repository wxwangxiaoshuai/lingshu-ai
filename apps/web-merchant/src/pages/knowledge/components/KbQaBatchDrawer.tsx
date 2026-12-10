import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { KbId, KbQaItemInput } from '@lingshu/shared';
import {
  KB_QA_IMPORT_CSV_FILENAME,
  KB_QA_IMPORT_JSON_FILENAME,
  buildKbQaImportCsvTemplate,
  buildKbQaImportJsonTemplate,
  parseKbQaImportCsv,
  previewKbQaImport,
  prettyKbQaImportJson,
  validateKbQaImportRecords,
} from '@lingshu/shared/kb-labels';
import {
  Button,
  DateRange,
  Drawer,
  FormField,
  InlineCallout,
  LocalFilePicker,
  QaImportPreview,
  SegmentedControl,
  Text,
  Textarea,
  TextInput,
  toast,
  type DateRangeValue,
} from '@lingshu/ui';
import { merchantKbApi, type KbParentChunkDto } from '../../../api/kb-api';
import {
  dateRangeFromIso,
  toShanghaiEndIso,
  toShanghaiStartIso,
  triggerBlobDownload,
} from '../kb-permissions';

type QaEntryMode = 'SINGLE' | 'BATCH';

interface KbQaBatchDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly editingChunk?: KbParentChunkDto | null;
  readonly onSaved: () => void;
}

/** 640px 标准 Q&A 单条录入/编辑 与 JSON/CSV 批量导入抽屉（含 JSON 与 CSV 模板下载） */
export function KbQaBatchDrawer(props: KbQaBatchDrawerProps) {
  const isEdit = Boolean(props.editingChunk);
  const [mode, setMode] = useState<QaEntryMode>('SINGLE');
  const [question, setQuestion] = useState('');
  const [similarRaw, setSimilarRaw] = useState('');
  const [answer, setAnswer] = useState('');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });

  const [batchTitle, setBatchTitle] = useState('');
  const [batchFormat, setBatchFormat] = useState<'json' | 'csv'>('json');
  const [batchRaw, setBatchRaw] = useState('');
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<readonly string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [itemOverrides, setItemOverrides] = useState<readonly KbQaItemInput[] | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setValidationErrors([]);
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
      setBatchFormat('json');
      setBatchRaw('');
      setItemOverrides(null);
      setShowSource(false);
    }
  }, [props.open, props.editingChunk]);

  useEffect(() => {
    setItemOverrides(null);
  }, [batchRaw, batchFormat]);

  const handleDownloadJsonTemplate = () => {
    const blob = new Blob([buildKbQaImportJsonTemplate()], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, KB_QA_IMPORT_JSON_FILENAME);
  };

  const handleDownloadCsvTemplate = () => {
    const blob = new Blob([buildKbQaImportCsvTemplate()], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, KB_QA_IMPORT_CSV_FILENAME);
  };

  const handleFilePicked = async (file: File) => {
    setPickedFileName(file.name);
    setValidationErrors([]);
    const text = await file.text();
    setBatchRaw(batchFormat === 'json' ? prettyKbQaImportJson(text) : text);
  };

  const switchBatchFormat = (next: 'json' | 'csv') => {
    setBatchFormat(next);
    if (!pickedFileName) return;
    const lowerName = pickedFileName.toLowerCase();
    const matches = next === 'json' ? lowerName.endsWith('.json') : lowerName.endsWith('.csv');
    if (!matches) {
      setPickedFileName(null);
      setBatchRaw('');
      setValidationErrors([]);
    }
  };

  const parseBatchItems = (): KbQaItemInput[] | null => {
    if (itemOverrides) {
      const invalid = itemOverrides.findIndex((item) => !item.question.trim() || !item.answer.trim());
      if (invalid >= 0) {
        setValidationErrors([`第 ${invalid + 1} 条的标准问和标准答都不能空。`]);
        return null;
      }
      return itemOverrides.map((item) => ({
        ...item,
        question: item.question.trim(),
        answer: item.answer.trim(),
      }));
    }
    const trimmed = batchRaw.trim();
    if (!trimmed) {
      setValidationErrors(['请上传 JSON/CSV 文件或直接粘贴导入内容。']);
      return null;
    }
    if (batchFormat === 'csv') {
      const res = parseKbQaImportCsv(trimmed);
      if (res.errors.length > 0) {
        setValidationErrors(res.errors.slice(0, 10));
        return null;
      }
      return res.items;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        setValidationErrors(['JSON 顶层必须为数组，例如 [{"question": "...", "answer": "..."}]。']);
        return null;
      }
      const res = validateKbQaImportRecords(parsed);
      if (res.errors.length > 0) {
        setValidationErrors(res.errors.slice(0, 10));
        return null;
      }
      return res.items;
    } catch {
      setValidationErrors(['JSON 格式无法解析，请核对括号与引号，或点击「下载 JSON 模板」参照格式。']);
      return null;
    }
  };

  const handleSubmit = async () => {
    setValidationErrors([]);
    if (isEdit && props.editingChunk) {
      if (!question.trim() || !answer.trim()) {
        setValidationErrors(['标准问与标准答均不能为空。']);
        return;
      }
      setSubmitting(true);
      try {
        await merchantKbApi.updateChunk(props.kbId, props.editingChunk.id, {
          qaQuestion: question.trim(),
          qaSimilarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
          qaAnswer: answer.trim(),
          effectiveFrom: toShanghaiStartIso(range.from),
          expiresAt: toShanghaiEndIso(range.to),
        });
        toast.success('标准 Q&A 已更新');
        props.onSaved();
        props.onOpenChange(false);
      } catch (err) {
        setValidationErrors([err instanceof Error ? err.message : '更新失败']);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    let items: KbQaItemInput[];
    if (mode === 'SINGLE') {
      if (!question.trim() || !answer.trim()) {
        setValidationErrors(['标准问与标准答均不能为空。']);
        return;
      }
      items = [
        {
          question: question.trim(),
          similarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
          answer: answer.trim(),
          attachmentFileIds: [],
          effectiveFrom: toShanghaiStartIso(range.from),
          expiresAt: toShanghaiEndIso(range.to),
        },
      ];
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
      toast.success(mode === 'SINGLE' ? '标准 Q&A 已录入' : `已提交 ${items.length} 条标准 Q&A 批量入库`);
      props.onSaved();
      props.onOpenChange(false);
    } catch (err) {
      setValidationErrors([err instanceof Error ? err.message : '提交失败，请稍后重试']);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="md"
      title={isEdit ? '编辑标准 Q&A' : '新增标准 Q&A'}
      description="标准问答在检索命中高置信度时将优先精准答复，支持单条录入或 JSON/CSV 批量导入（上限 500 条）。"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEdit ? '保存更改' : '提交入库'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isEdit ? (
          <SegmentedControl
            aria-label="选择 Q&A 录入方式"
            value={mode}
            onValueChange={(v) => {
              setMode(v as QaEntryMode);
              setValidationErrors([]);
            }}
            options={[
              { value: 'SINGLE', label: '单条录入' },
              { value: 'BATCH', label: '批量导入（JSON / CSV）' },
            ]}
          />
        ) : null}

        {validationErrors.length > 0 ? (
          <InlineCallout tone="error">
            <div className="space-y-1">
              {validationErrors.map((msg) => (
                <Text as="p" key={msg} size="label" tone="danger">
                  {msg}
                </Text>
              ))}
            </div>
          </InlineCallout>
        ) : null}

        {mode === 'SINGLE' || isEdit ? (
          <>
            <FormField label="标准问">
              {(control) => (
                <TextInput
                  {...control}
                  value={question}
                  maxLength={500}
                  autoComplete="off"
                  placeholder="例如：门店营业时间是几点到几点？"
                  onChange={(e) => setQuestion(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="相似问法（选填，每行一条）">
              {(control) => (
                <Textarea
                  {...control}
                  value={similarRaw}
                  rows={3}
                  placeholder={'你们几点开门\n晚上几点打烊'}
                  onChange={(e) => setSimilarRaw(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="标准答复">
              {(control) => (
                <Textarea
                  {...control}
                  value={answer}
                  rows={5}
                  placeholder="输入数字员工对外回复的标准话术…"
                  onChange={(e) => setAnswer(e.target.value)}
                />
              )}
            </FormField>
            <FormField label="生效周期（选填）">
              {() => (
                <DateRange value={range} onChange={setRange} placeholder="长期有效" ariaLabel="Q&A 生效周期" />
              )}
            </FormField>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="批量导入格式"
                value={batchFormat}
                onValueChange={(v) => switchBatchFormat(v as 'json' | 'csv')}
                options={[
                  { value: 'json', label: 'JSON 格式' },
                  { value: 'csv', label: 'CSV 格式' },
                ]}
              />
              <div className="flex items-center gap-1">
                <Button type="button" variant="text" size="sm" onClick={handleDownloadJsonTemplate}>
                  <Download className="size-3.5" aria-hidden="true" />
                  下载 JSON 模板
                </Button>
                <Button type="button" variant="text" size="sm" onClick={handleDownloadCsvTemplate}>
                  <Download className="size-3.5" aria-hidden="true" />
                  下载 CSV 模板
                </Button>
              </div>
            </div>

            <FormField label="批次名称（选填）">
              {(control) => (
                <TextInput
                  {...control}
                  value={batchTitle}
                  maxLength={200}
                  autoComplete="off"
                  placeholder="例如：2026 夏季高频客服问答"
                  onChange={(e) => setBatchTitle(e.target.value)}
                />
              )}
            </FormField>

            <LocalFilePicker
              label={batchFormat === 'json' ? '选择 JSON 文件（可选）' : '选择 CSV 文件（可选）'}
              hint={batchFormat === 'json' ? '只能选择 .json 文件' : '只能选择 .csv 文件'}
              accept={
                batchFormat === 'json'
                  ? ['.json', 'application/json']
                  : ['.csv', 'text/csv', 'application/vnd.ms-excel']
              }
              selectedFileName={pickedFileName}
              onSelect={(f) => void handleFilePicked(f)}
              onClear={() => {
                setPickedFileName(null);
                setBatchRaw('');
              }}
            />

            {batchRaw.trim() ? (
              <QaImportPreview
                items={itemOverrides ?? previewKbQaImport(batchRaw, batchFormat).items}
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
            ) : null}
            <Button type="button" variant="text" size="sm" aria-expanded={showSource} onClick={() => setShowSource((v) => !v)}>
              {showSource ? '收起全部原文' : '查看全部原文'}
            </Button>
            {showSource ? (
              <FormField
                label={batchFormat === 'csv' ? '表格原文' : 'JSON 原文'}
                description={
                  batchFormat === 'csv'
                    ? '表头使用标准问、相似问法、标准答。相似问用 | 分隔，日期写成 2026-06-01。改原文后，上面的逐条修改会按新内容重来。'
                    : '每条包含标准问、标准答，相似问法可写成列表。日期写成 2026-06-01。改原文后，上面的逐条修改会按新内容重来。'
                }
              >
                {(control) => (
                  <Textarea
                    {...control}
                    value={batchRaw}
                    rows={8}
                    placeholder={
                      batchFormat === 'csv'
                        ? '标准问,相似问法,标准答\n门店几点营业,你们几点开门,每日 09:30 至 21:30'
                        : '[\n  {\n    "标准问": "门店几点营业？",\n    "标准答": "每日 09:30 至 21:30。"\n  }\n]'
                    }
                    onChange={(e) => setBatchRaw(e.target.value)}
                    onBlur={() => {
                      if (batchFormat === 'json' && batchRaw.trim()) setBatchRaw(prettyKbQaImportJson(batchRaw));
                    }}
                  />
                )}
              </FormField>
            ) : null}
          </>
        )}
      </div>
    </Drawer>
  );
}
