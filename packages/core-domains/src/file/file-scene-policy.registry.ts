import {
  AppError,
  ASSET_MEDIA_FORMATS,
  assetMediaLimits,
  CHAT_ATTACHMENT_ALL_ALLOWED_MIME_TYPES,
  CHAT_ATTACHMENT_MAX_SIZE_BY_MODALITY,
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  type ModalityKey,
  type PermissionCode,
  type StorageAccessLevel,
} from '@lingshu/shared';

export type FileSceneUploadMode = 'CLIENT_PRESIGN' | 'SERVER_ONLY' | 'DEVICE_PRESIGN';

export interface FileScenePolicy {
  readonly bizDomain: string;
  readonly bizScene: string;
  readonly allowedMimeTypes: readonly string[];
  readonly maxSizeBytes: number;
  /** 按模态细分单文件上限（命中时优先生效，避免放行超大图片/文档直传 COS） */
  readonly maxSizeBytesByModality?: Readonly<Partial<Record<ModalityKey, number>>>;
  readonly accessLevel: StorageAccessLevel;
  /** 上传模式：默认 CLIENT_PRESIGN；设为 SERVER_ONLY 时拒绝客户端 presignUpload/confirmUpload */
  readonly uploadMode?: FileSceneUploadMode;
  readonly requiredPermission?: PermissionCode;
  readonly readPermission?: PermissionCode;
  /** 多权限白名单（满足任一即可放行，优先级高于 requiredPermission） */
  readonly requiredPermissions?: readonly PermissionCode[];
  /** 单租户未过期活跃 PENDING 文件上限（默认 50，防恶意刷预签名） */
  readonly maxPendingPerTenant?: number;
  /** 预签名有效期（秒，默认 900） */
  readonly presignTtlSeconds?: number;
}

export interface FileScenePolicyRegistry {
  register(policy: FileScenePolicy): void;
  getOrThrow(bizDomain: string, bizScene: string): FileScenePolicy;
}

function sceneKey(bizDomain: string, bizScene: string): string {
  return `${bizDomain.trim().toLowerCase()}:${bizScene.trim().toLowerCase()}`;
}

/** 文件上传场景策略注册表：保持文件中心彻底业务无关，上层业务域启动期按需注册 */
export function createFileScenePolicyRegistry(): FileScenePolicyRegistry {
  const map = new Map<string, FileScenePolicy>();

  return {
    register(policy) {
      map.set(sceneKey(policy.bizDomain, policy.bizScene), policy);
    },
    getOrThrow(bizDomain, bizScene) {
      const found = map.get(sceneKey(bizDomain, bizScene));
      if (!found) {
        throw AppError.of({
          code: 'FILE_SCENE_NOT_REGISTERED',
          httpStatus: 400,
          message: `未注册的文件上传场景：${bizDomain}/${bizScene}`,
        });
      }
      return found;
    },
  };
}

/** 注册 Agent Runtime 专用的 SERVER_ONLY 私有场景策略（session_archive 与 tool_spill） */
export function registerAgentFileScenePolicies(registry: FileScenePolicyRegistry): void {
  registry.register({
    bizDomain: 'agent',
    bizScene: 'session_archive',
    allowedMimeTypes: ['application/zstd', 'application/octet-stream'],
    maxSizeBytes: 50 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  registry.register({
    bizDomain: 'agent',
    bizScene: 'tool_spill',
    allowedMimeTypes: ['text/plain', 'application/json', 'application/octet-stream'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  registry.register({
    bizDomain: 'agent',
    bizScene: 'payload_spill',
    allowedMimeTypes: ['application/json', 'application/octet-stream'],
    maxSizeBytes: 20 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  registry.register({
    bizDomain: 'agent',
    bizScene: 'chat_attachment',
    allowedMimeTypes: CHAT_ATTACHMENT_ALL_ALLOWED_MIME_TYPES,
    maxSizeBytes: CHAT_ATTACHMENT_MODALITY_DEFAULTS.video.maxSizeBytes,
    maxSizeBytesByModality: CHAT_ATTACHMENT_MAX_SIZE_BY_MODALITY,
    accessLevel: 'PRIVATE',
    uploadMode: 'CLIENT_PRESIGN',
    requiredPermissions: ['workspace.chat'],
  });
  registry.register({
    bizDomain: 'desktop',
    bizScene: 'desktop_evidence',
    allowedMimeTypes: ['image/png', 'image/jpeg'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'DEVICE_PRESIGN',
    readPermission: 'workspace.chat',
  });
}

/** 933：注册 GEO 干货信息卡（SERVER_ONLY）与内容配图（CLIENT_PRESIGN）场景策略 */
export function registerGeoFileScenePolicies(registry: FileScenePolicyRegistry): void {
  registry.register({
    bizDomain: 'geo',
    bizScene: 'infocards',
    allowedMimeTypes: ['image/png'],
    maxSizeBytes: 2 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'SERVER_ONLY',
  });
  registry.register({
    bizDomain: 'geo',
    bizScene: 'syndicate_media',
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    maxSizeBytes: 10 * 1024 * 1024,
    accessLevel: 'PRIVATE',
    uploadMode: 'CLIENT_PRESIGN',
    requiredPermissions: ['content.generate', 'content.publish'],
  });
}

/** 上传与确认需要在素材域先验证门店及配额，不向通用预签入口开放。 */
export function registerAssetFileScenePolicies(registry: FileScenePolicyRegistry): void {
  registry.register({
    bizDomain: 'assets',
    bizScene: 'upload',
    uploadMode: 'SERVER_ONLY',
    allowedMimeTypes: Object.keys(ASSET_MEDIA_FORMATS),
    maxSizeBytes: assetMediaLimits('VIDEO', false).bytes,
    accessLevel: 'PRIVATE',
    requiredPermission: 'workspace.chat',
  });
}
