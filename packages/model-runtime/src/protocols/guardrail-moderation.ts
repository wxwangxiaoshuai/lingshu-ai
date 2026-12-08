import { AppError, GUARDRAIL_IMAGE_MAX_BYTES, type BUILT_IN_GUARDRAIL_SERVICES } from '@lingshu/shared';
import { z } from 'zod';
import { ZERO_TOKEN_USAGE } from '../domain/token-normalizer.js';
import { callCloudModeration } from './cloud-moderation.js';
import type { ModerationDriverOutput, ModerationProtocolDriver, ResolvedModerationItem } from './moderation-driver.js';

type GuardrailService = (typeof BUILT_IN_GUARDRAIL_SERVICES)[number];

const suggestionSchema = z.enum(['pass', 'watch', 'mask', 'block']);
const responseSchema = z.object({
  Code: z.number().int(),
  RequestId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional().catch(undefined),
  Data: z.unknown(),
});
const decisionSchema = z.object({ Suggestion: z.string().trim().toLowerCase().pipe(suggestionSchema) });
const decisionBySuggestion = { pass: 'pass', watch: 'review', mask: 'review', block: 'block' } as const;
const summaryBySuggestion = {
  pass: '审核通过',
  watch: '审核服务建议关注，待人工复核',
  mask: '审核服务建议脱敏，待人工复核',
  block: '审核服务建议拦截',
} as const;
const priority = { pass: 0, watch: 1, mask: 2, block: 3 } as const;

function invalidItems(message: string): never {
  throw AppError.validation({ items: [message] }, message);
}

function resolveImageInput(value: string | undefined) {
  if (value !== undefined && value.startsWith('data:')) {
    const imageBase64 = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)?.[1];
    if (!imageBase64 || imageBase64.length % 4 !== 0 ||
        Buffer.byteLength(imageBase64, 'base64') > GUARDRAIL_IMAGE_MAX_BYTES) {
      invalidItems('请上传不超过 512 KiB 的 PNG 或 JPEG 图片');
    }
    return { imageBase64 };
  }
  const url = value ? URL.parse(value) : null;
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    invalidItems('请上传图片或填写审核服务可访问的 HTTPS 图片链接');
  }
  return { imageUrls: [url.href] };
}

function buildParameters(items: readonly ResolvedModerationItem[]) {
  const text = items.find((item) => item.type === 'text');
  const image = items.find((item) => item.type === 'image');
  const content = text?.text?.trim();
  if (text && (!content || [...content].length > 2_000)) {
    invalidItems('请提交 1 至 2000 字符的待审核文本');
  }
  const file = items.find((item) => item.type === 'file');
  const fileUrl = file?.fileUrl ? URL.parse(file.fileUrl) : null;
  if (file && (!fileUrl || fileUrl.protocol !== 'https:' || fileUrl.username || fileUrl.password)) {
    invalidItems('请填写审核服务可访问的 HTTPS 文件链接');
  }
  const { imageBase64, imageUrls } = image ? resolveImageInput(image.imageUrl) : {};
  return {
    parameters: {
      ...(content ? { content } : {}),
      ...(imageUrls ? { imageUrls } : {}),
      ...(fileUrl ? { fileUrls: [fileUrl.href] } : {}),
    },
    imageBase64,
  };
}

function buildRequests(service: GuardrailService, items: readonly ResolvedModerationItem[]) {
  const modalities: readonly ResolvedModerationItem['type'][] = service.modalities;
  if (items.length === 0 || items.some((item) => !modalities.includes(item.type))) {
    invalidItems(`「${service.displayName}」不支持本次提交的内容模态`);
  }
  if (modalities.length === 1) return items.map((item) => buildParameters([item]));
  if (modalities.includes('file')) {
    if (!items.some((item) => item.type === 'file')) {
      invalidItems('此服务需要文件链接。只审核文本时，请选用文本输入或文本输出审核服务。');
    }
    if (items.length > 2 || (items.length === 2 && items[0]?.type === items[1]?.type)) {
      invalidItems('文本与文件审核最多提交一段文本和一个文件');
    }
    return [buildParameters(items)];
  }
  if (items.length !== 2 || items[0]?.type === items[1]?.type) {
    invalidItems('图文联合审核需同时提交一段文本和一张图片');
  }
  // 图文关联需要在同一条请求里检测，拆开会丢失联合判断所需上下文。
  return [buildParameters(items)];
}

export async function requestGuardrail(input: {
  readonly provider: Parameters<ModerationProtocolDriver['check']>[0]['provider'];
  readonly service: GuardrailService;
  readonly parameters: Record<string, unknown>;
  readonly imageBase64?: string;
  readonly signal: AbortSignal;
}) {
  const response = await callCloudModeration({
    ...input,
    action: input.imageBase64 ? 'MultiModalGuardForBase64' : 'MultiModalGuard',
    service: input.service.serviceCode,
  });
  const parsed = responseSchema.safeParse(response);
  const envelope = parsed.success ? parsed.data : undefined;
  const decision = decisionSchema.safeParse(envelope?.Data);
  if (envelope?.Code !== 200 || !decision.success) {
    const code = envelope?.Code;
    const requestId = envelope?.RequestId;
    let detail = '未返回有效审核裁决';
    if (code === 408) {
      const action = input.imageBase64 ? 'MultiModalGuardForBase64' : 'MultiModalGuard';
      detail = `未获调用授权，请检查服务开通状态及 RAM 权限（${action}）`;
    } else if ((code === 404 || code === 405) && 'fileUrls' in input.parameters) {
      detail = '无法读取文件链接，请检查文件是否可访问';
    } else if ((code === 404 || code === 405) && 'imageUrls' in input.parameters) {
      detail = '无法读取图片链接，请检查链接可访问性或改用上传图片';
    }
    throw AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 502,
      message: `「${input.service.displayName}」${detail}${code && code !== 200 ? `（Code ${code}）` : ''}${requestId ? `，请求 ID ${requestId}` : ''}`,
      retryable: code !== undefined && (code >= 500 || code === 429),
    });
  }
  return { suggestion: decision.data.Suggestion, requestId: envelope.RequestId };
}

export async function checkGuardrailModeration(
  service: GuardrailService,
  input: Parameters<ModerationProtocolDriver['check']>[0],
): Promise<ModerationDriverOutput> {
  const requests = buildRequests(service, input.items);
  let strongest: z.infer<typeof suggestionSchema> = 'pass';
  let requestId: string | undefined;
  for (const [index, request] of requests.entries()) {
    const result = await requestGuardrail({ provider: input.provider, service, ...request, signal: input.signal });
    input.reportFlatUnits?.(index + 1);
    if (priority[result.suggestion] >= priority[strongest]) {
      strongest = result.suggestion;
      requestId = result.requestId;
    }
  }
  return {
    decision: decisionBySuggestion[strongest],
    reasonSummary: summaryBySuggestion[strongest],
    categories: [],
    tokenUsage: ZERO_TOKEN_USAGE,
    flatUnits: requests.length,
    upstreamRequestId: requestId,
  };
}
