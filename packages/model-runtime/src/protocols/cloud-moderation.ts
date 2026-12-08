import { AppError } from '@lingshu/shared';
import { z } from 'zod';
import type { DecryptedProviderConfig } from '../types.js';
import { parseAcs3Credential, signAcs3FormRequest } from './acs3-signer.js';

const replySchema = z.object({
  Code: z.number().int(),
  Data: z.object({
    labels: z.string().optional(),
    Labels: z.string().optional(),
    reason: z.string().optional(),
    Reason: z.string().optional(),
    RiskLevel: z.string().optional(),
    Result: z.array(z.object({
      Label: z.string().trim().min(1),
      Confidence: z.number().min(0).max(100).optional(),
    })).optional(),
  }).optional(),
});
const reasonSchema = z.object({ riskLevel: z.string().optional() });
const riskScores = new Map([['none', 0], ['low', 2_500], ['medium', 6_000], ['high', 9_500]]);

type ReplyData = NonNullable<z.infer<typeof replySchema>['Data']>;
type RequestItem = { readonly type: 'text'; readonly content: string } |
  { readonly type: 'image'; readonly imageUrl: string };

function moderationError(message: string, retryable = false) {
  return AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: retryable ? 503 : 502, message, retryable });
}

function readRiskScore(data: ReplyData): number | undefined {
  const reason = data.reason ?? data.Reason;
  let riskLevel = data.RiskLevel;
  if (!riskLevel && reason) {
    const parsed = reasonSchema.safeParse(JSON.parse(reason));
    if (!parsed.success) throw moderationError('内容安全服务返回无效的风险等级');
    riskLevel = parsed.data.riskLevel;
  }
  if (!riskLevel) return undefined;
  const score = riskScores.get(riskLevel.toLowerCase());
  if (score === undefined) throw moderationError('内容安全服务返回未知的风险等级');
  return score;
}

function normalizeRisk(data: ReplyData, type: RequestItem['type'], reviewBps: number) {
  const labels = data.labels ?? data.Labels;
  const level = readRiskScore(data);
  if ((type === 'image' && !data.Result) || (type === 'text' && labels === undefined && level === undefined && !data.Result)) {
    throw moderationError('内容安全服务未返回审核裁决');
  }
  const entries = data.Result ?? (labels ?? '').split(',').map((label) => ({
    Label: label.trim(),
    Confidence: undefined,
  }));
  const risks = entries.filter(({ Label }) => Label && !/^(?:normal|nonlabel)(?:_|$)/i.test(Label));
  // 厂商风险等级代表策略裁决，置信分只在缺少等级时用于判断。
  if (risks.length === 0) return level ? [{ label: 'other', scoreBps: level }] : [];
  return risks.map(({ Label, Confidence }) => ({
    label: Label,
    scoreBps: level || (Confidence === undefined ? reviewBps : Math.round(Confidence * 100)),
  }));
}

export async function callCloudModeration(input: {
  readonly provider: DecryptedProviderConfig;
  readonly action: 'TextModeration' | 'ImageModeration' | 'MultiModalGuard' | 'MultiModalGuardForBase64';
  readonly service: string;
  readonly parameters: Record<string, unknown>;
  readonly imageBase64?: string;
  readonly signal: AbortSignal;
}): Promise<unknown> {
  const { provider } = input;
  const signed = signAcs3FormRequest({
    baseUrl: provider.baseUrl,
    action: input.action,
    version: '2022-03-02',
    credential: parseAcs3Credential(provider.apiKey),
    formParams: {
      Service: input.service,
      ServiceParameters: JSON.stringify(input.parameters),
      ...(input.imageBase64 ? { ImageBase64Str: input.imageBase64 } : {}),
    },
    customHeaders: provider.customHeaders,
  });
  const response = await fetch(signed.url, {
    headers: signed.headers,
    body: signed.body,
    method: 'POST',
    redirect: 'error',
    signal: input.signal,
  });
  if (!response.ok) {
    throw moderationError(`内容安全服务调用失败（HTTP ${response.status}）`, response.status >= 500 || response.status === 429);
  }
  return response.json().catch(() => undefined);
}

export async function requestCloudModeration(input: {
  readonly provider: DecryptedProviderConfig;
  readonly service: string;
  readonly item: RequestItem;
  readonly reviewBps: number;
  readonly signal: AbortSignal;
}) {
  const { provider, item } = input;
  const response = await callCloudModeration({
    ...input,
    action: item.type === 'text' ? 'TextModeration' : 'ImageModeration',
    parameters: item.type === 'text' ? { content: item.content } : { imageUrl: item.imageUrl },
  });
  const result = replySchema.safeParse(response);
  if (!result.success) throw moderationError('内容安全服务返回无效的响应');
  const { Code, Data } = result.data;
  if (Code !== 200) throw moderationError(`内容安全服务调用失败（Code ${Code}）`, Code >= 500 || Code === 429);
  if (!Data) throw moderationError('内容安全服务未返回审核结果');
  try {
    return normalizeRisk(Data, item.type, input.reviewBps);
  } catch (error) {
    if (error instanceof SyntaxError) throw moderationError('内容安全服务返回无效的风险说明');
    throw error;
  }
}
