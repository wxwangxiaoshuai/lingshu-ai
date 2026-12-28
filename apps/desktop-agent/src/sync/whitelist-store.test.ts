import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalFolderWhitelistStore } from './whitelist-store.js';

describe('桌面默认素材箱目录兼容', () => {
  it('仅存在旧版灵枢素材箱时继续沿用，不另建畅营家素材箱', async () => {
    const desktopDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cyj-dropbox-legacy-'));
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cyj-dropbox-store-'));
    try {
      const legacyDir = path.join(desktopDir, '灵枢素材箱');
      await fsp.mkdir(legacyDir, { recursive: true });
      const store = new LocalFolderWhitelistStore(userDataDir);
      const created = await store.ensureDesktopDropBoxDir(desktopDir);
      expect(created.displayName).toBe('灵枢素材箱');
      expect(created.realPath).toBe(await fsp.realpath(legacyDir));
      await expect(fsp.stat(path.join(desktopDir, '畅营家素材箱'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fsp.rm(desktopDir, { recursive: true, force: true });
      await fsp.rm(userDataDir, { recursive: true, force: true });
    }
  });

  it('全新安装时创建畅营家素材箱', async () => {
    const desktopDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cyj-dropbox-new-'));
    const userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cyj-dropbox-store-'));
    try {
      const store = new LocalFolderWhitelistStore(userDataDir);
      const created = await store.ensureDesktopDropBoxDir(desktopDir);
      expect(created.displayName).toBe('畅营家素材箱');
      expect(created.realPath).toBe(await fsp.realpath(path.join(desktopDir, '畅营家素材箱')));
    } finally {
      await fsp.rm(desktopDir, { recursive: true, force: true });
      await fsp.rm(userDataDir, { recursive: true, force: true });
    }
  });
});
