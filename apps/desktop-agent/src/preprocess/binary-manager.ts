import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { DesktopPreprocessBinStatus } from '@lingshu/shared';

const execFileAsync = promisify(execFile);

export interface ResolvedBinaryPaths {
  readonly ffmpegPath: string;
  readonly ffprobePath: string;
}

export interface BinaryPlatformManifest {
  readonly archiveName: string;
  readonly archiveSha256: string;
  readonly ffmpegSha256: string;
  readonly ffprobeSha256: string;
}

export interface BinaryManagerStatusEvent {
  readonly status: DesktopPreprocessBinStatus;
  readonly percent?: number;
  readonly errorZh?: string;
}

export interface BinaryManagerDeps {
  readonly userDataDir: string;
  readonly manifestBaseUrl?: string;
  readonly manifestMap?: Readonly<Record<string, BinaryPlatformManifest>>;
  /** 解压平铺归档至 destDir；默认使用系统 tar 并校验无路径穿越 */
  readonly extractArchive?: (archivePath: string, destDir: string) => Promise<void>;
  readonly onStatusChanged: (state: BinaryManagerStatusEvent) => void;
}

const DEFAULT_BASE_URL =
  process.env.DESKTOP_FFMPEG_MANIFEST_BASE_URL ?? 'https://cdn.cyjhub.com/desktop-bin/ffmpeg-lgpl-7.1';
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 3;

/**
 * 受控平台精简 LGPL FFmpeg 7.1 默认清单（BR-02 / RES-04 / C-01）：
 * 正式发版前需由发布侧上传多平台平铺归档包至自有 CDN 并回填真实 SHA-256；
 * 在未回填真实哈希前，下载后的流式 SHA-256 强校验会拒绝执行，确保不会被未签名二进制绕过。
 */
export const DEFAULT_BINARY_MANIFEST_MAP: Readonly<Record<string, BinaryPlatformManifest>> = {
  'darwin-arm64': {
    archiveName: 'ffmpeg-lgpl-7.1-darwin-arm64.tar.gz',
    archiveSha256: 'RES04_PENDING_DARWIN_ARM64_ARCHIVE_SHA256',
    ffmpegSha256: 'RES04_PENDING_DARWIN_ARM64_FFMPEG_SHA256',
    ffprobeSha256: 'RES04_PENDING_DARWIN_ARM64_FFPROBE_SHA256',
  },
  'darwin-x64': {
    archiveName: 'ffmpeg-lgpl-7.1-darwin-x64.tar.gz',
    archiveSha256: 'RES04_PENDING_DARWIN_X64_ARCHIVE_SHA256',
    ffmpegSha256: 'RES04_PENDING_DARWIN_X64_FFMPEG_SHA256',
    ffprobeSha256: 'RES04_PENDING_DARWIN_X64_FFPROBE_SHA256',
  },
  'win32-x64': {
    archiveName: 'ffmpeg-lgpl-7.1-win32-x64.tar.gz',
    archiveSha256: 'RES04_PENDING_WIN32_X64_ARCHIVE_SHA256',
    ffmpegSha256: 'RES04_PENDING_WIN32_X64_FFMPEG_SHA256',
    ffprobeSha256: 'RES04_PENDING_WIN32_X64_FFPROBE_SHA256',
  },
};

/**
 * 默认系统归档解压（平铺归档，支持 .tar.gz / .zip）：
 * 解压前先列出全部条目，拒绝绝对路径、`..` 路径穿越或非平铺异常条目（BR-02 / F-09）。
 */
export async function defaultExtractFlatArchive(archivePath: string, destDir: string): Promise<void> {
  const { stdout } = await execFileAsync('tar', ['-tf', archivePath], { timeout: 15_000 });
  const entries = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error('ARCHIVE_EMPTY');
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, '/');
    if (normalized.startsWith('/') || normalized.includes('..') || /^[a-zA-Z]:/.test(normalized)) {
      throw new Error('ARCHIVE_PATH_TRAVERSAL');
    }
  }
  await execFileAsync('tar', ['-xf', archivePath, '-C', destDir], { timeout: 30_000 });
  // 验证解压结果中不包含符号链接越界
  const extracted = await fsp.readdir(destDir);
  for (const name of extracted) {
    const lst = await fsp.lstat(path.join(destDir, name));
    if (lst.isSymbolicLink()) {
      throw new Error('ARCHIVE_SYMLINK_FORBIDDEN');
    }
  }
}

/**
 * 按需签名组件管理器（FR-01 / BR-02）：
 * - 单飞并发下载，流式落盘同步算 SHA-256，校验不通过立即销毁拒绝执行；
 * - 进程首次 verifyInstalled 直接校验已落盘双文件 SHA-256 并缓存在 verifiedPaths，不维护易失状态文件。
 */
export class PreprocessBinaryManager {
  private readonly binRoot: string;
  private readonly manifestMap: Readonly<Record<string, BinaryPlatformManifest>>;
  private readonly extractArchive: (archivePath: string, destDir: string) => Promise<void>;
  private inflight: Promise<ResolvedBinaryPaths> | null = null;
  private abortController: AbortController | null = null;
  private status: DesktopPreprocessBinStatus = 'NOT_INSTALLED';
  private verifiedPaths: ResolvedBinaryPaths | null = null;

  constructor(private readonly deps: BinaryManagerDeps) {
    this.binRoot = path.join(deps.userDataDir, 'bin', 'ffmpeg-lgpl-7.1');
    this.manifestMap = deps.manifestMap ?? DEFAULT_BINARY_MANIFEST_MAP;
    this.extractArchive = deps.extractArchive ?? defaultExtractFlatArchive;
  }

  getStatus(): DesktopPreprocessBinStatus {
    return this.status;
  }

  isReady(): boolean {
    return this.status === 'READY' && this.verifiedPaths !== null;
  }

  /** 启动时探测一次本地已安装组件状态（不触发下载） */
  async probeInstalledStatus(): Promise<boolean> {
    const existing = await this.verifyInstalled();
    if (existing) {
      this.setStatus('READY', 100);
      return true;
    }
    return false;
  }

  /** 取消在途组件下载（取消同步/暂停/退出时调用） */
  abortDownload(): void {
    this.abortController?.abort();
  }

  /** 单飞获取可用二进制路径：已安装校验通过直接返回，未安装按需下载并强校验 SHA-256 */
  async ensureReady(externalSignal?: AbortSignal): Promise<ResolvedBinaryPaths> {
    const existing = await this.verifyInstalled();
    if (existing) {
      this.setStatus('READY', 100);
      return existing;
    }
    if (this.inflight) return this.inflight;

    this.abortController = new AbortController();
    const onExternalAbort = () => this.abortController?.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    this.inflight = this.downloadAndInstall(this.abortController.signal).finally(() => {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      this.inflight = null;
      this.abortController = null;
    });
    return this.inflight;
  }

  private async downloadAndInstall(signal: AbortSignal): Promise<ResolvedBinaryPaths> {
    const platformKey = `${process.platform}-${process.arch}`;
    const manifest = this.manifestMap[platformKey];
    if (!manifest) {
      this.setStatus('ERROR', undefined, `当前系统架构（${platformKey}）暂未配置压缩组件清单`);
      throw new Error('UNSUPPORTED_PLATFORM');
    }

    const baseUrl = (this.deps.manifestBaseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    const downloadUrl = `${baseUrl}/${manifest.archiveName}`;
    await fsp.mkdir(path.dirname(this.binRoot), { recursive: true });

    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) throw new Error('DOWNLOAD_ABORTED');
      try {
        return await this.runSingleAttempt(downloadUrl, manifest, attempt, signal);
      } catch (err) {
        lastError = err;
        if (signal.aborted || (err instanceof Error && err.message === 'BINARY_CHECKSUM_MISMATCH')) {
          break; // 校验不通过或人为取消不无意义重试
        }
        if (attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }
      }
    }

    const msg =
      lastError instanceof Error && lastError.message === 'BINARY_CHECKSUM_MISMATCH'
        ? '压缩组件安全校验未通过，已自动清理，请重试'
        : '压缩组件下载失败，请检查网络后重试';
    this.setStatus('ERROR', undefined, msg);
    throw lastError;
  }

  private async runSingleAttempt(
    downloadUrl: string,
    manifest: BinaryPlatformManifest,
    attempt: number,
    signal: AbortSignal,
  ): Promise<ResolvedBinaryPaths> {
    const stamp = `${Date.now()}-${attempt}`;
    const tmpArchive = path.join(path.dirname(this.binRoot), `.dl-${stamp}.tmp`);
    const tmpExtractDir = path.join(path.dirname(this.binRoot), `.ext-${stamp}`);
    try {
      this.setStatus('DOWNLOADING', 0);
      const actualSha256 = await this.streamDownloadAndHash(downloadUrl, tmpArchive, signal);
      if (actualSha256 !== manifest.archiveSha256) {
        throw new Error('BINARY_CHECKSUM_MISMATCH');
      }
      await fsp.mkdir(tmpExtractDir, { recursive: true });
      await this.extractArchive(tmpArchive, tmpExtractDir);
      await fsp.rm(tmpArchive, { force: true });

      const ext = process.platform === 'win32' ? '.exe' : '';
      const ffmpegTmp = path.join(tmpExtractDir, `ffmpeg${ext}`);
      const ffprobeTmp = path.join(tmpExtractDir, `ffprobe${ext}`);
      const [ffHash, fpHash] = await Promise.all([
        this.computeFileHash(ffmpegTmp),
        this.computeFileHash(ffprobeTmp),
      ]);
      if (ffHash !== manifest.ffmpegSha256 || fpHash !== manifest.ffprobeSha256) {
        throw new Error('BINARY_CHECKSUM_MISMATCH');
      }
      if (process.platform !== 'win32') {
        await fsp.chmod(ffmpegTmp, 0o755);
        await fsp.chmod(ffprobeTmp, 0o755);
      }

      await fsp.rm(this.binRoot, { recursive: true, force: true });
      await fsp.rename(tmpExtractDir, this.binRoot);
      const resolved: ResolvedBinaryPaths = {
        ffmpegPath: path.join(this.binRoot, `ffmpeg${ext}`),
        ffprobePath: path.join(this.binRoot, `ffprobe${ext}`),
      };
      this.verifiedPaths = resolved;
      this.setStatus('READY', 100);
      return resolved;
    } catch (err) {
      await fsp.rm(tmpArchive, { force: true }).catch(() => undefined);
      await fsp.rm(tmpExtractDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async streamDownloadAndHash(url: string, destPath: string, signal: AbortSignal): Promise<string> {
    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]);
    const res = await fetch(url, { signal: combinedSignal });
    if (!res.ok || !res.body) throw new Error(`HTTP_${res.status}`);

    const totalBytes = Number(res.headers.get('content-length') ?? '0');
    let receivedBytes = 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(destPath);
    const reader = res.body.getReader();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        receivedBytes += value.byteLength;
        if (!out.write(value)) {
          await new Promise<void>((r) => out.once('drain', r));
        }
        if (totalBytes > 0) {
          this.setStatus('DOWNLOADING', Math.min(99, Math.floor((receivedBytes / totalBytes) * 100)));
        }
      }
    } finally {
      out.end();
      await new Promise<void>((r, j) => {
        out.once('finish', r);
        out.once('error', j);
      });
    }
    return hash.digest('hex');
  }

  /** 进程首次校验：直接核对已落盘 ffmpeg/ffprobe SHA-256，不匹配立即清理重下 */
  private async verifyInstalled(): Promise<ResolvedBinaryPaths | null> {
    if (this.verifiedPaths) {
      const ok = await this.isExecutablePair(this.verifiedPaths.ffmpegPath, this.verifiedPaths.ffprobePath);
      if (ok) return this.verifiedPaths;
      this.verifiedPaths = null;
    }

    const manifest = this.manifestMap[`${process.platform}-${process.arch}`];
    if (!manifest) return null;

    const ext = process.platform === 'win32' ? '.exe' : '';
    const ffmpegPath = path.join(this.binRoot, `ffmpeg${ext}`);
    const ffprobePath = path.join(this.binRoot, `ffprobe${ext}`);
    if (!(await this.isExecutablePair(ffmpegPath, ffprobePath))) return null;

    const [ffHash, fpHash] = await Promise.all([
      this.computeFileHash(ffmpegPath).catch(() => ''),
      this.computeFileHash(ffprobePath).catch(() => ''),
    ]);
    if (ffHash !== manifest.ffmpegSha256 || fpHash !== manifest.ffprobeSha256) {
      await fsp.rm(this.binRoot, { recursive: true, force: true }).catch(() => undefined);
      this.verifiedPaths = null;
      return null;
    }
    this.verifiedPaths = { ffmpegPath, ffprobePath };
    return this.verifiedPaths;
  }

  private async isExecutablePair(ffmpegPath: string, ffprobePath: string): Promise<boolean> {
    const mode = process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK;
    const [ffOk, fpOk] = await Promise.all([
      fsp.access(ffmpegPath, mode).then(() => true).catch(() => false),
      fsp.access(ffprobePath, mode).then(() => true).catch(() => false),
    ]);
    return ffOk && fpOk;
  }

  private async computeFileHash(filePath: string): Promise<string> {
    const hash = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(filePath), hash);
    return hash.digest('hex');
  }

  private setStatus(status: DesktopPreprocessBinStatus, percent?: number, errorZh?: string) {
    this.status = status;
    this.deps.onStatusChanged({ status, percent, errorZh });
  }
}
