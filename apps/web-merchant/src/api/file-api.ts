import { merchantFetch } from '../api-client';

export interface PresignFileResult {
  readonly fileId: string;
  readonly status: 'PENDING' | 'CONFIRMED';
  readonly uploadUrl?: string;
  readonly method?: 'PUT';
  readonly headers?: Record<string, string>;
  readonly expiresAt: string;
}

export interface ConfirmFileResult {
  readonly fileId: string;
  readonly status: 'CONFIRMED';
  readonly actualSizeBytes: number;
  readonly actualMimeType: string;
  readonly confirmedAt: string;
}

export interface DownloadUrlResult {
  readonly fileId: string;
  readonly downloadUrl: string;
  readonly expiresAt: string;
}

export interface PresignFileInput {
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly declaredSizeBytes: number;
  readonly idempotencyKey: string;
}

export const fileApi = {
  presign(input: PresignFileInput): Promise<PresignFileResult> {
    return merchantFetch<PresignFileResult>('/api/v1/merchant/files/presign', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  confirm(fileId: string): Promise<ConfirmFileResult> {
    return merchantFetch<ConfirmFileResult>(`/api/v1/merchant/files/${encodeURIComponent(fileId)}/confirm`, {
      method: 'POST',
    });
  },

  downloadUrl(fileId: string): Promise<DownloadUrlResult> {
    return merchantFetch<DownloadUrlResult>(`/api/v1/merchant/files/${encodeURIComponent(fileId)}/download-url`);
  },
};

/** 每次预览都重新签发短时效地址，避免把过期链接当成永久地址。 */
export function previewUploadedFile(fileId: string): Promise<string> {
  return fileApi.downloadUrl(fileId).then((data) => data.downloadUrl);
}
