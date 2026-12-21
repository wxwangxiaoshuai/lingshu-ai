import { z } from 'zod';
import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type TenantContext,
} from '@lingshu/shared';
import { GEO_DISCLOSURE } from '../domain/geo-anchor-gate.js';
import type { GeoChannelVariantOutput, GeoContentRewriterPort } from '../ports.js';

/** 最小结构化聊天调用接口（与 @lingshu/model-runtime ModelRuntimeFacade['chat'] 结构兼容，零循环依赖） */
export interface GeoModelChatLike {
  estimateHold?(ctx: TenantContext, req: ReturnType<typeof buildRequest>): Promise<number>;
  invoke<T>(
    ctx: TenantContext,
    request: {
      readonly target: { readonly mode: 'profile'; readonly profileKey: string };
      readonly idempotencyKey: string;
      readonly maxOutputTokens?: number;
      readonly outputSchema?: z.ZodType<T>;
      readonly billingContext?: { readonly mode: 'PLATFORM_WAIVED'; readonly reason: string };
      readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user'; readonly content: string }>;
    },
  ): Promise<{ readonly text: string; readonly structured?: T; readonly meta: { readonly chargedPoints: number } }>;
}

/**
 * 933 真实模型一稿多态改写适配器（对接 @lingshu/model-runtime）
 * - 正式版走标准单次 Hold/Commit/Release；TRIAL 免费试写传 { mode: 'PLATFORM_WAIVED' as const, reason: 'geo_trial_free_draft' }
 * - 保留 GEO_REWRITE_MOCK=true 仅作本地无模型密钥单测开关
 */

const GeoChannelVariantOutputSchema = z.object({
  title: z.string().trim().min(2).max(160),
  summary: z.string().trim().max(400),
  bodyMarkdown: z.string().trim().min(20).max(20_000),
  tags: z.array(z.string().trim().min(1).max(32)).max(10).default([]),
  infoCardSlides: z
    .array(
      z.object({
        heading: z.string().trim().min(1).max(60),
        bullets: z.array(z.string().trim().min(1).max(120)).min(1).max(5),
        footerLabel: z.string().trim().max(40).default(''),
      }),
    )
    .max(4)
    .default([]),
});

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
          ? `\n文末可柔和提示：私信回复口令「${req.softAttributionCode}」获取完整方案。`
          : '';

      return {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_DEFAULT },
        idempotencyKey: req.idempotencyKey,
        maxOutputTokens: 2048,
        outputSchema: GeoChannelVariantOutputSchema,
        billingContext:
          req.billingMode === 'TRIAL_WAIVED'
            ? { mode: 'PLATFORM_WAIVED' as const, reason: 'geo_trial_free_draft' }
            : undefined,
        messages: [
          {
            role: 'system',
            content:
              '你是灵枢 AI 的 GEO 全渠道内容增长专家。请严格依据给定真实商家事实与渠道公式生成原创、客观、合规的渠道原生稿件，严禁使用绝对化违禁词或虚构数据。',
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
              '请严格返回 JSON，包含 title、summary、bodyMarkdown、tags、infoCardSlides。',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        ],
      } as const;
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
      const channelLabel = GEO_SYNDICATE_CHANNEL_LABELS[req.channel] ?? req.channel;
      const isAntiDiversion = req.channel === 'XIAOHONGSHU' || req.channel === 'DOUYIN_IMAGETEXT';

      if (isMock || !deps.modelRuntime) {
        const safeTail =
          !isAntiDiversion && req.softAttributionCode
            ? `\n\n> 如需获取报价清单，可私信回复口令「${req.softAttributionCode}」。`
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

      const res = await deps.modelRuntime.chat.invoke(ctx, buildRequest(req));
      const data = res.structured ?? GeoChannelVariantOutputSchema.parse(JSON.parse(res.text));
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
        chargedPoints: res.meta.chargedPoints,
      };
    },
  };
}
