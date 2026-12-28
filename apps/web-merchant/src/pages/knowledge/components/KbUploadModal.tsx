import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import type { CreateKbDocumentBody, FileId, KbId, KbImageParseMode } from '@lingshu/shared';
import { KB_BROWSER_CONSTANTS, KB_IMAGE_PARSE_MODE_LABELS } from '@lingshu/shared/kb-labels';
import {
  Button,
  DateRange,
  FileUploader,
  FormField,
  InlineCallout,
  Modal,
  RadioGroup,
  SegmentedControl,
  Switch,
  Tag,
  Text,
  Textarea,
  TextInput,
  toast,
  type DateRangeValue,
  type UploadedFile,
} from '@lingshu/ui';
import { fileApi } from '../../../api/file-api';
import { merchantKbApi, type KbDocumentDto } from '../../../api/kb-api';
import { useFileUpload } from '../../../hooks/use-file-upload';
import {
  KB_DOC_ACCEPT_MIMES,
  KB_IMAGE_ACCEPT_MIMES,
  KB_UNIFIED_ACCEPT_MIMES,
  dateRangeFromIso,
  inferUploadSourceType,
  isBillingBlockError,
  toShanghaiEndIso,
  toShanghaiStartIso,
} from '../kb-permissions';

type EntryMode = 'FILES' | 'PLAIN_TEXT';

interface PendingFileItem {
  readonly file: UploadedFile;
  readonly sourceType: 'FILE' | 'IMAGE';
  readonly title: string;
}

interface KbUploadModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly overrideDoc?: KbDocumentDto | null;
  readonly onSubmitted: () => void;
}

/** 资料上传与更新弹窗：合并文档/图片批量直传 + 服务端单次批量入库 + 高级选项默认折叠 */
export function KbUploadModal(props: KbUploadModalProps) {
  const navigate = useNavigate();
  const isOverride = Boolean(props.overrideDoc);
  const uploadDoc = useFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.DOCUMENT);
  const uploadImg = useFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.IMAGE);

  const [mode, setMode] = useState<EntryMode>('FILES');
  const [pendingItems, setPendingItems] = useState<readonly PendingFileItem[]>([]);
  const [title, setTitle] = useState('');
  const [plainText, setPlainText] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [forceOcr, setForceOcr] = useState(false);
  const [imageParseMode, setImageParseMode] = useState<KbImageParseMode>('STANDARD_VLM');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batchNotes, setBatchNotes] = useState<readonly string[]>([]);
  const [billingBlocked, setBillingBlocked] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setBatchNotes([]);
    setBillingBlocked(false);
    setPendingItems([]);
    setPlainText('');
    setAdvancedOpen(false);
    setForceOcr(false);
    setImageParseMode('STANDARD_VLM');
    if (props.overrideDoc) {
      setMode(props.overrideDoc.sourceType === 'PLAIN_TEXT' ? 'PLAIN_TEXT' : 'FILES');
      setTitle(props.overrideDoc.title);
      setRange(dateRangeFromIso(props.overrideDoc.effectiveFrom, props.overrideDoc.expiresAt));
    } else {
      setMode('FILES');
      setTitle('');
      setRange({ from: null, to: null });
    }
  }, [props.open, props.overrideDoc]);

  const handleUpload = async (
    file: File,
    attempt: Parameters<typeof uploadDoc>[1],
    onProgress: Parameters<typeof uploadDoc>[2],
    signal: AbortSignal,
  ) => {
    const inferred = isOverride && props.overrideDoc
      ? (props.overrideDoc.sourceType === 'IMAGE' ? 'IMAGE' : 'FILE')
      : inferUploadSourceType(file);
    const uploaded = inferred === 'IMAGE'
      ? await uploadImg(file, attempt, onProgress, signal)
      : await uploadDoc(file, attempt, onProgress, signal);
    const defaultTitle = file.name.replace(/\.[^.]+$/, '') || file.name;
    setPendingItems((prev) => {
      const nextItem: PendingFileItem = { file: uploaded, sourceType: inferred, title: defaultTitle };
      return isOverride ? [nextItem] : [...prev, nextItem];
    });
    if (isOverride && !title.trim()) setTitle(defaultTitle);
    return uploaded;
  };

  const handleRemoveFile = (fileId: string) => {
    setPendingItems((prev) => prev.filter((it) => it.file.fileId !== fileId));
  };

  const hasFileType = pendingItems.some((it) => it.sourceType === 'FILE');
  const hasImageType = pendingItems.some((it) => it.sourceType === 'IMAGE');

  const handleSubmit = async () => {
    setError(null);
    setBatchNotes([]);
    setBillingBlocked(false);
    const effectiveFrom = toShanghaiStartIso(range.from);
    const expiresAt = toShanghaiEndIso(range.to);

    if (isOverride && props.overrideDoc) {
      const trimmedTitle = title.trim();
      if (!trimmedTitle) { setError('请输入资料标题'); return; }
      if (mode === 'FILES' && pendingItems.length === 0) { setError('请先上传新版文件'); return; }
      if (mode === 'PLAIN_TEXT' && !plainText.trim()) { setError('请输入正文内容'); return; }
      setSubmitting(true);
      try {
        await merchantKbApi.overrideDocument(props.kbId, props.overrideDoc.id, {
          title: trimmedTitle,
          storageFileId: mode === 'PLAIN_TEXT' ? undefined : (pendingItems[0]!.file.fileId as FileId),
          plainText: mode === 'PLAIN_TEXT' ? plainText.trim() : undefined,
          forceOcr: props.overrideDoc.sourceType === 'FILE' ? forceOcr : undefined,
          imageParseMode: props.overrideDoc.sourceType === 'IMAGE' ? imageParseMode : undefined,
          effectiveFrom,
          expiresAt,
        });
        toast.success('新版本已提交学习，生效前 AI 将继续使用旧版本接待');
        props.onSubmitted();
        props.onOpenChange(false);
      } catch (err) {
        if (isBillingBlockError(err)) setBillingBlocked(true);
        setError(err instanceof Error ? err.message : '更新失败，请稍后重试');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    let items: CreateKbDocumentBody[];
    if (mode === 'PLAIN_TEXT') {
      if (!title.trim()) { setError('请输入资料标题'); return; }
      if (!plainText.trim()) { setError('请输入正文内容'); return; }
      items = [{
        title: title.trim(),
        sourceType: 'PLAIN_TEXT',
        sourceChannel: 'manual_upload',
        plainText: plainText.trim(),
        duplicatePolicy: 'REJECT',
        effectiveFrom,
        expiresAt,
      }];
    } else {
      if (pendingItems.length === 0) { setError('请先拖入或选择至少 1 份文件或图片'); return; }
      const emptyIdx = pendingItems.findIndex((it) => !it.title.trim());
      if (emptyIdx >= 0) { setError(`第 ${emptyIdx + 1} 份资料标题不能为空`); return; }
      items = pendingItems.map((it) => ({
        title: it.title.trim(),
        sourceType: it.sourceType,
        sourceChannel: 'manual_upload',
        storageFileId: it.file.fileId as FileId,
        duplicatePolicy: 'REJECT',
        forceOcr: it.sourceType === 'FILE' ? forceOcr : undefined,
        imageParseMode: it.sourceType === 'IMAGE' ? imageParseMode : undefined,
        effectiveFrom,
        expiresAt,
      }));
    }

    const submittedFileIds = mode === 'FILES' ? pendingItems.map((it) => it.file.fileId) : [];
    setSubmitting(true);
    try {
      const res = await merchantKbApi.submitDocumentsBatch(props.kbId, { items });
      const issues = res.results
        .filter((r) => r.status !== 'CREATED')
        .map((r) =>
          r.status === 'DUPLICATE'
            ? `《${r.title}》与已有资料《${r.existingDocumentTitle ?? r.title}》内容相同，已跳过（如需更新请使用「更新为新版本」）`
            : `《${r.title}》：${r.errorMessage ?? '提交失败'}`,
        );
      if (res.createdCount > 0) {
        toast.success(`已提交 ${res.createdCount} 份资料，AI 正在后台学习`);
        props.onSubmitted();
      }
      if (issues.length === 0) {
        props.onOpenChange(false);
      } else {
        setBatchNotes(issues);
        const createdFileIds = new Set(
          res.results
            .filter((r) => r.status === 'CREATED')
            .map((r) => submittedFileIds[r.index])
            .filter((id): id is string => Boolean(id)),
        );
        setPendingItems((prev) => prev.filter((it) => !createdFileIds.has(it.file.fileId)));
      }
    } catch (err) {
      if (isBillingBlockError(err)) setBillingBlocked(true);
      setError(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const acceptMimes = isOverride && props.overrideDoc
    ? (props.overrideDoc.sourceType === 'IMAGE' ? KB_IMAGE_ACCEPT_MIMES : KB_DOC_ACCEPT_MIMES)
    : KB_UNIFIED_ACCEPT_MIMES;

  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      size="lg"
      title={isOverride ? '更新为新版本' : '上传资料'}
      description={
        isOverride
          ? `正在更新《${props.overrideDoc?.title ?? ''}》，新版学习完成前 AI 会继续用旧版接待。`
          : '支持一次上传最多 10 份文档或海报图片（PDF / Word / Excel / 图片），AI 会自动阅读学习。'
      }
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>取消</Button>
          <Button type="button" variant="primary" loading={submitting} onClick={() => void handleSubmit()}>
            {isOverride ? '提交新版本' : pendingItems.length > 1 ? `提交 ${pendingItems.length} 份资料` : '提交学习'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {!isOverride ? (
          <SegmentedControl
            aria-label="选择上传方式"
            value={mode}
            onValueChange={(v) => { setMode(v as EntryMode); setError(null); setBatchNotes([]); }}
            options={[
              { value: 'FILES', label: '上传文件 / 图片（支持批量）' },
              { value: 'PLAIN_TEXT', label: '直接粘贴文字' },
            ]}
          />
        ) : null}

        {billingBlocked ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>当前算力积分不足或账户已冻结，暂无法提交学习。</span>
              <Button type="button" variant="primary" size="sm" onClick={() => { props.onOpenChange(false); void navigate('/settings/billing'); }}>
                前往订阅与账本
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {error && !billingBlocked ? <InlineCallout tone="error">{error}</InlineCallout> : null}
        {batchNotes.length > 0 ? (
          <InlineCallout tone="warn">
            <div className="space-y-1">
              {batchNotes.map((msg) => <Text as="p" key={msg} size="label">{msg}</Text>)}
            </div>
          </InlineCallout>
        ) : null}

        {mode === 'FILES' ? (
          <div className="space-y-3">
            <FileUploader
              label={isOverride ? '选择新版文件' : '拖入或选择文件/图片（单次最多 10 份）'}
              accept={acceptMimes}
              maxSizeBytes={KB_BROWSER_CONSTANTS.MAX_DOCUMENT_BYTES}
              maxCount={isOverride ? 1 : 10}
              value={pendingItems.map((it) => it.file)}
              onUpload={handleUpload}
              onPreview={async (fileId) => (await fileApi.downloadUrl(fileId)).downloadUrl}
              onRemove={(fileId) => handleRemoveFile(fileId)}
            />

            {!isOverride && pendingItems.length > 0 ? (
              <div className="space-y-2">
                <Text size="label" tone="muted">已上传 {pendingItems.length} 份（可按需修改显示名称）</Text>
                {pendingItems.map((item, idx) => (
                  <div key={item.file.fileId} className="flex items-center gap-2">
                    <Tag tone={item.sourceType === 'IMAGE' ? 'wathet' : 'blue'}>
                      {item.sourceType === 'IMAGE' ? '图片' : '文档'}
                    </Tag>
                    <div className="min-w-0 flex-1">
                      <TextInput
                        name={`upload-title-${idx}`}
                        autoComplete="off"
                        aria-label={`第 ${idx + 1} 份资料标题`}
                        value={item.title}
                        disabled={submitting}
                        maxLength={200}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          setPendingItems((prev) =>
                            prev.map((p) => (p.file.fileId === item.file.fileId ? { ...p, title: nextVal } : p)),
                          );
                        }}
                      />
                    </div>
                    <Button type="button" variant="text" size="sm" disabled={submitting} aria-label={`移除 ${item.title}`} onClick={() => handleRemoveFile(item.file.fileId)}>
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}

            {isOverride ? (
              <FormField label="资料标题">
                {(control) => <TextInput {...control} value={title} maxLength={200} autoComplete="off" onChange={(e) => setTitle(e.target.value)} />}
              </FormField>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <FormField label="资料标题">
              {(control) => <TextInput {...control} value={title} maxLength={200} autoComplete="off" placeholder="例如：2026 夏季门店服务价目" onChange={(e) => setTitle(e.target.value)} />}
            </FormField>
            <FormField label="正文内容" description="直接粘贴门店政策、话术或说明，最多 50 万字">
              {(control) => <Textarea {...control} value={plainText} rows={7} placeholder="粘贴要教给 AI 的正文内容…" onChange={(e) => setPlainText(e.target.value)} />}
            </FormField>
          </div>
        )}

        <div>
          <Button type="button" variant="text" size="sm" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}>
            更多设置（有效期 / 扫描件解析）
            {advancedOpen ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
          </Button>
          {advancedOpen ? (
            <div className="mt-3 space-y-4">
              <FormField label="生效周期（选填）" description="适合限时促销活动资料，到期后 AI 自动停止引用">
                {() => <DateRange value={range} onChange={setRange} placeholder="长期有效（不限起止日期）" ariaLabel="生效周期" />}
              </FormField>
              {(mode === 'FILES' && (hasFileType || pendingItems.length === 0)) ? (
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <Text as="p" size="label" weight="medium">扫描件文字识别（OCR）</Text>
                    <Text as="p" size="label" tone="muted">仅当 PDF 是拍照/扫描件无法选中文字时开启</Text>
                  </div>
                  <Switch checked={forceOcr} onCheckedChange={setForceOcr} aria-label="扫描件文字识别" />
                </div>
              ) : null}
              {mode === 'FILES' && hasImageType ? (
                <FormField label="图片识别模式" description="普通海报选默认即可；密密麻麻的表格/合同截图可选高精度识别">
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
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
