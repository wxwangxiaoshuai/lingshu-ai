import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  AppError,
  AssetIdSchema,
  TenantIdSchema,
  type AssetId,
  type StorageProviderCode,
  type TenantId,
} from '@lingshu/shared';
import type { PublicWecomMediaAssetRow } from '@lingshu/db';

const THIRTY_DAYS_SEC = 30 * 86400;

const TokenPayloadSchema = z.object({
  tid: TenantIdSchema,
  aid: AssetIdSchema,
  kind: z.enum(['preview', 'file', 'cover']),
  exp: z.number().int().positive(),
});

export type PublicMediaTokenKind = 'preview' | 'file' | 'cover';

export interface PublicMediaTokenPayload {
  readonly tid: TenantId;
  readonly aid: AssetId;
  readonly kind: PublicMediaTokenKind;
  readonly exp: number;
}

export interface WecomPublicMediaServiceDeps {
  readonly secret: string;
  readonly defaultBaseUrl: string;
  readonly resolveAssetForPublicWecomProxy: (
    tenantId: TenantId,
    assetId: AssetId,
  ) => Promise<PublicWecomMediaAssetRow | null>;
  readonly signShortStorageUrl: (input: {
    readonly providerCode: StorageProviderCode;
    readonly storageKey: string;
    readonly expiresInSeconds: number;
  }) => Promise<string>;
}

/**
 * 1A（30 天有效）+ 2A 匿名公开素材代理服务（INV-05 / R2-P0-2）：
 * - HMAC-SHA256 签名 + timingSafeEqual 验签 + Zod safeParse；
 * - /meta 仅接受 kind='preview' 且子 URL 严格继承原 token.exp 禁止续期；
 * - /:token 仅接受 kind='file'|'cover'；视频 cover 查 cover_file_id，空则回落默认静图，绝不 302 .mp4；
 * - 实时核验租户非归档/非冻结 + media_assets(ACTIVE+PASS) + storage_files(CONFIRMED)。
 */
export function createWecomPublicMediaService(deps: WecomPublicMediaServiceDeps) {
  function signToken(payload: PublicMediaTokenPayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', deps.secret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  function verifyToken(token: string, nowSec = Math.floor(Date.now() / 1000)): PublicMediaTokenPayload {
    const dot = token.indexOf('.');
    if (dot <= 0 || dot === token.length - 1) {
      throw AppError.notFound('素材预览链接无效或已失效');
    }
    const encoded = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = createHmac('sha256', deps.secret).update(encoded).digest('base64url');
    const sigBuf = Buffer.from(sig, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw AppError.notFound('素材预览链接签名无效');
    }
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch {
      throw AppError.notFound('素材预览链接格式无效');
    }
    const parsed = TokenPayloadSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw AppError.notFound('素材预览链接载荷无效');
    }
    if (parsed.data.exp <= nowSec) {
      throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 410, message: '素材预览链接已过期' });
    }
    return parsed.data;
  }

  function normalizeBaseUrl(baseUrl?: string | null): string {
    return (baseUrl && baseUrl.trim() ? baseUrl.trim() : deps.defaultBaseUrl).replace(/\/+$/, '');
  }

  return {
    signToken,
    verifyToken,

    /** 签发 30 天（或自定义 TTL）绝对 URL 的预览页与封面代理地址 */
    signAssetUrls(input: {
      readonly tenantId: TenantId;
      readonly assetId: AssetId;
      readonly baseUrl?: string | null;
      readonly ttlSeconds?: number;
      readonly nowSec?: number;
    }): { readonly previewPageUrl: string; readonly coverProxyUrl: string; readonly fileProxyUrl: string } {
      const base = normalizeBaseUrl(input.baseUrl);
      const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
      const exp = nowSec + (input.ttlSeconds ?? THIRTY_DAYS_SEC);
      const previewToken = signToken({ tid: input.tenantId, aid: input.assetId, kind: 'preview', exp });
      const coverToken = signToken({ tid: input.tenantId, aid: input.assetId, kind: 'cover', exp });
      const fileToken = signToken({ tid: input.tenantId, aid: input.assetId, kind: 'file', exp });
      return {
        previewPageUrl: `${base}/p/wecom-media/${previewToken}`,
        coverProxyUrl: `${base}/api/v1/public/wecom-media/${coverToken}`,
        fileProxyUrl: `${base}/api/v1/public/wecom-media/${fileToken}`,
      };
    },

    /** GET /api/v1/public/wecom-media/:token/meta（仅允许 kind='preview'，子 URL 严格继承原 exp） */
    async getPreviewMeta(
      token: string,
      opts?: { readonly baseUrl?: string | null; readonly nowSec?: number },
    ): Promise<{
      readonly title: string;
      readonly mediaType: 'IMAGE' | 'VIDEO';
      readonly mimeType: string;
      readonly fileProxyUrl: string;
      readonly coverProxyUrl: string;
      readonly expiresAt: string;
    }> {
      const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000);
      const payload = verifyToken(token, nowSec);
      if (payload.kind !== 'preview') {
        throw AppError.forbidden('非预览页凭证禁止访问元数据');
      }
      const asset = await deps.resolveAssetForPublicWecomProxy(payload.tid, payload.aid);
      if (!asset) {
        throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 410, message: '素材已下架或不可公开查看' });
      }
      const base = normalizeBaseUrl(opts?.baseUrl);
      // 严禁续期：子代理 URL 严格继承原 token.exp
      const fileToken = signToken({ tid: payload.tid, aid: payload.aid, kind: 'file', exp: payload.exp });
      const coverToken = signToken({ tid: payload.tid, aid: payload.aid, kind: 'cover', exp: payload.exp });
      return {
        title: asset.title,
        mediaType: asset.mediaType,
        mimeType: asset.mimeType,
        fileProxyUrl: `${base}/api/v1/public/wecom-media/${fileToken}`,
        coverProxyUrl: `${base}/api/v1/public/wecom-media/${coverToken}`,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
      };
    },

    /** GET /api/v1/public/wecom-media/:token（仅允许 kind='file'|'cover'，返回 302 目标或默认封面标记） */
    async resolveRedirectTarget(
      token: string,
      opts?: { readonly nowSec?: number },
    ): Promise<
      | { readonly mode: 'REDIRECT'; readonly url: string }
      | { readonly mode: 'DEFAULT_VIDEO_COVER' }
    > {
      const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000);
      const payload = verifyToken(token, nowSec);
      if (payload.kind !== 'file' && payload.kind !== 'cover') {
        throw AppError.forbidden('预览页凭证不可直接下载文件');
      }
      const asset = await deps.resolveAssetForPublicWecomProxy(payload.tid, payload.aid);
      if (!asset) {
        throw AppError.of({ code: 'RESOURCE_NOT_FOUND', httpStatus: 410, message: '素材已下架或不可公开查看' });
      }
      if (payload.kind === 'cover' && asset.mediaType === 'VIDEO') {
        if (asset.coverStorageKey && asset.coverProviderCode) {
          const url = await deps.signShortStorageUrl({
            providerCode: asset.coverProviderCode,
            storageKey: asset.coverStorageKey,
            expiresInSeconds: 300,
          });
          return { mode: 'REDIRECT', url };
        }
        // 视频无封面时回落默认静图，绝不 302 到 .mp4
        return { mode: 'DEFAULT_VIDEO_COVER' };
      }
      const url = await deps.signShortStorageUrl({
        providerCode: asset.providerCode,
        storageKey: asset.storageKey,
        expiresInSeconds: 300,
      });
      return { mode: 'REDIRECT', url };
    },
  };
}

export type WecomPublicMediaService = ReturnType<typeof createWecomPublicMediaService>;
