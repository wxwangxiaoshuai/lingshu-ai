import { describe, expect, it, vi } from 'vitest';
import { createDesktopReleaseService } from './desktop-release.service.js';

const VALID_MANIFEST = {
  version: '0.1.0',
  publishedAt: '2026-12-30T12:00:00.000Z',
  releaseNotes: '内测首发版',
  artifacts: [
    {
      target: 'macos-arm64',
      label: 'macOS（Apple 芯片）',
      fileName: 'ChangYingJia-0.1.0-arm64.dmg',
      downloadUrl: 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-arm64.dmg',
      sizeBytes: 102_400_000,
      sha256: 'b'.repeat(64),
    },
  ],
};

describe('createDesktopReleaseService', () => {
  it('拉取合法 latest.json 并写入 Redis 缓存，二次调用命中缓存不再请求网络', async () => {
    const store = new Map<string, string>();
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: string) => {
        store.set(key, val);
        return 'OK';
      }),
    };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(VALID_MANIFEST), { status: 200 }));

    const service = createDesktopReleaseService({
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases/',
      cacheTtlSeconds: 60,
      redis,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const first = await service.getLatestRelease();
    expect(first.available).toBe(true);
    expect(first.manifest?.version).toBe('0.1.0');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledTimes(1);

    const second = await service.getLatestRelease();
    expect(second.available).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('生产模式拒绝 http 非加密下载链接并平滑降级', async () => {
    const insecure = {
      ...VALID_MANIFEST,
      artifacts: [
        {
          ...VALID_MANIFEST.artifacts[0]!,
          downloadUrl: 'http://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-arm64.dmg',
        },
      ],
    };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(insecure), { status: 200 }));
    const service = createDesktopReleaseService({
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
      allowHttpDownloadUrl: false,
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    const res = await service.getLatestRelease();
    expect(res.available).toBe(false);
    expect(res.manifest).toBeNull();
    expect(res.unavailableReason).toBeTruthy();
  });

  it('上游 404 或网络异常时平滑降级为 available=false', async () => {
    const fetch404 = vi.fn(async () => new Response('not found', { status: 404 }));
    const s1 = createDesktopReleaseService({
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
      fetchFn: fetch404 as unknown as typeof fetch,
    });
    expect((await s1.getLatestRelease()).available).toBe(false);

    const fetchErr = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const s2 = createDesktopReleaseService({
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases',
      fetchFn: fetchErr as unknown as typeof fetch,
    });
    expect((await s2.getLatestRelease()).available).toBe(false);
  });
});
