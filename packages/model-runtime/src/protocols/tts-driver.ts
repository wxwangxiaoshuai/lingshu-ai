import type { DecryptedProviderConfig } from '../types.js';
import { fetchSafeRemoteBuffer, type SsrfGuardOptions } from '../domain/ssrf-guard.js';

export type TtsAudioFormat = 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac';

export interface TtsDriverSynthesizeInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly text: string;
  readonly voiceId: string;
  readonly speed: number;
  readonly format: TtsAudioFormat;
  readonly sampleRate?: number;
  readonly vendorExtras?: Record<string, unknown>;
  readonly signal: AbortSignal;
}

export interface TtsDriverSynthesizeOutput {
  readonly audioBuffer: Buffer;
  readonly mimeType: string;
  readonly durationMs?: number;
  /** 若上游响应头/JSON 明确返回计费字符数则优先采用 */
  readonly upstreamBilledChars?: number;
}

export interface TtsProtocolDriver {
  synthesize(input: TtsDriverSynthesizeInput): Promise<TtsDriverSynthesizeOutput>;
}

const FORMAT_TO_MIME: Record<TtsAudioFormat, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pcm: 'audio/pcm',
  opus: 'audio/opus',
  aac: 'audio/aac',
  flac: 'audio/flac',
};

function buildAuthHeaders(provider: DecryptedProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...provider.customHeaders,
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
 * 语音合成双协议驱动：
 * - tts_openai：OpenAI 兼容 /audio/speech 二进制流（兼容 OpenAI 与私有化 Fish-Speech / GPT-SoVITS）
 * - dashscope_tts：阿里云百炼 CosyVoice / Qwen-TTS 合成协议
 */
export function createHttpTtsDriver(opts?: { readonly ssrfOptions?: SsrfGuardOptions }): TtsProtocolDriver {
  return {
    async synthesize(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const fallbackMime = FORMAT_TO_MIME[input.format] ?? 'audio/mpeg';

      if (input.provider.protocol === 'dashscope_tts') {
        const endpoint = base.includes('/services/aigc/')
          ? base
          : `${base}/services/aigc/multimodal-generation/generation`;
        const body = {
          model: input.providerModelId,
          input: {
            text: input.text,
            voice: input.voiceId,
          },
          parameters: {
            format: input.format,
            speed: input.speed,
            ...(input.sampleRate ? { sample_rate: input.sampleRate } : {}),
            ...(input.vendorExtras ?? {}),
          },
        };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider),
          body: JSON.stringify(body),
          signal: input.signal,
        });
        if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '百炼语音合成失败');
        const contentType = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (contentType.includes('application/json')) {
          const json = (await res.json()) as {
            output?: { audio?: { data?: string; url?: string } };
            usage?: { characters?: number };
          };
          const audioData = json.output?.audio?.data;
          let audioBuffer: Buffer;
          if (audioData) {
            audioBuffer = Buffer.from(audioData, 'base64');
          } else if (json.output?.audio?.url) {
            const downloaded = await fetchSafeRemoteBuffer(json.output.audio.url, {
              ...opts?.ssrfOptions,
              maxBytes: 100 * 1024 * 1024,
              timeoutMs: 60_000,
            });
            audioBuffer = downloaded.buffer;
          } else {
            throwUpstreamHttpError(502, JSON.stringify(json), '百炼语音合成未返回音频数据');
          }
          return {
            audioBuffer,
            mimeType: fallbackMime,
            upstreamBilledChars: json.usage?.characters,
          };
        }
        return {
          audioBuffer: Buffer.from(await res.arrayBuffer()),
          mimeType: contentType || fallbackMime,
        };
      }

      // tts_openai
      const endpoint = base.endsWith('/audio/speech') ? base : `${base}/audio/speech`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider),
        body: JSON.stringify({
          model: input.providerModelId,
          input: input.text,
          voice: input.voiceId,
          response_format: input.format,
          speed: input.speed,
          ...(input.vendorExtras ?? {}),
        }),
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '语音合成请求失败');
      const contentType = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || fallbackMime;
      return {
        audioBuffer: Buffer.from(await res.arrayBuffer()),
        mimeType: contentType,
      };
    },
  };
}
