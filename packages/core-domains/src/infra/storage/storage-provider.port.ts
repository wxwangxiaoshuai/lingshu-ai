import type { Readable } from 'node:stream';
import type { StorageProviderCode } from '@lingshu/shared';

/** 对象存储上游 5xx / 网络超时 / 不可用异常 */
export class StorageProviderUnavailableError extends Error {
  constructor(
    public readonly providerCode: StorageProviderCode,
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'StorageProviderUnavailableError';
  }
}

export interface PresignUploadInput {
  readonly exclusive?: boolean;
  readonly objectKey: string;
  readonly contentType: string;
  /** 必须签入预签名 Header，由云存储网关从源头阻断超大上传 */
  readonly contentLength: number;
  readonly expiresInSeconds: number;
}

export interface PresignUploadOutput {
  readonly uploadUrl: string;
  readonly method: 'PUT';
  readonly headers: Record<string, string>;
  readonly expiresAt: Date;
}

export interface HeadObjectOutput {
  readonly exists: boolean;
  readonly contentLength?: number;
  readonly contentType?: string;
  readonly etag?: string;
}

export interface PresignDownloadOutput {
  readonly downloadUrl: string;
  readonly expiresAt: Date;
}

export interface PutObjectStreamInput {
  readonly objectKey: string;
  readonly contentType: string;
  readonly contentLength?: number;
  readonly body: Readable;
}

export interface PutObjectStreamOutput {
  readonly etag: string;
  readonly contentLength: number;
}

/** 云厂商无关对象存储网关 Port（支持多云零侵入扩展） */
export interface StorageProviderPort {
  getProviderCode(): StorageProviderCode;
  getBucketName(): string;
  presignUpload(input: PresignUploadInput): Promise<PresignUploadOutput>;
  putObjectStream(input: PutObjectStreamInput): Promise<PutObjectStreamOutput>;
  headObject(objectKey: string): Promise<HeadObjectOutput>;
  presignDownload(input: { objectKey: string; expiresInSeconds: number }): Promise<PresignDownloadOutput>;
  /** 服务端直读对象二进制内容（免预签名二次绕行与 SSRF 风险） */
  /** 指定范围读取私有媒体，避免拖动播放位置时反复下载完整视频。 */
  readRange?(objectKey: string, start: number, end: number): Promise<Readable>;
  getObjectBuffer(objectKey: string): Promise<Buffer>;
  deleteObject(objectKey: string): Promise<void>;
}

export interface StorageProviderRegistry {
  register(provider: StorageProviderPort): void;
  get(code: StorageProviderCode): StorageProviderPort;
  getDefault(): StorageProviderPort;
}

export function createStorageProviderRegistry(defaultCode: StorageProviderCode = 'TENCENT_COS'): StorageProviderRegistry {
  const providers = new Map<StorageProviderCode, StorageProviderPort>();
  return {
    register(provider) {
      providers.set(provider.getProviderCode(), provider);
    },
    get(code) {
      const found = providers.get(code);
      if (!found) {
        throw new Error(`未注册对象存储适配器: ${code}`);
      }
      return found;
    },
    getDefault() {
      return this.get(defaultCode);
    },
  };
}
