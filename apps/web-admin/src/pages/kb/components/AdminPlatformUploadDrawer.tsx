import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { FileId, KbId, KbImageParseMode, KbQaItemInput } from '@lingshu/shared';
import {
  KB_BROWSER_CONSTANTS,
  KB_IMAGE_PARSE_MODE_LABELS,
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
  FileUploader,
  FormField,
  InlineCallout,
  LocalFilePicker,
  QaImportPreview,
  RadioGroup,
  SegmentedControl,
  Switch,
  Text,
  Textarea,
  TextInput,
  toast,
  type DateRangeValue,
  type UploadedFile,
} from '@lingshu/ui';
import { adminKbApi, type AdminPlatformQaDto } from '../../../api/kb-api';
import { useAdminFileUpload } from '../../../hooks/use-admin-file-upload';
import {
  ADMIN_KB_DOC_ACCEPT_MIMES,
  ADMIN_KB_IMAGE_ACCEPT_MIMES,
  dateRangeFromIso,
  toShanghaiEndIso,
  toShanghaiStartIso,
  triggerBlobDownload,
} from '../kb-admin-helpers';

type UploadMode = 'FILE' | 'IMAGE' | 'PLAIN_TEXT' | 'QA_SINGLE' | 'QA_BATCH';

interface AdminPlatformUploadDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly initialMode: 'DOC' | 'QA';
  readonly editingQa?: AdminPlatformQaDto | null;
  readonly onSubmitted: () => void;
}

/** 640px 平台官方库资料上传与 Q&A 录入抽屉（含 JSON / CSV 双模板下载与行级校验） */
export function AdminPlatformUploadDrawer(props: AdminPlatformUploadDrawerProps) {
  const isEditQa = Boolean(props.editingQa);
  const uploadDoc = useAdminFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.DOCUMENT);
  const uploadImg = useAdminFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.IMAGE);

  const [mode, setMode] = useState<UploadMode>('FILE');
  const [title, setTitle] = useState('');
  const [files, setFiles] = useState<readonly UploadedFile[]>([]);
  const [plainText, setPlainText] = useState('');
  const [forceOcr, setForceOcr] = useState(false);
  const [imageParseMode, setImageParseMode] = useState<KbImageParseMode>('STANDARD_VLM');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });

  const [question, setQuestion] = useState('');
  const [similarRaw, setSimilarRaw] = useState('');
  const [answer, setAnswer] = useState('');
  const [batchFormat, setBatchFormat] = useState<'json' | 'csv'>('json');
  const [batchRaw, setBatchRaw] = useState('');
  const [pickedFileName, setPickedFileName] = useState<string | null>(null);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [itemOverrides, setItemOverrides] = useState<readonly KbQaItemInput[] | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setErrors([]);
    setFiles([]);
    setPickedFileName(null);
    setForceOcr(false);
    setImageParseMode('STANDARD_VLM');
    if (props.editingQa) {
      setMode('QA_SINGLE');
      setQuestion(props.editingQa.qaQuestion ?? '');
      setSimilarRaw((props.editingQa.qaSimilarQuestions ?? []).join('\n'));
      setAnswer(props.editingQa.qaAnswer ?? props.editingQa.content);
      setRange(dateRangeFromIso(props.editingQa.effectiveFrom, props.editingQa.expiresAt));
      return;
    }
    setMode(props.initialMode === 'QA' ? 'QA_SINGLE' : 'FILE');
    setTitle('');
    setPlainText('');
    setQuestion('');
    setSimilarRaw('');
    setAnswer('');
    setBatchFormat('json');
    setBatchRaw('');
    setItemOverrides(null);
    setShowSource(false);
    setRange({ from: null, to: null });
  }, [props.open, props.initialMode, props.editingQa]);

  useEffect(() => {
    setItemOverrides(null);
  }, [batchRaw, batchFormat]);

  const handleUpload = async (
    file: File,
    attempt: Parameters<typeof uploadDoc>[1],
    onProgress: Parameters<typeof uploadDoc>[2],
    signal: AbortSignal,
  ) => {
    const uploaded =
      mode === 'IMAGE'
        ? await uploadImg(file, attempt, onProgress, signal)
        : await uploadDoc(file, attempt, onProgress, signal);
    setFiles([uploaded]);
    if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
    return uploaded;
  };

  const handleFilePicked = async (file: File) => {
    setPickedFileName(file.name);
    setErrors([]);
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
      setErrors([]);
    }
  };

  const parseBatchQa = (): KbQaItemInput[] | null => {
    if (itemOverrides) {
      const invalid = itemOverrides.findIndex((item) => !item.question.trim() || !item.answer.trim());
      if (invalid >= 0) {
        setErrors([`第 ${invalid + 1} 条的标准问和标准答都不能空。`]);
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
      setErrors(['请上传 JSON/CSV 文件或粘贴导入内容。']);
      return null;
    }
    if (batchFormat === 'csv') {
      const res = parseKbQaImportCsv(trimmed);
      if (res.errors.length > 0) {
        setErrors(res.errors.slice(0, 10));
        return null;
      }
      return res.items;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        setErrors(['JSON 顶层必须为数组，请点击「下载 JSON 模板」参照格式。']);
        return null;
      }
      const res = validateKbQaImportRecords(parsed);
      if (res.errors.length > 0) {
        setErrors(res.errors.slice(0, 10));
        return null;
      }
      return res.items;
    } catch {
      setErrors(['JSON 格式无法解析，请检查括号与引号。']);
      return null;
    }
  };

  const handleSubmit = async () => {
    setErrors([]);
    const effectiveFrom = toShanghaiStartIso(range.from);
    const expiresAt = toShanghaiEndIso(range.to);

    if (isEditQa && props.editingQa) {
      if (!question.trim() || !answer.trim()) {
        setErrors(['标准问与标准答均不能为空。']);
        return;
      }
      setSubmitting(true);
      try {
        await adminKbApi.updatePlatformChunk(props.kbId, props.editingQa.id, {
          qaQuestion: question.trim(),
          qaSimilarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
          qaAnswer: answer.trim(),
          effectiveFrom,
          expiresAt,
        });
        toast.success('官方标准 Q&A 已更新');
        props.onSubmitted();
        props.onOpenChange(false);
      } catch (err) {
        setErrors([err instanceof Error ? err.message : '更新失败']);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'QA_SINGLE' || mode === 'QA_BATCH') {
      let items: KbQaItemInput[];
      if (mode === 'QA_SINGLE') {
        if (!question.trim() || !answer.trim()) {
          setErrors(['标准问与标准答均不能为空。']);
          return;
        }
        items = [
          {
            question: question.trim(),
            similarQuestions: similarRaw.split('\n').map((s) => s.trim()).filter(Boolean),
            answer: answer.trim(),
            attachmentFileIds: [],
            effectiveFrom,
            expiresAt,
          },
        ];
      } else {
        const parsed = parseBatchQa();
        if (!parsed) return;
        items = parsed;
      }
      setSubmitting(true);
      try {
        await adminKbApi.submitPlatformQaBatch(props.kbId, {
          title: title.trim() || undefined,
          sourceChannel: 'manual_upload',
          items,
        });
        toast.success(`已提交 ${items.length} 条官方 Q&A 入库`);
        props.onSubmitted();
        props.onOpenChange(false);
      } catch (err) {
        setErrors([err instanceof Error ? err.message : '提交失败']);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!title.trim()) {
      setErrors(['请输入文档标题。']);
      return;
    }
    if (mode !== 'PLAIN_TEXT' && files.length === 0) {
      setErrors([mode === 'IMAGE' ? '请先上传图片文件。' : '请先上传文档文件。']);
      return;
    }
    if (mode === 'PLAIN_TEXT' && !plainText.trim()) {
      setErrors(['请输入正文内容。']);
      return;
    }

    setSubmitting(true);
    try {
      await adminKbApi.submitPlatformDocument(props.kbId, {
        title: title.trim(),
        sourceType: mode,
        sourceChannel: 'manual_upload',
        storageFileId: mode === 'PLAIN_TEXT' ? undefined : (files[0]?.fileId as FileId | undefined),
        plainText: mode === 'PLAIN_TEXT' ? plainText.trim() : undefined,
        duplicatePolicy: 'REJECT',
        forceOcr: mode === 'FILE' ? forceOcr : undefined,
        imageParseMode: mode === 'IMAGE' ? imageParseMode : undefined,
        effectiveFrom,
        expiresAt,
      });
      toast.success('官方资料已提交后台解析');
      props.onSubmitted();
      props.onOpenChange(false);
    } catch (err) {
      setErrors([err instanceof Error ? err.message : '提交失败']);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="md"
      title={isEditQa ? '编辑官方标准 Q&A' : props.initialMode === 'QA' ? '录入官方标准 Q&A' : '上传官方行业资料'}
      description="仅写入平台官方行业库，已挂载租户将自动共享最新生效索引。"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isEditQa ? '保存更改' : '提交入库'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isEditQa ? (
          <SegmentedControl
            aria-label="选择录入模式"
            value={mode}
            onValueChange={(v) => {
              setMode(v as UploadMode);
              setErrors([]);
              setFiles([]);
            }}
            options={
              props.initialMode === 'QA'
                ? [
                    { value: 'QA_SINGLE', label: '单条录入' },
                    { value: 'QA_BATCH', label: '批量导入（JSON / CSV）' },
                  ]
                : [
                    { value: 'FILE', label: '文档文件' },
                    { value: 'IMAGE', label: '图文/海报' },
                    { value: 'PLAIN_TEXT', label: '纯文本' },
                  ]
            }
          />
        ) : null}

        {errors.length > 0 ? (
          <InlineCallout tone="error">
            <div className="space-y-1">
              {errors.map((m) => (
                <Text as="p" key={m} size="label" tone="danger">
                  {m}
                </Text>
              ))}
            </div>
          </InlineCallout>
        ) : null}

        {mode === 'QA_SINGLE' || isEditQa ? (
          <>
            <FormField label="标准问">
              {(control) => (
                <TextInput {...control} value={question} maxLength={500} onChange={(e) => setQuestion(e.target.value)} />
              )}
            </FormField>
            <FormField label="相似问法（选填，每行一条）">
              {(control) => (
                <Textarea {...control} value={similarRaw} rows={3} onChange={(e) => setSimilarRaw(e.target.value)} />
              )}
            </FormField>
            <FormField label="标准答复">
              {(control) => (
                <Textarea {...control} value={answer} rows={5} onChange={(e) => setAnswer(e.target.value)} />
              )}
            </FormField>
            <FormField label="生效周期（选填）">
              {() => <DateRange value={range} onChange={setRange} placeholder="长期有效" ariaLabel="生效周期" />}
            </FormField>
          </>
        ) : mode === 'QA_BATCH' ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl
                aria-label="选择批量导入格式"
                value={batchFormat}
                onValueChange={(v) => switchBatchFormat(v as 'json' | 'csv')}
                options={[
                  { value: 'json', label: 'JSON 格式' },
                  { value: 'csv', label: 'CSV 格式' },
                ]}
              />
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() =>
                    triggerBlobDownload(
                      new Blob([buildKbQaImportJsonTemplate()], { type: 'application/json;charset=utf-8' }),
                      KB_QA_IMPORT_JSON_FILENAME,
                    )
                  }
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  下载 JSON 模板
                </Button>
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() =>
                    triggerBlobDownload(
                      new Blob([buildKbQaImportCsvTemplate()], { type: 'text/csv;charset=utf-8' }),
                      KB_QA_IMPORT_CSV_FILENAME,
                    )
                  }
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  下载 CSV 模板
                </Button>
              </div>
            </div>
            <FormField label="批次名称（选填）">
              {(control) => <TextInput {...control} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}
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
                    : '每条包含标准问、标准答。日期写成 2026-06-01。改原文后，上面的逐条修改会按新内容重来。'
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
                        : '[\n  { "标准问": "门店几点营业？", "标准答": "每日 09:30 至 21:30。" }\n]'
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
        ) : (
          <>
            <FormField label="文档标题">
              {(control) => <TextInput {...control} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}
            </FormField>
            {mode !== 'PLAIN_TEXT' ? (
              <FileUploader
                label={mode === 'IMAGE' ? '上传图片' : '上传官方文档'}
                accept={mode === 'IMAGE' ? ADMIN_KB_IMAGE_ACCEPT_MIMES : ADMIN_KB_DOC_ACCEPT_MIMES}
                maxSizeBytes={mode === 'IMAGE' ? KB_BROWSER_CONSTANTS.MAX_IMAGE_BYTES : KB_BROWSER_CONSTANTS.MAX_DOCUMENT_BYTES}
                maxCount={1}
                value={files}
                onUpload={handleUpload}
                onRemove={() => setFiles([])}
              />
            ) : (
              <FormField label="正文内容">
                {(control) => <Textarea {...control} value={plainText} rows={8} onChange={(e) => setPlainText(e.target.value)} />}
              </FormField>
            )}
            {mode === 'FILE' ? (
              <div className="flex items-center justify-between gap-3">
                <Text size="label" weight="medium">
                  强制扫描件 OCR
                </Text>
                <Switch checked={forceOcr} onCheckedChange={setForceOcr} aria-label="强制扫描件 OCR" />
              </div>
            ) : null}
            {mode === 'IMAGE' ? (
              <FormField label="图片解析模式">
                {() => (
                  <RadioGroup
                    value={imageParseMode}
                    onValueChange={(v) => setImageParseMode(v as KbImageParseMode)}
                    options={[
                      { value: 'STANDARD_VLM', label: KB_IMAGE_PARSE_MODE_LABELS.STANDARD_VLM },
                      { value: 'HIGH_DENSITY_OCR', label: KB_IMAGE_PARSE_MODE_LABELS.HIGH_DENSITY_OCR },
                    ]}
                  />
                )}
              </FormField>
            ) : null}
            <FormField label="生效周期（选填）">
              {() => <DateRange value={range} onChange={setRange} placeholder="长期有效" ariaLabel="生效周期" />}
            </FormField>
          </>
        )}
      </div>
    </Drawer>
  );
}
