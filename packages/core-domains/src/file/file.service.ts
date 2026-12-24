import {canReadSourceFile} from './file-query.port.js';
import { Readable, Transform } from 'node:stream';
import {
  AppError,
  assertPermission,
  CosPaths,
  hasPermission,
  IdFactory,
  inferModalityFromMime,
  normalizeMimeType,
  type FileId,
  type Logger,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  StorageProviderUnavailableError,
  type StorageProviderRegistry,
} from '../infra/storage/storage-provider.port.js';
import type { FileScenePolicyRegistry } from './file-scene-policy.registry.js';
import type { FileStore } from './file.store.js';

const DEFAULT_PRESIGN_TTL_SECONDS = 900;
const DEFAULT_DOWNLOAD_TTL_SECONDS = 300;
const DEFAULT_MAX_PENDING_PER_TENANT = 50;

const MIME_TO_DEFAULT_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/csv': 'csv',
  'text/markdown': 'md',
  'text/plain': 'txt',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/pcm': 'pcm',
};

function resolveEffectiveMaxSizeBytes(
  policy: {
    readonly maxSizeBytes: number;
    readonly maxSizeBytesByModality?: Readonly<Partial<Record<string, number>>>;
  },
  normalizedMime: string,
): number {
  const modality = inferModalityFromMime(normalizedMime);
  const modalityLimit = modality ? policy.maxSizeBytesByModality?.[modality] : undefined;
  return modalityLimit !== undefined ? Math.min(policy.maxSizeBytes, modalityLimit) : policy.maxSizeBytes;
}

function extractSafeExt(fileName: string, mimeType: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const raw = fileName.slice(dotIdx + 1).replace(/[^a-z0-9]/gi, '').toLowerCase();
    if (raw.length >= 2 && raw.length <= 8) return raw;
  }
  return MIME_TO_DEFAULT_EXT[mimeType.toLowerCase()] ?? 'bin';
}

export interface PresignFileRequest {
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly declaredSizeBytes: number;
  readonly idempotencyKey: string;
}

export interface IngestServerStreamInput {
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly stream: Readable;
  readonly contentLength?: number;
  readonly maxSizeBytes?: number;
  readonly idempotencyKey: string;
}

export interface IngestServerStreamOutput {
  readonly fileId: FileId;
  readonly sizeBytes: number;
  readonly mimeType: string;
}

export interface ValidateChatAttachmentInput {
  readonly sourceFileId: FileId;
  readonly targetBizDomain: 'compliance';
  readonly targetBizScene: 'qualification_doc';
}

export interface ValidateChatAttachmentOutput {
  readonly fileId: FileId;
  readonly originalName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface PromoteChatAttachmentInput {
  readonly sourceFileId: FileId;
  readonly targetBizDomain: 'compliance';
  readonly targetBizScene: 'qualification_doc';
  readonly idempotencyKey: string;
}

export interface PromoteChatAttachmentOutput {
  readonly fileId: FileId;
  readonly originalName: string;
}

const COMPLIANCE_PROMOTE_ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface DevicePresignFileRequest extends PresignFileRequest {
  readonly tenantId: TenantId;
  readonly uploadedBy: UserId;
  readonly traceId?: TraceId;
}

export interface DeviceConfirmFileRequest {
  readonly tenantId: TenantId;
  readonly fileId: FileId;
  readonly expectedBizDomain: string;
  readonly expectedBizScene: string;
  readonly expectedIdempotencyPrefix?: string;
  readonly traceId?: TraceId;
}

export interface FileService {
  presignUpload(
    ctx: TenantContext,
    input: PresignFileRequest,
  ): Promise<{
    fileId: FileId;
    status: 'PENDING' | 'CONFIRMED';
    uploadUrl?: string;
    method?: 'PUT';
    headers?: Record<string, string>;
    expiresAt: string;
  }>;
  /** 桌面端设备签名专用预签上传：仅放行 uploadMode === 'DEVICE_PRESIGN' 的场景，严禁伪造角色 */
  presignDeviceUpload(
    input: DevicePresignFileRequest,
  ): Promise<{
    fileId: FileId;
    status: 'PENDING' | 'CONFIRMED';
    uploadUrl?: string;
    method?: 'PUT';
    headers?: Record<string, string>;
    expiresAt: string;
  }>;
  confirmUpload(
    ctx: TenantContext,
    fileId: FileId,
  ): Promise<{
    fileId: FileId;
    status: 'CONFIRMED';
    actualSizeBytes: number;
    actualMimeType: string;
    confirmedAt: string;
  }>;
  /** 桌面端设备签名专用确认上传：校验文件归属指定 DEVICE_PRESIGN 场景并 headObject 核验 */
  confirmDeviceUpload(
    input: DeviceConfirmFileRequest,
  ): Promise<{
    fileId: FileId;
    status: 'CONFIRMED';
    actualSizeBytes: number;
    actualMimeType: string;
    confirmedAt: string;
  }>;
  getDownloadUrl(
    ctx: TenantContext,
    fileId: FileId,
    ttlSeconds?: number,
  ): Promise<{ fileId: FileId; downloadUrl: string; expiresAt: string }>;
  /** 服务端内部流式代传（供异步模型作业转存成品；跳过前端用户权限校验，按 idempotencyKey 幂等） */
  ingestServerStream(
    ctx: TenantContext,
    input: IngestServerStreamInput,
  ): Promise<IngestServerStreamOutput>;
  /** 只读预检聊天图片附件（chat_attachment）是否满足受控转存目标场景的归属/状态/MIME/大小要求 */
  validateChatAttachmentForScene(
    ctx: TenantContext,
    input: ValidateChatAttachmentInput,
  ): Promise<ValidateChatAttachmentOutput>;
  /** 将聊天图片附件（chat_attachment）受控转存至合规资质文件场景（复用 getObjectBuffer + ingestServerStream） */
  promoteChatAttachmentToScene(
    ctx: TenantContext,
    input: PromoteChatAttachmentInput,
  ): Promise<PromoteChatAttachmentOutput>;
}

function isStorageIdemUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } };
  const code = rec.code ?? rec.cause?.code;
  const constraint = rec.constraint ?? rec.cause?.constraint;
  return code === '23505' && constraint === 'uq_storage_files_tenant_idem';
}

function assertSamePresignParams(
  existing: { bizDomain: string; bizScene: string; declaredMimeType: string; declaredSizeBytes: number },
  expected: { bizDomain: string; bizScene: string; declaredMimeType: string; declaredSizeBytes: number },
): void {
  const same =
    existing.bizDomain === expected.bizDomain &&
    existing.bizScene === expected.bizScene &&
    existing.declaredMimeType === expected.declaredMimeType &&
    existing.declaredSizeBytes === expected.declaredSizeBytes;
  if (!same) {
    throw AppError.conflict('幂等键已绑定不同的上传参数', 'RESOURCE_CONFLICT');
  }
}

/** 通用对象存储直传业务编排：严格事务外执行云存储 I/O，强化场景策略与 headObject 核验 */
export function createFileService(deps: {
  fileStore: FileStore;
  policyRegistry: FileScenePolicyRegistry;
  storageRegistry: StorageProviderRegistry;
  logger: Logger;
  now?: () => Date;
}): FileService {
  const nowFn = deps.now ?? (() => new Date());

  async function executePresign(
    tenantId: TenantId,
    uploadedBy: UserId,
    input: PresignFileRequest,
    policy: ReturnType<FileScenePolicyRegistry['getOrThrow']>,
    originStoreId?:string,
  ) {
    const normalizedMime = normalizeMimeType(input.mimeType);
    if (!policy.allowedMimeTypes.includes(normalizedMime)) {
      throw AppError.of({
        code: 'FILE_POLICY_VIOLATION',
        httpStatus: 422,
        message: `不支持的文件类型：${normalizedMime}`,
      });
    }
    const effectiveMaxSizeBytes = resolveEffectiveMaxSizeBytes(policy, normalizedMime);
    if (
      !Number.isInteger(input.declaredSizeBytes) ||
      input.declaredSizeBytes <= 0 ||
      input.declaredSizeBytes > effectiveMaxSizeBytes
    ) {
      throw AppError.of({
        code: 'FILE_POLICY_VIOLATION',
        httpStatus: 422,
        message: `文件大小超出限制（上限 ${Math.round(effectiveMaxSizeBytes / (1024 * 1024))} MB）`,
      });
    }

    const provider = deps.storageRegistry.getDefault();
    const ttlSeconds = policy.presignTtlSeconds ?? DEFAULT_PRESIGN_TTL_SECONDS;
    const now = nowFn();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    const expectedParams = {
      bizDomain: policy.bizDomain,
      bizScene: policy.bizScene,
      declaredMimeType: normalizedMime,
      declaredSizeBytes: input.declaredSizeBytes,
    };
    let record;
    try {
      record = await deps.fileStore.runInTenantTx(tenantId, async (tx) => {
        const existing = await deps.fileStore.findByIdempotencyKey(tx, tenantId, input.idempotencyKey);
        if (existing) {
          assertSamePresignParams(existing, expectedParams);
          return existing;
        }

        const activePending = await deps.fileStore.countActivePendingByTenant(tx, tenantId, now);
        const maxPending = policy.maxPendingPerTenant ?? DEFAULT_MAX_PENDING_PER_TENANT;
        if (activePending >= maxPending) {
          throw AppError.of({
            code: 'FILE_PENDING_LIMIT_EXCEEDED',
            httpStatus: 429,
            message: '待确认上传文件过多，请先完成已有上传后再试',
          });
        }

        const fileId = IdFactory.file();
        const ext = extractSafeExt(input.fileName, normalizedMime);
        const objectKey = CosPaths.tenantObject({
          tenantId,
          bizDomain: policy.bizDomain,
          bizScene: policy.bizScene,
          fileId,
          ext,
          now,
        });

        return deps.fileStore.createPending(tx, {
          id: fileId,
          tenantId,
          bizDomain: policy.bizDomain,
          bizScene: policy.bizScene,
          providerCode: provider.getProviderCode(),
          bucketName: provider.getBucketName(),
          objectKey,
          originalFileName: input.fileName.trim(),
          declaredMimeType: normalizedMime,
          declaredSizeBytes: input.declaredSizeBytes,
          accessLevel: policy.accessLevel,
          idempotencyKey: input.idempotencyKey,
          uploadedBy,
          originStoreId:policy.bizScene==='chat_attachment'?originStoreId??null:null,
          expiresAt,
        });
      });
    } catch (err) {
      if (!isStorageIdemUniqueViolation(err)) throw err;
      const raced = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findByIdempotencyKey(tx, tenantId, input.idempotencyKey),
      );
      if (!raced) throw err;
      assertSamePresignParams(raced, expectedParams);
      record = raced;
    }

    if(record.sourceReleasedAt||record.bizScene==='chat_attachment'&&(record.uploadedBy!==uploadedBy||record.originStoreId!==(originStoreId??null)))
      throw AppError.forbidden();
    if (record.status === 'CONFIRMED') {
      return {
        fileId: record.id as FileId,
        status: 'CONFIRMED' as const,
        expiresAt: record.expiresAt.toISOString(),
      };
    }
    if (record.status !== 'PENDING' || record.expiresAt.getTime() <= now.getTime()) {
      throw AppError.conflict('上传记录已过期或已失效，请更换幂等键重新申请', 'RESOURCE_CONFLICT');
    }

    try {
      const remainingSec = Math.max(60, Math.floor((record.expiresAt.getTime() - now.getTime()) / 1000));
      const presigned = await provider.presignUpload({
        objectKey: record.objectKey,
        contentType: record.declaredMimeType,
        contentLength: record.declaredSizeBytes,
        expiresInSeconds: remainingSec,
        ...(record.bizScene==='chat_attachment'?{exclusive:true}:{}),
      });
      return {
        fileId: record.id as FileId,
        status: 'PENDING' as const,
        uploadUrl: presigned.uploadUrl,
        method: presigned.method,
        headers: presigned.headers,
        expiresAt: presigned.expiresAt.toISOString(),
      };
    } catch (err) {
      if (err instanceof StorageProviderUnavailableError) {
        throw AppError.of({
          code: 'STORAGE_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          retryable: true,
          message: '文件上传服务暂时不可用，请稍后重试',
        });
      }
      throw err;
    }
  }

  async function executeConfirm(
    tenantId: TenantId,
    fileId: FileId,
    opts: {
      readonly traceId?: TraceId;
      readonly actor?:TenantContext;
      readonly deviceMode?: {
        readonly expectedBizDomain: string;
        readonly expectedBizScene: string;
        readonly expectedIdempotencyPrefix?: string;
      };
    },
  ) {
    const record = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
      deps.fileStore.findById(tx, tenantId, fileId),
    );
    if (!record) {
      throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
    }
    const policy = deps.policyRegistry.getOrThrow(record.bizDomain, record.bizScene);
    if(record.sourceReleasedAt||record.bizScene==='chat_attachment'&&
      (record.uploadedBy!==opts.actor?.userId||record.originStoreId!==(opts.actor?.storeId??null)))throw AppError.forbidden();
    if (opts.deviceMode) {
      if (
        policy.uploadMode !== 'DEVICE_PRESIGN' ||
        record.bizDomain !== opts.deviceMode.expectedBizDomain ||
        record.bizScene !== opts.deviceMode.expectedBizScene
      ) {
        throw AppError.forbidden('设备无权确认非桌面存证场景的文件');
      }
      if (
        opts.deviceMode.expectedIdempotencyPrefix &&
        !record.idempotencyKey?.startsWith(opts.deviceMode.expectedIdempotencyPrefix)
      ) {
        throw AppError.forbidden('存证文件不属于当前执行任务');
      }
    } else if (policy.uploadMode === 'SERVER_ONLY' || policy.uploadMode === 'DEVICE_PRESIGN') {
      throw AppError.of({
        code: 'FILE_SCENE_SERVER_ONLY',
        httpStatus: 403,
        message:
          policy.uploadMode === 'DEVICE_PRESIGN'
            ? `文件场景 ${policy.bizDomain}/${policy.bizScene} 仅允许桌面端设备通道确认`
            : `文件场景 ${policy.bizDomain}/${policy.bizScene} 仅允许服务端内部转存，禁止客户端确认`,
      });
    }

    if (record.status === 'CONFIRMED') {
      return {
        fileId: record.id as FileId,
        status: 'CONFIRMED' as const,
        actualSizeBytes: record.actualSizeBytes ?? record.declaredSizeBytes,
        actualMimeType: record.actualMimeType ?? record.declaredMimeType,
        confirmedAt: (record.confirmedAt ?? record.updatedAt).toISOString(),
      };
    }
    if (record.status !== 'PENDING') {
      throw AppError.conflict('文件已过期或已删除，无法确认上传', 'RESOURCE_CONFLICT');
    }

    const provider = deps.storageRegistry.get(record.providerCode);
    let head;
    try {
      head = await provider.headObject(record.objectKey);
    } catch (err) {
      if (err instanceof StorageProviderUnavailableError) {
        throw AppError.of({
          code: 'STORAGE_PROVIDER_UNAVAILABLE',
          httpStatus: 503,
          retryable: true,
          message: '文件核验服务暂时不可用，请稍后重试',
        });
      }
      throw err;
    }

    if (!head.exists || head.contentLength === undefined || head.contentLength <= 0) {
      throw AppError.of({
        code: 'FILE_UPLOAD_VERIFY_FAILED',
        httpStatus: 422,
        message: '云端未检测到已上传文件，请重新上传',
      });
    }
    const actualMime = normalizeMimeType(head.contentType ?? record.declaredMimeType);
    const effectiveMaxSizeBytes = resolveEffectiveMaxSizeBytes(policy, actualMime);
    if (head.contentLength > effectiveMaxSizeBytes || !policy.allowedMimeTypes.includes(actualMime)) {
      throw AppError.of({
        code: 'FILE_UPLOAD_VERIFY_FAILED',
        httpStatus: 422,
        message: '上传文件的真实大小或类型不符合场景要求',
      });
    }

    const confirmedAt = nowFn();
    const updated = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
      deps.fileStore.markConfirmed(tx, tenantId, fileId, {
        actualMimeType: actualMime,
        actualSizeBytes: head.contentLength!,
        etag: head.etag ?? null,
        confirmedAt,
      }),
    );
    if (!updated) {
      const recheck = await deps.fileStore.runInTenantTx(tenantId, (tx) =>
        deps.fileStore.findById(tx, tenantId, fileId),
      );
      if (recheck?.status === 'CONFIRMED') {
        return {
          fileId: recheck.id as FileId,
          status: 'CONFIRMED' as const,
          actualSizeBytes: recheck.actualSizeBytes ?? recheck.declaredSizeBytes,
          actualMimeType: recheck.actualMimeType ?? recheck.declaredMimeType,
          confirmedAt: (recheck.confirmedAt ?? recheck.updatedAt).toISOString(),
        };
      }
      throw AppError.conflict('文件状态已变更，无法确认上传', 'RESOURCE_CONFLICT');
    }

    deps.logger.info(
      { traceId: opts.traceId, tenantId, fileId, bizDomain: record.bizDomain, bizScene: record.bizScene },
      '文件直传确认成功',
    );

    return {
      fileId: updated.id as FileId,
      status: 'CONFIRMED' as const,
      actualSizeBytes: updated.actualSizeBytes ?? head.contentLength,
      actualMimeType: updated.actualMimeType ?? actualMime,
      confirmedAt: confirmedAt.toISOString(),
    };
  }

  return {
    async presignUpload(ctx, input) {
      const policy = deps.policyRegistry.getOrThrow(input.bizDomain, input.bizScene);
      if (policy.uploadMode === 'SERVER_ONLY' || policy.uploadMode === 'DEVICE_PRESIGN') {
        throw AppError.of({
          code: 'FILE_SCENE_SERVER_ONLY',
          httpStatus: 403,
          message:
            policy.uploadMode === 'DEVICE_PRESIGN'
              ? `文件场景 ${policy.bizDomain}/${policy.bizScene} 仅允许经桌面端设备签名通道上传`
              : `文件场景 ${policy.bizDomain}/${policy.bizScene} 仅允许服务端内部转存，禁止客户端直传`,
        });
      }
      if (policy.requiredPermissions && policy.requiredPermissions.length > 0) {
        const allowed = policy.requiredPermissions.some((perm) => hasPermission(ctx.role, perm));
        if (!allowed) {
          throw AppError.forbidden(`当前角色无权上传场景 ${policy.bizDomain}/${policy.bizScene} 的文件`);
        }
      } else if (policy.requiredPermission) {
        assertPermission({ role: ctx.role }, policy.requiredPermission);
      }
      return executePresign(ctx.tenantId, ctx.userId, input, policy,ctx.storeId);
    },

    async presignDeviceUpload(input) {
      const policy = deps.policyRegistry.getOrThrow(input.bizDomain, input.bizScene);
      if (policy.uploadMode !== 'DEVICE_PRESIGN') {
        throw AppError.of({
          code: 'FILE_SCENE_SERVER_ONLY',
          httpStatus: 403,
          message: `文件场景 ${policy.bizDomain}/${policy.bizScene} 不允许桌面端设备通道上传`,
        });
      }
      return executePresign(input.tenantId, input.uploadedBy, input, policy);
    },

    async confirmUpload(ctx, fileId) {
      return executeConfirm(ctx.tenantId, fileId, { traceId: ctx.traceId,actor:ctx });
    },

    async confirmDeviceUpload(input) {
      return executeConfirm(input.tenantId, input.fileId, {
        traceId: input.traceId,
        deviceMode: {
          expectedBizDomain: input.expectedBizDomain,
          expectedBizScene: input.expectedBizScene,
          expectedIdempotencyPrefix: input.expectedIdempotencyPrefix,
        },
      });
    },

    async getDownloadUrl(ctx, fileId, ttlSeconds = DEFAULT_DOWNLOAD_TTL_SECONDS) {
      const record = await deps.fileStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.fileStore.findById(tx, ctx.tenantId, fileId),
      );
      if (!record) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '文件不存在' });
      }
      // 素材每次取流都需重新验证门店和生命周期，不能签发可转发的直链。
      if(!canReadSourceFile(record,ctx))throw AppError.forbidden('无权直接读取原件');
      // 私有材料的原件读取独立鉴权，并禁止服务端内部场景（SERVER_ONLY）直接签发客户端下载链接。
      const policy = deps.policyRegistry.getOrThrow(record.bizDomain, record.bizScene);
      if (policy.uploadMode === 'SERVER_ONLY') {
        throw AppError.forbidden('内部系统文件不允许直接下载');
      }
      if (policy.readPermission) assertPermission({ role: ctx.role }, policy.readPermission);
      if (record.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '文件尚未确认完成，无法访问' });
      }

      const provider = deps.storageRegistry.get(record.providerCode);
      const signed = await provider.presignDownload({ objectKey: record.objectKey, expiresInSeconds: ttlSeconds });
      return {
        fileId: record.id as FileId,
        downloadUrl: signed.downloadUrl,
        expiresAt: signed.expiresAt.toISOString(),
      };
    },

    async ingestServerStream(ctx, input) {
      const policy = deps.policyRegistry.getOrThrow(input.bizDomain, input.bizScene);
      const normalizedMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!policy.allowedMimeTypes.includes(normalizedMime)) {
        input.stream.resume();
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 422,
          message: `不支持的成品文件类型：${normalizedMime}`,
        });
      }

      const effectiveMaxBytes =
        input.maxSizeBytes !== undefined
          ? Math.min(input.maxSizeBytes, policy.maxSizeBytes)
          : policy.maxSizeBytes;
      if (input.contentLength !== undefined && input.contentLength > effectiveMaxBytes) {
        input.stream.resume();
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 413,
          message: `成品文件大小超出上限（>${effectiveMaxBytes} 字节）`,
        });
      }

      // 幂等检查：重试转存命中同一 idempotencyKey 且已 CONFIRMED 直接返回
      const existing = await deps.fileStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.fileStore.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
      );
      if(existing&&(existing.bizScene!==policy.bizScene||existing.bizDomain!==policy.bizDomain||
        !canReadSourceFile(existing,ctx))){
        input.stream.resume();
        throw AppError.forbidden();
      }
      if (existing && existing.status === 'CONFIRMED') {
        input.stream.resume();
        return {
          fileId: existing.id as FileId,
          sizeBytes: existing.actualSizeBytes ?? existing.declaredSizeBytes,
          mimeType: existing.actualMimeType ?? existing.declaredMimeType,
        };
      }

      const provider = deps.storageRegistry.getDefault();
      const now = nowFn();
      const fileId = (existing?.id as FileId | undefined) ?? IdFactory.file();
      const ext = extractSafeExt(input.fileName, normalizedMime);
      const objectKey =
        existing?.objectKey ??
        CosPaths.tenantObject({
          tenantId: ctx.tenantId,
          bizDomain: policy.bizDomain,
          bizScene: policy.bizScene,
          fileId,
          ext,
          now,
        });

      // 事务外直传对象存储：已知长度已前置校验，直接透传原流，避免 Transform 预 pipe 导致 PUT 挂死；
      // 仅未知长度时启用运行时字节守卫。
      let uploadBody: Readable = input.stream;
      if (input.contentLength === undefined) {
        let bytesRead = 0;
        const limiter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            bytesRead += chunk.byteLength;
            if (bytesRead > effectiveMaxBytes) {
              cb(
                AppError.of({
                  code: 'FILE_POLICY_VIOLATION',
                  httpStatus: 413,
                  message: `成品文件流超出大小上限（>${effectiveMaxBytes} 字节）`,
                }),
              );
              return;
            }
            cb(null, chunk);
          },
        });
        input.stream.on('error', (err) => limiter.destroy(err));
        uploadBody = input.stream.pipe(limiter);
      }

      let uploaded;
      try {
        uploaded = await provider.putObjectStream({
          objectKey,
          contentType: normalizedMime,
          contentLength: input.contentLength,
          body: uploadBody,
        });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (err instanceof StorageProviderUnavailableError) {
          throw AppError.of({
            code: 'STORAGE_PROVIDER_UNAVAILABLE',
            httpStatus: 503,
            retryable: true,
            message: '对象存储流式写入服务暂时不可用',
            detail: err.message,
          });
        }
        throw err;
      }

      const confirmedAt = nowFn();
      const finalRecord = await deps.fileStore.runInTenantTx(ctx.tenantId, async (tx) => {
        const current = await deps.fileStore.findByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (current?.status === 'CONFIRMED') return current;
        if (!current) {
          await deps.fileStore.createPending(tx, {
            id: fileId,
            tenantId: ctx.tenantId,
            bizDomain: policy.bizDomain,
            bizScene: policy.bizScene,
            providerCode: provider.getProviderCode(),
            bucketName: provider.getBucketName(),
            objectKey,
            originalFileName: input.fileName.trim(),
            declaredMimeType: normalizedMime,
            declaredSizeBytes: uploaded.contentLength,
            accessLevel: policy.accessLevel,
            idempotencyKey: input.idempotencyKey,
            uploadedBy: ctx.userId,
            originStoreId:
              policy.bizDomain === 'model_runtime' ||
              (policy.bizDomain === 'agent' && (policy.bizScene === 'tool_spill' || policy.bizScene === 'chat_attachment'))
                ? ctx.storeId ?? null
                : null,
            expiresAt: new Date(confirmedAt.getTime() + DEFAULT_PRESIGN_TTL_SECONDS * 1000),
          });
        }
        const confirmed = await deps.fileStore.markConfirmed(tx, ctx.tenantId, (current?.id as FileId) ?? fileId, {
          actualMimeType: normalizedMime,
          actualSizeBytes: uploaded.contentLength,
          etag: uploaded.etag || null,
          confirmedAt,
        });
        return confirmed;
      });

      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          fileId: finalRecord?.id ?? fileId,
          bizDomain: policy.bizDomain,
          bizScene: policy.bizScene,
          sizeBytes: uploaded.contentLength,
        },
        '服务端流式转存 COS 成功',
      );

      return {
        fileId: (finalRecord?.id as FileId | undefined) ?? fileId,
        sizeBytes: uploaded.contentLength,
        mimeType: normalizedMime,
      };
    },

    async validateChatAttachmentForScene(ctx, input) {
      const targetPolicy = deps.policyRegistry.getOrThrow(input.targetBizDomain, input.targetBizScene);
      const sourceFile = await deps.fileStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.fileStore.findById(tx, ctx.tenantId, input.sourceFileId),
      );
      if (!sourceFile||sourceFile.sourceReleasedAt||sourceFile.uploadedBy!==ctx.userId||
        sourceFile.originStoreId!==(ctx.storeId??null)) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '原聊天附件不存在或无权访问' });
      }
      if (sourceFile.status !== 'CONFIRMED') {
        throw AppError.of({ code: 'FILE_NOT_CONFIRMED', httpStatus: 409, message: '附件尚未上传确认完成，无法转存' });
      }
      if (sourceFile.bizScene !== 'chat_attachment') {
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 422,
          message: '仅允许转存工作台聊天附件（chat_attachment）',
        });
      }
      const actualMime = normalizeMimeType(sourceFile.actualMimeType ?? sourceFile.declaredMimeType);
      if (!COMPLIANCE_PROMOTE_ALLOWED_MIMES.has(actualMime) || !targetPolicy.allowedMimeTypes.includes(actualMime)) {
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 422,
          message: `资质证明仅支持 PNG / JPG / WEBP 图片格式，当前文件类型为 ${actualMime}`,
        });
      }
      const actualSize = sourceFile.actualSizeBytes ?? sourceFile.declaredSizeBytes;
      if (actualSize > targetPolicy.maxSizeBytes) {
        throw AppError.of({
          code: 'FILE_POLICY_VIOLATION',
          httpStatus: 422,
          message: `资质图片超出大小上限（最大 ${Math.round(targetPolicy.maxSizeBytes / (1024 * 1024))} MB）`,
        });
      }
      return {
        fileId: sourceFile.id as FileId,
        originalName: sourceFile.originalFileName,
        mimeType: actualMime,
        sizeBytes: actualSize,
      };
    },

    async promoteChatAttachmentToScene(ctx, input) {
      const validated = await this.validateChatAttachmentForScene(ctx, {
        sourceFileId: input.sourceFileId,
        targetBizDomain: input.targetBizDomain,
        targetBizScene: input.targetBizScene,
      });
      const sourceFile = await deps.fileStore.runInTenantTx(ctx.tenantId, (tx) =>
        deps.fileStore.findById(tx, ctx.tenantId, input.sourceFileId),
      );
      if (!sourceFile||sourceFile.sourceReleasedAt||sourceFile.uploadedBy!==ctx.userId||
        sourceFile.originStoreId!==(ctx.storeId??null)) {
        throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '原聊天附件不存在或无权访问' });
      }

      const provider = deps.storageRegistry.get(sourceFile.providerCode);
      const buffer = await provider.getObjectBuffer(sourceFile.objectKey);
      const ingested = await this.ingestServerStream(ctx, {
        bizDomain: input.targetBizDomain,
        bizScene: input.targetBizScene,
        fileName: validated.originalName,
        mimeType: validated.mimeType,
        stream: Readable.from(buffer),
        contentLength: buffer.byteLength,
        idempotencyKey: input.idempotencyKey,
      });

      return {
        fileId: ingested.fileId,
        originalName: validated.originalName,
      };
    },
  };
}
