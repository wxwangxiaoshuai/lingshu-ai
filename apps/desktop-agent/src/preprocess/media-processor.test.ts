import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopMediaProcessor, DiskSpaceInsufficientError } from './media-processor.js';

describe('921 受控媒体执行器（media-processor）', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) await fsp.rm(d, { recursive: true, force: true });
    }
  });

  async function makeTmpEnv() {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-media-proc-'));
    dirs.push(dir);
    return dir;
  }

  /** 构造可执行 Node 脚本作为 Mock ffprobe / ffmpeg，避免测试依赖真实系统二进制 */
  async function writeNodeExecutable(filePath: string, jsBody: string): Promise<string> {
    const content = `#!${process.execPath}\n${jsBody}\n`;
    await fsp.writeFile(filePath, content, { mode: 0o755 });
    return filePath;
  }

  it('probeMedia 正确解析 format.duration 与缺失时回退 vStream.duration', async () => {
    const dir = await makeTmpEnv();
    const ffprobePath = await writeNodeExecutable(
      path.join(dir, 'mock-ffprobe'),
      `
      console.log(JSON.stringify({
        format: {},
        streams: [{ codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, pix_fmt: 'yuv420p', duration: '125.4' }]
      }));
      `,
    );
    const proc = new DesktopMediaProcessor(dir);
    const info = await proc.probeMedia({ ffmpegPath: ffprobePath, ffprobePath }, path.join(dir, 'a.mov'));
    expect(info).toEqual({
      durationSec: 125.4,
      width: 3840,
      height: 2160,
      codecName: 'hevc',
      hasAlpha: false,
    });
  });

  it('硬件编码失败自动回退 libopenh264，支持进度解析、-t 在 -i 之后与 .mov→.mp4 改写（AC-01 / AC-04）', async () => {
    const dir = await makeTmpEnv();
    const sourcePath = path.join(dir, 'clip.mov');
    await fsp.writeFile(sourcePath, Buffer.alloc(1024));

    const argsLogPath = path.join(dir, 'args.json');
    const ffprobePath = await writeNodeExecutable(
      path.join(dir, 'mock-ffprobe'),
      `
      console.log(JSON.stringify({
        format: { duration: '179.4' },
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p' }]
      }));
      `,
    );
    const ffmpegPath = await writeNodeExecutable(
      path.join(dir, 'mock-ffmpeg'),
      `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      const encoderIdx = args.indexOf('-c:v');
      const encoder = encoderIdx >= 0 ? args[encoderIdx + 1] : '';
      // 模拟硬件编码器初始化失败，仅 libopenh264 成功
      if (encoder !== 'libopenh264') {
        process.stderr.write('hw encoder unavailable\\n');
        process.exit(1);
      }
      fs.writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(args));
      process.stdout.write('out_time_us=50000000\\nout_time_us=90000000\\n');
      const outPath = args[args.length - 1];
      fs.writeFileSync(outPath, Buffer.alloc(512));
      `,
    );

    const proc = new DesktopMediaProcessor(dir, { checkAvailableBytes: async () => 10 * 1024 * 1024 });
    const percents: number[] = [];
    const res = await proc.compressVideo(
      { ffmpegPath, ffprobePath },
      {
        sourcePath,
        sourceFileName: 'clip.mov',
        sourceMimeType: 'video/quicktime',
        sourceSizeBytes: 1024,
        probe: { durationSec: 400, width: 3840, height: 2160, codecName: 'hevc', hasAlpha: false },
        maxBytes: 100 * 1024 * 1024,
        maxDurationSec: 180,
        trimSeconds: 179.5,
        onProgress: (p) => percents.push(p),
      },
    );

    expect(res.usedOriginal).toBe(false);
    expect(res.outputFileName).toBe('clip.mp4');
    expect(res.outputMimeType).toBe('video/mp4');
    expect(res.outputSizeBytes).toBe(512);
    expect(percents.at(-1)).toBe(50); // 90s / 179.5s = 50%

    const savedArgs = JSON.parse(await fsp.readFile(argsLogPath, 'utf8')) as string[];
    // F-05：-t 必须在 -i 之后，且显式 -map 过滤附加轨
    expect(savedArgs.indexOf('-t')).toBeGreaterThan(savedArgs.indexOf('-i'));
    expect(savedArgs).toContain('0:v:0');
    expect(savedArgs).toContain('0:a:0?');
  });

  it('磁盘空间不足抛出 DiskSpaceInsufficientError，携带 2× 预留空间字节数（FR-05）', async () => {
    const dir = await makeTmpEnv();
    const proc = new DesktopMediaProcessor(dir, { checkAvailableBytes: async () => 500 });
    await expect(
      proc.compressVideo(
        { ffmpegPath: 'noop', ffprobePath: 'noop' },
        {
          sourcePath: path.join(dir, 'big.mp4'),
          sourceFileName: 'big.mp4',
          sourceMimeType: 'video/mp4',
          sourceSizeBytes: 1_000,
          probe: { durationSec: 60, width: 1920, height: 1080, codecName: 'h264', hasAlpha: false },
          maxBytes: 100 * 1024 * 1024,
          maxDurationSec: 180,
          trimSeconds: null,
          onProgress: () => undefined,
        },
      ),
    ).rejects.toThrow(DiskSpaceInsufficientError);
  });

  it('取消同步时 2 秒内中止在途子进程并清理临时产物（BR-01 / AC-05）', async () => {
    const dir = await makeTmpEnv();
    const sourcePath = path.join(dir, 'slow.mov');
    await fsp.writeFile(sourcePath, Buffer.alloc(1024));

    const ffmpegPath = await writeNodeExecutable(
      path.join(dir, 'slow-ffmpeg'),
      `
      setTimeout(() => process.exit(0), 15000);
      `,
    );
    const proc = new DesktopMediaProcessor(dir, { checkAvailableBytes: async () => 10 * 1024 * 1024 });
    const ac = new AbortController();
    const started = Date.now();
    const promise = proc.compressVideo(
      { ffmpegPath, ffprobePath: ffmpegPath },
      {
        sourcePath,
        sourceFileName: 'slow.mov',
        sourceMimeType: 'video/quicktime',
        sourceSizeBytes: 1024,
        probe: { durationSec: 60, width: 1920, height: 1080, codecName: 'hevc', hasAlpha: false },
        maxBytes: 100 * 1024 * 1024,
        maxDurationSec: 180,
        trimSeconds: null,
        onProgress: () => undefined,
        signal: ac.signal,
      },
    );
    setTimeout(() => ac.abort(), 80);
    await expect(promise).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    const tmpFiles = await fsp.readdir(path.join(dir, 'preprocess-tmp'));
    expect(tmpFiles).toEqual([]);
  });

  it('子进程忽略 SIGTERM 时在宽限期后触发 SIGKILL 强杀并清理临时产物（C-02）', async () => {
    const dir = await makeTmpEnv();
    const sourcePath = path.join(dir, 'stubborn.mov');
    const sigtermMarker = path.join(dir, 'sigterm-received.txt');
    await fsp.writeFile(sourcePath, Buffer.alloc(1024));

    const ffmpegPath = await writeNodeExecutable(
      path.join(dir, 'ignore-sigterm-ffmpeg'),
      `
      const fs = require('node:fs');
      process.on('SIGTERM', () => {
        // 模拟 ffmpeg 卡死在 I/O 忽略 SIGTERM
        fs.writeFileSync(${JSON.stringify(sigtermMarker)}, 'ignored');
      });
      // 注册完 SIGTERM 监听后再通过进度输出通知父进程已就绪
      process.stdout.write('out_time_us=1000000\\n');
      setTimeout(() => process.exit(0), 20000);
      `,
    );
    const proc = new DesktopMediaProcessor(dir, {
      checkAvailableBytes: async () => 10 * 1024 * 1024,
      killGraceMs: 150,
    });
    const ac = new AbortController();
    let abortedAt = 0;
    const promise = proc.compressVideo(
      { ffmpegPath, ffprobePath: ffmpegPath },
      {
        sourcePath,
        sourceFileName: 'stubborn.mov',
        sourceMimeType: 'video/quicktime',
        sourceSizeBytes: 1024,
        probe: { durationSec: 60, width: 1920, height: 1080, codecName: 'hevc', hasAlpha: false },
        maxBytes: 100 * 1024 * 1024,
        maxDurationSec: 180,
        trimSeconds: null,
        onProgress: () => {
          if (!abortedAt) {
            abortedAt = Date.now();
            ac.abort();
          }
        },
        signal: ac.signal,
      },
    );
    await expect(promise).rejects.toThrow();
    const elapsedAfterAbort = Date.now() - abortedAt;
    expect(abortedAt).toBeGreaterThan(0);
    // 确认子进程确实收到了 SIGTERM 并忽略，随后在宽限期后被 SIGKILL 强杀
    expect(await fsp.readFile(sigtermMarker, 'utf8')).toBe('ignored');
    expect(elapsedAfterAbort).toBeGreaterThanOrEqual(130);
    expect(elapsedAfterAbort).toBeLessThan(1_800);
    const tmpFiles = await fsp.readdir(path.join(dir, 'preprocess-tmp'));
    expect(tmpFiles).toEqual([]);
  });

  it('复检产物时长超过 maxDurationSec（如 180.2s > 180s）严格拒绝并清理临时产物（C-06）', async () => {
    const dir = await makeTmpEnv();
    const sourcePath = path.join(dir, 'edge.mov');
    await fsp.writeFile(sourcePath, Buffer.alloc(1024));

    const ffprobePath = await writeNodeExecutable(
      path.join(dir, 'over-ffprobe'),
      `
      console.log(JSON.stringify({
        format: { duration: '180.2' },
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p' }]
      }));
      `,
    );
    const ffmpegPath = await writeNodeExecutable(
      path.join(dir, 'ok-ffmpeg'),
      `
      const fs = require('node:fs');
      const outPath = process.argv[process.argv.length - 1];
      fs.writeFileSync(outPath, Buffer.alloc(512));
      `,
    );
    const proc = new DesktopMediaProcessor(dir, { checkAvailableBytes: async () => 10 * 1024 * 1024 });
    await expect(
      proc.compressVideo(
        { ffmpegPath, ffprobePath },
        {
          sourcePath,
          sourceFileName: 'edge.mov',
          sourceMimeType: 'video/quicktime',
          sourceSizeBytes: 1024,
          probe: { durationSec: 200, width: 1920, height: 1080, codecName: 'h264', hasAlpha: false },
          maxBytes: 100 * 1024 * 1024,
          maxDurationSec: 180,
          trimSeconds: 179.5,
          onProgress: () => undefined,
        },
      ),
    ).rejects.toThrow('OUTPUT_STILL_OVERLENGTH');
    const tmpFiles = await fsp.readdir(path.join(dir, 'preprocess-tmp'));
    expect(tmpFiles).toEqual([]);
  });
});
