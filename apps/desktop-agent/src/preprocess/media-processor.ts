import { spawn, type ChildProcess } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedBinaryPaths } from './binary-manager.js';
import {
  computeVideoBitratePlan,
  IMAGE_MAX_LONG_EDGE,
  rewriteProcessedFileMeta,
  VIDEO_MAX_LONG_EDGE,
} from './preprocess-policy.js';

export interface MediaProbeInfo {
  readonly durationSec: number;
  readonly width: number;
  readonly height: number;
  readonly codecName: string;
  readonly hasAlpha: boolean;
}

export interface VideoCompressResult {
  readonly usedOriginal: boolean;
  readonly outputPath: string;
  readonly outputFileName: string;
  readonly outputMimeType: string;
  readonly outputSizeBytes: number;
  readonly outputDurationSec: number;
}

export interface ImageCompressResult {
  readonly outputPath: string;
  readonly outputFileName: string;
  readonly outputMimeType: string;
  readonly outputSizeBytes: number;
}

export class DiskSpaceInsufficientError extends Error {
  constructor(public readonly requiredBytes: number) {
    super('DISK_SPACE_INSUFFICIENT');
  }
}

export interface MediaProcessorOptions {
  /** 可选注入空间检测器（用于单元测试模拟磁盘空间不足） */
  readonly checkAvailableBytes?: (dirPath: string) => Promise<number>;
  /** SIGTERM 后升级 SIGKILL 的宽限时长（默认 2000ms，单测可缩短加速验证） */
  readonly killGraceMs?: number;
}

/**
 * 921 受控媒体执行器（FR-02 / FR-03 / FR-04 / FR-05 / FR-06）：
 * - 严格单并发、低优先级、stderr 有界消费防管道死锁、受控超时与 SIGTERM → 2s SIGKILL 回收；
 * - 硬件编码优先并自动回退 libopenh264，支持动态控体积与最多 1 次静默降档重压。
 */
export class DesktopMediaProcessor {
  private readonly tmpDir: string;
  private readonly activeChildren = new Set<ChildProcess>();
  private serialChain: Promise<unknown> = Promise.resolve();
  private cachedVideoEncoder: string | null = null;
  private readonly checkAvailableBytes: (dirPath: string) => Promise<number>;
  private readonly killGraceMs: number;

  constructor(userDataDir: string, options?: MediaProcessorOptions) {
    this.tmpDir = path.join(userDataDir, 'preprocess-tmp');
    this.killGraceMs = options?.killGraceMs ?? 2_000;
    this.checkAvailableBytes =
      options?.checkAvailableBytes ??
      (async (dir) => {
        const stat = await fsp.statfs(dir);
        return Number(stat.bavail) * Number(stat.bsize);
      });
  }

  /** 立即中止所有在途子进程（SIGTERM → 2s 后 SIGKILL，遵守 BR-01） */
  abortAll(): void {
    for (const child of this.activeChildren) {
      this.killChildGracefully(child);
    }
  }

  /** 轻量 ffprobe 探测时长/分辨率/编码/透明通道（format.duration 缺失时回退 vStream.duration） */
  async probeMedia(bin: ResolvedBinaryPaths, filePath: string, signal?: AbortSignal): Promise<MediaProbeInfo> {
    const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath];
    const stdout = await this.execCollect(bin.ffprobePath, args, signal, 15_000);
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        duration?: string;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const pixFmt = vStream?.pix_fmt ?? '';
    const formatDur = Number(parsed.format?.duration);
    const streamDur = Number(vStream?.duration);
    const durationSec =
      Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : Number.isFinite(streamDur) && streamDur > 0
          ? streamDur
          : 0;
    return {
      durationSec,
      width: vStream?.width ?? 0,
      height: vStream?.height ?? 0,
      codecName: vStream?.codec_name ?? '',
      hasAlpha: /rgba|bgra|argb|abgr|yuva|pal8/i.test(pixFmt),
    };
  }

  /** 单并发低优先级视频压缩（支持超长截取 + 硬件编码回退 + 最多 1 次静默降档重压） */
  compressVideo(
    bin: ResolvedBinaryPaths,
    opts: {
      readonly sourcePath: string;
      readonly sourceFileName: string;
      readonly sourceMimeType: string;
      readonly sourceSizeBytes: number;
      readonly probe: MediaProbeInfo;
      readonly maxBytes: number;
      readonly maxDurationSec: number;
      readonly trimSeconds: number | null;
      readonly onProgress: (percent: number) => void;
      readonly signal?: AbortSignal;
    },
  ): Promise<VideoCompressResult> {
    return this.runExclusive(async () => {
      await this.assertDiskSpace(opts.sourceSizeBytes);
      await fsp.mkdir(this.tmpDir, { recursive: true });
      const targetDurationSec = opts.trimSeconds ?? opts.probe.durationSec;
      const rewritten = rewriteProcessedFileMeta(opts.sourceFileName, 'VIDEO_MP4');

      for (const attempt of [1, 2] as const) {
        const plan = computeVideoBitratePlan({ durationSec: targetDurationSec, maxBytes: opts.maxBytes, attempt });
        const outPath = path.join(this.tmpDir, `v-${Date.now()}-${attempt}.mp4`);
        try {
          await this.runFfmpegWithEncoderFallback(bin.ffmpegPath, {
            sourcePath: opts.sourcePath,
            outPath,
            trimSeconds: opts.trimSeconds,
            targetDurationSec,
            plan,
            onProgress: opts.onProgress,
            signal: opts.signal,
          });
          const st = await fsp.stat(outPath);
          const outProbe = await this.probeMedia(bin, outPath, opts.signal);
          // 严格对齐 932 云端硬限（180_000ms / 300_000ms），禁止放行超限产物（C-06）
          if (outProbe.durationSec > opts.maxDurationSec) {
            await fsp.rm(outPath, { force: true });
            throw new Error('OUTPUT_STILL_OVERLENGTH');
          }
          if (st.size <= opts.maxBytes) {
            return await this.finalizeVideoAttempt(opts, outPath, st.size, outProbe.durationSec, rewritten);
          }
          await fsp.rm(outPath, { force: true });
        } catch (err) {
          await fsp.rm(outPath, { force: true }).catch(() => undefined);
          throw err;
        }
      }
      throw new Error('OUTPUT_EXCEEDS_MAX_BYTES');
    });
  }

  /** 单并发图片/HEIC 压缩：保留透明通道 PNG，其余转为高质量 ≤ 2560px JPEG */
  compressImage(
    bin: ResolvedBinaryPaths,
    opts: {
      readonly sourcePath: string;
      readonly sourceFileName: string;
      readonly sourceSizeBytes: number;
      readonly maxBytes: number;
      readonly signal?: AbortSignal;
    },
  ): Promise<ImageCompressResult> {
    return this.runExclusive(async () => {
      await this.assertDiskSpace(opts.sourceSizeBytes);
      await fsp.mkdir(this.tmpDir, { recursive: true });
      const probe = await this.probeMedia(bin, opts.sourcePath, opts.signal);
      const keepPng = opts.sourceFileName.toLowerCase().endsWith('.png') && probe.hasAlpha;
      const rewritten = rewriteProcessedFileMeta(opts.sourceFileName, keepPng ? 'IMAGE_PNG' : 'IMAGE_JPEG');
      const scaleFilter = `scale='if(gt(iw,ih),min(${IMAGE_MAX_LONG_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${IMAGE_MAX_LONG_EDGE},ih))'`;

      for (const q of keepPng ? [0] : [3, 6]) {
        const outPath = path.join(this.tmpDir, `i-${Date.now()}-${q}.${keepPng ? 'png' : 'jpg'}`);
        const args = [
          '-y', '-threads', '2', '-i', opts.sourcePath,
          '-vf', scaleFilter, '-frames:v', '1',
          ...(keepPng ? [] : ['-q:v', String(q)]),
          outPath,
        ];
        try {
          await this.execCollect(bin.ffmpegPath, args, opts.signal, 30_000);
          const st = await fsp.stat(outPath);
          if (st.size <= opts.maxBytes) {
            return {
              outputPath: outPath,
              outputFileName: rewritten.fileName,
              outputMimeType: rewritten.mimeType,
              outputSizeBytes: st.size,
            };
          }
          await fsp.rm(outPath, { force: true });
        } catch (err) {
          await fsp.rm(outPath, { force: true }).catch(() => undefined);
          throw err;
        }
      }
      throw new Error('OUTPUT_EXCEEDS_MAX_BYTES');
    });
  }

  private async finalizeVideoAttempt(
    opts: {
      readonly sourcePath: string;
      readonly sourceFileName: string;
      readonly sourceMimeType: string;
      readonly sourceSizeBytes: number;
      readonly probe: MediaProbeInfo;
      readonly maxBytes: number;
      readonly trimSeconds: number | null;
    },
    outPath: string,
    outSize: number,
    outDurationSec: number,
    rewritten: { readonly fileName: string; readonly mimeType: string },
  ): Promise<VideoCompressResult> {
    const originalEligible =
      opts.trimSeconds === null &&
      opts.sourceSizeBytes <= opts.maxBytes &&
      opts.sourceMimeType === 'video/mp4' &&
      opts.probe.codecName === 'h264';
    if (originalEligible && outSize >= opts.sourceSizeBytes) {
      await fsp.rm(outPath, { force: true });
      return {
        usedOriginal: true,
        outputPath: opts.sourcePath,
        outputFileName: opts.sourceFileName,
        outputMimeType: opts.sourceMimeType,
        outputSizeBytes: opts.sourceSizeBytes,
        outputDurationSec: opts.probe.durationSec,
      };
    }
    return {
      usedOriginal: false,
      outputPath: outPath,
      outputFileName: rewritten.fileName,
      outputMimeType: rewritten.mimeType,
      outputSizeBytes: outSize,
      outputDurationSec: outDurationSec,
    };
  }

  private async assertDiskSpace(sourceSizeBytes: number): Promise<void> {
    const requiredBytes = sourceSizeBytes * 2;
    await fsp.mkdir(this.tmpDir, { recursive: true });
    const available = await this.checkAvailableBytes(this.tmpDir);
    if (available < requiredBytes) {
      throw new DiskSpaceInsufficientError(requiredBytes);
    }
  }

  private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serialChain.then(fn, fn);
    this.serialChain = next.catch(() => undefined);
    return next;
  }

  private getEncoderCandidates(): string[] {
    const base =
      process.platform === 'darwin'
        ? ['h264_videotoolbox', 'libopenh264']
        : ['h264_mf', 'h264_qsv', 'h264_nvenc', 'libopenh264'];
    return this.cachedVideoEncoder
      ? [this.cachedVideoEncoder, ...base.filter((e) => e !== this.cachedVideoEncoder)]
      : base;
  }

  private async runFfmpegWithEncoderFallback(
    ffmpegPath: string,
    opts: {
      sourcePath: string;
      outPath: string;
      trimSeconds: number | null;
      targetDurationSec: number;
      plan: ReturnType<typeof computeVideoBitratePlan>;
      onProgress: (percent: number) => void;
      signal?: AbortSignal;
    },
  ): Promise<void> {
    const scaleFilter = `scale='if(gt(iw,ih),min(${VIDEO_MAX_LONG_EDGE},iw),-2)':'if(gt(iw,ih),-2,min(${VIDEO_MAX_LONG_EDGE},ih))'`;
    let lastErr: unknown;
    for (const encoder of this.getEncoderCandidates()) {
      const args = [
        '-y', '-threads', '2', '-i', opts.sourcePath,
        ...(opts.trimSeconds !== null ? ['-t', String(opts.trimSeconds)] : []),
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', scaleFilter,
        '-c:v', encoder,
        '-b:v', `${opts.plan.videoBitrateKbps}k`,
        '-maxrate', `${opts.plan.maxrateKbps}k`,
        '-bufsize', `${opts.plan.bufsizeKbps}k`,
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', `${opts.plan.audioBitrateKbps}k`,
        '-movflags', '+faststart',
        '-progress', 'pipe:1', '-nostats',
        opts.outPath,
      ];
      try {
        await this.execProgress(ffmpegPath, args, opts.targetDurationSec, opts.onProgress, opts.signal);
        this.cachedVideoEncoder = encoder;
        return;
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) throw err;
        await fsp.rm(opts.outPath, { force: true }).catch(() => undefined);
      }
    }
    throw lastErr;
  }

  private execCollect(cmd: string, args: string[], signal?: AbortSignal, timeoutMs = 30_000): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('ABORTED'));
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.trackChild(child);
      let stdout = '';
      let stderrTail = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4096); });

      const timer = setTimeout(() => { this.killChildGracefully(child); }, timeoutMs);
      const onAbort = () => { this.killChildGracefully(child); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', (err) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve(stdout);
        else reject(new Error(`EXIT_${code}:${stderrTail.slice(-200)}`));
      });
    });
  }

  private execProgress(
    cmd: string,
    args: string[],
    targetDurationSec: number,
    onProgress: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('ABORTED'));
      const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.trackChild(child);
      if (child.pid) {
        try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* 忽略权限限制 */ }
      }
      const totalUs = Math.max(1, targetDurationSec) * 1_000_000;
      const timeoutMs = Math.max(120_000, Math.ceil(targetDurationSec) * 2_000);
      let timedOut = false;
      let stderrTail = '';

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        let lastUs: number | null = null;
        for (const m of chunk.matchAll(/out_time_us=(\d+)/g)) {
          lastUs = Number(m[1]);
        }
        if (lastUs !== null) onProgress(Math.min(99, Math.floor((lastUs / totalUs) * 100)));
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-4096); });

      const timer = setTimeout(() => { timedOut = true; this.killChildGracefully(child); }, timeoutMs);
      const onAbort = () => { this.abortAll(); };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', (err) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(err); });
      child.once('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else if (timedOut) reject(new Error('FFMPEG_TIMEOUT'));
        else reject(new Error(`FFMPEG_EXIT_${code}:${stderrTail.slice(-200)}`));
      });
    });
  }

  private killChildGracefully(child: ChildProcess): void {
    try {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const killTimer = setTimeout(() => {
        // Node.js 发送 SIGTERM 后 child.killed 会立即置 true，必须按 exitCode/signalCode 判定是否仍存活（C-02）
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
        }
      }, this.killGraceMs);
      killTimer.unref();
      child.once('close', () => clearTimeout(killTimer));
    } catch {
      // 忽略已退出进程
    }
  }

  private trackChild(child: ChildProcess): void {
    this.activeChildren.add(child);
    child.once('close', () => this.activeChildren.delete(child));
    child.once('error', () => this.activeChildren.delete(child));
  }
}
