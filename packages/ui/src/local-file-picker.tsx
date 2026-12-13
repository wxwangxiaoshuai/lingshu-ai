import { useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { FileText, Paperclip, Upload, X } from 'lucide-react';
import { Button } from './button.js';
import { cn } from './utils/cn.js';

export interface LocalFilePickerProps {
  /** 允许的扩展名或 MIME 类型，例如 ['.csv', 'text/csv'] */
  readonly accept: readonly string[];
  /** 最大字节数，默认 5MB */
  readonly maxSizeBytes?: number;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly hint?: string;
  readonly selectedFileName?: string | null;
  readonly error?: string;
  /** dropzone：导入场景虚线大区；toolbar：工作台工具栏等量级图标按钮 */
  readonly variant?: 'dropzone' | 'toolbar';
  /** toolbar 只显示回形针，文案留在 aria-label（对齐工作台输入条） */
  readonly iconOnly?: boolean;
  readonly onSelect: (file: File) => void;
  readonly onClear?: () => void;
  readonly onReject?: (reason: string) => void;
  readonly className?: string;
}

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

function matchesAccept(file: File, accept: readonly string[]): boolean {
  if (accept.length === 0) return true;
  const lowerName = file.name.toLowerCase();
  const lowerType = file.type.toLowerCase();
  return accept.some((rule) => {
    const r = rule.trim().toLowerCase();
    if (!r) return false;
    if (r.startsWith('.')) return lowerName.endsWith(r);
    if (r.endsWith('/*')) return lowerType.startsWith(r.slice(0, -1));
    return lowerType === r;
  });
}

function formatLimitLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

/**
 * 本地文件同步选取原语（不走对象存储直传，适用于 CSV / 文本导入等客户端解析场景）。
 * 选完文件后自动重置 input.value，允许用户修正同名文件后再次触发选择。
 */
export function LocalFilePicker({
  accept,
  maxSizeBytes = DEFAULT_MAX_BYTES,
  disabled = false,
  label = '点击选择或拖拽文件到此处',
  hint,
  selectedFileName,
  error,
  variant = 'dropzone',
  iconOnly = false,
  onSelect,
  onClear,
  onReject,
  className,
}: LocalFilePickerProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const validateAndEmit = (file: File | undefined) => {
    if (!file || disabled) return;
    if (!matchesAccept(file, accept)) {
      onReject?.(`不支持的文件格式，请上传 ${accept.join(' / ')} 文件`);
      return;
    }
    if (file.size > maxSizeBytes) {
      onReject?.(`文件体积超过上限（最大 ${formatLimitLabel(maxSizeBytes)}）`);
      return;
    }
    onSelect(file);
  };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // 重置 value 允许用户修正同名文件后重复触发 onChange
    e.target.value = '';
    validateAndEmit(file);
  };

  const handleTrigger = () => {
    if (disabled) return;
    inputRef.current?.click();
  };

  const handleDragOver = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (!disabled) setDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    validateAndEmit(e.dataTransfer.files[0]);
  };

  const triggerLabel = selectedFileName ? `重新选择文件，当前已选 ${selectedFileName}` : label;

  return (
    <div className={cn(variant === 'toolbar' ? 'inline-flex' : 'space-y-2', className)}>
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={accept.join(',')}
        disabled={disabled}
        onChange={handleChange}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
      />
      {variant === 'toolbar' ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          aria-label={triggerLabel}
          title={label}
          onClick={handleTrigger}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(dragging && 'bg-brand-soft text-brand')}
        >
          {iconOnly ? (
            <Paperclip className="h-4 w-4" aria-hidden="true" />
          ) : (
            <>
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              {selectedFileName ? '已选附件' : label}
            </>
          )}
        </Button>
      ) : (
        <button
          type="button"
          disabled={disabled}
          aria-label={triggerLabel}
          onClick={handleTrigger}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={cn(
            'flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors duration-150',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1',
            disabled
              ? 'cursor-not-allowed border-hairline bg-surface-subtle text-content-disabled'
              : dragging
                ? 'border-brand bg-surface-selected text-brand'
                : error
                  ? 'border-danger-border bg-danger-surface text-content hover:border-danger'
                  : 'border-outline bg-surface text-content hover:border-brand hover:bg-surface-subtle',
          )}
        >
          <Upload className="h-5 w-5 text-content-muted" aria-hidden="true" />
          <span className="text-body font-medium text-content">{label}</span>
          {hint ? <span className="text-caption text-content-muted">{hint}</span> : null}
        </button>
      )}

      {variant === 'dropzone' && selectedFileName ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface-subtle px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <span className="truncate text-caption font-medium text-content">{selectedFileName}</span>
          </div>
          {onClear ? (
            <Button
              variant="text"
              size="sm"
              disabled={disabled}
              aria-label={`移除文件 ${selectedFileName}`}
              onClick={onClear}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
              移除
            </Button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
