import type { FileId } from '@lingshu/shared';
import { useEffect, useState } from 'react';

/** 通过宿主注入的只读 resolveMediaUrl 获取受控 COS 签名预览链接（组件内零 fetch，满足 U8） */
export function useResolvedMediaUrl(
  fileId: FileId | undefined,
  resolver?: (id: FileId) => Promise<string>,
): { readonly url: string | null; readonly loading: boolean } {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!fileId || !resolver) {
      setUrl(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    resolver(fileId)
      .then((signed) => {
        if (!cancelled) {
          setUrl(signed || null);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setUrl(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [fileId, resolver]);

  return { url, loading };
}
