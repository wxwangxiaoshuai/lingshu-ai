import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertWithinAuthorizedRoot,
  filterStableFilesBatch,
  isIgnoredSyncFileName,
  validateAuthorizableFolder,
  validateDroppedRegularFile,
} from './path-guard.js';

describe('922 Electron 路径安全守卫与批量写稳防抖', () => {
  it('拦截根目录、主目录与父子嵌套重叠目录', async () => {
    const tmpBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'lingshu-922-'));
    const subA = path.join(tmpBase, 'storeA');
    const subAChild = path.join(subA, 'nested');
    await fsp.mkdir(subAChild, { recursive: true });

    try {
      const rootRes = await validateAuthorizableFolder(path.parse(tmpBase).root, []);
      expect(rootRes.ok).toBe(false);

      const homeRes = await validateAuthorizableFolder(os.homedir(), []);
      expect(homeRes.ok).toBe(false);

      const okA = await validateAuthorizableFolder(subA, []);
      expect(okA.ok).toBe(true);
      if (!okA.ok) return;

      const childRes = await validateAuthorizableFolder(subAChild, [okA.realPath]);
      expect(childRes.ok).toBe(false);
    } finally {
      await fsp.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('拦截指向授权目录外部的符号链接，且拒绝拖拽目录/符号链接', async () => {
    const tmpBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'lingshu-922-sym-'));
    const authDir = path.join(tmpBase, 'authorized');
    const outsideDir = path.join(tmpBase, 'outside');
    await fsp.mkdir(authDir, { recursive: true });
    await fsp.mkdir(outsideDir, { recursive: true });

    const secretFile = path.join(outsideDir, 'secret.jpg');
    await fsp.writeFile(secretFile, 'secret');
    const escapeLink = path.join(authDir, 'escape.jpg');
    await fsp.symlink(secretFile, escapeLink);

    try {
      const authReal = await fsp.realpath(authDir);
      expect(await assertWithinAuthorizedRoot(authReal, escapeLink)).toBeNull();
      expect(await validateDroppedRegularFile(escapeLink)).toBeNull();
      expect(await validateDroppedRegularFile(authDir)).toBeNull();
      expect(await validateDroppedRegularFile(secretFile)).toBeTruthy();
      expect(isIgnoredSyncFileName('.DS_Store')).toBe(true);
      expect(isIgnoredSyncFileName('video.mp4.crdownload')).toBe(true);
      expect(isIgnoredSyncFileName('招牌菜.jpg')).toBe(false);
    } finally {
      await fsp.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('批量写稳防抖：老文件免等，新文件写稳后放行', async () => {
    const tmpBase = await fsp.mkdtemp(path.join(os.tmpdir(), 'lingshu-922-stable-'));
    const oldFile = path.join(tmpBase, 'old.jpg');
    const newFile = path.join(tmpBase, 'new.jpg');
    await fsp.writeFile(oldFile, 'old-data');
    await fsp.writeFile(newFile, 'new-data');
    const oldTime = new Date(Date.now() - 60_000);
    await fsp.utimes(oldFile, oldTime, oldTime);

    try {
      const res = await filterStableFilesBatch([oldFile, newFile], Date.now(), 60);
      expect(res.stable).toContain(oldFile);
      expect(res.stable).toContain(newFile);
      expect(res.pendingRetry).toHaveLength(0);
    } finally {
      await fsp.rm(tmpBase, { recursive: true, force: true });
    }
  });
});
