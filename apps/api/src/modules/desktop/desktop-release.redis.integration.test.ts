import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createRedisClient } from '@lingshu/redis';
import { createLogger, RedisKeys } from '@lingshu/shared';
import { createDesktopReleaseService } from './desktop-release.service.js';
import { registerPublicDesktopRoutes } from './public-desktop.routes.js';

const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)('GET /api/v1/public/desktop/releases/latest (真机 Redis 集成)', () => {
  const redisHandle = REDIS_URL
    ? createRedisClient({ url: REDIS_URL, role: 'general', logger: createLogger('test-desktop-release') })
    : null;
  const cacheKey = RedisKeys.desktopReleaseLatest();

  afterAll(async () => {
    if (redisHandle) {
      await redisHandle.client.del(cacheKey);
      await redisHandle.close();
    }
  });

  it('首次请求拉取清单并写入真机 Redis，二次请求命中 Redis 缓存且清理后零残留', async () => {
    const redis = redisHandle!.client;
    await redis.del(cacheKey);

    const mockManifest = {
      version: '0.1.0-rc1',
      publishedAt: '2026-12-30T12:00:00.000Z',
      artifacts: [
        {
          target: 'macos-arm64',
          label: 'macOS（Apple 芯片）',
          fileName: 'ChangYingJia-0.1.0-rc1-arm64.dmg',
          downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0-rc1/ChangYingJia-0.1.0-rc1-arm64.dmg',
          sizeBytes: 100_000_000,
          sha256: 'c'.repeat(64),
        },
      ],
    };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(mockManifest), { status: 200 }));

    const app = Fastify();
    const releaseService = createDesktopReleaseService({
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
      cacheTtlSeconds: 60,
      redis,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    await registerPublicDesktopRoutes(app, {
      desktopService: {} as never,
      desktopReleaseService: releaseService,
    });

    try {
      const r1 = await app.inject({ method: 'GET', url: '/api/v1/public/desktop/releases/latest' });
      expect(r1.statusCode).toBe(200);
      const body1 = r1.json() as { ok: boolean; data: { available: boolean; manifest: { version: string } } };
      expect(body1.ok).toBe(true);
      expect(body1.data.available).toBe(true);
      expect(body1.data.manifest.version).toBe('0.1.0-rc1');
      expect(fetchFn).toHaveBeenCalledTimes(1);

      const cachedRaw = await redis.get(cacheKey);
      expect(cachedRaw).toContain('0.1.0-rc1');

      const r2 = await app.inject({ method: 'GET', url: '/api/v1/public/desktop/releases/latest' });
      expect(r2.statusCode).toBe(200);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
      await redis.del(cacheKey);
    }
  });
});
