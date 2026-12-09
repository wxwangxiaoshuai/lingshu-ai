import type { FileId } from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminPresignFileResult {
  readonly fileId: FileId;
  readonly status: 'PENDING' | 'CONFIRMED';
  readonly uploadUrl?: string;
  readonly method?: 'PUT';
  readonly headers?: Record<string, string>;
  readonly expiresAt: string;
}

export interface AdminConfirmFileResult {
  readonly fileId: FileId;
  readonly status: 'CONFIRMED';
  readonly actualSizeBytes: number;
  readonly actualMimeType: string;
  readonly confirmedAt: string;
}

export const adminFileApi = {
  presign(body: {
    readonly bizDomain: string;
    readonly bizScene: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly declaredSizeBytes: number;
    readonly idempotencyKey: string;
  }): Promise<AdminPresignFileResult> {
    return adminFetch('/api/v1/admin/files/presign', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  confirm(fileId: FileId): Promise<AdminConfirmFileResult> {
    return adminFetch(`/api/v1/admin/files/${encodeURIComponent(fileId)}/confirm`, {
      method: 'POST',
    });
  },
};
