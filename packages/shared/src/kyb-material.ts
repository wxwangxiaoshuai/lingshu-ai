/** 认证档案中已确认的材料。下载地址按需签发，不随历史流水分发。 */
export interface KybMaterial {
  readonly fileId: string;
  readonly kind: 'license' | 'supplement';
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly confirmedAt: string;
}
