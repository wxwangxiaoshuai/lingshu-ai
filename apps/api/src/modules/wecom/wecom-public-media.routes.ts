import type { FastifyInstance } from 'fastify';
import type { RedisHandle } from '@lingshu/redis';
import { ApiResult, AppError, RedisKeys } from '@lingshu/shared';
import type { WecomPublicMediaService } from '@lingshu/core-domains/wecom';

const DEFAULT_VIDEO_COVER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#18181b"/>
  <circle cx="320" cy="180" r="44" fill="#ffffff" fill-opacity="0.18"/>
  <polygon points="306,158 306,202 346,180" fill="#ffffff"/>
</svg>`;

export interface WecomPublicMediaRoutesDeps {
  readonly publicMediaService: WecomPublicMediaService;
  readonly redis: RedisHandle['client'];
}

/**
 * 1A（30 天有效）匿名公开素材代理路由（R2-P0-2）：
 * - 外置 Redis IP 频控（120次/分）；
 * - /meta 仅允 kind='preview' 且子 URL 继承原 exp 禁续期；
 * - /:signedToken 仅允 kind='file'|'cover'，实时复核租户+素材合规后 302 短时预签名 URL，无封面视频回落默认静图。
 */
export function registerWecomPublicMediaRoutes(
  app: FastifyInstance,
  deps: WecomPublicMediaRoutesDeps,
): void {
  async function assertPublicRateLimit(ip: string): Promise<void> {
    const key = RedisKeys.wecomPublicMediaRateLimit(ip || 'unknown');
    const count = await deps.redis.incr(key);
    if (count === 1) await deps.redis.expire(key, 60);
    if (count > 120) {
      throw AppError.of({ code: 'SYS_INTERNAL_ERROR', httpStatus: 429, message: '请求过于频繁，请稍后再试', retryable: true });
    }
  }

  app.get('/api/v1/public/wecom-media/:signedToken/meta', async (req, reply) => {
    await assertPublicRateLimit(req.ip);
    const { signedToken } = req.params as { signedToken: string };
    // 禁止信任 req.headers.host 拼装子签名 URL，统一使用服务端配置的受信任基础域名
    const meta = await deps.publicMediaService.getPreviewMeta(signedToken);
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Robots-Tag', 'noindex, nofollow');
    return ApiResult.ok(meta, req.traceId);
  });

  app.get('/api/v1/public/wecom-media/:signedToken', async (req, reply) => {
    await assertPublicRateLimit(req.ip);
    const { signedToken } = req.params as { signedToken: string };
    const target = await deps.publicMediaService.resolveRedirectTarget(signedToken);
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Robots-Tag', 'noindex, nofollow');
    if (target.mode === 'DEFAULT_VIDEO_COVER') {
      return reply.code(200).type('image/svg+xml; charset=utf-8').send(DEFAULT_VIDEO_COVER_SVG);
    }
    return reply.redirect(target.url, 302);
  });
}
