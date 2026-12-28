import { useEffect, useState } from 'react';
import type { FileId } from '@lingshu/shared';
import { Button } from '../button.js';
import { useLiquidActionDispatch } from './liquid-action-button.js';

export function DesktopEvidencePreview({ evidenceFileId, taskTitle }: {
  readonly evidenceFileId: FileId;
  readonly taskTitle: string;
}) {
  const { adapter, dispatch } = useLiquidActionDispatch();
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setImgFailed(false);
    setResolvedUrl(null);
    if (!adapter.resolveMediaUrl) {
      return;
    }
    void adapter
      .resolveMediaUrl(evidenceFileId)
      .then((url: string | null) => {
        if (!cancelled) setResolvedUrl(url);
      })
      .catch(() => {
        if (!cancelled) setImgFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter.resolveMediaUrl, evidenceFileId]);

  if (imgFailed) return (
    <div className="rounded-lg border border-hairline px-3 py-2 text-label text-content-muted">
      存证截图暂时无法预览，可点击下方「查看全页存证」重新获取
    </div>
  );
  if (!resolvedUrl) return null;
  return (
    <Button variant="ghost" className="h-auto w-full p-0" aria-label="全页存证截屏"
      onClick={() => void dispatch({ kind: 'INSPECT_NAV', target: { modalKind: 'image', refId: evidenceFileId } })}>
      <img src={resolvedUrl} alt={`${taskTitle} 全页存证截图`} width={640} height={360}
        loading="lazy" onError={() => setImgFailed(true)}
        className="max-h-48 w-full rounded-lg border border-hairline object-cover object-top" />
    </Button>
  );
}
