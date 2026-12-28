import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  buildSafeLocationHint,
  isIgnoredSyncFileName,
  validateDroppedRegularFile,
} from './path-guard.js';
import { computeFileSha256 } from './scanner.js';

export interface LocalAuthorizedFolderEntry {
  readonly folderId: string;
  readonly realPath: string;
  readonly displayName: string;
  readonly locationHint: string;
  readonly isDefaultDropBox: boolean;
}

interface Sha256CacheEntry {
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

/**
 * 本地授权目录白名单与 SHA-256 哈希缓存持久化（严格留在 Electron userData，绝对路径绝不上云）
 */
export class LocalFolderWhitelistStore {
  private readonly foldersFile: string;
  private readonly hashCacheFile: string;
  private entries = new Map<string, LocalAuthorizedFolderEntry>();
  private hashCache = new Map<string, Sha256CacheEntry>();

  constructor(private readonly userDataDir: string) {
    this.foldersFile = path.join(userDataDir, 'authorized-folders.json');
    this.hashCacheFile = path.join(userDataDir, 'sha256-cache.json');
  }

  async load(): Promise<void> {
    const rawFolders = await fsp.readFile(this.foldersFile, 'utf8').catch(() => null);
    if (rawFolders) {
      try {
        const list = JSON.parse(rawFolders) as LocalAuthorizedFolderEntry[];
        this.entries = new Map(list.map((e) => [e.folderId, e]));
      } catch {
        this.entries.clear();
      }
    }
    const rawHash = await fsp.readFile(this.hashCacheFile, 'utf8').catch(() => null);
    if (rawHash) {
      try {
        const obj = JSON.parse(rawHash) as Record<string, Sha256CacheEntry>;
        this.hashCache = new Map(Object.entries(obj));
      } catch {
        this.hashCache.clear();
      }
    }
  }

  list(): LocalAuthorizedFolderEntry[] {
    return [...this.entries.values()];
  }

  get(folderId: string): LocalAuthorizedFolderEntry | undefined {
    return this.entries.get(folderId);
  }

  getDefaultDropBox(): LocalAuthorizedFolderEntry | undefined {
    return this.list().find((e) => e.isDefaultDropBox) ?? this.list()[0];
  }

  async upsert(entry: LocalAuthorizedFolderEntry): Promise<void> {
    if (entry.isDefaultDropBox) {
      for (const [id, cur] of this.entries.entries()) {
        if (id !== entry.folderId && cur.isDefaultDropBox) {
          this.entries.set(id, { ...cur, isDefaultDropBox: false });
        }
      }
    }
    this.entries.set(entry.folderId, entry);
    await this.saveFolders();
  }

  async remove(folderId: string): Promise<void> {
    this.entries.delete(folderId);
    await this.saveFolders();
  }

  async clearAll(): Promise<void> {
    this.entries.clear();
    await this.saveFolders();
  }

  async getOrComputeSha256(filePath: string, size: number, mtimeMs: number): Promise<string> {
    const cached = this.hashCache.get(filePath);
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached.sha256;
    }
    const sha256 = await computeFileSha256(filePath);
    this.hashCache.set(filePath, { size, mtimeMs, sha256 });
    if (this.hashCache.size > 5000) {
      const firstKey = this.hashCache.keys().next().value;
      if (firstKey) this.hashCache.delete(firstKey);
    }
    void this.saveHashCache();
    return sha256;
  }

  /** 一键创建桌面「畅营家素材箱」；若仅存在旧版「灵枢素材箱」则继续沿用，避免升级后拆成两个投递箱 */
  async ensureDesktopDropBoxDir(desktopDir: string): Promise<{
    readonly realPath: string;
    readonly displayName: string;
    readonly locationHint: string;
  }> {
    const currentName = '畅营家素材箱';
    const legacyName = '灵枢素材箱';
    const currentDir = path.join(desktopDir, currentName);
    const legacyDir = path.join(desktopDir, legacyName);
    const currentExists = await fsp.stat(currentDir).then((st) => st.isDirectory()).catch(() => false);
    const legacyExists = await fsp.stat(legacyDir).then((st) => st.isDirectory()).catch(() => false);
    const displayName = currentExists || !legacyExists ? currentName : legacyName;
    const targetDir = displayName === currentName ? currentDir : legacyDir;
    await fsp.mkdir(targetDir, { recursive: true });
    const realPath = await fsp.realpath(targetDir);
    return {
      realPath,
      displayName,
      locationHint: buildSafeLocationHint(realPath, desktopDir),
    };
  }

  /**
   * 拖拽穿透落盘：仅接收常规媒体文件，同名同哈希去重，同名异内容追加 (2) 防覆盖
   */
  async copyDroppedFilesToFolder(
    targetFolderRealPath: string,
    droppedPaths: readonly string[],
  ): Promise<{ readonly copied: readonly string[]; readonly skipped: number }> {
    await fsp.mkdir(targetFolderRealPath, { recursive: true });
    const copied: string[] = [];
    let skipped = 0;

    for (const rawPath of droppedPaths) {
      const safeSrc = await validateDroppedRegularFile(rawPath);
      if (!safeSrc) {
        skipped += 1;
        continue;
      }
      const baseName = path.basename(safeSrc);
      if (isIgnoredSyncFileName(baseName)) {
        skipped += 1;
        continue;
      }
      const srcHash = await computeFileSha256(safeSrc);
      const ext = path.extname(baseName);
      const stem = baseName.slice(0, baseName.length - ext.length);
      let destPath = path.join(targetFolderRealPath, baseName);
      let suffix = 2;
      let duplicated = false;

      while (true) {
        const exists = await fsp.stat(destPath).catch(() => null);
        if (!exists) break;
        const existingHash = await computeFileSha256(destPath).catch(() => '');
        if (existingHash === srcHash) {
          duplicated = true;
          break;
        }
        destPath = path.join(targetFolderRealPath, `${stem} (${suffix})${ext}`);
        suffix += 1;
      }

      if (duplicated) {
        skipped += 1;
        continue;
      }
      await fsp.copyFile(safeSrc, destPath);
      copied.push(destPath);
    }

    return { copied, skipped };
  }

  private async saveFolders(): Promise<void> {
    await fsp.mkdir(this.userDataDir, { recursive: true });
    await fsp.writeFile(this.foldersFile, JSON.stringify(this.list(), null, 2), 'utf8');
  }

  private async saveHashCache(): Promise<void> {
    await fsp.mkdir(this.userDataDir, { recursive: true });
    await fsp.writeFile(
      this.hashCacheFile,
      JSON.stringify(Object.fromEntries(this.hashCache.entries())),
      'utf8',
    ).catch(() => undefined);
  }
}
