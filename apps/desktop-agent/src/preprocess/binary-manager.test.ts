import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_BINARY_MANIFEST_MAP,
  PreprocessBinaryManager,
  type BinaryManagerStatusEvent,
} from './binary-manager.js';

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('921 按需签名组件管理器（binary-manager）', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function startMockCdn(payload: Buffer, options?: { failTimes?: number }) {
    let calls = 0;
    const server = http.createServer((_req, res) => {
      calls += 1;
      if (options?.failTimes && calls <= options.failTimes) {
        res.statusCode = 502;
        res.end('bad gateway');
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Length', String(payload.byteLength));
      res.end(payload);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    cleanups.push(async () => new Promise<void>((r) => server.close(() => r())));
    return {
      url: `http://127.0.0.1:${addr.port}`,
      getCalls: () => calls,
    };
  }

  it('单飞按需下载、流式 SHA-256 校验通过并长期复用（AC-02）', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-bin-ok-'));
    cleanups.push(() => fsp.rm(tmpDir, { recursive: true, force: true }));

    const archivePayload = Buffer.from('mock-lgpl-ffmpeg-archive-bytes');
    const ffmpegContent = Buffer.from('#!/bin/sh\necho ffmpeg\n');
    const ffprobeContent = Buffer.from('#!/bin/sh\necho ffprobe\n');
    const cdn = await startMockCdn(archivePayload);

    const events: BinaryManagerStatusEvent[] = [];
    const platformKey = `${process.platform}-${process.arch}`;
    const ext = process.platform === 'win32' ? '.exe' : '';

    const manager = new PreprocessBinaryManager({
      userDataDir: tmpDir,
      manifestBaseUrl: cdn.url,
      manifestMap: {
        [platformKey]: {
          archiveName: 'ffmpeg.tar.gz',
          archiveSha256: sha256(archivePayload),
          ffmpegSha256: sha256(ffmpegContent),
          ffprobeSha256: sha256(ffprobeContent),
        },
      },
      extractArchive: async (_archive, destDir) => {
        await fsp.writeFile(path.join(destDir, `ffmpeg${ext}`), ffmpegContent);
        await fsp.writeFile(path.join(destDir, `ffprobe${ext}`), ffprobeContent);
      },
      onStatusChanged: (e) => events.push(e),
    });

    // 并发调用两次 ensureReady，应单飞合并为 1 次 HTTP 下载
    const [p1, p2] = await Promise.all([manager.ensureReady(), manager.ensureReady()]);
    expect(p1).toEqual(p2);
    expect(cdn.getCalls()).toBe(1);
    expect(manager.isReady()).toBe(true);
    expect(events.some((e) => e.status === 'DOWNLOADING')).toBe(true);
    expect(events.at(-1)?.status).toBe('READY');

    // 新建实例模拟冷启动：直接通过本地双文件 SHA-256 校验，不再发起 HTTP 下载
    const restarted = new PreprocessBinaryManager({
      userDataDir: tmpDir,
      manifestBaseUrl: cdn.url,
      manifestMap: {
        [platformKey]: {
          archiveName: 'ffmpeg.tar.gz',
          archiveSha256: sha256(archivePayload),
          ffmpegSha256: sha256(ffmpegContent),
          ffprobeSha256: sha256(ffprobeContent),
        },
      },
      extractArchive: async () => {
        throw new Error('不应再次解压');
      },
      onStatusChanged: () => undefined,
    });
    const p3 = await restarted.ensureReady();
    expect(p3.ffmpegPath).toBe(p1.ffmpegPath);
    expect(cdn.getCalls()).toBe(1);
  });

  it('归档 SHA-256 篡改时立即销毁临时文件并拒绝执行（BR-02 / AC-02）', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-bin-bad-'));
    cleanups.push(() => fsp.rm(tmpDir, { recursive: true, force: true }));

    const tampered = Buffer.from('tampered-archive-payload');
    const cdn = await startMockCdn(tampered);
    const events: BinaryManagerStatusEvent[] = [];
    const platformKey = `${process.platform}-${process.arch}`;

    const manager = new PreprocessBinaryManager({
      userDataDir: tmpDir,
      manifestBaseUrl: cdn.url,
      manifestMap: {
        [platformKey]: {
          archiveName: 'ffmpeg.tar.gz',
          archiveSha256: sha256('expected-valid-archive'),
          ffmpegSha256: sha256('ff'),
          ffprobeSha256: sha256('fp'),
        },
      },
      extractArchive: async () => {
        throw new Error('校验失败前不应解压');
      },
      onStatusChanged: (e) => events.push(e),
    });

    await expect(manager.ensureReady()).rejects.toThrow('BINARY_CHECKSUM_MISMATCH');
    expect(cdn.getCalls()).toBe(1); // 校验不通过不无意义重试
    expect(manager.isReady()).toBe(false);
    expect(events.at(-1)?.status).toBe('ERROR');
    expect(events.at(-1)?.errorZh).toContain('安全校验未通过');

    // 确认 bin 目录下无残留 .tmp 或目标目录
    const binParent = path.join(tmpDir, 'bin');
    const left = await fsp.readdir(binParent);
    expect(left).toEqual([]);
  });

  it('本地已安装文件遭篡改时自动清理并重新下载校验', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-bin-corrupt-'));
    cleanups.push(() => fsp.rm(tmpDir, { recursive: true, force: true }));

    const archivePayload = Buffer.from('valid-archive');
    const ffmpegContent = Buffer.from('#!/bin/sh\necho ok-ff\n');
    const ffprobeContent = Buffer.from('#!/bin/sh\necho ok-fp\n');
    const cdn = await startMockCdn(archivePayload);
    const platformKey = `${process.platform}-${process.arch}`;
    const ext = process.platform === 'win32' ? '.exe' : '';

    // 预置被篡改的本地二进制
    const binRoot = path.join(tmpDir, 'bin', 'ffmpeg-lgpl-7.1');
    await fsp.mkdir(binRoot, { recursive: true });
    await fsp.writeFile(path.join(binRoot, `ffmpeg${ext}`), 'corrupted', { mode: 0o755 });
    await fsp.writeFile(path.join(binRoot, `ffprobe${ext}`), 'corrupted', { mode: 0o755 });

    const manager = new PreprocessBinaryManager({
      userDataDir: tmpDir,
      manifestBaseUrl: cdn.url,
      manifestMap: {
        [platformKey]: {
          archiveName: 'ffmpeg.tar.gz',
          archiveSha256: sha256(archivePayload),
          ffmpegSha256: sha256(ffmpegContent),
          ffprobeSha256: sha256(ffprobeContent),
        },
      },
      extractArchive: async (_archive, destDir) => {
        await fsp.writeFile(path.join(destDir, `ffmpeg${ext}`), ffmpegContent);
        await fsp.writeFile(path.join(destDir, `ffprobe${ext}`), ffprobeContent);
      },
      onStatusChanged: () => undefined,
    });

    const resolved = await manager.ensureReady();
    expect(cdn.getCalls()).toBe(1);
    expect(await fsp.readFile(resolved.ffmpegPath, 'utf8')).toBe(ffmpegContent.toString('utf8'));
  });

  it('未传 manifestMap 时默认使用内置三平台受控清单，不抛出 UNSUPPORTED_PLATFORM（C-01）', async () => {
    expect(Object.keys(DEFAULT_BINARY_MANIFEST_MAP).sort()).toEqual([
      'darwin-arm64',
      'darwin-x64',
      'win32-x64',
    ]);

    const platformKey = `${process.platform}-${process.arch}`;
    const expectedManifest = DEFAULT_BINARY_MANIFEST_MAP[platformKey];
    if (!expectedManifest) return;

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-bin-default-'));
    cleanups.push(() => fsp.rm(tmpDir, { recursive: true, force: true }));

    let requestedPath = '';
    const server = http.createServer((req, res) => {
      requestedPath = req.url ?? '';
      res.statusCode = 200;
      res.end(Buffer.from('mock-bytes'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    cleanups.push(async () => new Promise<void>((r) => server.close(() => r())));

    const manager = new PreprocessBinaryManager({
      userDataDir: tmpDir,
      manifestBaseUrl: `http://127.0.0.1:${addr.port}`,
      onStatusChanged: () => undefined,
    });

    // 占位 SHA-256 尚未回填真实值前应命中校验拒绝，而非 UNSUPPORTED_PLATFORM
    await expect(manager.ensureReady()).rejects.toThrow('BINARY_CHECKSUM_MISMATCH');
    expect(requestedPath).toBe(`/${expectedManifest.archiveName}`);
  });
});
