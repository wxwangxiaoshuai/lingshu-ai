import { useCallback } from 'react';
import { resolveCanonicalMimeType } from '@lingshu/shared/kb-labels';
import type { UploadAttempt, UploadedFile } from '@lingshu/ui';
import { MerchantApiError } from '../api-client';
import { fileApi, type PresignFileResult } from '../api/file-api';

const FILE_ERROR_COPY: Readonly<Record<string, string>> = {
  FILE_POLICY_VIOLATION: '文件格式或大小不符合当前场景要求，请检查后重试',
  FILE_PENDING_LIMIT_EXCEEDED: '待确认上传任务过多，请稍后再试',
  FILE_UPLOAD_VERIFY_FAILED: '文件上传校验未通过，请点击重试',
  STORAGE_PROVIDER_UNAVAILABLE: '文件存储服务暂时繁忙，请稍后重试',
};

/** 优先透出后端 message；仅在无文案时回落到错误码默认话术 */
function mapFileUploadError(err: unknown): Error {
  if (err instanceof MerchantApiError) {
    const apiMessage = err.message.trim();
    if (apiMessage.length > 0) return new Error(apiMessage);
    if (err.code && FILE_ERROR_COPY[err.code]) return new Error(FILE_ERROR_COPY[err.code]);
    if (err.code) return new Error(`上传失败（${err.code}）`);
  }
  return err instanceof Error ? err : new Error('上传失败，请重试');
}

function parseCosXmlMessage(body: string): string | undefined {
  const message = body.match(/<Message>([^<]+)<\/Message>/i)?.[1]?.trim();
  const code = body.match(/<Code>([^<]+)<\/Code>/i)?.[1]?.trim();
  if (message && code) return `${message}（${code}）`;
  return message || undefined;
}

function parseXhrError(xhr: XMLHttpRequest): string {
  const raw = (xhr.responseText ?? '').trim();
  if (raw.length > 0) {
    try {
      const parsed = JSON.parse(raw) as { message?: string; error?: { message?: string; code?: string } };
      const nested = parsed.error?.message?.trim();
      if (nested) {
        return parsed.error?.code ? `${nested}（${parsed.error.code}）` : nested;
      }
      if (parsed.message?.trim()) return parsed.message.trim();
    } catch {
      const cosMessage = parseCosXmlMessage(raw);
      if (cosMessage) return cosMessage;
    }
  }
  if (xhr.status === 413) return '文件超过服务器单次上传上限，请压缩后重试';
  if (xhr.status === 403) return '上传凭证已失效或文件类型不匹配，请点击重试';
  if (xhr.status >= 500) return '文件上传服务暂时异常，请稍后点击重试';
  if (xhr.status > 0) return `文件上传失败（HTTP ${xhr.status}），请点击重试`;
  return '无法连接文件存储：可能是跨域未放行、证书或网络中断，请检查 COS CORS / 网络后重试';
}

function aborted(): DOMException {
  return new DOMException('已取消上传', 'AbortError');
}

/**
 * 按预签名返回的地址和头直传。非 2xx 不标记 putDone，取消不进入确认。
 * 进度来自 XHR，fetch 拿不到上传进度。
 */
export function putWithProgress(
  target: Pick<PresignFileResult, 'uploadUrl' | 'method' | 'headers'>,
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
    xhr.onerror = () => finish(() => reject(new Error(parseXhrError(xhr))));
    xhr.send(file);
  });
}

async function safePreviewUrl(fileId: string): Promise<string | undefined> {
  try {
    const res = await fileApi.downloadUrl(fileId);
    return res.downloadUrl;
  } catch {
    return undefined;
  }
}

/**
 * 商家端通用对象存储直传 Hook（支持 KYB、合规白名单资质等多种 bizDomain/bizScene）。
 * 一把幂等键绑定一次文件选择，PUT 成功后 confirm 失败只重试确认。
 */
export function useFileUpload(scene: { readonly bizDomain: string; readonly bizScene: string }) {
  return useCallback(
    async (
      file: File,
      attempt: UploadAttempt,
      onProgress: (ratio: number) => void,
      signal: AbortSignal,
    ): Promise<UploadedFile> => {
      if (signal.aborted) throw aborted();
      const canonicalMime = resolveCanonicalMimeType(file);
      try {
        if (attempt.putDone && attempt.fileId) {
          await fileApi.confirm(attempt.fileId);
          const previewUrl = await safePreviewUrl(attempt.fileId);
          return { fileId: attempt.fileId, name: file.name, sizeBytes: file.size, mimeType: canonicalMime, previewUrl };
        }
        const presign = await fileApi.presign({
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
          await fileApi.confirm(presign.fileId);
        }
        const previewUrl = await safePreviewUrl(presign.fileId);
        return { fileId: presign.fileId, name: file.name, sizeBytes: file.size, mimeType: canonicalMime, previewUrl };
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        throw mapFileUploadError(err);
      }
    },
    [scene.bizDomain, scene.bizScene],
  );
}
