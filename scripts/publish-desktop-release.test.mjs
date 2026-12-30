import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildReleaseManifest } from './publish-desktop-release.mjs';

test('buildReleaseManifest 扫描多平台安装包并生成标准 SHA-256 与下载链接', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-desktop-rel-'));
  try {
    const macBuf = Buffer.from('fake-mac-arm64-dmg-payload');
    const winBuf = Buffer.from('fake-win-x64-exe-payload');
    await fsp.writeFile(path.join(tmpDir, 'ChangYingJia-0.1.0-arm64.dmg'), macBuf);
    await fsp.writeFile(path.join(tmpDir, 'ChangYingJia-0.1.0-x64.exe'), winBuf);

    const { manifest, filesToUpload } = await buildReleaseManifest({
      dir: tmpDir,
      version: '0.1.0',
      baseUrl: 'https://cdn.cyjhub.com/desktop-releases/',
      notes: '内测首发版',
      now: new Date('2026-12-30T12:00:00.000Z'),
    });

    assert.equal(manifest.version, '0.1.0');
    assert.equal(manifest.releaseNotes, '内测首发版');
    assert.equal(manifest.artifacts.length, 2);
    assert.equal(filesToUpload.length, 2);

    const mac = manifest.artifacts.find((a) => a.target === 'macos-arm64');
    assert.ok(mac);
    assert.equal(mac.sizeBytes, macBuf.length);
    assert.equal(mac.sha256, crypto.createHash('sha256').update(macBuf).digest('hex'));
    assert.equal(mac.downloadUrl, 'https://cdn.cyjhub.com/desktop-releases/v0.1.0/ChangYingJia-0.1.0-arm64.dmg');

    const win = manifest.artifacts.find((a) => a.target === 'windows-x64');
    assert.ok(win);
    assert.equal(win.sizeBytes, winBuf.length);
    assert.equal(win.sha256, crypto.createHash('sha256').update(winBuf).digest('hex'));
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildReleaseManifest 在目录无任何安装包时报错阻断', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-desktop-empty-'));
  try {
    await assert.rejects(
      () => buildReleaseManifest({ dir: tmpDir, version: '0.1.0', baseUrl: 'https://cdn.cyjhub.com/desktop-releases' }),
      /未在目录/,
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
