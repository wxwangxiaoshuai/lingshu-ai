import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { KbId, KbQaItemInput } from '@lingshu/shared';
import {
  buildKbQaImportCsvTemplate,
  buildKbQaImportJsonTemplate,
  parseKbQaImportCsv,
  validateKbQaImportRecords,
} from '@lingshu/shared/kb-labels';
import {
  Button,
  DateRange,
  Drawer,
  FormField,
  InlineCallout,
  LocalFilePicker,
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
    }
  }, [props.open, props.editingChunk]);

  const handleDownloadJsonTemplate = () => {
    const blob = new Blob([buildKbQaImportJsonTemplate()], { type: 'application/json;charset=utf-8' });
    triggerBlobDownload(blob, 'kb-qa-import-template.json');
  };

  const handleDownloadCsvTemplate = () => {
    const blob = new Blob([buildKbQaImportCsvTemplate()], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, 'kb-qa-import-template.csv');
  };

  const handleFilePicked = async (file: File) => {
    setPickedFileName(file.name);
    setValidationErrors([]);
    if (file.name.toLowerCase().endsWith('.csv')) {
      setBatchFormat('csv');
    } else if (file.name.toLowerCase().endsWith('.json')) {
      setBatchFormat('json');
    }
    const text = await file.text();
    setBatchRaw(text);
  };

  const parseBatchItems = (): KbQaItemInput[] | null => {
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
                onValueChange={(v) => setBatchFormat(v as 'json' | 'csv')}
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
              label="选择本地模板文件（可选）"
              hint="支持 .json 或 .csv 文件，选择后自动填入下方内容区"
              accept={['.json', 'application/json', '.csv', 'text/csv']}
              selectedFileName={pickedFileName}
              onSelect={(f) => void handleFilePicked(f)}
              onClear={() => {
                setPickedFileName(null);
                setBatchRaw('');
              }}
            />

            <FormField
              label={batchFormat === 'csv' ? 'CSV 内容' : 'JSON 数组内容'}
              description={
                batchFormat === 'csv'
                  ? '表头需包含 question,answer，可选 similar_questions（用 | 分隔）、effective_from、expires_at'
                  : '每条含 question、answer，可选 similarQuestions、effectiveFrom、expiresAt（上限 500 条）'
              }
            >
              {(control) => (
                <Textarea
                  {...control}
                  value={batchRaw}
                  rows={8}
                  placeholder={batchFormat === 'csv' ? 'question,similar_questions,answer\n…' : '[{"question": "…", "answer": "…"}]'}
                  onChange={(e) => setBatchRaw(e.target.value)}
                />
              )}
            </FormField>
          </>
        )}
      </div>
    </Drawer>
  );
}
