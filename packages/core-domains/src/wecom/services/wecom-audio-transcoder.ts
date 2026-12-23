import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface AmrTranscodeDeps {
  readonly ffmpegBin?: string;
  readonly execFileFn?: (
    file: string,
    args: readonly string[],
    options: { readonly timeout: number; readonly maxBuffer: number; readonly killSignal: NodeJS.Signals },
  ) => Promise<unknown>;
}

/**
 * 微信客服 .amr 语音安全沙箱转码为 16kHz 单声道 .wav（D-05 / P1-8）：
 * - 严格准入：<= 2MB、<= 60s；
 * - 沙箱参数：-protocol_whitelist file -threads 1 -max_alloc 134217728 + timeout 10s + SIGKILL；
 * - finally 必清临时目录，任何异常优雅返回 ok:false 由上游回复 COPY-06。
 */
export async function transcodeAmrToWavSafely(
  deps: AmrTranscodeDeps,
  input: { readonly amrBuffer: Buffer; readonly durationSeconds?: number },
): Promise<{ readonly ok: true; readonly wavBuffer: Buffer } | { readonly ok: false; readonly reason: string }> {
  const MAX_BYTES = 2 * 1024 * 1024;
  const MAX_DURATION_SEC = 60;
  const TIMEOUT_MS = 10_000;

  if (input.amrBuffer.byteLength === 0) return { ok: false, reason: 'AMR_EMPTY' };
  if (input.amrBuffer.byteLength > MAX_BYTES) return { ok: false, reason: 'AMR_SIZE_EXCEEDED' };
  if (input.durationSeconds !== undefined && input.durationSeconds > MAX_DURATION_SEC) {
    return { ok: false, reason: 'AMR_DURATION_EXCEEDED' };
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'ls-wecom-amr-'));
  const inPath = path.join(tmpDir, 'in.amr');
  const outPath = path.join(tmpDir, 'out.wav');
  const ffmpegBin = deps.ffmpegBin ?? process.env.WECOM_FFMPEG_BIN ?? 'ffmpeg';
  const runner =
    deps.execFileFn ??
    ((file, args, options) => execFileAsync(file, [...args], options));

  try {
    await writeFile(inPath, input.amrBuffer);
    await runner(
      ffmpegBin,
      [
        '-y',
        '-protocol_whitelist',
        'file',
        '-threads',
        '1',
        '-max_alloc',
        '134217728',
        '-i',
        inPath,
        '-ar',
        '16000',
        '-ac',
        '1',
        '-f',
        'wav',
        outPath,
      ],
      { timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' },
    );
    const wavBuffer = await readFile(outPath);
    return { ok: true, wavBuffer };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'FFMPEG_FAILED' };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
