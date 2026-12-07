import type { DecryptedProviderConfig } from '../types.js';

export interface ImageDriverGenerateInput {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly referenceImageUrls?: readonly string[];
  readonly maskImageUrl?: string;
  readonly size?: string;
  readonly aspectRatio?: string;
  readonly quality?: 'standard' | 'hd' | 'ultra';
  readonly n: number;
  readonly seed?: number;
  readonly watermark?: boolean;
  readonly signal: AbortSignal;
}

export interface ImageDriverAsset {
  readonly url?: string;
  readonly base64?: string;
  readonly mimeType?: string;
  readonly width?: number;
  readonly height?: number;
}

export interface ImageDriverSubmitResult {
  readonly vendorTaskId: string;
  readonly supportsWebhook: boolean;
}

export type ImageDriverPollResult =
  | { readonly state: 'RUNNING' }
  | { readonly state: 'FAILED'; readonly errorCode: string; readonly errorMessage: string }
  | { readonly state: 'SUCCEEDED'; readonly images: readonly ImageDriverAsset[] };

export interface ImageProtocolDriver {
  /** 同步生图协议（image_openai：/images/generations 与 /images/edits） */
  generateSync(input: ImageDriverGenerateInput): Promise<{ readonly images: readonly ImageDriverAsset[] }>;
  /** 异步生图提交（dashscope_image_async） */
  submitAsync(input: ImageDriverGenerateInput & { readonly webhookUrl?: string }): Promise<ImageDriverSubmitResult>;
  /** 异步生图查单（dashscope_image_async：/tasks/{task_id}） */
  pollAsync(input: {
    readonly provider: DecryptedProviderConfig;
    readonly vendorTaskId: string;
    readonly signal: AbortSignal;
  }): Promise<ImageDriverPollResult>;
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
 * 图像生成双协议 HTTP 驱动（零重型厂商 SDK）：
 * - image_openai：OpenAI 兼容 /images/generations 与 /images/edits（覆盖火山方舟 Seedream、智谱 CogView、OpenAI 及兼容网关）
 * - dashscope_image_async：阿里云百炼通义万相异步生图（X-DashScope-Async: enable + /tasks/{task_id}）
 */
export function createHttpImageDriver(): ImageProtocolDriver {
  return {
    async generateSync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const hasEdit = Boolean(input.maskImageUrl || (input.referenceImageUrls && input.referenceImageUrls.length > 0));
      const endpoint = hasEdit
        ? base.endsWith('/images/edits')
          ? base
          : `${base}/images/edits`
        : base.endsWith('/images/generations')
          ? base
          : `${base}/images/generations`;

      const body: Record<string, unknown> = {
        model: input.providerModelId,
        prompt: input.prompt,
        n: input.n,
        ...(input.size ? { size: input.size } : {}),
        ...(input.quality ? { quality: input.quality === 'ultra' ? 'hd' : input.quality } : {}),
        ...(input.seed !== undefined ? { seed: input.seed } : {}),
        ...(input.watermark !== undefined ? { watermark: input.watermark } : {}),
        ...(hasEdit && input.referenceImageUrls ? { image: input.referenceImageUrls[0] } : {}),
        ...(hasEdit && input.maskImageUrl ? { mask: input.maskImageUrl } : {}),
      };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider),
        body: JSON.stringify(body),
        signal: input.signal,
      });
      if (!res.ok) {
        throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '图像生成请求失败');
      }
      const json = (await res.json()) as {
        data?: Array<{ url?: string; b64_json?: string; mime_type?: string }>;
      };
      const images: ImageDriverAsset[] = (json.data ?? [])
        .filter((item) => Boolean(item.url || item.b64_json))
        .map((item) => ({
          url: item.url,
          base64: item.b64_json,
          mimeType: item.mime_type ?? 'image/png',
        }));
      return { images };
    },

    async submitAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const endpoint = base.includes('/services/aigc/')
        ? base
        : `${base}/services/aigc/text2image/image-synthesis`;

      const sizeNormalized = input.size ? input.size.replace('x', '*') : '1024*1024';
      const body = {
        model: input.providerModelId,
        input: {
          prompt: input.prompt,
          ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
          ...(input.referenceImageUrls?.length ? { ref_img: input.referenceImageUrls[0] } : {}),
        },
        parameters: {
          size: sizeNormalized,
          n: input.n,
          ...(input.seed !== undefined ? { seed: input.seed } : {}),
          watermark: input.watermark ?? false,
        },
      };

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider, { 'X-DashScope-Async': 'enable' }),
        body: JSON.stringify(body),
        signal: input.signal,
      });
      if (!res.ok) {
        throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '百炼异步生图提交失败');
      }
      const json = (await res.json()) as { output?: { task_id?: string }; request_id?: string };
      const taskId = json.output?.task_id;
      if (!taskId) {
        throwUpstreamHttpError(502, JSON.stringify(json), '百炼异步生图未返回 task_id');
      }
      return { vendorTaskId: taskId, supportsWebhook: false };
    },

    async pollAsync(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '').replace(/\/services\/aigc\/.*$/, '');
      const endpoint = `${base}/tasks/${encodeURIComponent(input.vendorTaskId)}`;
      const res = await fetch(endpoint, {
        method: 'GET',
        headers: buildAuthHeaders(input.provider),
        signal: input.signal,
      });
      if (!res.ok) {
        throwUpstreamHttpError(res.status, await res.text().catch(() => ''), '百炼异步生图查单失败');
      }
      const json = (await res.json()) as {
        output?: {
          task_status?: string;
          results?: Array<{ url?: string }>;
          code?: string;
          message?: string;
        };
      };
      const status = json.output?.task_status?.toUpperCase() ?? 'PENDING';
      if (status === 'SUCCEEDED') {
        const images: ImageDriverAsset[] = (json.output?.results ?? [])
          .filter((r) => Boolean(r.url))
          .map((r) => ({ url: r.url!, mimeType: 'image/png' }));
        return { state: 'SUCCEEDED', images };
      }
      if (status === 'FAILED' || status === 'CANCELED') {
        return {
          state: 'FAILED',
          errorCode: json.output?.code || 'UPSTREAM_TASK_FAILED',
          errorMessage: json.output?.message || '上游图像生成任务执行失败',
        };
      }
      return { state: 'RUNNING' };
    },
  };
}
