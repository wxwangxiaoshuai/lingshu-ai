import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, ZoomIn, ZoomOut } from 'lucide-react';
import { Button } from './button.js';
import { Modal } from './dialog.js';

export interface PreviewDocument {
  readonly fileId: string;
  readonly name: string;
  readonly mimeType?: string;
  readonly previewUrl?: string;
}

interface PreviewProps {
  files: readonly PreviewDocument[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  resolveUrl?: (id: string) => Promise<string>;
}

/** 每次打开或切换材料才请求短时链接，不在历史列表预签整批原件。 */
export function DocumentPreview({ files, index, onIndexChange, onClose, resolveUrl }: PreviewProps) {
  const file = files[index];
  if (!file) return null;
  return (
    <Modal open size="xl" title="附件预览" onOpenChange={open => { if (!open) onClose(); }}
      headerActions={files.length > 1 ? (
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" aria-label="上一份" disabled={!index} onClick={() => onIndexChange(index - 1)}>
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <span className="text-label tabular-nums">{index + 1} / {files.length}</span>
          <Button size="icon" variant="ghost" aria-label="下一份" disabled={index >= files.length - 1} onClick={() => onIndexChange(index + 1)}>
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      ) : undefined}>
      <DocumentBody key={file.fileId} file={file} resolveUrl={resolveUrl} />
    </Modal>
  );
}

function DocumentBody({ file, resolveUrl }: { file: PreviewDocument; resolveUrl?: PreviewProps['resolveUrl'] }) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [revision, retry] = useState(0);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    let current = true;
    setFailed(false);
    setUrl(undefined);
    const request = resolveUrl ? resolveUrl(file.fileId) : Promise.resolve(file.previewUrl);
    void request.then(value => {
      if (!current) return;
      setUrl(value);
      setFailed(!value);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [file.fileId, file.previewUrl, resolveUrl, revision]);
  const pdf = file.mimeType ? file.mimeType === 'application/pdf'
    : /\.pdf(?:$|[?#])/i.test(url ?? '') || /\.pdf$/i.test(file.name);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-all text-body font-medium" aria-live="polite">{file.name}</span>
        <div className="flex items-center gap-1">
          {!pdf && !failed && <ZoomControls zoom={zoom} onChange={setZoom} />}
          <Button variant="text" size="sm" onClick={() => retry(n => n + 1)}>
            <RefreshCw className="size-4" aria-hidden="true" />重新加载
          </Button>
        </div>
      </div>
      <div className="h-[min(65dvh,760px)] overflow-auto rounded-lg bg-surface-subtle" tabIndex={0} aria-label="附件内容">
        {failed ? <p className="p-6 text-center" role="alert">附件加载失败，请重新加载</p>
          : !url ? <p className="p-6 text-center" role="status">正在加载附件…</p>
          : pdf ? <object key={revision} data={url} type="application/pdf" aria-label={file.name} className="size-full">
            当前浏览器无法显示此 PDF，请重新加载或使用支持 PDF 预览的浏览器。
          </object>
          : <img src={url} alt={file.name} referrerPolicy="no-referrer" onError={() => setFailed(true)}
              className="max-w-none object-contain" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }} />}
      </div>
    </div>
  );
}

function ZoomControls({ zoom, onChange }: { zoom: number; onChange: (value: number) => void }) {
  return (
    <>
      <Button size="icon" variant="ghost" aria-label="缩小" disabled={zoom <= 1} onClick={() => onChange(zoom - 0.5)}>
        <ZoomOut className="size-4" aria-hidden="true" />
      </Button>
      <Button size="sm" variant="text" aria-label="适应窗口" onClick={() => onChange(1)}>{zoom * 100}%</Button>
      <Button size="icon" variant="ghost" aria-label="放大" disabled={zoom >= 4} onClick={() => onChange(zoom + 0.5)}>
        <ZoomIn className="size-4" aria-hidden="true" />
      </Button>
    </>
  );
}
