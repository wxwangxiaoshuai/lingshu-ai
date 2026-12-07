import type { DecryptedProviderConfig } from '../types.js';
import { fetchSafeRemoteBuffer, type SsrfGuardOptions } from '../domain/ssrf-guard.js';

export interface AsrSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly speakerId?: string;
}

export interface AsrDriverTranscribeOutput {
  readonly text: string;
  readonly segments: readonly AsrSegment[];
  readonly language?: string;
  readonly durationMs: number;
}

export interface AsrDriverSyncInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly audioBuffer: Buffer;
  readonly fileName: string;
  readonly mimeType: string;
  readonly languageHint?: string;
  readonly hotwords?: readonly string[];
  readonly signal: AbortSignal;
}

export interface AsrDriverAsyncSubmitInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly audioUrl: string;
  readonly languageHint?: string;
  readonly enableDiarization?: boolean;
  readonly hotwords?: readonly string[];
  readonly signal: AbortSignal;
}

export type AsrDriverPollResult =
  | { readonly state: 'RUNNING' }
  | { readonly state: 'FAILED'; readonly errorCode: string; readonly errorMessage: string }
  | ({ readonly state: 'SUCCEEDED' } & AsrDriverTranscribeOutput);

export interface AsrProtocolDriver {
  /** 短音频同步转写（asr_openai：/audio/transcriptions verbose_json） */
  transcribeSync(input: AsrDriverSyncInput): Promise<AsrDriverTranscribeOutput>;
  /** 长音视频异步提交（dashscope_asr_async） */
  submitAsync(input: AsrDriverAsyncSubmitInput): Promise<{ readonly vendorTaskId: string; readonly supportsWebhook: boolean }>;
  /** 长音视频异步查单（dashscope_asr_async） */
  pollAsync(input: {
    readonly provider: DecryptedProviderConfig;
    readonly vendorTaskId: string;
    readonly signal: AbortSignal;
  }): Promise<AsrDriverPollResult>;
}

function buildAuthHeaders(provider: DecryptedProviderConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    ...provider.customHeaders,
    ...(extra ?? {}),
  };
  if (provider.apiKey.trim().length > 0 && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

function throwUpstreamHttpError(status: number, bodyText: string, prefix: string): never {
  const err = new Error(`${prefix}（HTTP ${status}）：${bodyText.slice(0, 200)}`) as Error & { statusCode: number };
  err.statusCode = status;
  throw err;
}

/**
 * 语音转写双协议驱动：
 * - asr_openai：OpenAI Whisper 兼容 /audio/transcriptions（verbose_json，兼容私有化免密）
 * - dashscope_asr_async：阿里云百炼 Paraformer / SenseVoice 异步录音文件转写（支持说话人分离）
 */
export function createHttpAsrDriver(opts?: { readonly ssrfOptions?: SsrfGuardOptions }): AsrProtocolDriver {
  return {
    async transcribeSync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const endpoint = base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`;
      const form = new FormData();
      form.append('model', input.providerModelId);
      form.append('response_format', 'verbose_json');
      if (input.languageHint) form.append('language', input.languageHint);
      if (input.hotwords && input.hotwords.length > 0) {
        form.append('prompt', input.hotwords.join('、'));
      }
      form.append('file', new Blob([new Uint8Array(input.audioBuffer)], { type: input.mimeType }), input.fileName);

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider),
        body: form,
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '语音转写请求失败');
      const json = (await res.json()) as {
        text?: string;
        language?: string;
        duration?: number;
        segments?: Array<{ start?: number; end?: number; text?: string; speaker?: string }>;
      };
      const segments: AsrSegment[] = (json.segments ?? []).map((seg) => ({
        startMs: Math.max(0, Math.round((seg.start ?? 0) * 1000)),
        endMs: Math.max(0, Math.round((seg.end ?? 0) * 1000)),
        text: (seg.text ?? '').trim(),
        ...(seg.speaker ? { speakerId: seg.speaker } : {}),
      }));
      const inferredDurationMs =
        typeof json.duration === 'number' && json.duration > 0
          ? Math.round(json.duration * 1000)
          : segments.length > 0
            ? segments[segments.length - 1]!.endMs
            : 1000;
      return {
        text: (json.text ?? segments.map((s) => s.text).join('')).trim(),
        segments,
        language: json.language,
        durationMs: Math.max(1000, inferredDurationMs),
      };
    },

    async submitAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const endpoint = base.includes('/services/audio/')
        ? base
        : `${base}/services/audio/asr/transcription`;
      const body = {
        model: input.providerModelId,
        input: { file_urls: [input.audioUrl] },
        parameters: {
          ...(input.languageHint ? { language_hints: [input.languageHint] } : {}),
          diarization_enabled: input.enableDiarization ?? false,
          ...(input.hotwords?.length ? { hotwords: input.hotwords } : {}),
        },
      };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider, {
          'Content-Type': 'application/json',
          'X-DashScope-Async': 'enable',
        }),
        body: JSON.stringify(body),
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '百炼异步语音转写提交失败');
      const json = (await res.json()) as { output?: { task_id?: string } };
      if (!json.output?.task_id) throwUpstreamHttpError(502, JSON.stringify(json), '百炼异步转写未返回 task_id');
      return { vendorTaskId: json.output.task_id, supportsWebhook: false };
    },

    async pollAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '').replace(/\/services\/audio\/.*$/, '');
      const res = await fetch(`${base}/tasks/${encodeURIComponent(input.vendorTaskId)}`, {
        method: 'GET',
        headers: buildAuthHeaders(input.provider),
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '百炼异步转写查单失败');
      const json = (await res.json()) as {
        output?: {
          task_status?: string;
          results?: Array<{
            transcription_url?: string;
            subtask_status?: string;
            sentences?: Array<{ begin_time?: number; end_time?: number; text?: string; speaker_id?: number | string }>;
          }>;
          code?: string;
          message?: string;
        };
        usage?: { duration?: number };
      };
      const st = json.output?.task_status?.toUpperCase() ?? 'PENDING';
      if (st === 'SUCCEEDED') {
        const first = json.output?.results?.[0];
        let rawSentences = first?.sentences ?? [];
        if (rawSentences.length === 0 && first?.transcription_url) {
          const detailBuf = await fetchSafeRemoteBuffer(first.transcription_url, {
            ...opts?.ssrfOptions,
            maxBytes: 20 * 1024 * 1024,
            timeoutMs: 30_000,
          });
          const detail = JSON.parse(detailBuf.buffer.toString('utf8')) as {
            transcripts?: Array<{
              sentences?: Array<{ begin_time?: number; end_time?: number; text?: string; speaker_id?: number | string }>;
            }>;
          };
          rawSentences = detail.transcripts?.[0]?.sentences ?? [];
        }
        const segments: AsrSegment[] = rawSentences.map((s) => ({
          startMs: Math.max(0, Math.round(s.begin_time ?? 0)),
          endMs: Math.max(0, Math.round(s.end_time ?? 0)),
          text: (s.text ?? '').trim(),
          ...(s.speaker_id !== undefined ? { speakerId: String(s.speaker_id) } : {}),
        }));
        const durationMs =
          typeof json.usage?.duration === 'number' && json.usage.duration > 0
            ? Math.round(json.usage.duration * 1000)
            : segments.length > 0
              ? segments[segments.length - 1]!.endMs
              : 1000;
        return {
          state: 'SUCCEEDED',
          text: segments.map((s) => s.text).join(''),
          segments,
          durationMs: Math.max(1000, durationMs),
        };
      }
      if (st === 'FAILED' || st === 'CANCELED') {
        return {
          state: 'FAILED',
          errorCode: json.output?.code || 'UPSTREAM_TASK_FAILED',
          errorMessage: json.output?.message || '上游语音转写任务失败',
        };
      }
      return { state: 'RUNNING' };
    },
  };
}
