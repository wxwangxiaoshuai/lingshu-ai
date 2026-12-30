import {
  DesktopReleaseManifestSchema,
  RedisKeys,
  createLogger,
  type DesktopReleaseLatestDto,
  type DesktopReleaseManifest,
} from '@lingshu/shared';

const DEFAULT_FETCH_TIMEOUT_MS = 3_000;
const DEFAULT_UNAVAILABLE_REASON = '安装包正在发布准备中，请稍后重试或联系客服获取。';

export interface DesktopReleaseCachePort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
}

export interface DesktopReleaseServiceDeps {
  readonly baseUrl: string;
  readonly cacheTtlSeconds?: number;
  readonly allowHttpDownloadUrl?: boolean;
  readonly redis?: DesktopReleaseCachePort;
  readonly fetchFn?: typeof fetch;
}

export interface DesktopReleaseService {
  getLatestRelease(): Promise<DesktopReleaseLatestDto>;
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, '');
}

/** 校验发布清单中所有下载链接协议合法，防止清单被篡改注入 javascript:/file: 等非 HTTP(S) 链接 */
function hasSafeArtifactUrls(manifest: DesktopReleaseManifest, allowHttp: boolean): boolean {
  return manifest.artifacts.every((item) => {
    try {
      const protocol = new URL(item.downloadUrl).protocol;
      return protocol === 'https:' || (allowHttp && protocol === 'http:');
    } catch {
      return false;
    }
  });
}

function parseManifest(raw: unknown, allowHttp: boolean): DesktopReleaseManifest | null {
  const parsed = DesktopReleaseManifestSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (!hasSafeArtifactUrls(parsed.data, allowHttp)) return null;
  return parsed.data;
}

/**
 * 桌面执行端最新版本清单查询服务（完全无状态）：
 * 仅使用 Redis 短缓存（默认 60s）+ CDN/COS `latest.json` 只读拉取，
 * 任意上游超时或未发布状态均平滑降级为 available=false，绝不阻断配对流程。
 */
export function createDesktopReleaseService(deps: DesktopReleaseServiceDeps): DesktopReleaseService {
  const logger = createLogger('api-desktop-release');
  const baseUrl = normalizeBaseUrl(deps.baseUrl);
  const cacheTtlSeconds = deps.cacheTtlSeconds ?? 60;
  const allowHttp = deps.allowHttpDownloadUrl ?? false;
  const fetchFn = deps.fetchFn ?? fetch;
  const cacheKey = RedisKeys.desktopReleaseLatest();

  async function readCache(): Promise<DesktopReleaseManifest | null> {
    if (!deps.redis) return null;
    try {
      const cached = await deps.redis.get(cacheKey);
      if (!cached) return null;
      return parseManifest(JSON.parse(cached), allowHttp);
    } catch {
      return null;
    }
  }

  async function writeCache(manifest: DesktopReleaseManifest): Promise<void> {
    if (!deps.redis) return;
    try {
      await deps.redis.set(cacheKey, JSON.stringify(manifest), 'EX', cacheTtlSeconds);
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, '写入桌面端版本清单缓存失败');
    }
  }

  return {
    async getLatestRelease(): Promise<DesktopReleaseLatestDto> {
      const cached = await readCache();
      if (cached) {
        return { available: true, baseUrl, manifest: cached };
      }

      const manifestUrl = `${baseUrl}/latest.json`;
      try {
        const res = await fetchFn(manifestUrl, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
          logger.warn({ status: res.status, manifestUrl }, '拉取桌面端版本清单返回非 200');
          return { available: false, baseUrl, manifest: null, unavailableReason: DEFAULT_UNAVAILABLE_REASON };
        }
        const json: unknown = await res.json();
        const manifest = parseManifest(json, allowHttp);
        if (!manifest) {
          logger.warn({ manifestUrl }, '桌面端版本清单格式或下载协议校验失败');
          return { available: false, baseUrl, manifest: null, unavailableReason: DEFAULT_UNAVAILABLE_REASON };
        }
        await writeCache(manifest);
        return { available: true, baseUrl, manifest };
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err), manifestUrl },
          '拉取桌面端版本清单异常，已平滑降级',
        );
        return { available: false, baseUrl, manifest: null, unavailableReason: DEFAULT_UNAVAILABLE_REASON };
      }
    },
  };
}
