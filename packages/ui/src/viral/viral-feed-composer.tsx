import { useRef } from 'react';
import { ImagePlus, Link2 } from 'lucide-react';
import { Button } from '../button.js';
import { SegmentedControl } from '../segmented-control.js';
import { Textarea } from '../textarea.js';
import { TextInput } from '../form-field.js';
import { cn } from '../utils/cn.js';

export interface ViralFeedImage {
  readonly id: string;
  readonly previewUrl: string;
}

export interface ViralFeedComposerProps {
  readonly mode: 'link' | 'mixed';
  readonly onModeChange: (next: 'link' | 'mixed') => void;
  readonly linkValue: string;
  readonly onLinkChange: (next: string) => void;
  readonly textValue: string;
  readonly onTextChange: (next: string) => void;
  readonly images?: readonly ViralFeedImage[];
  readonly onPickImages?: () => void;
  readonly onFilesSelected?: (files: readonly File[]) => void;
  readonly onRemoveImage?: (id: string) => void;
  readonly onPreviewImage?: (id: string) => void;
  readonly copyExpanded?: boolean;
  readonly onToggleCopyExpanded?: () => void;
  readonly errorText?: string;
}

/** 发起追爆输入器：链接 vs 图文/口播，最多 6 张图、正文 5,000 字 */
export function ViralFeedComposer(props: ViralFeedComposerProps) {
  const images = props.images ?? [];
  const copySize = Array.from(props.textValue).length;
  const mixed = props.mode === 'mixed';
  const fileRef = useRef<HTMLInputElement>(null);
  const pick = () => {
    if (props.onFilesSelected) fileRef.current?.click();
    else props.onPickImages?.();
  };

  /** 统一拦截粘贴事件中的截图文件，无需手动保存再选文件 */
  const handlePaste: React.ClipboardEventHandler<HTMLDivElement> = (event) => {
    if (!props.onFilesSelected) return;
    const files: File[] = [];
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      event.preventDefault();
      props.onFilesSelected(files);
    }
  };

  /** 支持将本机图片直接拖入上传区 */
  const handleDrop: React.DragEventHandler<HTMLButtonElement> = (event) => {
    event.preventDefault();
    if (!props.onFilesSelected) return;
    const files = Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length > 0) props.onFilesSelected(files);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4" onPaste={handlePaste}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SegmentedControl
          aria-label="参考内容类型"
          value={props.mode}
          onValueChange={(v) => props.onModeChange(v as 'link' | 'mixed')}
          options={[
            {
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                  链接
                </span>
              ),
              value: 'link',
            },
            {
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                  图文 / 口播
                </span>
              ),
              value: 'mixed',
            },
          ]}
        />
        <p className="pt-2 text-caption text-content-muted">
          {mixed ? '图片和文字可单独使用，也可一起提交' : '支持抖音 / 小红书 / 视频号 / 头条分享链接'}
        </p>
      </div>

      {mixed ? (
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto md:grid-cols-[minmax(0,36%)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-body font-semibold text-content">参考图片</span>
              <span className="num font-mono text-caption text-content-muted">{images.length} / 6</span>
            </div>
            <div className="grid min-h-[158px] grid-cols-3 grid-rows-2 gap-2">
              {images.map((img, idx) => (
                <figure key={img.id} className="relative m-0 min-w-0">
                  <button
                    type="button"
                    aria-label={`预览第 ${idx + 1} 张图片`}
                    onClick={() => props.onPreviewImage?.(img.id)}
                    className="block h-[75px] w-full overflow-hidden rounded-md outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
                  >
                    <img src={img.previewUrl} alt="" width={120} height={75} className="h-full w-full object-cover" />
                  </button>
                  <button
                    type="button"
                    aria-label={`移除第 ${idx + 1} 张图片`}
                    onClick={() => props.onRemoveImage?.(img.id)}
                    className="absolute right-1 top-1 grid size-6 place-items-center rounded-full bg-viral-cover-chip text-caption text-surface outline-none focus-visible:ring-2 focus-visible:ring-surface"
                  >
                    ×
                  </button>
                </figure>
              ))}
              {images.length < 6 ? (
                <button
                  type="button"
                  aria-label="添加参考图片"
                  onClick={pick}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={handleDrop}
                  className={cn(
                    'flex flex-col items-center justify-center gap-1 rounded-md border border-dashed border-brand/40 bg-workspace text-caption text-content-muted outline-none transition-colors duration-fast hover:border-brand focus-visible:ring-2 focus-visible:ring-brand/40',
                    images.length === 0 ? 'col-span-3 row-span-2' : '',
                  )}
                >
                  <ImagePlus className="h-6 w-6 text-brand-action" aria-hidden="true" />
                  {images.length === 0 ? (
                    <>
                      <span>
                        <b className="text-brand-action">选择图片</b> 或拖到这里
                      </span>
                      <small>也可以直接粘贴截图</small>
                    </>
                  ) : null}
                </button>
              ) : null}
            </div>
            <p className="whitespace-nowrap text-caption text-content-muted">JPG、PNG、WebP · 每张不超过 10 MB</p>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              aria-label="选择参考图片"
              onChange={(e) => {
                props.onFilesSelected?.(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center justify-between">
              <label htmlFor="viral-feed-text" className="text-body font-semibold text-content">
                图文正文或口播稿
              </label>
              {props.onToggleCopyExpanded ? (
                <Button size="sm" variant="link" onClick={props.onToggleCopyExpanded}>
                  {props.copyExpanded ? '收起编辑' : '展开编辑'}
                </Button>
              ) : null}
            </div>
            <Textarea
              id="viral-feed-text"
              name="referenceCopy"
              autoComplete="off"
              rows={props.copyExpanded ? 12 : 5}
              maxLength={5000}
              value={props.textValue}
              onChange={(e) => props.onTextChange(e.target.value)}
              placeholder="粘贴整篇笔记、口播稿，或补充图片里的关键信息…"
              aria-describedby="viral-feed-copy-size"
            />
            <span
              id="viral-feed-copy-size"
              className={cn('num self-end font-mono text-caption', copySize > 5000 ? 'text-danger' : 'text-content-muted')}
            >
              {copySize.toLocaleString('zh-CN')} / 5,000
            </span>
          </div>
        </div>
      ) : (
        <TextInput
          id="viral-feed-link"
          name="referenceLink"
          type="url"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          aria-label="输入参考内容"
          value={props.linkValue}
          onChange={(e) => props.onLinkChange(e.target.value)}
          placeholder="粘贴一条分享链接，帮你拆解亮点，生成适合本店的内容…"
          className="h-control-viral-feed"
        />
      )}
      {props.errorText ? (
        <p role="alert" className="text-caption text-danger">
          {props.errorText}
        </p>
      ) : null}
    </div>
  );
}
