import { useCallback, useRef, useState } from 'react';
import type { KbChunkAssetId } from '@lingshu/shared';
import { merchantKbApi } from '../../api/kb-api';

interface CachedAssetUrl {
  readonly url: string;
  readonly expiresAtMs: number;
}

const EARLY_EXPIRE_BUFFER_MS = 30_000;

/**
 * 内嵌图受控签名 URL 组件级缓存 Hook（D-06）：
 * 提前 30 秒视为过期，并发去重，不持久化至 localStorage，避免泄露或重复签发。
 */
export function useKbAssetPreview() {
  const cacheRef = useRef(new Map<string, CachedAssetUrl>());
  const pendingRef = useRef(new Map<string, Promise<string | null>>());
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});

  const ensureAssetUrl = useCallback(async (assetId: KbChunkAssetId): Promise<string | null> => {
    const now = Date.now();
    const cached = cacheRef.current.get(assetId);
    if (cached && cached.expiresAtMs - EARLY_EXPIRE_BUFFER_MS > now) {
      return cached.url;
    }
    const existing = pendingRef.current.get(assetId);
    if (existing) return existing;

    const task = merchantKbApi
      .getAssetDownloadUrl(assetId)
      .then((res) => {
        const expMs = Date.parse(res.expiresAt);
        const expiresAtMs = Number.isNaN(expMs) ? Date.now() + 240_000 : expMs;
        cacheRef.current.set(assetId, { url: res.downloadUrl, expiresAtMs });
        setUrls((prev) => (prev[assetId] === res.downloadUrl ? prev : { ...prev, [assetId]: res.downloadUrl }));
        return res.downloadUrl;
      })
      .catch(() => null)
      .finally(() => {
        pendingRef.current.delete(assetId);
      });

    pendingRef.current.set(assetId, task);
    return task;
  }, []);

  return { urls, ensureAssetUrl };
}
