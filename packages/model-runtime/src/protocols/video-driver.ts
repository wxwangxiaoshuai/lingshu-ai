import type { DecryptedProviderConfig } from '../types.js';

export interface VideoDriverSubmitInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly prompt: string;
  readonly firstFrameUrl?: string;
  readonly lastFrameUrl?: string;
  readonly referenceImageUrls?: readonly string[];
  readonly durationSeconds: number;
  readonly resolution: '480p' | '720p' | '1080p';
  readonly aspectRatio?: string;
  readonly generateAudio: boolean;
  readonly seed?: number;
  readonly watermark?: boolean;
  readonly webhookUrl?: string;
  readonly signal: AbortSignal;
}

export interface VideoDriverSubmitResult {
  readonly vendorTaskId: string;
  readonly supportsWebhook: boolean;
}

export type VideoDriverPollResult =
  | { readonly state: 'RUNNING' }
  | { readonly state: 'FAILED'; readonly errorCode: string; readonly errorMessage: string }
  | {
      readonly state: 'SUCCEEDED';
      readonly videoUrl: string;
      readonly coverUrl?: string;
      readonly durationSeconds?: number;
      readonly width?: number;
      readonly height?: number;
      readonly hasAudio?: boolean;
    };

export interface VideoProtocolDriver {
  submitAsync(input: VideoDriverSubmitInput): Promise<VideoDriverSubmitResult>;
  pollAsync(input: {
    readonly provider: DecryptedProviderConfig;
    readonly vendorTaskId: string;
    readonly signal: AbortSignal;
  }): Promise<VideoDriverPollResult>;
}

function buildAuthHeaders(provider: DecryptedProviderConfig, extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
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
 * 视频生成三协议异步驱动（零重型厂商 SDK）：
 * - dashscope_video_async：千问万相视频异步
 * - ark_video_async：火山方舟 Seedance 视频异步（支持 callback_url 唤醒与原生音效）
 * - zhipu_video_async：智谱 CogVideoX 视频异步（支持首尾帧）
 */
export function createHttpVideoDriver(): VideoProtocolDriver {
  return {
    async submitAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');

      if (input.provider.protocol === 'dashscope_video_async') {
        const endpoint = base.includes('/services/aigc/')
          ? base
          : `${base}/services/aigc/video-generation/video-synthesis`;
        const body = {
          model: input.providerModelId,
          input: {
            prompt: input.prompt,
            ...(input.firstFrameUrl ? { img_url: input.firstFrameUrl } : {}),
            ...(input.lastFrameUrl ? { last_frame_url: input.lastFrameUrl } : {}),
          },
          parameters: {
            resolution: input.resolution.toUpperCase(),
            duration: input.durationSeconds,
            audio: input.generateAudio,
            watermark: input.watermark ?? false,
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
          },
        };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider, { 'X-DashScope-Async': 'enable' }),
          body: JSON.stringify(body),
          signal: input.signal,
        });
        if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '千问万相视频生成提交失败');
        const json = (await res.json()) as { output?: { task_id?: string } };
        if (!json.output?.task_id) throwUpstreamHttpError(502, JSON.stringify(json), '千问万相视频生成未返回 task_id');
        return { vendorTaskId: json.output.task_id, supportsWebhook: false };
      }

      if (input.provider.protocol === 'ark_video_async') {
        const endpoint = base.endsWith('/contents/generations/tasks')
          ? base
          : `${base}/contents/generations/tasks`;
        const content: Array<Record<string, unknown>> = [{ type: 'text', text: input.prompt }];
        if (input.firstFrameUrl) {
          content.push({ type: 'image_url', role: 'first_frame', image_url: { url: input.firstFrameUrl } });
        }
        if (input.lastFrameUrl) {
          content.push({ type: 'image_url', role: 'last_frame', image_url: { url: input.lastFrameUrl } });
        }
        const body: Record<string, unknown> = {
          model: input.providerModelId,
          content,
          resolution: input.resolution,
          duration: input.durationSeconds,
          ...(input.aspectRatio ? { ratio: input.aspectRatio } : {}),
          generate_audio: input.generateAudio,
          watermark: input.watermark ?? false,
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          ...(input.webhookUrl ? { callback_url: input.webhookUrl } : {}),
        };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider),
          body: JSON.stringify(body),
          signal: input.signal,
        });
        if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '火山方舟视频生成提交失败');
        const json = (await res.json()) as { id?: string };
        if (!json.id) throwUpstreamHttpError(502, JSON.stringify(json), '火山方舟视频生成未返回任务 ID');
        return { vendorTaskId: json.id, supportsWebhook: Boolean(input.webhookUrl) };
      }

      // zhipu_video_async
      const endpoint = base.endsWith('/videos/generations') ? base : `${base}/videos/generations`;
      const body: Record<string, unknown> = {
        model: input.providerModelId,
        prompt: input.prompt,
        quality: input.resolution === '1080p' ? 'quality' : 'speed',
        with_audio: input.generateAudio,
        duration: input.durationSeconds,
        ...(input.firstFrameUrl ? { image_url: input.firstFrameUrl } : {}),
        ...(input.lastFrameUrl ? { last_image_url: input.lastFrameUrl } : {}),
      };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider),
        body: JSON.stringify(body),
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '智谱视频生成提交失败');
      const json = (await res.json()) as { id?: string };
      if (!json.id) throwUpstreamHttpError(502, JSON.stringify(json), '智谱视频生成未返回任务 ID');
      return { vendorTaskId: json.id, supportsWebhook: false };
    },

    async pollAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');

      if (input.provider.protocol === 'dashscope_video_async') {
        const root = base.replace(/\/services\/aigc\/.*$/, '');
        const res = await fetch(`${root}/tasks/${encodeURIComponent(input.vendorTaskId)}`, {
          method: 'GET',
          headers: buildAuthHeaders(input.provider),
          signal: input.signal,
        });
        if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '千问万相视频查单失败');
        const json = (await res.json()) as {
          output?: {
            task_status?: string;
            video_url?: string;
            cover_image_url?: string;
            code?: string;
            message?: string;
          };
          usage?: { video_duration?: number };
        };
        const st = json.output?.task_status?.toUpperCase() ?? 'PENDING';
        if (st === 'SUCCEEDED') {
          if (!json.output?.video_url) {
            return {
              state: 'FAILED',
              errorCode: 'UPSTREAM_EMPTY_OUTPUT',
              errorMessage: '上游返回成功但缺少视频产物地址',
            };
          }
          return {
            state: 'SUCCEEDED',
            videoUrl: json.output.video_url,
            coverUrl: json.output.cover_image_url,
            durationSeconds: json.usage?.video_duration,
          };
        }
        if (st === 'FAILED' || st === 'CANCELED') {
          return {
            state: 'FAILED',
            errorCode: json.output?.code || 'UPSTREAM_TASK_FAILED',
            errorMessage: json.output?.message || '上游视频生成任务失败',
          };
        }
        return { state: 'RUNNING' };
      }

      if (input.provider.protocol === 'ark_video_async') {
        const endpoint = `${base}/contents/generations/tasks/${encodeURIComponent(input.vendorTaskId)}`;
        const res = await fetch(endpoint, {
          method: 'GET',
          headers: buildAuthHeaders(input.provider),
          signal: input.signal,
        });
        if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '火山方舟视频查单失败');
        const json = (await res.json()) as {
          status?: string;
          content?: { video_url?: string; last_frame_url?: string };
          duration?: number;
          error?: { code?: string; message?: string };
        };
        const st = json.status?.toLowerCase() ?? 'queued';
        if (st === 'succeeded') {
          if (!json.content?.video_url) {
            return {
              state: 'FAILED',
              errorCode: 'UPSTREAM_EMPTY_OUTPUT',
              errorMessage: '上游返回成功但缺少视频产物地址',
            };
          }
          return {
            state: 'SUCCEEDED',
            videoUrl: json.content.video_url,
            coverUrl: json.content.last_frame_url,
            durationSeconds: json.duration,
          };
        }
        if (st === 'failed' || st === 'cancelled') {
          return {
            state: 'FAILED',
            errorCode: json.error?.code || 'UPSTREAM_TASK_FAILED',
            errorMessage: json.error?.message || '上游视频生成任务失败',
          };
        }
        return { state: 'RUNNING' };
      }

      // zhipu_video_async
      const endpoint = `${base}/async-result/${encodeURIComponent(input.vendorTaskId)}`;
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: buildAuthHeaders(input.provider),
        signal: input.signal,
      });
      if (!res.ok) throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '智谱视频查单失败');
      const json = (await res.json()) as {
        task_status?: string;
        video_result?: Array<{ url?: string; cover_image_url?: string }>;
        error?: { code?: string; message?: string };
      };
      const st = json.task_status?.toUpperCase() ?? 'PROCESSING';
      if (st === 'SUCCESS') {
        if (!json.video_result?.[0]?.url) {
          return {
            state: 'FAILED',
            errorCode: 'UPSTREAM_EMPTY_OUTPUT',
            errorMessage: '上游返回成功但缺少视频产物地址',
          };
        }
        return {
          state: 'SUCCEEDED',
          videoUrl: json.video_result[0].url,
          coverUrl: json.video_result[0].cover_image_url,
        };
      }
      if (st === 'FAIL') {
        return {
          state: 'FAILED',
          errorCode: json.error?.code || 'UPSTREAM_TASK_FAILED',
          errorMessage: json.error?.message || '上游视频生成任务失败',
        };
      }
      return { state: 'RUNNING' };
    },
  };
}
