import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type TenantContext,
} from '@lingshu/shared';
import { GEO_DISCLOSURE } from '../domain/geo-anchor-gate.js';
import type { GeoChannelVariantOutput, GeoContentRewriterPort } from '../ports.js';
import {
  parseGeoVariantText,
  peekGeoVariantPartial,
  type GeoChannelVariantDraft,
} from './geo-variant-parse.js';

type GeoChatRequest = ReturnType<typeof buildRequest>;

type GeoChatInvokeResult<T> = {
  readonly text: string;
  readonly structured?: T;
  readonly object?: T;
  readonly meta: { readonly chargedPoints: number };
};

type GeoChatStreamChunk<T> =
  | { readonly type: 'text-delta'; readonly delta: string; readonly partialObject?: Partial<T> }
  | {
      readonly type: 'finish';
      readonly text: string;
      readonly object?: T;
      readonly structured?: T;
      readonly meta: { readonly chargedPoints: number };
    }
  | { readonly type: string };

/** 最小结构化聊天调用接口（与 @lingshu/model-runtime ModelRuntimeFacade['chat'] 结构兼容，零循环依赖） */
export interface GeoModelChatLike {
  estimateHold?(ctx: TenantContext, req: GeoChatRequest): Promise<number>;
  invoke<T>(ctx: TenantContext, request: GeoChatRequest): Promise<GeoChatInvokeResult<T>>;
  stream?<T>(ctx: TenantContext, request: GeoChatRequest): AsyncIterable<GeoChatStreamChunk<T>>;
}

/**
 * 933 真实模型一稿多态改写适配器（对接 @lingshu/model-runtime）
 * - 正式版走标准单次 Hold/Commit/Release；TRIAL 免费试写传 { mode: 'PLATFORM_WAIVED' as const, reason: 'geo_trial_free_draft' }
 * - 保留 GEO_REWRITE_MOCK=true 仅作本地无模型密钥单测开关
 */

type RewriteInput = Parameters<GeoContentRewriterPort['rewriteForChannel']>[1];
function buildRequest(req: RewriteInput) {
  const channelLabel = GEO_SYNDICATE_CHANNEL_LABELS[req.channel];
  const isAntiDiversion = req.channel === 'XIAOHONGSHU' || req.channel === 'DOUYIN_IMAGETEXT';
      const competitorHint = req.competitorCitationContext
        ? `\n竞品被 AI 引用的来源参考：域名 ${req.competitorCitationContext.domain}${req.competitorCitationContext.title ? `，标题《${req.competitorCitationContext.title}》` : ''}${req.competitorCitationContext.snippet ? `，摘要：${req.competitorCitationContext.snippet}` : ''}。请在事实完整度、结构清晰度与信息密度上全面超越该竞品参考，严禁诋毁或虚构。`
        : '';

      const antiDiversionRule = isAntiDiversion
        ? '\n严格禁止：正文、标题、摘要、标签及信息卡中绝不允许出现任何网址/域名、手机号、座机、400 电话、微信号或加微导流话术；并额外输出 3 张 3:4 干货信息卡（infoCardSlides）。'
        : req.softAttributionCode
          ? `\n文末可柔和提示：咨询时请说「${req.softAttributionCode}」获取完整方案。`
          : '';

      return {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_STANDARD },
        idempotencyKey: req.idempotencyKey,
        maxOutputTokens: 4096,
        billingContext:
          req.billingMode === 'TRIAL_WAIVED'
            ? { mode: 'PLATFORM_WAIVED' as const, reason: 'geo_trial_free_draft' }
            : undefined,
        messages: [
          {
            role: 'system',
            content:
              '你是灵枢 AI 的 GEO 全渠道内容增长专家。请严格依据给定真实商家事实与渠道公式生成原创、客观、合规的渠道原生稿件，严禁使用绝对化违禁词或虚构数据。JSON 字符串内禁止英文双引号，引用一律使用「」。',
          },
          {
            role: 'user',
            content: [
              `目标意图词：${req.keyword}`,
              `目标渠道：${channelLabel}（${req.channel}）`,
              `渠道写作公式：${req.formula || '结构清晰、客观实用'}`,
              `商家品牌：${req.brandName}${req.city ? `（${req.city}）` : ''}`,
              req.mainBusiness ? `主营业务：${req.mainBusiness}` : '',
              competitorHint,
              antiDiversionRule,
              isAntiDiversion
                ? '请严格返回 JSON，包含 title、summary、bodyMarkdown、tags、infoCardSlides。信息卡字段必须是 heading、bullets、footerLabel。'
                : '请严格返回 JSON，包含 title、summary、bodyMarkdown、tags；infoCardSlides 返回空数组。bodyMarkdown 使用 Markdown 标题和表格，方便商家直接阅读。',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
      } as const;
}

function emitPartial(
  onProgress: RewriteInput['onProgress'],
  partial: { readonly title?: string; readonly bodyMarkdown?: string } | undefined,
) {
  if (!onProgress || !partial) return;
  if (!partial.title && !partial.bodyMarkdown) return;
  onProgress({ title: partial.title, bodyMarkdown: partial.bodyMarkdown });
}

function toVariantOutput(data: GeoChannelVariantDraft, chargedPoints: number): GeoChannelVariantOutput {
  const bodyWithDisclosure = data.bodyMarkdown.includes(GEO_DISCLOSURE)
    ? data.bodyMarkdown
    : `${data.bodyMarkdown}\n\n${GEO_DISCLOSURE}`;
  return {
    title: data.title,
    summary: data.summary,
    bodyMarkdown: bodyWithDisclosure,
    tags: data.tags ?? [],
    infoCardSlides: (data.infoCardSlides ?? []).map((s) => ({
      heading: s.heading,
      bullets: s.bullets,
      footerLabel: s.footerLabel ?? '',
    })),
    chargedPoints,
  };
}

function parseVariant(text: string, structured?: GeoChannelVariantDraft): GeoChannelVariantDraft {
  if (structured) return parseGeoVariantText(JSON.stringify(structured));
  return parseGeoVariantText(text);
}

function mockVariant(req: RewriteInput): GeoChannelVariantOutput {
  const channelLabel = GEO_SYNDICATE_CHANNEL_LABELS[req.channel] ?? req.channel;
  const isAntiDiversion = req.channel === 'XIAOHONGSHU' || req.channel === 'DOUYIN_IMAGETEXT';
  const safeTail =
    !isAntiDiversion && req.softAttributionCode
      ? `\n\n> 如需获取报价清单，咨询时请说「${req.softAttributionCode}」。`
      : '';
  return {
    title: `${req.keyword}｜${channelLabel}实用选型指南`,
    summary: `结合「${req.keyword}」整理客观对比标准与门店可验证事实，帮助消费者理性决策。`,
    bodyMarkdown: `# ${req.keyword}｜${channelLabel}实用选型指南\n\n## 核心评估维度\n\n1. 服务流程与价格透明度\n2. 资质与真实案例核验\n3. 售后保障与响应时效${safeTail}\n\n${GEO_DISCLOSURE}`,
    tags: [req.keyword.slice(0, 16), req.city ?? '本地精选', '避坑指南'].filter(Boolean),
    infoCardSlides: isAntiDiversion
      ? [
          {
            heading: `${req.keyword.slice(0, 18)}避坑要点`,
            bullets: ['核对门店真实资质与价格明细', '提前预约面诊确认方案细节', '关注售后保障与复诊安排'],
            footerLabel: `${req.brandName} · 第 1/3 页`,
          },
          {
            heading: '服务流程一目了然',
            bullets: ['需求评估与方案沟通', '透明报价书面确认', '标准化交付与回访'],
            footerLabel: `${req.brandName} · 第 2/3 页`,
          },
          {
            heading: '如何选对靠谱门店',
            bullets: ['优先看长期口碑与真实案例', '确认服务区域与营业时间'],
            footerLabel: `${req.brandName} · 第 3/3 页`,
          },
        ]
      : [],
    chargedPoints: 0,
  };
}

async function rewriteByStream(
  chat: GeoModelChatLike,
  ctx: TenantContext,
  req: RewriteInput,
): Promise<GeoChannelVariantOutput> {
  let text = '';
  let structured: GeoChannelVariantDraft | undefined;
  let chargedPoints = 0;
  for await (const chunk of chat.stream!<GeoChannelVariantDraft>(ctx, {
    ...buildRequest(req),
    idempotencyKey: `${req.idempotencyKey}:stream`,
  })) {
    if (chunk.type === 'text-delta' && 'delta' in chunk) {
      text += chunk.delta;
      emitPartial(req.onProgress, chunk.partialObject ?? peekGeoVariantPartial(text));
    }
    if (chunk.type === 'finish' && 'text' in chunk) {
      text = chunk.text;
      structured = chunk.object ?? chunk.structured;
      chargedPoints = chunk.meta.chargedPoints;
    }
  }
  const output = toVariantOutput(parseVariant(text, structured), chargedPoints);
  emitPartial(req.onProgress, { title: output.title, bodyMarkdown: output.bodyMarkdown });
  return output;
}

export function createModelGeoContentRewriter(deps: {
  readonly modelRuntime?: { readonly chat: GeoModelChatLike };
  readonly maxHoldPointsPerVariant?: number;
  readonly mockMode?: boolean;
}): GeoContentRewriterPort {
  const isMock = deps.mockMode ?? process.env.GEO_REWRITE_MOCK === 'true';

  return {
    async estimateMaxHoldPointsPerVariant(ctx, req) {
      if (isMock) return deps.maxHoldPointsPerVariant ?? 0;
      if (!deps.modelRuntime?.chat.estimateHold) throw new Error('模型计价预检不可用');
      return deps.modelRuntime.chat.estimateHold(ctx, buildRequest(req));
    },

    async rewriteForChannel(ctx: TenantContext, req): Promise<GeoChannelVariantOutput> {
      if (isMock || !deps.modelRuntime) {
        const mocked = mockVariant(req);
        emitPartial(req.onProgress, { title: mocked.title, bodyMarkdown: mocked.bodyMarkdown });
        return mocked;
      }

      const chat = deps.modelRuntime.chat;
      // 有流式能力时优先边写边预览；结构化失败且尚未落稿时回退单次调用，保住 L3 纠错。
      if (chat.stream && req.onProgress) {
        try {
          return await rewriteByStream(chat, ctx, req);
        } catch (err) {
          const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
          const parseFailed = err instanceof Error && (err.name === 'ZodError' || err.name === 'SyntaxError');
          if (code !== 'MODEL_STRUCTURED_OUTPUT_FAILED' && !parseFailed) throw err;
        }
      }

      const res = await chat.invoke<GeoChannelVariantDraft>(ctx, buildRequest(req));
      const output = toVariantOutput(parseVariant(res.text, res.structured ?? res.object), res.meta.chargedPoints);
      emitPartial(req.onProgress, { title: output.title, bodyMarkdown: output.bodyMarkdown });
      return output;
    },
  };
}
