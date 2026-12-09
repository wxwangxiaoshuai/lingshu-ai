import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { FileId, KbDocumentId, KbId, KbImageParseMode } from '@lingshu/shared';
import { KB_BROWSER_CONSTANTS, KB_IMAGE_PARSE_MODE_LABELS } from '@lingshu/shared/kb-labels';
import {
  AlertDialog,
  Button,
  DateRange,
  Drawer,
  FileUploader,
  FormField,
  InlineCallout,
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
import { MerchantApiError } from '../../../api-client';
import { fileApi } from '../../../api/file-api';
import { merchantKbApi, type KbDocumentDto } from '../../../api/kb-api';
import { useFileUpload } from '../../../hooks/use-file-upload';
import {
  KB_DOC_ACCEPT_MIMES,
  KB_IMAGE_ACCEPT_MIMES,
  dateRangeFromIso,
  isBillingBlockError,
  toShanghaiEndIso,
  toShanghaiStartIso,
} from '../kb-permissions';

type SourceMode = 'FILE' | 'IMAGE' | 'PLAIN_TEXT';

interface KbUploadDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kbId: KbId;
  readonly overrideDoc?: KbDocumentDto | null;
  readonly onSubmitted: () => void;
}

/** 640px 文档/图片/纯文本上传与零停机覆盖抽屉（含 409 按需覆盖弹窗与算力降级提示） */
export function KbUploadDrawer(props: KbUploadDrawerProps) {
  const navigate = useNavigate();
  const isOverride = Boolean(props.overrideDoc);
  const uploadDoc = useFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.DOCUMENT);
  const uploadImg = useFileUpload(KB_BROWSER_CONSTANTS.FILE_SCENES.IMAGE);

  const [mode, setMode] = useState<SourceMode>('FILE');
  const [title, setTitle] = useState('');
  const [files, setFiles] = useState<readonly UploadedFile[]>([]);
  const [plainText, setPlainText] = useState('');
  const [forceOcr, setForceOcr] = useState(false);
  const [imageParseMode, setImageParseMode] = useState<KbImageParseMode>('STANDARD_VLM');
  const [range, setRange] = useState<DateRangeValue>({ from: null, to: null });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [billingBlocked, setBillingBlocked] = useState(false);
  const [duplicateConflict, setDuplicateConflict] = useState<{
    readonly existingDocumentId: KbDocumentId;
    readonly existingDocumentTitle: string;
  } | null>(null);

  useEffect(() => {
    if (!props.open) return;
    setError(null);
    setBillingBlocked(false);
    setDuplicateConflict(null);
    setFiles([]);
    setPlainText('');
    setForceOcr(false);
    setImageParseMode('STANDARD_VLM');
    if (props.overrideDoc) {
      setMode(props.overrideDoc.sourceType === 'IMAGE' ? 'IMAGE' : props.overrideDoc.sourceType === 'PLAIN_TEXT' ? 'PLAIN_TEXT' : 'FILE');
      setTitle(props.overrideDoc.title);
      setRange(dateRangeFromIso(props.overrideDoc.effectiveFrom, props.overrideDoc.expiresAt));
    } else {
      setMode('FILE');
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
    const uploaded =
      mode === 'IMAGE'
        ? await uploadImg(file, attempt, onProgress, signal)
        : await uploadDoc(file, attempt, onProgress, signal);
    setFiles([uploaded]);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    return uploaded;
  };

  const submitWithPolicy = async (policy: 'REJECT' | 'OVERWRITE') => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('请输入文档标题');
      return;
    }
    if (mode !== 'PLAIN_TEXT' && files.length === 0) {
      setError(mode === 'IMAGE' ? '请先上传图片文件' : '请先上传文档文件');
      return;
    }
    if (mode === 'PLAIN_TEXT' && !plainText.trim()) {
      setError('请输入正文内容');
      return;
    }
    setSubmitting(true);
    setError(null);
    setBillingBlocked(false);
    try {
      const storageFileId = files[0]?.fileId as FileId | undefined;
      const effectiveFrom = toShanghaiStartIso(range.from);
      const expiresAt = toShanghaiEndIso(range.to);

      if (isOverride && props.overrideDoc) {
        await merchantKbApi.overrideDocument(props.kbId, props.overrideDoc.id, {
          title: trimmedTitle,
          storageFileId: mode === 'PLAIN_TEXT' ? undefined : storageFileId,
          plainText: mode === 'PLAIN_TEXT' ? plainText.trim() : undefined,
          forceOcr: mode === 'FILE' ? forceOcr : undefined,
          imageParseMode: mode === 'IMAGE' ? imageParseMode : undefined,
          effectiveFrom,
          expiresAt,
        });
        toast.success('新版本已提交解析，生效前将继续使用旧版本检索');
      } else {
        await merchantKbApi.submitDocument(props.kbId, {
          title: trimmedTitle,
          sourceType: mode,
          sourceChannel: 'manual_upload',
          storageFileId: mode === 'PLAIN_TEXT' ? undefined : storageFileId,
          plainText: mode === 'PLAIN_TEXT' ? plainText.trim() : undefined,
          duplicatePolicy: policy,
          forceOcr: mode === 'FILE' ? forceOcr : undefined,
          imageParseMode: mode === 'IMAGE' ? imageParseMode : undefined,
          effectiveFrom,
          expiresAt,
        });
        toast.success(policy === 'OVERWRITE' ? '已提交零停机覆盖更新' : '资料已提交，正在后台解析入库');
      }
      setDuplicateConflict(null);
      props.onSubmitted();
      props.onOpenChange(false);
    } catch (err) {
      if (err instanceof MerchantApiError && err.code === 'KB_DUPLICATE_DOCUMENT') {
        const meta = err.meta ?? {};
        const existingId = typeof meta.existingDocumentId === 'string' ? (meta.existingDocumentId as KbDocumentId) : null;
        const existingTitle = typeof meta.existingDocumentTitle === 'string' && meta.existingDocumentTitle
          ? meta.existingDocumentTitle
          : trimmedTitle;
        if (existingId) {
          setDuplicateConflict({ existingDocumentId: existingId, existingDocumentTitle: existingTitle });
          return;
        }
      }
      if (isBillingBlockError(err)) {
        setBillingBlocked(true);
      }
      setError(err instanceof Error ? err.message : '提交失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Drawer
        open={props.open}
        onOpenChange={props.onOpenChange}
        size="md"
        title={isOverride ? '零停机覆盖更新版本' : '上传资料'}
        description={
          isOverride
            ? `正在更新《${props.overrideDoc?.title ?? ''}》的新版本。`
            : '支持文档文件、图文海报与纯文本，自动切片并构建多模态检索索引。'
        }
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => props.onOpenChange(false)}>
              取消
            </Button>
            <Button type="button" variant="primary" loading={submitting} onClick={() => void submitWithPolicy('REJECT')}>
              {isOverride ? '提交新版本' : '提交入库'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {isOverride ? (
            <InlineCallout tone="info">
              新版本解析完成前，当前生效版本将继续为数字员工提供检索服务，不中断线上回答。
            </InlineCallout>
          ) : (
            <SegmentedControl
              aria-label="选择入库来源类型"
              value={mode}
              onValueChange={(v) => {
                setMode(v as SourceMode);
                setFiles([]);
                setError(null);
              }}
              options={[
                { value: 'FILE', label: '文档文件' },
                { value: 'IMAGE', label: '图文/海报' },
                { value: 'PLAIN_TEXT', label: '纯文本' },
              ]}
            />
          )}

          {billingBlocked ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>当前算力积分不足或账户已冻结，暂无法执行入库或召回测试。</span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    props.onOpenChange(false);
                    void navigate('/settings/billing');
                  }}
                >
                  前往订阅与账本
                </Button>
              </div>
            </InlineCallout>
          ) : null}

          {error && !billingBlocked ? <InlineCallout tone="error">{error}</InlineCallout> : null}

          <FormField label="文档标题">
            {(control) => (
              <TextInput
                {...control}
                value={title}
                maxLength={200}
                autoComplete="off"
                placeholder="例如：2026 夏季门店服务价目手册"
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </FormField>

          {mode !== 'PLAIN_TEXT' ? (
            <FileUploader
              label={mode === 'IMAGE' ? '上传图片' : '上传文档'}
              accept={mode === 'IMAGE' ? KB_IMAGE_ACCEPT_MIMES : KB_DOC_ACCEPT_MIMES}
              maxSizeBytes={mode === 'IMAGE' ? KB_BROWSER_CONSTANTS.MAX_IMAGE_BYTES : KB_BROWSER_CONSTANTS.MAX_DOCUMENT_BYTES}
              maxCount={1}
              value={files}
              onUpload={handleUpload}
              onPreview={async (fileId) => (await fileApi.downloadUrl(fileId)).downloadUrl}
              onRemove={() => setFiles([])}
            />
          ) : (
            <FormField label="正文内容" description="支持 Markdown 或纯文本，最多 50 万字符">
              {(control) => (
                <Textarea
                  {...control}
                  value={plainText}
                  rows={8}
                  placeholder="粘贴门店政策、话术模板或产品说明…"
                  onChange={(e) => setPlainText(e.target.value)}
                />
              )}
            </FormField>
          )}

          {mode === 'FILE' ? (
            <div className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <Text as="p" size="label" weight="medium">
                  强制扫描件 OCR
                </Text>
                <Text as="p" size="label" tone="muted">
                  仅对纯图片型 PDF 扫描件开启，普通文本 PDF 无需开启
                </Text>
              </div>
              <Switch checked={forceOcr} onCheckedChange={setForceOcr} aria-label="强制扫描件 OCR" />
            </div>
          ) : null}

          {mode === 'IMAGE' ? (
            <FormField
              label="图片解析模式"
              description="标准图文理解适合商品海报与说明图；高密 OCR 适合密集表格、合同条款与票据截图"
            >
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

          <FormField label="生效周期（选填）" description="选填，适用于限时促销活动资料，到期自动停止召回">
            {() => (
              <DateRange
                value={range}
                onChange={setRange}
                placeholder="长期有效（不限起止日期）"
                ariaLabel="生效周期"
              />
            )}
          </FormField>
        </div>
      </Drawer>

      <AlertDialog
        open={Boolean(duplicateConflict)}
        onOpenChange={(open) => {
          if (!open) setDuplicateConflict(null);
        }}
        title="检测到相同内容文档"
        description={`知识库中已存在《${duplicateConflict?.existingDocumentTitle ?? ''}》（与本次上传内容相同），是否用本次文件零停机覆盖已有文档？`}
        confirmLabel="零停机覆盖已有文档"
        cancelLabel="取消，保留原文档"
        loading={submitting}
        onConfirm={() => void submitWithPolicy('OVERWRITE')}
      />
    </>
  );
}
