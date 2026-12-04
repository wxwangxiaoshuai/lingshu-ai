import type { UploadedFile } from '@lingshu/ui';

export const KYB_ACCEPT = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export const KYB_MAX_BYTES = 10 * 1024 * 1024;

export const UPLOADED_LICENSE_NAME = '已上传的营业执照';

export type { UploadedFile };
