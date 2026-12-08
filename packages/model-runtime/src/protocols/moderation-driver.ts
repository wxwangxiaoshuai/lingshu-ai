import { AppError, findBuiltInGuardrailService } from '@lingshu/shared';
import type {
  ChatContentPart,
  DecryptedProviderConfig,
  ModerationCategoryKey,
  ModerationCategoryScore,
  ModerationDecision,
  ProtocolExecutor,
} from '../types.js';
import { ZERO_TOKEN_USAGE, type NormalizedTokenUsage } from '../domain/token-normalizer.js';
import { mergeAndPruneParams } from '../domain/param-merger.js';
import { requestCloudModeration } from './cloud-moderation.js';
import { checkGuardrailModeration } from './guardrail-moderation.js';

/** 默认三态裁决阈值（万分比 bps，可按 policyProfile 覆写） */
export const MODERATION_DEFAULT_THRESHOLDS = {
  reviewBps: 4_000,
  blockBps: 8_000,
} as const;

export const MODERATION_CATEGORY_LABELS: Record<ModerationCategoryKey, string> = {
  porn: '涉黄低俗',
  politics: '涉政敏感',
  violence: '暴恐血腥',
  illegal: '违法违规',
  qr_risk: '高风险引流/二维码',
  other: '其他风险',
};

export interface ResolvedModerationItem {
  readonly type: 'text' | 'image' | 'file';
  readonly text?: string;
  readonly imageUrl?: string;
  readonly fileUrl?: string;
  readonly mimeType?: string;
}

export interface ModerationDriverOutput {
  readonly decision?: ModerationDecision;
  readonly flatUnits?: number;
  readonly upstreamRequestId?: string;
  readonly categories: readonly ModerationCategoryScore[];
  readonly reasonSummary: string;
  readonly tokenUsage: NormalizedTokenUsage;
}

export interface ModerationProtocolDriver {
  check(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly items: readonly ResolvedModerationItem[];
    readonly supportedModalities?: readonly ResolvedModerationItem['type'][];
    readonly reviewBps: number;
    readonly blockBps: number;
    readonly reportFlatUnits?: (quantity: number) => void;
    readonly signal: AbortSignal;
  }): Promise<ModerationDriverOutput>;
}

export function decideModerationOutcome(
  categories: readonly ModerationCategoryScore[],
  reviewBps: number,
  blockBps: number,
): ModerationDecision {
  const maxBps = categories.reduce((max, c) => Math.max(max, c.scoreBps), 0);
  if (maxBps >= blockBps) return 'block';
  if (maxBps >= reviewBps) return 'review';
  return 'pass';
}

/** 将 0..1 浮点概率分值归一化为 0..10000 整数万分比 */
function clampRatioToBps(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(10_000, Math.round(score * 10_000)));
}

/** 将已是 0..10000 万分比的分值直接钳制为合法整数（防止 scoreBps=1 被误放大 10000 倍） */
function clampBpsDirect(bps: number): number {
  if (!Number.isFinite(bps)) return 0;
  return Math.max(0, Math.min(10_000, Math.round(bps)));
}

function mapRawCategoryKey(raw: string): ModerationCategoryKey {
  const k = raw.toLowerCase();
  if (k.includes('sexual') || k.includes('porn') || k.includes('adult')) return 'porn';
  if (k.includes('politic')) return 'politics';
  if (k.includes('violent') || k.includes('violence') || k.includes('terror') || k.includes('self-harm') || k.includes('hate') || k.includes('harass')) return 'violence';
  if (k.includes('illegal') || k.includes('illicit') || k.includes('contraband')) return 'illegal';
  if (k.includes('qr') || k.includes('spam') || k === 'ad' || k.startsWith('ad_') || k.startsWith('advertising')) return 'qr_risk';
  return 'other';
}

function buildHeaders(provider: DecryptedProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...provider.customHeaders,
  };
  if (provider.apiKey.trim().length > 0 && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

/**
 * 978 Moderation 三路驱动（零重型云 SDK）：
 * 1. moderation_standard（OpenAI 兼容 /moderations）
 * 2. moderation_aliyun（ACS3 签名的内容安全协议）
 * 3. VLM/Chat 兜底（复用 979 ProtocolExecutor.generateText）
 */
export function createHttpModerationDriver(executor: ProtocolExecutor): ModerationProtocolDriver {
  return {
    async check(input) {
      const service = findBuiltInGuardrailService(input.provider.protocol, input.providerModelId);
      if (service) return checkGuardrailModeration(service, input);
      if (input.items.some((item) => item.type === 'file')) {
        throw AppError.validation({ items: ['请选择支持文件送审的审核服务'] });
      }
      const base = input.provider.baseUrl.replace(/\/+$/, '');

      if (input.provider.protocol === 'moderation_standard') {
        const url = base.endsWith('/moderations') ? base : `${base}/moderations`;
        const payloadInput = input.items.map((item) =>
          item.type === 'text'
            ? { type: 'text', text: item.text ?? '' }
            : { type: 'image_url', image_url: { url: item.imageUrl ?? '' } },
        );
        const res = await fetch(url, {
          method: 'POST',
          headers: buildHeaders(input.provider),
          body: JSON.stringify({ model: input.providerModelId, input: payloadInput }),
          signal: input.signal,
        });
        if (!res.ok) {
          throw AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
            message: `内容安全审核接口调用失败（HTTP ${res.status}）`,
            retryable: res.status >= 500 || res.status === 429,
          });
        }
        const json = (await res.json()) as {
          results?: Array<{ category_scores?: Record<string, number> }>;
        };
        const merged = new Map<ModerationCategoryKey, number>();
        for (const r of json.results ?? []) {
          for (const [rawKey, rawScore] of Object.entries(r.category_scores ?? {})) {
            const mapped = mapRawCategoryKey(rawKey);
            merged.set(mapped, Math.max(merged.get(mapped) ?? 0, clampRatioToBps(rawScore)));
          }
        }
        const categories: ModerationCategoryScore[] = [...merged.entries()].map(([category, scoreBps]) => ({
          category,
          label: MODERATION_CATEGORY_LABELS[category],
          scoreBps,
          flagged: scoreBps >= input.reviewBps,
        }));
        const top = [...categories].sort((a, b) => b.scoreBps - a.scoreBps)[0];
        return {
          categories,
          reasonSummary: top && top.flagged ? `检测到${top.label}风险（${(top.scoreBps / 100).toFixed(1)}%）` : '未发现底线安全风险',
          tokenUsage: ZERO_TOKEN_USAGE,
        };
      }

      if (input.provider.protocol === 'moderation_aliyun') return checkCloudModeration(input);

      // VLM / Chat 兜底审核
      const contentParts: ChatContentPart[] = [
        {
          type: 'text',
          text: '请对以下待审核内容进行底线内容安全检测（涉黄/涉政/暴恐/违法违规/高风险引流），严格返回 JSON：{"categories":[{"category":"porn|politics|violence|illegal|qr_risk|other","scoreBps":0}],"reasonSummary":"简明中文结论"}',
        },
      ];
      for (const item of input.items) {
        if (item.type === 'text' && item.text) {
          contentParts.push({ type: 'text', text: item.text });
        } else if (item.type === 'image' && item.imageUrl) {
          contentParts.push({ type: 'image', imageUrl: item.imageUrl, mimeType: item.mimeType });
        }
      }
      const params = mergeAndPruneParams({
        protocol: input.provider.protocol,
        capabilities: ['chat', 'vision', 'structured'],
        isReasoningOnlyModel: false,
        profileDefaults: { maxOutputTokens: 512, attemptTimeoutMs: 15_000, totalTimeoutMs: 30_000 },
        modelMaxOutputTokens: 1024,
      });
      const out = await executor.generateText({
        provider: input.provider,
        providerModelId: input.providerModelId,
        messages: [{ role: 'user', content: contentParts }],
        params,
        signal: input.signal,
      });
      const jsonMatch = out.text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        // BR-06 / AC-04：VLM 拒答或返回非结构化文本时必须 Fail-Close，严禁静默放行
        throw AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 502,
          message: '内容安全兜底模型未返回合法结构化裁决',
          retryable: true,
        });
      }
      let parsed: { categories?: unknown; reasonSummary?: string };
      try {
        parsed = JSON.parse(jsonMatch[0]) as { categories?: unknown; reasonSummary?: string };
      } catch {
        throw AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 502,
          message: '内容安全兜底模型返回 JSON 解析失败',
          retryable: true,
        });
      }
      if (!Array.isArray(parsed.categories)) {
        throw AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: 502,
          message: '内容安全兜底模型缺少 categories 裁决数组',
          retryable: true,
        });
      }
      const rawCategories = parsed.categories as Array<{ category?: string; scoreBps?: number; score?: number }>;
      const categories: ModerationCategoryScore[] = rawCategories.map((c) => {
        const key = mapRawCategoryKey(c.category ?? 'other');
        const scoreBps =
          c.scoreBps !== undefined ? clampBpsDirect(c.scoreBps) : clampRatioToBps(c.score ?? 0);
        return {
          category: key,
          label: MODERATION_CATEGORY_LABELS[key],
          scoreBps,
          flagged: scoreBps >= input.reviewBps,
        };
      });
      return {
        categories,
        reasonSummary: parsed.reasonSummary ?? (categories.some((c) => c.flagged) ? '视觉/文本兜底审核识别到潜在风险' : '未发现底线安全风险'),
        tokenUsage: out.usage,
      };
    },
  };
}


async function checkCloudModeration(
  input: Parameters<ModerationProtocolDriver['check']>[0],
): Promise<ModerationDriverOutput> {
  const modalities = input.supportedModalities ?? ['text', 'image'];
  if (input.items.some((item) => !modalities.includes(item.type))) {
    throw AppError.of({
      code: 'MODEL_PROVIDER_UNAVAILABLE',
      httpStatus: 502,
      message: '当前审核模型未配置请求所需的模态',
      retryable: true,
    });
  }
  const merged = new Map<ModerationCategoryKey, number>();
  for (const item of input.items) {
    // 双模态资产以模型标识配置文本服务码，图片使用默认服务码。单模态资产使用其自身服务码。
    const service = item.type === 'image' && modalities.includes('text')
      ? 'baselineCheck'
      : input.providerModelId;
    const risks = await requestCloudModeration({
      provider: input.provider,
      service,
      item: item.type === 'text'
        ? { type: 'text', content: item.text ?? '' }
        : { type: 'image', imageUrl: item.imageUrl ?? '' },
      reviewBps: input.reviewBps,
      signal: input.signal,
    });
    for (const { label, scoreBps } of risks) {
      const key = mapRawCategoryKey(label);
      merged.set(key, Math.max(merged.get(key) ?? 0, scoreBps));
    }
  }
  const categories = [...merged].map(([category, scoreBps]) => ({
    category,
    label: MODERATION_CATEGORY_LABELS[category],
    scoreBps,
    flagged: scoreBps >= input.reviewBps,
  }));
  const top = categories.filter((category) => category.flagged).sort((a, b) => b.scoreBps - a.scoreBps)[0];
  return {
    categories,
    reasonSummary: top ? `检测到${top.label}风险` : '未发现达到审核阈值的风险',
    tokenUsage: ZERO_TOKEN_USAGE,
  };
}
