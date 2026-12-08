import { AppError, type ModelConfigJson } from '@lingshu/shared';
import type {
  DecryptedProviderConfig,
  OcrEngineType,
  OcrExtractedImage,
  OcrPageBlock,
  OcrParseSource,
  ProtocolExecutor,
} from '../types.js';
import { ZERO_TOKEN_USAGE, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { mergeAndPruneParams } from '../domain/param-merger.js';

export interface OcrDriverOutput {
  readonly markdown: string;
  readonly pages: readonly OcrPageBlock[];
  readonly pageCount: number;
  readonly engineType: OcrEngineType;
  readonly tokenUsage: NormalizedTokenUsage;
}

export interface OcrProviderDriver {
  parse(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly configJson?: ModelConfigJson | null;
    readonly source: OcrParseSource;
    readonly outputFormat: 'markdown' | 'plain_text' | 'structured_json';
    readonly pageRange?: { readonly start: number; readonly end: number };
    readonly signal: AbortSignal;
  }): Promise<OcrDriverOutput>;
}

function buildAuthHeaders(provider: DecryptedProviderConfig, contentType?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...provider.customHeaders,
  };
  if (contentType) headers['Content-Type'] = contentType;
  if (provider.apiKey.trim().length > 0 && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

function toBase64(buffer: Uint8Array): string {
  return Buffer.from(buffer).toString('base64');
}

function toDataUri(source: OcrParseSource): string | null {
  if (source.signedUrl) return source.signedUrl;
  if (source.buffer) return `data:${source.mimeType};base64,${toBase64(source.buffer)}`;
  return null;
}

function extractPaddleImages(images?: Record<string, string>): OcrExtractedImage[] | undefined {
  if (!images || typeof images !== 'object') return undefined;
  const entries = Object.entries(images).filter(([, v]) => typeof v === 'string' && v.trim().length > 0);
  if (entries.length === 0) return undefined;
  return entries.map(([imageId, raw]) => {
    const val = raw.trim();
    if (val.startsWith('http://') || val.startsWith('https://')) {
      return { imageId, url: val };
    }
    const dataUriMatch = val.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUriMatch) {
      return { imageId, mimeType: dataUriMatch[1], base64: dataUriMatch[2] };
    }
    return { imageId, base64: val };
  });
}

function extractZhipuLayoutImagesByPage(layoutDetails: unknown): Map<number, OcrExtractedImage[]> {
  const byPage = new Map<number, OcrExtractedImage[]>();
  if (!Array.isArray(layoutDetails)) return byPage;

  const pushItem = (pageNo: number, item: Record<string, unknown>, idx: number) => {
    const label = typeof item.label === 'string' ? item.label.toLowerCase() : '';
    const imgUrl =
      typeof item.image_url === 'string'
        ? item.image_url
        : typeof item.url === 'string'
          ? item.url
          : undefined;
    const crop =
      typeof item.crop_image === 'string'
        ? item.crop_image
        : typeof item.image_base64 === 'string'
          ? item.image_base64
          : typeof item.content === 'string' && label === 'image' && item.content.startsWith('http')
            ? item.content
            : undefined;
    if (label !== 'image' && !imgUrl && !crop) return;

    const list = byPage.get(pageNo) ?? [];
    const bbox = Array.isArray(item.bbox_2d) ? item.bbox_2d.filter((n): n is number => typeof n === 'number') : undefined;
    const caption = typeof item.caption === 'string' ? item.caption : undefined;
    if (imgUrl || (crop && (crop.startsWith('http://') || crop.startsWith('https://')))) {
      list.push({ imageId: `p${pageNo}_img_${idx + 1}`, url: imgUrl ?? crop, caption, bbox });
    } else if (crop) {
      const dataUriMatch = crop.match(/^data:([^;]+);base64,(.+)$/s);
      list.push({
        imageId: `p${pageNo}_img_${idx + 1}`,
        mimeType: dataUriMatch?.[1],
        base64: dataUriMatch ? dataUriMatch[2] : crop,
        caption,
        bbox,
      });
    }
    if (list.length > 0) byPage.set(pageNo, list);
  };

  // 支持二维数组（每页一个数组）或扁平对象数组（含 page_index / page_number）
  layoutDetails.forEach((entry, outerIdx) => {
    if (Array.isArray(entry)) {
      entry.forEach((item, innerIdx) => {
        if (item && typeof item === 'object') {
          pushItem(outerIdx + 1, item as Record<string, unknown>, innerIdx);
        }
      });
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      const pageNo =
        typeof rec.page_number === 'number'
          ? rec.page_number
          : typeof rec.page_index === 'number'
            ? rec.page_index + 1
            : 1;
      pushItem(pageNo, rec, outerIdx);
    }
  });

  return byPage;
}

function extractPagesFromMarkdown(markdown: string): OcrPageBlock[] {
  const trimmed = markdown.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/\n---+\n/);
  return parts.map((content, idx) => ({
    pageNumber: idx + 1,
    content: content.trim(),
  }));
}

/**
 * 978 OCR 多路驱动（接口协议归属于渠道，零重型云 SDK）：
 * 1. ocr_paddle：私有化 PaddleOCR / PP-StructureV3（POST {baseUrl}/layout-parsing）
 * 2. ocr_zhipu_layout：智谱 GLM-OCR 版面解析（POST {baseUrl}/layout_parsing）
 * 3. ocr_cloud_aliyun：阿里云文档解析接口
 * 4. 通用视觉大模型（openai_chat / openai_responses / google_gemini / anthropic_messages）兜底
 */
export function createHttpOcrDriver(executor: ProtocolExecutor): OcrProviderDriver {
  return {
    async parse(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');

      // 1. 私有化 PaddleOCR / PP-StructureV3
      if (input.provider.protocol === 'ocr_paddle') {
        const url = base.endsWith('/layout-parsing') ? base : `${base}/layout-parsing`;
        const filePayload = input.source.signedUrl ?? (input.source.buffer ? toBase64(input.source.buffer) : '');
        const res = await fetch(url, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider, 'application/json'),
          body: JSON.stringify({
            file: filePayload,
            fileType: input.source.mimeType === 'application/pdf' ? 0 : 1,
          }),
          signal: input.signal,
        });
        if (!res.ok) {
          throw AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 ? 503 : 502,
            message: `PaddleOCR 服务返回异常（HTTP ${res.status}）`,
            retryable: res.status >= 500,
          });
        }
        const json = (await res.json()) as {
          result?: {
            layoutParsingResults?: Array<{
              markdown?: { text?: string; images?: Record<string, string> };
            }>;
          };
          md_content?: string;
        };
        const rawPages = json.result?.layoutParsingResults ?? [];
        const pages: OcrPageBlock[] =
          rawPages.length > 0
            ? rawPages.map((p, idx) => {
                const extractedImages = extractPaddleImages(p.markdown?.images);
                return {
                  pageNumber: idx + 1,
                  content: (p.markdown?.text ?? '').trim(),
                  ...(extractedImages ? { extractedImages } : {}),
                };
              })
            : extractPagesFromMarkdown(json.md_content ?? '');
        const markdown = pages.map((p) => p.content).join('\n\n---\n\n');
        return {
          markdown,
          pages,
          pageCount: Math.max(1, pages.length),
          engineType: 'paddleocr',
          tokenUsage: ZERO_TOKEN_USAGE,
        };
      }

      // 2. 智谱 GLM-OCR 专用版面解析端点（POST /api/paas/v4/layout_parsing）
      if (input.provider.protocol === 'ocr_zhipu_layout') {
        const url = base.endsWith('/layout_parsing') ? base : `${base}/layout_parsing`;
        const fileParam = toDataUri(input.source);
        if (!fileParam) {
          throw AppError.validation({ source: ['智谱 GLM-OCR 需要有效的图片/PDF URL 或文件内容'] });
        }
        const body: Record<string, unknown> = {
          model: input.providerModelId || 'glm-ocr',
          file: fileParam,
          return_crop_images: true,
          ...(input.pageRange
            ? { start_page_id: input.pageRange.start, end_page_id: input.pageRange.end }
            : {}),
        };
        const res = await fetch(url, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider, 'application/json'),
          body: JSON.stringify(body),
          signal: input.signal,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw AppError.of({
            code: res.status === 400 || res.status === 422 ? 'VALIDATION_FAILED' : 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
            message: `智谱版面解析调用失败（HTTP ${res.status}）${errText ? `：${errText.slice(0, 160)}` : ''}`,
            retryable: res.status >= 500 || res.status === 429,
          });
        }
        const json = (await res.json()) as {
          md_results?: string;
          layout_details?: unknown;
          data_info?: { num_pages?: number };
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        const markdown = (json.md_results ?? '').trim();
        const imagesByPage = extractZhipuLayoutImagesByPage(json.layout_details);
        const basePages = extractPagesFromMarkdown(markdown);
        const pages: OcrPageBlock[] = basePages.map((p) => {
          const imgs = imagesByPage.get(p.pageNumber);
          return imgs?.length ? { ...p, extractedImages: imgs } : p;
        });
        return {
          markdown,
          pages,
          pageCount: json.data_info?.num_pages ?? Math.max(1, pages.length),
          engineType: 'zhipu_layout',
          tokenUsage: {
            inputUncachedTokens: json.usage?.prompt_tokens ?? 0,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: json.usage?.completion_tokens ?? 0,
            reasoningTokens: 0,
          },
        };
      }

      // 3. 阿里云文档解析接口
      if (input.provider.protocol === 'ocr_cloud_aliyun') {
        const res = await fetch(base, {
          method: 'POST',
          headers: buildAuthHeaders(input.provider, 'application/json'),
          body: JSON.stringify({
            model: input.providerModelId,
            url: input.source.signedUrl,
            ...(input.source.buffer ? { content_base64: toBase64(input.source.buffer) } : {}),
            mime_type: input.source.mimeType,
            output_format: input.outputFormat,
            ...(input.pageRange ? { page_range: input.pageRange } : {}),
          }),
          signal: input.signal,
        });
        if (!res.ok) {
          throw AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
            message: `阿里云文档解析接口调用失败（HTTP ${res.status}）`,
            retryable: res.status >= 500 || res.status === 429,
          });
        }
        const json = (await res.json()) as {
          markdown?: string;
          content?: string;
          page_count?: number;
          pages?: Array<{
            page_number?: number;
            content?: string;
            images?: Array<{ id?: string; url?: string; base64?: string; mime_type?: string; caption?: string }>;
          }>;
        };
        const markdown = (json.markdown ?? json.content ?? '').trim();
        const pages: OcrPageBlock[] = json.pages?.length
          ? json.pages.map((p, i) => {
              const extractedImages: OcrExtractedImage[] | undefined = p.images?.length
                ? p.images
                    .filter((img) => Boolean(img.url || img.base64))
                    .map((img, idx) => ({
                      imageId: img.id ?? `aliyun_p${p.page_number ?? i + 1}_${idx + 1}`,
                      url: img.url,
                      base64: img.base64,
                      mimeType: img.mime_type,
                      caption: img.caption,
                    }))
                : undefined;
              return {
                pageNumber: p.page_number ?? i + 1,
                content: (p.content ?? '').trim(),
                ...(extractedImages?.length ? { extractedImages } : {}),
              };
            })
          : extractPagesFromMarkdown(markdown);
        return {
          markdown,
          pages,
          pageCount: json.page_count ?? Math.max(1, pages.length),
          engineType: 'cloud_aliyun',
          tokenUsage: ZERO_TOKEN_USAGE,
        };
      }

      // 4. 通用 VLM 视觉大模型兜底（复用 979 ProtocolExecutor.generateText）
      const imageUrl = toDataUri(input.source);
      if (!imageUrl) {
        throw AppError.validation({ source: ['视觉兜底解析需要有效的图片 URL 或内容'] });
      }
      const params = mergeAndPruneParams({
        protocol: input.provider.protocol,
        capabilities: ['chat', 'vision'],
        isReasoningOnlyModel: false,
        profileDefaults: { maxOutputTokens: 4096, attemptTimeoutMs: 60_000, totalTimeoutMs: 180_000 },
        modelMaxOutputTokens: 8192,
      });
      const out = await executor.generateText({
        provider: input.provider,
        providerModelId: input.providerModelId,
        messages: [
          {
            role: 'system',
            content:
              '你是高精度文档解析引擎。请严格忠实还原图片中的全部文字、标题层级与 Markdown 表格，不编造、不省略，直接输出纯 Markdown 内容。',
          },
          {
            role: 'user',
            content: [
              { type: 'text', text: `请将这份文档解析为 ${input.outputFormat} 格式。` },
              { type: 'image', imageUrl, mimeType: input.source.mimeType },
            ],
          },
        ],
        params,
        signal: input.signal,
      });
      const markdown = out.text.trim();
      const pages = extractPagesFromMarkdown(markdown);
      return {
        markdown,
        pages,
        pageCount: Math.max(1, pages.length),
        engineType: 'vlm_fallback',
        tokenUsage: out.usage,
      };
    },
  };
}
