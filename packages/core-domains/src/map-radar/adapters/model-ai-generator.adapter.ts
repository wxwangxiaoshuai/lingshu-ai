import { SYSTEM_ROUTING_PROFILE_KEYS, type TenantContext } from '@lingshu/shared';
import type { MapAiGeneratorPort } from '../ports.js';

/** 最小聊天调用接口（与 @lingshu/model-runtime ModelRuntimeFacade['chat'] 结构兼容，零循环依赖） */
export interface MapModelChatLike {
  invoke<T = unknown>(
    ctx: TenantContext,
    request: {
      readonly target: { readonly mode: 'profile'; readonly profileKey: string };
      readonly idempotencyKey: string;
      readonly maxOutputTokens?: number;
      readonly messages: ReadonlyArray<{ readonly role: 'system' | 'user'; readonly content: string }>;
    },
  ): Promise<{ readonly text: string; readonly structured?: T; readonly object?: T }>;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * 923 结构化 AI 破冰话术与竞品软肋提炼适配器（对接 @lingshu/model-runtime）
 * 未注入模型运行时或上游超时/解析失败时返回空 Map，由领域服务平滑降级至合规静态模板。
 */
export function createModelMapAiGeneratorAdapter(deps: {
  readonly modelRuntime?: { readonly chat: MapModelChatLike } | null;
}): MapAiGeneratorPort {
  return {
    async generateProspectScripts(ctx, input) {
      const result = new Map<string, { readonly callScript: string; readonly visitScript: string }>();
      if (!deps.modelRuntime || input.targets.length === 0) return result;

      const targetsJson = JSON.stringify(
        input.targets.map((t) => ({
          poiFingerprint: t.poiFingerprint,
          name: t.name,
          district: t.district,
          category: t.category,
          noPublicPhone: t.noPublicPhone,
        })),
      );

      const res = await deps.modelRuntime.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST },
        idempotencyKey: `map_scripts_${ctx.traceId}_${input.targets.length}`,
        maxOutputTokens: 2048,
        messages: [
          {
            role: 'system',
            content:
              '你是灵枢 AI 的 B2B 本地商户地推与电销顾问。请针对每个目标商户输出自然、克制、不夸张、符合广告法的电联破冰话术（callScript，≤80字）与顺路到店破冰话术（visitScript，≤80字）。严格输出 JSON 对象：{"items":[{"poiFingerprint":"...","callScript":"...","visitScript":"..."}]}。',
          },
          {
            role: 'user',
            content: `我方业务简介：${input.businessSummary}\n目标商户列表：${targetsJson}`,
          },
        ],
      });

      const parsed = (res.structured ?? res.object ?? extractJsonObject(res.text)) as {
        items?: ReadonlyArray<{ poiFingerprint?: string; callScript?: string; visitScript?: string }>;
      } | null;

      for (const item of parsed?.items ?? []) {
        if (item.poiFingerprint && item.callScript?.trim() && item.visitScript?.trim()) {
          result.set(item.poiFingerprint, {
            callScript: item.callScript.trim(),
            visitScript: item.visitScript.trim(),
          });
        }
      }
      return result;
    },

    async extractCompetitorPainPoints(ctx, input) {
      const result = new Map<string, ReadonlyArray<{ readonly weakness: string; readonly counterAngle: string }>>();
      if (!deps.modelRuntime || input.competitors.length === 0) return result;

      const competitorsJson = JSON.stringify(input.competitors);
      const res = await deps.modelRuntime.chat.invoke(ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST },
        idempotencyKey: `map_pain_${ctx.traceId}_${input.competitors.length}`,
        maxOutputTokens: 2048,
        messages: [
          {
            role: 'system',
            content:
              '你是灵枢 AI 的实体门店商圈竞争分析顾问。请基于给定竞品的公开评分与评价摘录，为每家竞品提炼 1~2 条真实可验证的痛点短板（weakness，≤60字）与我方合规差异化切入角度（counterAngle，≤80字），严禁诋毁或使用绝对化违禁词。严格输出 JSON：{"items":[{"name":"...","painPoints":[{"weakness":"...","counterAngle":"..."}]}]}。',
          },
          {
            role: 'user',
            content: `本店名称：${input.storeName}（行业：${input.industry}）\n竞品数据：${competitorsJson}`,
          },
        ],
      });

      const parsed = (res.structured ?? res.object ?? extractJsonObject(res.text)) as {
        items?: ReadonlyArray<{
          name?: string;
          painPoints?: ReadonlyArray<{ weakness?: string; counterAngle?: string }>;
        }>;
      } | null;

      for (const item of parsed?.items ?? []) {
        if (!item.name || !Array.isArray(item.painPoints)) continue;
        const valid = item.painPoints
          .filter((p): p is { weakness: string; counterAngle: string } =>
            Boolean(p.weakness?.trim() && p.counterAngle?.trim()),
          )
          .map((p) => ({ weakness: p.weakness.trim(), counterAngle: p.counterAngle.trim() }));
        if (valid.length > 0) {
          result.set(item.name, valid);
        }
      }
      return result;
    },
  };
}
