import { useCallback } from 'react';
import type { FileId } from '@lingshu/shared';
import { resolveCanonicalMimeType } from '@lingshu/shared/kb-labels';
import type { UploadAttempt, UploadedFile } from '@lingshu/ui';
import { adminFileApi, type AdminPresignFileResult } from '../api/file-api';

function aborted(): DOMException {
  return new DOMException('已取消上传', 'AbortError');
}

function parseXhrError(xhr: XMLHttpRequest): string {
  try {
    const parsed = JSON.parse(xhr.responseText) as { message?: string };
    if (parsed?.message && parsed.message.trim().length > 0) return parsed.message.trim();
  } catch {
    // 走状态码兜底
  }
  if (xhr.status === 413) return '文件超过服务器单次上传上限，请压缩后重试';
  if (xhr.status === 403) return '上传凭证已失效或文件类型不匹配，请点击重试';
  return `文件上传失败（${xhr.status}），请点击重试`;
}

function putWithProgress(
  target: Pick<AdminPresignFileResult, 'uploadUrl' | 'method' | 'headers'>,
  file: File,
  onProgress: (ratio: number) => void,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!target.uploadUrl) {
      reject(new Error('缺少上传地址'));
      return;
    }
    if (signal.aborted) {
      reject(aborted());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      xhr.abort();
      finish(() => reject(aborted()));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    xhr.open(target.method ?? 'PUT', target.uploadUrl);
    for (const [key, value] of Object.entries(target.headers ?? {})) {
      if (key.toLowerCase() === 'content-length') continue;
      xhr.setRequestHeader(key, value);
    }
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      finish(() => (ok ? resolve() : reject(new Error(parseXhrError(xhr)))));
    };
    xhr.onerror = () => finish(() => reject(new Error('上传连接失败，请检查网络后重试')));
    xhr.send(file);
  });
}

/** 管理端受控文件直传 Hook（仅用于平台官方行业知识库文档与图片） */
export function useAdminFileUpload(scene: { readonly bizDomain: string; readonly bizScene: string }) {
  return useCallback(
    async (
      file: File,
      attempt: UploadAttempt,
      onProgress: (ratio: number) => void,
      signal: AbortSignal,
    ): Promise<UploadedFile> => {
      if (signal.aborted) throw aborted();
      const canonicalMime = resolveCanonicalMimeType(file);
      const isImage = canonicalMime.startsWith('image/');
      const localPreview = isImage ? URL.createObjectURL(file) : undefined;

      if (attempt.putDone && attempt.fileId) {
        await adminFileApi.confirm(attempt.fileId as FileId);
        return {
          fileId: attempt.fileId,
          name: file.name,
          sizeBytes: file.size,
          mimeType: canonicalMime,
          previewUrl: localPreview,
        };
      }

      const presign = await adminFileApi.presign({
        bizDomain: scene.bizDomain,
        bizScene: scene.bizScene,
        fileName: file.name,
        mimeType: canonicalMime,
        declaredSizeBytes: file.size,
        idempotencyKey: attempt.key,
      });
      attempt.fileId = presign.fileId;
      if (presign.status !== 'CONFIRMED') {
        await putWithProgress(presign, file, onProgress, signal);
        attempt.putDone = true;
        await adminFileApi.confirm(presign.fileId);
      }
      return {
        fileId: presign.fileId,
        name: file.name,
        sizeBytes: file.size,
        mimeType: canonicalMime,
        previewUrl: localPreview,
      };
    },
    [scene.bizDomain, scene.bizScene],
  );
}
