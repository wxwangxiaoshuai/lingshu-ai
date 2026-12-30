import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PreprocessPreferencesSchema, type PreprocessPreferences } from '@lingshu/shared';
import { assertWithinAuthorizedRoot } from '../sync/path-guard.js';

export interface PreprocessCacheEntry {
  readonly processedSha256: string;
  readonly processedSizeBytes: number;
  readonly originalSizeBytes: number;
  readonly outputFileName: string;
  readonly outputMimeType: string;
  readonly trimSeconds: number | null;
  readonly updatedAtMs: number;
}

export interface PendingOverlengthVideoItem {
  readonly id: string;
  readonly folderId: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly durationSec: number;
  readonly maxDurationSec: number;
  readonly maxMinutes: number;
  readonly createdAtIso: string;
}

export interface PendingOversizeImageItem {
  readonly id: string;
  readonly folderId: string;
  readonly filePath: string;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly mimeType: string;
  readonly isHeic: boolean;
  readonly createdAtIso: string;
}

/** 传给 Renderer 的脱敏视图（严禁暴露本机绝对 filePath） */
export type RendererPendingVideoItem = Omit<PendingOverlengthVideoItem, 'filePath'>;
export type RendererPendingImageItem = Omit<PendingOversizeImageItem, 'filePath'>;

interface PersistedPrefsFile {
  compressVideo: boolean;
  compressImage: boolean;
  totalSavedBytes: number;
}

interface PersistedPendingFile {
  videos: PendingOverlengthVideoItem[];
  images: PendingOversizeImageItem[];
}

const MAX_CACHE_ENTRIES = 5_000;

/**
 * 921 本机预处理持久化存储：
 * - preprocess-prefs.json：全局开关偏好与累计节省空间；
 * - preprocess-cache.json：sourceSha256 → processedSha256 防重复转码映射（上限 5,000 条 LRU）；
 * - preprocess-pending-decisions.json：超长视频与超限/HEIC 图片独立待确认队列（非阻塞）。
 */
export class DesktopPreprocessStore {
  private readonly prefsPath: string;
  private readonly cachePath: string;
  private readonly pendingPath: string;
  private writeChain: Promise<void> = Promise.resolve();

  private prefs: PersistedPrefsFile = { compressVideo: true, compressImage: false, totalSavedBytes: 0 };
  private cache = new Map<string, PreprocessCacheEntry>();
  private pending: PersistedPendingFile = { videos: [], images: [] };

  constructor(userDataDir: string) {
    this.prefsPath = path.join(userDataDir, 'preprocess-prefs.json');
    this.cachePath = path.join(userDataDir, 'preprocess-cache.json');
    this.pendingPath = path.join(userDataDir, 'preprocess-pending-decisions.json');
  }

  async load(): Promise<void> {
    const [rawPrefs, rawCache, rawPending] = await Promise.all([
      this.readJson<Partial<PersistedPrefsFile>>(this.prefsPath),
      this.readJson<Record<string, PreprocessCacheEntry>>(this.cachePath),
      this.readJson<Partial<PersistedPendingFile>>(this.pendingPath),
    ]);

    const parsedPrefs = PreprocessPreferencesSchema.safeParse({
      compressVideo: rawPrefs?.compressVideo ?? true,
      compressImage: rawPrefs?.compressImage ?? false,
    });
    const base = parsedPrefs.success ? parsedPrefs.data : { compressVideo: true, compressImage: false };
    this.prefs = {
      ...base,
      totalSavedBytes: typeof rawPrefs?.totalSavedBytes === 'number' && rawPrefs.totalSavedBytes >= 0 ? rawPrefs.totalSavedBytes : 0,
    };

    this.cache.clear();
    if (rawCache && typeof rawCache === 'object') {
      for (const [k, v] of Object.entries(rawCache)) {
        if (v && typeof v.processedSha256 === 'string') this.cache.set(k, v);
      }
    }

    this.pending = {
      videos: Array.isArray(rawPending?.videos) ? rawPending.videos : [],
      images: Array.isArray(rawPending?.images) ? rawPending.images : [],
    };
  }

  getPreferences(): PreprocessPreferences {
    return { compressVideo: this.prefs.compressVideo, compressImage: this.prefs.compressImage };
  }

  getTotalSavedBytes(): number {
    return this.prefs.totalSavedBytes;
  }

  async updatePreferences(patch: Partial<PreprocessPreferences>): Promise<PreprocessPreferences> {
    const next = PreprocessPreferencesSchema.parse({
      compressVideo: patch.compressVideo ?? this.prefs.compressVideo,
      compressImage: patch.compressImage ?? this.prefs.compressImage,
    });
    this.prefs = { ...this.prefs, ...next };
    await this.enqueueWrite(() => this.writeAtomic(this.prefsPath, this.prefs));
    return this.getPreferences();
  }

  lookupCache(cacheKey: string): PreprocessCacheEntry | undefined {
    return this.cache.get(cacheKey);
  }

  /** 仅在云端 confirm 成功后调用（BR-04） */
  async recordSuccessMapping(cacheKey: string, entry: PreprocessCacheEntry): Promise<void> {
    this.cache.set(cacheKey, entry);
    this.trimCacheIfNeeded();
    const savedDelta = Math.max(0, entry.originalSizeBytes - entry.processedSizeBytes);
    if (savedDelta > 0) {
      this.prefs = { ...this.prefs, totalSavedBytes: this.prefs.totalSavedBytes + savedDelta };
    }
    await this.enqueueWrite(async () => {
      await this.writeAtomic(this.cachePath, Object.fromEntries(this.cache.entries()));
      if (savedDelta > 0) await this.writeAtomic(this.prefsPath, this.prefs);
    });
  }

  /** preview-dedup 发现云端已删除该资产时精准失效本地缓存 */
  async invalidateCache(cacheKey: string): Promise<void> {
    if (!this.cache.delete(cacheKey)) return;
    await this.enqueueWrite(() => this.writeAtomic(this.cachePath, Object.fromEntries(this.cache.entries())));
  }

  /** 新增或更新待确认超长视频（按 folderId + filePath 去重） */
  async addPendingVideo(item: Omit<PendingOverlengthVideoItem, 'id' | 'createdAtIso'>): Promise<PendingOverlengthVideoItem> {
    const existing = this.pending.videos.find((v) => v.folderId === item.folderId && v.filePath === item.filePath);
    const next: PendingOverlengthVideoItem = {
      ...item,
      id: existing?.id ?? `pv_${crypto.randomBytes(6).toString('hex')}`,
      createdAtIso: new Date().toISOString(),
    };
    this.pending = {
      ...this.pending,
      videos: [...this.pending.videos.filter((v) => v.id !== next.id), next],
    };
    await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
    return next;
  }

  /** 新增或更新待确认超大/HEIC 图片（按 folderId + filePath 去重） */
  async addPendingImage(item: Omit<PendingOversizeImageItem, 'id' | 'createdAtIso'>): Promise<PendingOversizeImageItem> {
    const existing = this.pending.images.find((v) => v.folderId === item.folderId && v.filePath === item.filePath);
    const next: PendingOversizeImageItem = {
      ...item,
      id: existing?.id ?? `pi_${crypto.randomBytes(6).toString('hex')}`,
      createdAtIso: new Date().toISOString(),
    };
    this.pending = {
      ...this.pending,
      images: [...this.pending.images.filter((v) => v.id !== next.id), next],
    };
    await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
    return next;
  }

  getPendingVideos(): readonly PendingOverlengthVideoItem[] {
    return this.pending.videos;
  }

  getPendingImages(): readonly PendingOversizeImageItem[] {
    return this.pending.images;
  }

  /** 返回给 Renderer 的脱敏待确认列表（不含本机绝对 filePath） */
  getRendererPendingSnapshot(): {
    readonly videos: readonly RendererPendingVideoItem[];
    readonly images: readonly RendererPendingImageItem[];
  } {
    return {
      videos: this.pending.videos.map(({ filePath: _hidden, ...rest }) => rest),
      images: this.pending.images.map(({ filePath: _hidden, ...rest }) => rest),
    };
  }

  /** 过滤已删除或不再位于授权根目录下的失效待确认项 */
  async pruneInvalidPending(resolveFolderRealRoot: (folderId: string) => string | undefined): Promise<void> {
    const validVideos: PendingOverlengthVideoItem[] = [];
    for (const item of this.pending.videos) {
      if (await this.isPendingPathValid(item.folderId, item.filePath, resolveFolderRealRoot)) {
        validVideos.push(item);
      }
    }
    const validImages: PendingOversizeImageItem[] = [];
    for (const item of this.pending.images) {
      if (await this.isPendingPathValid(item.folderId, item.filePath, resolveFolderRealRoot)) {
        validImages.push(item);
      }
    }
    if (validVideos.length !== this.pending.videos.length || validImages.length !== this.pending.images.length) {
      this.pending = { videos: validVideos, images: validImages };
      await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
    }
  }

  async removePendingById(id: string): Promise<void> {
    const nextVideos = this.pending.videos.filter((v) => v.id !== id);
    const nextImages = this.pending.images.filter((i) => i.id !== id);
    if (nextVideos.length === this.pending.videos.length && nextImages.length === this.pending.images.length) return;
    this.pending = { videos: nextVideos, images: nextImages };
    await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
  }

  async clearPendingImages(): Promise<void> {
    if (this.pending.images.length === 0) return;
    this.pending = { ...this.pending, images: [] };
    await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
  }

  /** 目录解绑联动清理（F-08） */
  async removePendingByFolder(folderId: string): Promise<void> {
    const nextVideos = this.pending.videos.filter((v) => v.folderId !== folderId);
    const nextImages = this.pending.images.filter((i) => i.folderId !== folderId);
    if (nextVideos.length === this.pending.videos.length && nextImages.length === this.pending.images.length) return;
    this.pending = { videos: nextVideos, images: nextImages };
    await this.enqueueWrite(() => this.writeAtomic(this.pendingPath, this.pending));
  }

  /** 设备吊销联动清理待确认队列与本地缓存（F-08） */
  async clearAll(): Promise<void> {
    this.cache.clear();
    this.pending = { videos: [], images: [] };
    await this.enqueueWrite(async () => {
      await this.writeAtomic(this.cachePath, {});
      await this.writeAtomic(this.pendingPath, this.pending);
    });
  }

  private async isPendingPathValid(
    folderId: string,
    filePath: string,
    resolveFolderRealRoot: (id: string) => string | undefined,
  ): Promise<boolean> {
    const st = await fsp.stat(filePath).catch(() => null);
    if (!st?.isFile()) return false;
    if (folderId === 'drag-drop') return true;
    const root = resolveFolderRealRoot(folderId);
    if (!root) return false;
    return (await assertWithinAuthorizedRoot(root, filePath)) !== null;
  }

  private trimCacheIfNeeded(): void {
    if (this.cache.size <= MAX_CACHE_ENTRIES) return;
    const sorted = [...this.cache.entries()].sort((a, b) => a[1].updatedAtMs - b[1].updatedAtMs);
    const dropCount = this.cache.size - MAX_CACHE_ENTRIES;
    for (let i = 0; i < dropCount; i++) {
      const entry = sorted[i];
      if (entry) this.cache.delete(entry[0]);
    }
  }

  private enqueueWrite(fn: () => Promise<void>): Promise<void> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  private async writeAtomic(filePath: string, data: unknown): Promise<void> {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fsp.rename(tmp, filePath);
  }

  private async readJson<T>(filePath: string): Promise<T | null> {
    try {
      const raw = await fsp.readFile(filePath, 'utf8');
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
}
