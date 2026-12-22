import { DocumentPreview } from './document-preview.js';
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import { ExternalLink, FileText, RefreshCw, Upload } from 'lucide-react';
import { Button } from './button.js';
import { Progress } from './progress.js';
import { Icon, Surface, Text } from './primitives.js';

/** 一次文件选择对应的上传尝试。重试复用同一把 key，不在组件内换键。 */
export interface UploadAttempt {
  readonly key: string;
  fileId?: string;
  putDone: boolean;
}

export interface UploadedFile {
  readonly fileId: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly mimeType?: string;
  readonly previewUrl?: string;
}

/** 画廊静态样张，不发起上传 */
export interface FileUploadFixture {
  readonly name: string;
  readonly progress: number;
  readonly error?: string;
}

export interface FileUploaderProps {
  readonly accept: readonly string[];
  readonly maxSizeBytes: number;
  readonly maxCount?: number;
  readonly value: readonly UploadedFile[];
  readonly disabled?: boolean;
  readonly error?: string;
  readonly label?: string;
  readonly hint?: string;
  readonly fixture?: FileUploadFixture;
  readonly onUpload: (
    file: File,
    attempt: UploadAttempt,
    onProgress: (ratio: number) => void,
    signal: AbortSignal,
  ) => Promise<UploadedFile>;
  readonly previewInModal?: boolean;
  readonly onPreview?: (fileId: string) => Promise<string>;
  readonly onRemove: (fileId: string) => void;
}

interface PendingItem {
  readonly localId: string;
  readonly file: File;
  readonly attempt: UploadAttempt;
  readonly progress: number;
  readonly error?: string;
  readonly controller: AbortController;
  readonly replaceFileId?: string;
}

const MIME_SHORT: Record<string, string> = {
  'image/jpeg': 'JPG',
  'image/jpg': 'JPG',
  'image/png': 'PNG',
  'image/webp': 'WEBP',
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'XLSX',
  'text/csv': 'CSV',
  'text/markdown': 'MD',
  'text/plain': 'TXT',
};

const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);

function resolveFileMime(file: Pick<File, 'name' | 'type'>): string {
  const raw = file.type.trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream' && raw !== 'application/vnd.ms-excel') {
    return raw;
  }
  const dot = file.name.lastIndexOf('.');
  if (dot > 0 && dot < file.name.length - 1) {
    const ext = file.name.slice(dot + 1).toLowerCase();
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  }
  return raw;
}

/** 正向图片白名单判断，避免将 .docx/.xlsx/.csv/.md/.txt 渲染为 <img> 触发裂图 */
function isImageFile(file: UploadedFile): boolean {
  const mime = file.mimeType?.trim().toLowerCase() ?? '';
  if (IMAGE_MIMES.has(mime)) return true;
  const dot = file.name.lastIndexOf('.');
  if (dot > 0 && dot < file.name.length - 1) {
    return IMAGE_EXTS.has(file.name.slice(dot + 1).toLowerCase());
  }
  return false;
}

export function formatBytes(size: number): string {
  if (size < 1024) return `${size}\u00A0B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)}\u00A0KB`;
  return `${(size / (1024 * 1024)).toFixed(1)}\u00A0MB`;
}

function defaultHint(accept: readonly string[], maxSizeBytes: number): string {
  const labels = [...new Set(accept.map((mime) => MIME_SHORT[mime.toLowerCase()] ?? mime))];
  const limit = maxSizeBytes >= 1024 * 1024
    ? `${Math.round(maxSizeBytes / (1024 * 1024))}\u00A0MB`
    : formatBytes(maxSizeBytes);
  return `支持 ${labels.join('、')}，不超过 ${limit}`;
}

function rejectReason(file: File, accept: readonly string[], maxSizeBytes: number): string | null {
  const resolvedMime = resolveFileMime(file);
  if (!accept.some((item) => item.toLowerCase() === resolvedMime)) return '文件类型不符合要求';
  if (file.size <= 0) return '文件是空的';
  if (file.size > maxSizeBytes) return '文件超过大小限制';
  return null;
}

function liveText(error: string | null, pending: readonly PendingItem[], selected: number): string {
  if (error) return error;
  if (pending.some((item) => item.error)) return '上传失败，可以重试';
  if (pending.length > 0) return `正在上传 ${pending.length} 个文件`;
  if (selected > 0) return `已选择 ${selected} 个文件`;
  return '尚未选择文件';
}

function usePendingUploads(onUpload: FileUploaderProps['onUpload'], onReplaceCommit: (oldFileId: string) => void) {
  const [pending, setPending] = useState<readonly PendingItem[]>([]);
  const patch = (localId: string, next: Partial<PendingItem>) => {
    setPending((curr) => curr.map((item) => (item.localId === localId ? { ...item, ...next } : item)));
  };
  const run = (item: PendingItem) => {
    let lastTick = 0;
    void onUpload(item.file, item.attempt, (ratio) => {
      const now = Date.now();
      if (ratio < 1 && now - lastTick < 100) return;
      lastTick = now;
      patch(item.localId, { progress: ratio, error: undefined });
    }, item.controller.signal).then((uploaded) => {
      setPending((curr) => curr.filter((row) => row.localId !== item.localId));
      if (item.replaceFileId && item.replaceFileId !== uploaded.fileId) {
        onReplaceCommit(item.replaceFileId);
      }
    }).catch((err: unknown) => {
      const aborted = item.controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
      if (aborted) {
        setPending((curr) => curr.filter((row) => row.localId !== item.localId));
        return;
      }
      patch(item.localId, { error: err instanceof Error ? err.message : '上传失败，请重试' });
    });
  };
  const start = (file: File, replaceFileId?: string) => {
    const item: PendingItem = {
      localId: crypto.randomUUID(),
      file,
      attempt: { key: crypto.randomUUID(), putDone: false },
      progress: 0,
      controller: new AbortController(),
      replaceFileId,
    };
    setPending((curr) => [...curr, item]);
    run(item);
  };
  const retry = (item: PendingItem) => {
    const next = { ...item, controller: new AbortController(), error: undefined, progress: item.attempt.putDone ? 1 : 0 };
    setPending((curr) => curr.map((row) => (row.localId === item.localId ? next : row)));
    run(next);
  };
  const cancel = (item: PendingItem) => {
    item.controller.abort();
    setPending((curr) => curr.filter((row) => row.localId !== item.localId));
  };
  return { pending, start, retry, cancel };
}

/** 业务无关的文件选择器：支持内嵌图片直显预览、失效刷新、本地校验、进度与取消。 */
export function FileUploader(props: FileUploaderProps) {
  const maxCount = props.maxCount ?? 1;
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceId = useRef<string | null>(null);
  const uploads = usePendingUploads(props.onUpload, props.onRemove);
  const [localError, setLocalError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const activePending = uploads.pending.filter((item) => !item.replaceFileId).length;
  const occupied = props.value.length + activePending + (props.fixture ? 1 : 0);
  const atLimit = occupied >= maxCount;

  const takeFiles = (list: FileList | readonly File[]) => {
    const incoming = [...list];
    const replacing = replaceId.current;
    replaceId.current = null;
    const room = replacing ? 1 : maxCount - occupied;
    if (incoming.length === 0 || room <= 0) {
      if (room <= 0) setLocalError('已达到文件数量上限');
      return;
    }
    const accepted = incoming.slice(0, room).filter((file) => {
      const invalid = rejectReason(file, props.accept, props.maxSizeBytes);
      if (invalid) setLocalError(invalid);
      return !invalid;
    });
    if (accepted.length === 0) return;
    setLocalError(null);
    accepted.forEach((file) => uploads.start(file, replacing ?? undefined));
  };

  const openPicker = (nextReplaceId?: string) => {
    replaceId.current = nextReplaceId ?? null;
    inputRef.current?.click();
  };

  const [previewId, setPreviewId] = useState<string>();
  const handleOpenPreview = async (file: UploadedFile) => {
    const fileId = file.fileId;
    if (props.previewInModal) {
      setPreviewId(fileId);
      return;
    }
    if (!props.onPreview) return;
    setLocalError(null);
    try {
      const url = await props.onPreview(fileId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : '预览链接获取失败，请稍后重试');
    }
  };

  const hintText = props.hint ?? defaultHint(props.accept, props.maxSizeBytes);

  return (
    <div
      className="space-y-2"
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        if (!props.disabled && !atLimit) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragging(false);
        if (!props.disabled) takeFiles(event.dataTransfer.files);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <Text as="p" size="label" weight="medium">{props.label ?? '上传文件'}</Text>
        <Text size="label" tone="subtle" mono>{`${occupied}/${maxCount}`}</Text>
      </div>
      <div role="status" aria-live="polite" className="sr-only">
        {liveText(localError ?? props.error ?? null, uploads.pending, props.value.length)}
      </div>
      {props.value.map((file) => (
        <FileRow
          key={file.fileId}
          file={file}
          disabled={props.disabled}
          previewInModal={props.previewInModal}
          onFetchPreview={props.onPreview}
          onPreview={props.onPreview ? () => void handleOpenPreview(file) : undefined}
          onReplace={() => openPicker(file.fileId)}
          onRemove={() => props.onRemove(file.fileId)}
        />
      ))}
      {props.fixture ? <FixtureRow fixture={props.fixture} /> : null}
      {uploads.pending.map((item) => (
        <PendingRow key={item.localId} item={item} onCancel={() => uploads.cancel(item)} onRetry={() => uploads.retry(item)} />
      ))}
      <Surface
        tone={dragging ? 'selected' : 'subtle'}
        radius="md"
        border="hairline"
        padding="sm"
        className="flex items-center justify-between gap-3"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon tone={dragging ? 'brand' : 'muted'}><Upload className="size-4" /></Icon>
          <Text size="label" tone="muted" truncate>{dragging ? '松开即可上传文件' : hintText}</Text>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={`${props.label ?? '上传文件'}，选择文件`}
          disabled={props.disabled || atLimit}
          onClick={() => openPicker()}
          onKeyDown={(event) => onPickerKey(event, () => openPicker())}
        >
          选择文件
        </Button>
      </Surface>
      {previewId && <DocumentPreview files={props.value} index={props.value.findIndex(item => item.fileId === previewId)}
        resolveUrl={props.onPreview} onClose={() => setPreviewId(undefined)}
        onIndexChange={index => setPreviewId(props.value[index]?.fileId)} />}
      {localError || props.error ? <Text as="p" size="label" tone="danger" role="alert">{localError ?? props.error}</Text> : null}
      <FileInput inputRef={inputRef} accept={props.accept} multiple={maxCount > 1} disabled={props.disabled} onPick={takeFiles} />
    </div>
  );
}

function onPickerKey(event: KeyboardEvent<HTMLButtonElement>, open: () => void) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  open();
}

export function FileInput(props: {
  inputRef: RefObject<HTMLInputElement | null>;
  accept: readonly string[];
  multiple: boolean;
  disabled?: boolean;
  onPick: (files: FileList) => void;
}) {
  return (
    <input
      ref={props.inputRef}
      type="file"
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      accept={props.accept.join(',')}
      multiple={props.multiple}
      disabled={props.disabled}
      onChange={(event: ChangeEvent<HTMLInputElement>) => {
        if (event.target.files) props.onPick(event.target.files);
        event.target.value = '';
      }}
    />
  );
}

function FileRow(props: {
  file: UploadedFile;
  disabled?: boolean;
  previewInModal?: boolean;
  onFetchPreview?: (fileId: string) => Promise<string>;
  onPreview?: () => void;
  onReplace: () => void;
  onRemove: () => void;
}) {
  const isImage = isImageFile(props.file);
  const [imgUrl, setImgUrl] = useState<string | null>(props.file.previewUrl ?? null);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    setImgUrl(props.file.previewUrl ?? null);
    setExpired(false);
  }, [props.file.fileId, props.file.previewUrl]);

  const refreshPreview = async () => {
    if (!props.onFetchPreview) return;
    setExpired(false);
    try {
      const next = await props.onFetchPreview(props.file.fileId);
      setImgUrl(next);
    } catch {
      setExpired(true);
    }
  };

  return (
    <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-2.5">
      {isImage && imgUrl && !expired ? (
        <div className="overflow-hidden rounded-md border border-hairline bg-surface-subtle">
          <img
            src={imgUrl}
            alt={props.file.name}
            width={480}
            height={200}
            className="max-h-[180px] w-full object-contain"
            onError={() => setExpired(true)}
          />
        </div>
      ) : null}
      {isImage && expired && props.onFetchPreview ? (
        <div className="flex items-center justify-between rounded-md border border-hairline bg-surface-subtle px-3 py-2">
          <Text size="label" tone="muted">预览已失效，点击刷新重新加载</Text>
          <Button type="button" variant="text" size="sm" onClick={() => void refreshPreview()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            刷新预览
          </Button>
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon tone="brand"><FileText className="size-4" /></Icon>
          <div className="min-w-0">
            <Text as="p" size="body" truncate>{props.file.name}</Text>
            {props.file.sizeBytes > 0 ? <Text as="p" size="label" tone="muted" mono>{formatBytes(props.file.sizeBytes)}</Text> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {props.onPreview ? (
            <Button type="button" variant="text" size="sm" aria-label={`预览 ${props.file.name}`} disabled={props.disabled} onClick={props.onPreview}>
              {isImage ? '查看原图' : '查看文件'}
              {!props.previewInModal && <ExternalLink className="size-3.5" aria-hidden="true" />}
            </Button>
          ) : null}
          <Button type="button" variant="text" size="sm" aria-label={`替换 ${props.file.name}`} disabled={props.disabled} onClick={props.onReplace}>替换</Button>
          <Button type="button" variant="text" size="sm" aria-label={`移除 ${props.file.name}`} disabled={props.disabled} onClick={props.onRemove}>移除</Button>
        </div>
      </div>
    </Surface>
  );
}

function FixtureRow(props: { fixture: FileUploadFixture }) {
  return (
    <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-2">
      <Text as="p" size="body">{props.fixture.name}</Text>
      {props.fixture.error
        ? <Text size="label" tone="danger">{props.fixture.error}</Text>
        : <Progress aria-label="上传进度" value={Math.round(props.fixture.progress * 100)} />}
    </Surface>
  );
}

function PendingRow(props: { item: PendingItem; onCancel: () => void; onRetry: () => void }) {
  return (
    <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Text as="p" size="body" truncate>{props.item.file.name}</Text>
        <div className="flex shrink-0 gap-1">
          {props.item.error ? <Button type="button" size="sm" variant="secondary" onClick={props.onRetry}>重试</Button> : null}
          <Button type="button" size="sm" variant="text" onClick={props.onCancel}>取消</Button>
        </div>
      </div>
      {props.item.error
        ? <Text size="label" tone="danger">{props.item.error}</Text>
        : <Progress aria-label="上传进度" value={Math.round(props.item.progress * 100)} />}
    </Surface>
  );
}
