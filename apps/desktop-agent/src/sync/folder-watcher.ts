import fs, { type FSWatcher } from 'node:fs';
import fsp from 'node:fs/promises';
import type { LocalAuthorizedFolderEntry } from './whitelist-store.js';

export interface FolderWatcherCallbacks {
  readonly onDebounceTrigger: (folderId: string) => void;
  readonly onDirectoryMissing: (folderId: string) => void;
}

const WATCH_DEBOUNCE_MS = 5_000;
const HEALTH_POLL_MS = 30_000;

/**
 * 基于 Node 24 原生 fs.watch({ recursive: true }) 的后台目录监听器（零 chokidar 依赖）：
 * - 5s 防抖桶合并高频导出/拖拽事件；
 * - 30s 探活目录存在性，缺失时回调 DIRECTORY_MISSING 触发自愈提示；
 * - 套餐降级/暂停/解绑时立即 closeAll() 释放句柄。
 */
export class NativeFolderWatcherManager {
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly watchedRoots = new Map<string, string>();
  private healthTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly callbacks: FolderWatcherCallbacks) {}

  syncWatchedFolders(entries: ReadonlyArray<LocalAuthorizedFolderEntry & { readonly autoWatchEffective: boolean }>): void {
    const desired = new Map<string, string>();
    for (const e of entries) {
      if (e.autoWatchEffective) {
        desired.set(e.folderId, e.realPath);
      }
    }

    for (const [folderId, watcher] of this.watchers.entries()) {
      if (!desired.has(folderId) || this.watchedRoots.get(folderId) !== desired.get(folderId)) {
        watcher.close();
        this.watchers.delete(folderId);
        this.watchedRoots.delete(folderId);
        const t = this.timers.get(folderId);
        if (t) {
          clearTimeout(t);
          this.timers.delete(folderId);
        }
      }
    }

    for (const [folderId, realPath] of desired.entries()) {
      if (this.watchers.has(folderId)) continue;
      try {
        const w = fs.watch(realPath, { recursive: true }, () => {
          const prev = this.timers.get(folderId);
          if (prev) clearTimeout(prev);
          this.timers.set(
            folderId,
            setTimeout(() => {
              this.timers.delete(folderId);
              this.callbacks.onDebounceTrigger(folderId);
            }, WATCH_DEBOUNCE_MS),
          );
        });
        w.on('error', () => {
          this.removeWatcher(folderId);
          this.callbacks.onDirectoryMissing(folderId);
        });
        this.watchers.set(folderId, w);
        this.watchedRoots.set(folderId, realPath);
      } catch {
        this.callbacks.onDirectoryMissing(folderId);
      }
    }

    if (this.watchers.size > 0 && !this.healthTimer) {
      this.healthTimer = setInterval(() => void this.checkDirectoriesAlive(), HEALTH_POLL_MS);
    } else if (this.watchers.size === 0 && this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  private removeWatcher(folderId: string): void {
    const w = this.watchers.get(folderId);
    if (w) {
      try { w.close(); } catch { /* ignore */ }
      this.watchers.delete(folderId);
    }
    this.watchedRoots.delete(folderId);
    const t = this.timers.get(folderId);
    if (t) {
      clearTimeout(t);
      this.timers.delete(folderId);
    }
    if (this.watchers.size === 0 && this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  closeAll(): void {
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
    this.watchedRoots.clear();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.healthTimer) {
      clearInterval(this.healthTimer);
      this.healthTimer = null;
    }
  }

  private async checkDirectoriesAlive(): Promise<void> {
    for (const [folderId, realPath] of Array.from(this.watchedRoots.entries())) {
      const st = await fsp.stat(realPath).catch(() => null);
      if (!st?.isDirectory()) {
        // 探测到目录缺失后立即关闭并摘除句柄，防止每 30s 死循环触发 PATCH + bootstrap（D-09）
        this.removeWatcher(folderId);
        this.callbacks.onDirectoryMissing(folderId);
      }
    }
  }
}
